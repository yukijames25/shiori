// QR コードを作る（純関数。通信しない・外のサービスを使わない）。
// 旅行会社が自社のサイトに置いたしおりのアドレスや、電話（tel:）を、紙の案内に印刷するため。
//
//   const m = qrMatrix('https://example.com/shiori/abc.html');   // true/false の正方行列（4セルの余白は含まない）
//   const svg = qrSvg('https://…', { scale: 6 });                  // 余白つきの SVG 文字列
//
// 8ビット（バイト）モード、誤り訂正レベル M、型番 1〜10（UTF-8 で 213 バイトまで）。
// マスクは 8 種類から、決められた減点の計算で一番よいものを選ぶ。

// ---------------------------------------------------------------- GF(256)
const EXP = new Array(512), LOG = new Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
function genPoly(n) {
  let p = [1];
  for (let i = 0; i < n; i++) {
    const q = new Array(p.length + 1).fill(0);
    for (let j = 0; j < p.length; j++) { q[j] ^= p[j]; q[j + 1] ^= mul(p[j], EXP[i]); }
    p = q;
  }
  return p;
}
function ecBytes(data, n) {
  const g = genPoly(n);
  const r = [...data, ...new Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const c = r[i];
    if (c) for (let j = 0; j < g.length; j++) r[i + j] ^= mul(g[j], c);
  }
  return r.slice(data.length);
}

// ---------------------------------------------------------------- 型番ごとの表（誤り訂正レベル M）
// [誤り訂正の語数／ブロック, [[ブロック数, データ語数], ...]]
const BLOCKS_M = [null,
  [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]],
  [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]]];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const dataCapacity = (v) => BLOCKS_M[v][1].reduce((n, [c, d]) => n + c * d, 0);
export const QR_MAX_BYTES = 213;

function utf8(s) {
  if (typeof TextEncoder !== 'undefined') return [...new TextEncoder().encode(s)];
  return [...Buffer.from(s, 'utf8')];
}

// ---------------------------------------------------------------- 符号化
function encodeData(bytes, v) {
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const cap = dataCapacity(v) * 8;
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let k = 0; out.length < dataCapacity(v); k++) out.push(k % 2 ? 0x11 : 0xec);
  // ブロックに分けて誤り訂正を付け、交互に並べる
  const [ecn, groups] = BLOCKS_M[v];
  const blocks = [];
  let pos = 0;
  for (const [count, len] of groups) for (let i = 0; i < count; i++) { const d = out.slice(pos, pos + len); pos += len; blocks.push({ d, e: ecBytes(d, ecn) }); }
  const res = [];
  const maxD = Math.max(...blocks.map((b) => b.d.length));
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.d.length) res.push(b.d[i]);
  for (let i = 0; i < ecn; i++) for (const b of blocks) res.push(b.e[i]);
  return res;
}

function bchFormat(mask) {
  const data = (0b00 << 3) | mask;            // レベル M = 00
  let r = data << 10;
  for (let i = 14; i >= 10; i--) if (r & (1 << i)) r ^= 0x537 << (i - 10);
  return ((data << 10) | r) ^ 0x5412;
}
function bchVersion(v) {
  let r = v << 12;
  for (let i = 17; i >= 12; i--) if (r & (1 << i)) r ^= 0x1f25 << (i - 12);
  return (v << 12) | r;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function build(v, codewords, mask) {
  const n = 17 + 4 * v;
  const m = Array.from({ length: n }, () => new Array(n).fill(null));   // null = まだ空き
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, val) => { m[r][c] = val; fixed[r][c] = true; };
  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const rr = r0 + r, cc = c0 + c;
      if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
      const on = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      set(rr, cc, on);
    }
  };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const al = ALIGN[v];
  for (const r of al) for (const c of al) {
    if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (r === al[al.length - 1] && c === 6)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  set(n - 8, 8, true);                                         // 黒の1セル
  // 形式情報・型番情報の場所を先に取っておく
  const fmt = bchFormat(mask);
  const fbit = (i) => ((fmt >>> i) & 1) === 1;
  for (let i = 0; i < 15; i++) {          // 左上に1組、右上と左下に分けてもう1組
    const b = fbit(i);
    if (i < 6) set(i, 8, b); else if (i === 6) set(7, 8, b); else if (i === 7) set(8, 8, b); else if (i === 8) set(8, 7, b); else set(8, 14 - i, b);
    if (i < 8) set(8, n - 1 - i, b); else set(n - 15 + i, 8, b);
  }
  if (v >= 7) {
    const vb = bchVersion(v);
    for (let i = 0; i < 18; i++) { const b = ((vb >>> i) & 1) === 1; const a = Math.floor(i / 3), c = i % 3; set(a, n - 11 + c, b); set(n - 11 + c, a, b); }
  }
  // データを右下からジグザグに置く
  const bits = [];
  for (const w of codewords) for (let i = 7; i >= 0; i--) bits.push((w >>> i) & 1);
  let k = 0, up = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let t = 0; t < n; t++) {
      const r = up ? n - 1 - t : t;
      for (const c of [col, col - 1]) {
        if (fixed[r][c]) continue;
        const bit = k < bits.length ? bits[k] === 1 : false; k++;
        m[r][c] = MASKS[mask](r, c) ? !bit : bit;
      }
    }
    up = !up;
  }
  return m;
}

function penalty(m) {
  const n = m.length;
  let p = 0;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) {
    let run = 1;
    for (let j = 1; j < n; j++) {
      const a = pass ? m[j][i] : m[i][j], b = pass ? m[j - 1][i] : m[i][j - 1];
      if (a === b) { run++; if (run === 5) p += 3; else if (run > 5) p += 1; } else run = 1;
    }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) { const c = m[i][j]; if (c === m[i + 1][j] && c === m[i][j + 1] && c === m[i + 1][j + 1]) p += 3; }
  const pat1 = [true, false, true, true, true, false, true, false, false, false, false], pat2 = [...pat1].reverse();
  for (let i = 0; i < n; i++) for (let j = 0; j + 11 <= n; j++) for (const pat of [pat1, pat2]) {
    if (pat.every((x, k) => m[i][j + k] === x)) p += 40;
    if (pat.every((x, k) => m[j + k][i] === x)) p += 40;
  }
  let dark = 0; for (const row of m) for (const c of row) if (c) dark++;
  p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return p;
}

/** 文字列の QR コードの行列（true が黒）。長すぎれば Error。 */
export function qrMatrix(text) {
  const bytes = utf8(String(text ?? ''));
  let v = 1;
  while (v <= 10 && bytes.length > dataCapacity(v) - (v < 10 ? 2 : 3)) v++;
  if (v > 10) throw new Error(`QR コードにするには長すぎます（${bytes.length} バイト。${QR_MAX_BYTES} バイトまで）`);
  const cw = encodeData(bytes, v);
  let best = null, bestP = Infinity;
  for (let mask = 0; mask < 8; mask++) { const m = build(v, cw, mask); const p = penalty(m); if (p < bestP) { best = m; bestP = p; } }
  return best;
}

/** SVG（4セルの余白つき）。scale は1セルの大きさ（px）。 */
export function qrSvg(text, { scale = 6, margin = 4 } = {}) {
  const m = qrMatrix(text);
  const n = m.length + margin * 2;
  let d = '';
  m.forEach((row, r) => row.forEach((on, c) => { if (on) d += `M${c + margin} ${r + margin}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * scale}" height="${n * scale}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
