// しおり JSON（agency/SCHEMA.md）→ オフラインで開ける1枚の HTML。
// 見た目はシンガポール版しおり v8 に合わせている。依存なし（Node 18+ / ブラウザ両対応の純関数）。
// 使い方: node agency/render.mjs agency/fixtures/sg_trip.json -o agency/out/sg.html

// ---------- 文字の扱い ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// エスケープしてから **太字** と改行だけを許す（データに HTML を書かせない）
const rich = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
const attr = esc;

const DOW = ['日', '月', '火', '水', '木', '金', '土'];
function dayParts(iso) {
  // 編集途中で日付が空・不正でも落とさない
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { mmdd: '--.--', dow: '', m: '-', d: '-' };
  const [y, m, d] = iso.split('-').map(Number);
  const dow = DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return { mmdd: `${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}`, dow, m, d };
}

// ---------- 地図アプリへのリンク ----------
const ll = p => `${p[0]},${p[1]}`;
function gmapsDir({ from, to, mode = 'transit', via, toName }) {
  const q = new URLSearchParams({ api: '1', destination: toName ? toName : ll(to), travelmode: mode });
  if (from) q.set('origin', ll(from));
  if (via?.length) q.set('waypoints', via.map(ll).join('|'));
  return `https://www.google.com/maps/dir/?${q}`;
}
function amapsDir({ to, mode = 'transit', toName }) {
  const flag = { transit: 'r', walking: 'w', driving: 'd' }[mode] || 'r';
  const q = new URLSearchParams({ daddr: ll(to), dirflg: flag });
  if (toName) q.set('q', toName);
  return `https://maps.apple.com/?${q}`;
}
const mapBtns = (o, cls = 'mapbtns') => o.to ? `<div class="${cls}"><a class="mb g" href="${attr(gmapsDir(o))}" target="_blank" rel="noopener">Googleマップで開く</a><a class="mb a" href="${attr(amapsDir(o))}" target="_blank" rel="noopener">Appleマップ</a></div>` : '';

// ---------- 出典 ----------
function srcBadge(src) {
  if (!src) return '';
  if (src.kind === 'ai') return `<em class="src ai">未確認（AIの推定）</em>`;
  const label = { booking: '予約', official: '公式', timetable: '時刻表', user: 'お客様' }[src.kind] || src.kind;
  return `<em class="src">出典：${esc(label)}${src.ref ? '・' + esc(src.ref) : ''}${src.checked ? `（${esc(src.checked)} 確認）` : ''}</em>`;
}

// ---------- 略図（座標から描く。海岸線は持たない） ----------
function renderMap(map) {
  // 座標が未入力・不正のピンは描かない（編集途中でも落とさない）
  const okAt = a => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite);
  const pins = (map?.pins || []).filter(p => p && okAt(p.at));
  if (pins.length < 2) return '';
  const W = 400, H = 300, pad = 46;
  const lat0 = pins.reduce((a, p) => a + p.at[0], 0) / pins.length;
  const k = Math.cos(lat0 * Math.PI / 180);
  const xs = pins.map(p => p.at[1] * k), ys = pins.map(p => -p.at[0]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const s = Math.min((W - 2 * pad) / ((maxX - minX) || 1e-6), (H - 2 * pad) / ((maxY - minY) || 1e-6));
  const ox = (W - (maxX - minX) * s) / 2, oy = (H - (maxY - minY) * s) / 2;
  const P = {};
  pins.forEach((p, i) => { P[p.n] = [ox + (xs[i] - minX) * s, oy + (ys[i] - minY) * s]; });
  // 略図なので、近すぎるピンは少しずつ押し離す（ピン同士が32px以上離れるまで）
  const pts = pins.map(p => P[p.n]);
  for (let iter = 0; iter < 60; iter++) {
    let moved = false;
    for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) {
      let dx = pts[b][0] - pts[a][0], dy = pts[b][1] - pts[a][1], d = Math.hypot(dx, dy);
      if (d >= 32) continue;
      if (d < 0.01) { dx = 1; dy = 0; d = 1; }
      const push = (32 - d) / 2 + 0.5, ux = dx / d, uy = dy / d;
      pts[a][0] -= ux * push; pts[a][1] -= uy * push; pts[b][0] += ux * push; pts[b][1] += uy * push;
      moved = true;
    }
    for (const q of pts) { q[0] = Math.min(W - 20, Math.max(20, q[0])); q[1] = Math.min(H - 20, Math.max(56, q[1])); }
    if (!moved) break;
  }
  const f = n => n.toFixed(1);
  let svg = `<rect width="${W}" height="${H}" fill="#F5F2E9"/>`;
  for (const l of map.lines || []) {
    const a = P[l.from], b = P[l.to]; if (!a || !b) continue;
    const d = `M${f(a[0])},${f(a[1])} L${f(b[0])},${f(b[1])}`;
    svg += `<path d="${d}" stroke="#fff" stroke-width="11" stroke-linecap="round" fill="none"/>`;
    svg += `<path d="${d}" stroke="${attr(l.color)}" stroke-width="${l.dashed ? 4.5 : 6.5}" stroke-linecap="round" fill="none"${l.dashed ? ' stroke-dasharray="1 9"' : ''}/>`;
  }
  // ラベルの置き場所：候補を順に試し、ほかのラベル・ピン・画面外と重ならない最初の場所に置く
  const taken = pins.map(p => ({ x0: P[p.n][0] - 15, y0: P[p.n][1] - 15, x1: P[p.n][0] + 15, y1: P[p.n][1] + 15 }));
  const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const textW = s => [...String(s)].reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 14 : 8), 0);
  const labels = pins.map(p => {
    const [x, y] = P[p.n], w = textW(p.label), h = 16;
    const tries = [[18, -6, 'start'], [-18, -6, 'end'], [18, 20, 'start'], [-18, 20, 'end'], [0, -24, 'middle'], [0, 34, 'middle'], [18, -30, 'start'], [-18, 40, 'end']];
    let best = null;
    for (const [dx, dy, anchor] of tries) {
      const tx = x + dx, ty = y + dy + 5;
      const x0 = anchor === 'start' ? tx : anchor === 'end' ? tx - w : tx - w / 2;
      const box = { x0, y0: ty - h + 3, x1: x0 + w, y1: ty + 4 };
      const inside = box.x0 >= 4 && box.x1 <= W - 4 && box.y0 >= 44 && box.y1 <= H - 4;
      if (!inside) continue;
      if (taken.some(t => hit(t, box))) { best ??= { tx, ty, anchor, box }; continue; }
      best = { tx, ty, anchor, box, ok: true }; break;
    }
    best ??= { tx: x + 18, ty: y + 5, anchor: 'start', box: { x0: x, y0: y, x1: x, y1: y } };
    taken.push(best.box);
    return best;
  });
  pins.forEach((p, i) => {
    const [x, y] = P[p.n], L = labels[i];
    svg += `<circle cx="${f(x)}" cy="${f(y)}" r="14" fill="#fff"/><circle cx="${f(x)}" cy="${f(y)}" r="11.5" fill="${attr(p.color || '#14252E')}"/>`;
    svg += `<text x="${f(x)}" y="${f(y + 5)}" text-anchor="middle" font-size="13" font-weight="bold" fill="#fff">${esc(p.n)}</text>`;
  });
  pins.forEach((p, i) => {
    const L = labels[i];
    for (const halo of [true, false]) svg += `<text x="${f(L.tx)}" y="${f(L.ty)}" text-anchor="${L.anchor}" font-size="14" font-weight="bold" fill="${halo ? '#fff' : '#14252E'}"${halo ? ' stroke="#fff" stroke-width="6" stroke-linejoin="round"' : ''}>${esc(p.label)}</text>`;
  });
  // 方位と縮尺
  const kmPx = s * k * 111.32 / 1; // 経度1度 ≒ 111.32km × cos(lat)
  const nice = [0.2, 0.5, 1, 2, 5, 10, 20].find(v => v * s / 111.32 > 60) || 20;
  const barPx = nice * s / 111.32;
  svg += `<circle cx="374" cy="26" r="17" fill="#fff" opacity=".92"/><polygon points="374,14 369,28 379,28" fill="#14252E"/><text x="374" y="39" text-anchor="middle" font-size="9" font-weight="bold" fill="#14252E">N</text>`;
  svg += `<rect x="11" y="15" width="${f(barPx + 52)}" height="23" rx="4" fill="#fff" stroke="#CDC7B6"/><line x1="18" y1="27" x2="${f(18 + barPx)}" y2="27" stroke="#14252E" stroke-width="2.5"/><text x="${f(25 + barPx)}" y="31" font-size="11" fill="#14252E">${nice} km</text>`;
  void kmPx;
  return `<figure class="mapfig"><svg viewBox="0 0 ${W} ${H}" class="map" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${attr(map.caption || '地図')}">${svg}</svg><figcaption>${rich(map.caption || '')}<span class="sketch">略図（駅や場所の位置関係のみ）</span></figcaption></figure>`;
}

// ---------- セクション ----------
const card = (sec, body) => `<details class="card"${sec.open ? ' open' : ''}><summary>${esc(sec.title)}</summary><div class="cbody">${body}</div></details>`;

const SECTIONS = {
  timeline: sec => card(sec, `<ul class="tt">${(sec.items || []).map(it =>
    `<li class="${it.hi ? 'hi' : ''}"><div class="t">${esc(it.time)}</div><div class="w"><strong class="ti">${rich(it.title)}</strong>${it.note ? `<span>${rich(it.note)}</span>` : ''}${srcBadge(it.src)}</div></li>`).join('')}</ul>`),

  flights: sec => card(sec, `<ul class="flight">${(sec.items || []).map(it =>
    `<li><span class="fl">${esc(it.tag)}</span>${rich(it.title)}${it.note ? `<span>${rich(it.note)}</span>` : ''}${srcBadge(it.src)}</li>`).join('')}</ul>`),

  route: sec => card(sec, `<ol class="route">${(sec.steps || []).map(st => {
    const rail = st.dashed ? `repeating-linear-gradient(to bottom,${st.color} 0 6px,transparent 6px 12px)` : st.color;
    if (st.type === 'leg') return `<li class="leg"><div class="rail" style="background:${attr(rail)}"></div><div class="line-name" style="color:${attr(st.color)}">${esc(st.line)}</div><p class="dir">${rich(st.dir)}</p><p class="facts">${esc(st.facts)}</p></li>`;
    return `<li class="stop"><div class="rail" style="background:${attr(st.color)}"></div><span class="num" style="background:${attr(st.color)}">${esc(st.n)}</span><div class="name">${esc(st.name)}${st.code ? `<span class="code" style="background:${attr(st.color)}">${esc(st.code)}</span>` : ''}</div>${st.sub ? `<p class="sub">${esc(st.sub)}</p>` : ''}${st.tip ? `<div class="tip">${rich(st.tip)}</div>` : ''}</li>`;
  }).join('')}</ol>`),

  meals: sec => card(sec, `${sec.note ? `<p class="mnote">${rich(sec.note)}</p>` : ''}<ul class="cands">${(sec.cands || []).map((c, i) =>
    `<li class="cand r${i + 1}"><div class="ch"><span class="rk">${esc(c.rank)}</span><b>${esc(c.name)}</b></div>${c.tag ? `<p class="ctag">${esc(c.tag)}</p>` : ''}${c.desc ? `<p class="cdesc">${rich(c.desc)}</p>` : ''}${c.hours ? `<p class="chr">営業 ${esc(c.hours)}</p>` : ''}${srcBadge(c.src)}${mapBtns({ to: c.at, toName: c.place, mode: c.mode || 'walking' })}</li>`).join('')}</ul>`),

  legs: sec => card(sec, `${sec.note ? `<p class="mnote">${rich(sec.note)}</p>` : ''}<ul class="legs2">${(sec.legs || []).map(l =>
    `<li class="leg2"><div class="l2h"><b>${esc(l.title)}</b><span>${esc(l.dist)}</span></div>${l.note ? `<p class="l2n">${rich(l.note)}</p>` : ''}${mapBtns({ from: l.from, to: l.to, toName: l.toName, mode: l.mode || 'walking' })}</li>`).join('')}</ul>`),

  notes: sec => card(sec, `<ul class="notes">${(sec.items || []).map(t => `<li>${rich(t)}</li>`).join('')}</ul>${sec.tip ? `<div class="tip">${rich(sec.tip)}</div>` : ''}`),

  budget: sec => card(sec, `<ul class="budget">${(sec.items || []).map(b =>
    `<li><span>${esc(b.label)}</span><b>${esc(b.amount)}</b>${b.note ? `<em>${rich(b.note)}</em>` : ''}</li>`).join('')}${sec.total ? `<li class="tot"><span>合計の目安</span><b>${esc(sec.total)}</b></li>` : ''}</ul>${sec.tip ? `<div class="tip">${rich(sec.tip)}</div>` : ''}`),

  // 旅行会社の提案枠。宣伝であることを必ず明示する（ステマ規制）
  promo: sec => card({ ...sec, title: sec.title || 'ご提案' }, `<div class="promo"><span class="adlabel">${esc(sec.adLabel || '旅行会社からのご提案（広告）')}</span><p class="sh">${rich(sec.head)}</p>${sec.body ? `<p>${rich(sec.body)}</p>` : ''}${sec.notes?.length ? `<ul class="notes">${sec.notes.map(t => `<li>${rich(t)}</li>`).join('')}</ul>` : ''}${mapBtns({ to: sec.at, toName: sec.place, mode: sec.mode || 'transit' })}${sec.offer ? `<a class="offer" href="${attr(sec.offer.href)}">${esc(sec.offer.label)}</a>` : ''}</div>`),

  checklist: sec => card(sec, `<ul class="check">${(sec.items || []).map(t => `<li>${rich(t)}</li>`).join('')}</ul>`),
};

// 予約のまとめはフライトと同じ見た目でよい（国内旅行で航空券・宿・ツアーを並べる用）
SECTIONS.bookings = SECTIONS.flights;

function renderSection(sec) {
  const fn = SECTIONS[sec.kind];
  return fn ? fn(sec) : `<!-- unknown section: ${esc(sec.kind)} -->`;
}

// ---------- 1日 ----------
function renderDay(day, i) {
  const { mmdd, dow } = dayParts(day.date);
  const jump = (day.sections || []).length > 1
    ? `<div class="jump">${day.sections.map((s, j) => `<a href="#c${i}_${j}" data-open="c${i}_${j}">${esc(String(s.title || '').replace(/（.*$/, ''))}</a>`).join('')}</div>` : '';
  const route = day.routeLink ? `<div class="routebar"><span class="rl">${esc(day.routeLink.label)}</span>${mapBtns(day.routeLink, 'rbtns')}</div>` : '';
  const secs = (day.sections || []).map((s, j) => renderSection(s).replace('<details class="card"', `<details class="card" id="c${i}_${j}"`)).join('');
  return `<section class="day" id="d${i}" role="tabpanel"${i ? ' hidden' : ''} data-date="${attr(day.date)}">
<div class="day-head"><div class="dline"><span class="dnum">${esc(day.label || `DAY ${i + 1}`)}</span><span class="date">${mmdd}</span><span class="dow">${dow}</span></div>
<h2>${esc(day.title)}</h2>${day.chips?.length ? `<div class="meta">${day.chips.map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>` : ''}</div>
${jump}${day.now ? `<div class="now">${rich(day.now)}</div>` : ''}${route}${renderMap(day.map)}${secs}
</section>`;
}

// ---------- 全体 ----------
export function render(trip) {
  const T = trip.trip, A = trip.agency || {}, days = trip.days || [];
  const accent = A.color || '#0E7C74';
  const tabs = days.map((d, i) => `<button class="tab" role="tab" aria-controls="d${i}" aria-selected="${i === 0}">${esc(d.label || `DAY ${i + 1}`)}<span class="td">${dayParts(d.date).m}/${dayParts(d.date).d}</span></button>`).join('')
    + (trip.memo ? `<button class="tab" role="tab" aria-controls="dm" aria-selected="false">メモ</button>` : '');
  const memo = trip.memo ? `<section class="day" id="dm" role="tabpanel" hidden><div class="day-head"><div class="dline"><span class="dnum">MEMO</span></div><h2>${esc(trip.memo.title || 'メモ')}</h2></div>${(trip.memo.sections || []).map(renderSection).join('')}</section>` : '';
  const bar = (T.brandBar || [accent]).map(c => `<i style="background:${attr(c)}"></i>`).join('');
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#E8ECEC">
<title>${esc(String(T.title).replace(/\n/g, ' '))}${T.rev?.version ? ' ' + esc(T.rev.version) : ''}</title>
<style>${CSS.replace(/__ACCENT__/g, accent)}</style></head><body>
<div class="wrap">
<header class="top"><div class="agency">${esc(A.name || '')}${A.tagline ? `<span>${esc(A.tagline)}</span>` : ''}</div>
<div class="bar">${bar}</div><div class="eyebrow">${esc(T.eyebrow || '')}</div>
<h1>${rich(T.title)}<small>${esc(T.subtitle || '')}</small>${T.rev ? `<small class="rev">${esc(T.rev.version)} ─ ${esc(T.rev.note || '')}</small>` : ''}</h1></header>
<nav><div class="tabs" role="tablist" aria-label="日付">${tabs}</div></nav>
${days.map(renderDay).join('\n')}
${memo}
<footer>${A.contact ? `<p>${esc(A.contact)}</p>` : ''}${A.footer ? `<p>${esc(A.footer)}</p>` : ''}<p>通信がなくても開けます。ホーム画面に追加しておくと確実です。</p></footer>
</div>
<div class="viewer" id="viewer"><button class="x" id="vx" aria-label="閉じる">✕</button><div class="inner" id="vin"></div></div>
<button class="up" id="up" aria-label="先頭へ戻る">↑</button>
<script>${SCRIPT}</script>
</body></html>`;
}

// シンガポール版 v8 の CSS をもとに、出典・提案枠・略図の表示を足したもの
const CSS = `*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#E8ECEC;color:#14252E;font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;font-size:16.5px;line-height:1.75}
.wrap{max-width:560px;margin:0 auto;padding:0 14px 90px}h1,h2,h3{margin:0}
header.top{padding:18px 0 12px}.agency{font-size:12.5px;font-weight:800;color:__ACCENT__;margin-bottom:10px}.agency span{font-weight:600;color:#5D6E77;margin-left:8px}
.bar{display:flex;height:6px;border-radius:99px;overflow:hidden;margin-bottom:14px}.bar i{flex:1}
.eyebrow{font-size:11px;letter-spacing:.2em;color:__ACCENT__;font-weight:700}
h1{font-size:27px;line-height:1.3;font-weight:800;margin-top:6px}h1 small{display:block;font-size:12.5px;font-weight:600;color:#5D6E77;letter-spacing:.14em;margin-top:7px}h1 small.rev{opacity:.75;letter-spacing:.06em;margin-top:4px}
nav{position:sticky;top:0;z-index:30;margin:12px -14px 0;padding:7px 14px;background:rgba(232,236,236,.97);border-bottom:1px solid #D5DCDC}
.tabs{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none}.tabs::-webkit-scrollbar{display:none}
.tab{flex:0 0 auto;border:1px solid #D5DCDC;background:#fff;color:#3E545E;border-radius:99px;padding:10px 15px;font-size:13.5px;font-weight:700;min-height:44px}
.tab[aria-selected="true"]{background:#14252E;color:#fff;border-color:#14252E}.tab .td{font-size:11px;opacity:.72;margin-left:5px}
.day[hidden]{display:none}.day-head{padding:20px 2px 10px}.dline{display:flex;align-items:baseline;gap:10px}
.dnum{font-size:11px;letter-spacing:.18em;color:#C22E5C;font-weight:800}.date{font-size:31px;font-weight:800;letter-spacing:-.02em}.dow{font-size:13px;color:#788C95;font-weight:700}
.day-head h2{font-size:20px;font-weight:800;line-height:1.45;margin-top:4px}.meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}
.chip{font-size:12px;padding:3px 10px;border-radius:99px;background:#fff;border:1px solid #D5DCDC;color:#3E545E}
.jump{display:flex;gap:7px;overflow-x:auto;scrollbar-width:none;margin:2px 0 14px}.jump::-webkit-scrollbar{display:none}
.jump a{flex:0 0 auto;font-size:13px;font-weight:700;text-decoration:none;color:__ACCENT__;background:#fff;border:1px solid #CFE0DD;border-radius:99px;padding:8px 13px;min-height:38px}
.now{background:#14252E;color:#fff;border-radius:12px;padding:14px 16px;font-size:15px;line-height:1.7;margin-bottom:14px}.now b{color:#FFD9A0}
.mapfig{margin:0 -14px 14px;position:relative;cursor:zoom-in}.map{width:100%;height:auto;display:block;background:#fff;border-top:1px solid #D5DCDC;border-bottom:1px solid #D5DCDC}
.mapfig:after{content:"タップで拡大";position:absolute;right:14px;bottom:62px;background:rgba(20,37,46,.82);color:#fff;font-size:11.5px;font-weight:700;padding:5px 10px;border-radius:99px;pointer-events:none}
figcaption{font-size:13px;color:#5D6E77;margin-top:8px;padding:0 14px}.sketch{display:block;font-size:11.5px;color:#90A0A8}
.viewer{position:fixed;inset:0;z-index:100;background:#0D1A20;display:none}.viewer.on{display:block}
.viewer .inner{position:absolute;inset:0;overflow:auto;display:flex;align-items:center;justify-content:center;padding:8px}.viewer svg{width:100%;height:auto;border-radius:8px}
.viewer .x{position:absolute;top:14px;right:14px;z-index:2;width:44px;height:44px;border:0;border-radius:50%;background:#fff;color:#14252E;font-size:20px;font-weight:700}
.card{background:#fff;border-radius:14px;margin:0 0 12px;overflow:hidden;scroll-margin-top:74px}
.card>summary{list-style:none;cursor:pointer;padding:16px;font-size:14.5px;font-weight:800;letter-spacing:.03em;position:relative;min-height:54px}
.card>summary::-webkit-details-marker{display:none}
.card>summary:after{content:"";position:absolute;right:19px;top:23px;width:9px;height:9px;border-right:2px solid #90A0A8;border-bottom:2px solid #90A0A8;transform:rotate(45deg)}
.card[open]>summary:after{transform:rotate(-135deg);top:27px}.card[open]>summary{border-bottom:1px solid #EDF1F1}.cbody{padding:14px 16px 18px}
.tt{list-style:none;margin:0;padding:0}.tt li{display:flex;gap:13px;padding:0 0 16px;position:relative}
.tt li:before{content:"";position:absolute;left:57px;top:9px;bottom:-4px;width:2px;background:#E4EAEA}.tt li:last-child:before{display:none}
.tt li:after{content:"";position:absolute;left:53px;top:6px;width:10px;height:10px;border-radius:50%;background:#fff;border:2.5px solid #C3CFD4}.tt li.hi:after{border-color:#C22E5C}
.tt .t{flex:0 0 50px;font-size:15.5px;font-weight:800;font-variant-numeric:tabular-nums;text-align:right;padding-top:1px}
.tt .w{flex:1;min-width:0;padding-left:16px}.tt .w .ti{display:block;font-size:15.5px;line-height:1.55}.tt .w span{display:block;color:#4A5F68;font-size:14px;line-height:1.65;margin-top:3px}.tt li.hi .t{color:#C22E5C}
.src{display:block;font-style:normal;font-size:11.5px;color:#788C95;margin-top:4px}.src.ai{color:#B3261E;font-weight:700}
.flight{list-style:none;margin:0;padding:0}.flight li{padding:11px 0;border-top:1px solid #EDF1F1;font-size:15px;line-height:1.6}.flight li:first-child{border-top:0;padding-top:0}
.flight .fl{display:inline-block;font-size:11.5px;font-weight:800;color:#fff;background:#14252E;border-radius:4px;padding:2px 8px;margin-right:8px;vertical-align:2px}.flight span{display:block;color:#4A5F68;font-size:13.5px;margin-top:3px}
.route{list-style:none;margin:0;padding:0}.route li{position:relative;padding:0 0 0 48px}.route .rail{position:absolute;left:15px;top:0;bottom:0;width:6px;border-radius:3px}
.route li.stop .rail{top:13px}.route li:last-child .rail{bottom:auto;height:13px}
.route .num{position:absolute;left:5px;top:3px;width:26px;height:26px;border-radius:50%;color:#fff;font-size:14px;font-weight:800;text-align:center;line-height:26px;box-shadow:0 0 0 3px #fff}
.route li.stop{padding-bottom:4px}.route .name{font-weight:800;font-size:16.5px;line-height:1.5}
.route .code{font-size:11.5px;font-weight:700;color:#fff;padding:1px 7px;border-radius:4px;margin-left:7px;vertical-align:2px}
.route .sub{font-size:13.5px;color:#788C95;margin:0}.route li.leg{padding-top:9px;padding-bottom:15px}.route .line-name{font-weight:800;font-size:14px}
.route .dir{font-size:15px;margin:2px 0 0}.route .facts{font-size:13px;color:#788C95;margin:3px 0 0;font-variant-numeric:tabular-nums}
.tip{margin-top:10px;font-size:14px;line-height:1.7;background:#F1F7F6;border-left:4px solid __ACCENT__;padding:11px 14px;border-radius:0 8px 8px 0}
ul.notes{margin:0;padding-left:20px}ul.notes li{margin-bottom:11px;font-size:15px;line-height:1.75}ul.notes li::marker{color:__ACCENT__}
ul.check{list-style:none;margin:0;padding:0}ul.check li{font-size:15px;padding:12px 0 12px 36px;position:relative;border-bottom:1px solid #EDF1F1}
ul.check li:before{content:"";position:absolute;left:2px;top:14px;width:21px;height:21px;border:2px solid #A8B6BC;border-radius:5px}
.up{position:fixed;right:14px;bottom:16px;z-index:40;width:48px;height:48px;border-radius:50%;background:#14252E;color:#fff;border:0;font-size:18px;box-shadow:0 3px 10px rgba(0,0,0,.22)}
.routebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 14px;background:#fff;border-radius:12px;padding:12px 14px}
.routebar .rl{flex:1 0 100%;font-size:13.5px;font-weight:800;color:#14252E;margin-bottom:2px}.rbtns{display:flex;gap:8px;flex:1}
.mapbtns{display:flex;gap:8px;margin-top:11px}.mb{flex:1;text-align:center;text-decoration:none;font-size:13.5px;font-weight:800;padding:11px 12px;border-radius:10px;min-height:44px;line-height:22px}
.mb.g{background:#1A73E8;color:#fff}.mb.a{background:#F1F4F4;color:#14252E;border:1px solid #D5DCDC}
.mnote{margin:0 0 13px;font-size:14px;color:#4A5F68;line-height:1.7}.cands{list-style:none;margin:0;padding:0}
.cand{border:1px solid #E1E8E8;border-radius:12px;padding:14px;margin-bottom:11px}.cand.r1{border-color:__ACCENT__;border-width:2px;background:#F7FBFA}
.ch{display:flex;align-items:baseline;gap:9px;flex-wrap:wrap}.rk{font-size:11px;font-weight:800;letter-spacing:.06em;color:#fff;background:#9BA9B0;border-radius:99px;padding:3px 9px}
.cand.r1 .rk{background:__ACCENT__}.ch b{font-size:16px;line-height:1.45;flex:1 0 100%}.ctag{margin:5px 0 0;font-size:13.5px;color:#C22E5C;font-weight:700}
.cdesc{margin:7px 0 0;font-size:14px;line-height:1.7;color:#37474F}.chr{margin:7px 0 0;font-size:13px;color:#788C95;font-variant-numeric:tabular-nums}
.legs2{list-style:none;margin:0;padding:0}.leg2{border:1px solid #E1E8E8;border-radius:12px;padding:13px 14px;margin-bottom:10px}
.l2h{display:flex;align-items:baseline;gap:9px;flex-wrap:wrap}.l2h b{font-size:15.5px;flex:1 1 auto}.l2h span{font-size:13px;color:__ACCENT__;font-weight:700}.l2n{margin:6px 0 0;font-size:13.5px;line-height:1.7;color:#4A5F68}
.budget{list-style:none;margin:0;padding:0}.budget li{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;padding:11px 0;border-bottom:1px solid #EDF1F1;font-size:14.5px}
.budget li span{flex:1}.budget li b{font-variant-numeric:tabular-nums;font-size:15.5px;white-space:nowrap}.budget li em{flex:1 0 100%;font-style:normal;font-size:13px;color:#788C95;margin-top:3px}
.budget li.tot{border-bottom:0;border-top:2px solid #14252E;margin-top:4px}.budget li.tot b{font-size:18px;color:#C22E5C}
.promo .adlabel{display:inline-block;font-size:11px;font-weight:800;color:__ACCENT__;border:1px solid __ACCENT__;border-radius:99px;padding:2px 9px;margin-bottom:9px}
.promo .sh{margin:0 0 9px;font-size:15px;line-height:1.6;background:#F7FBFA;border-left:4px solid __ACCENT__;padding:10px 13px;border-radius:0 8px 8px 0}.promo p{font-size:14.5px;line-height:1.75;margin:0 0 11px}
.offer{display:block;text-align:center;margin-top:12px;background:__ACCENT__;color:#fff;text-decoration:none;font-weight:800;padding:12px;border-radius:10px}
footer{font-size:12.5px;color:#5D6E77;padding:18px 4px;line-height:1.7}footer p{margin:0 0 6px}
@media (prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}`;

const SCRIPT = `var tabs=[].slice.call(document.querySelectorAll('.tab'));
function sel(t){tabs.forEach(function(x){var on=x===t;x.setAttribute('aria-selected',on);document.getElementById(x.getAttribute('aria-controls')).hidden=!on;});
t.scrollIntoView({block:'nearest',inline:'center'});window.scrollTo({top:document.querySelector('nav').offsetTop-6});}
tabs.forEach(function(t){t.addEventListener('click',function(){sel(t);});});
[].forEach.call(document.querySelectorAll('.jump a'),function(a){a.addEventListener('click',function(){var c=document.getElementById(a.getAttribute('data-open'));if(c)c.open=true;});});
var viewer=document.getElementById('viewer'),vin=document.getElementById('vin');
[].forEach.call(document.querySelectorAll('.mapfig'),function(f){f.addEventListener('click',function(){vin.innerHTML='';vin.appendChild(f.querySelector('svg').cloneNode(true));viewer.classList.add('on');document.body.style.overflow='hidden';});});
function closeV(){viewer.classList.remove('on');vin.innerHTML='';document.body.style.overflow='';}
document.getElementById('vx').addEventListener('click',closeV);viewer.addEventListener('click',function(e){if(e.target===viewer||e.target.id==='vin')closeV();});
(function(){var d=new Date(),iso=d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);
var p=document.querySelector('.day[data-date="'+iso+'"]');if(p){var t=tabs.filter(function(x){return x.getAttribute('aria-controls')===p.id;})[0];if(t)sel(t);}})();
document.getElementById('up').addEventListener('click',function(){window.scrollTo({top:0});});`;

// ---------- CLI ----------
const isMain = typeof process !== 'undefined' && process.argv?.[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const args = process.argv.slice(2);
  const input = args.find(a => !a.startsWith('-'));
  const oi = args.indexOf('-o');
  if (!input) { console.error('usage: node agency/render.mjs <trip.json> [-o out.html]'); process.exit(2); }
  let html = render(JSON.parse(fs.readFileSync(input, 'utf8')));
  // 確認用：全部の日を開いた状態で出す（スクリーンショット用）
  if (args.includes('--show-all')) html = html.replace(/ role="tabpanel" hidden/g, ' role="tabpanel"').replace(/<details class="card"/g, '<details open class="card"').replace(/<script>[\s\S]*?<\/script>/, '');
  if (oi >= 0) { fs.mkdirSync(path.dirname(args[oi + 1]), { recursive: true }); fs.writeFileSync(args[oi + 1], html); console.error('wrote ' + args[oi + 1] + ' (' + html.length + ' bytes)'); }
  else process.stdout.write(html);
}
