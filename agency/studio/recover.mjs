// 壊れた・形の違う JSON を開くときの回復（純関数）。ブラウザ（app.html）と Node（server.mjs・テスト）の両方で使う。
//
//   parseTripText(text) … JSON として読む。読めなければ、よくある壊れ方だけを直して読み直す
//                         （先頭の BOM、// や /* */ のコメント、最後の余計なカンマ、途中で切れたファイル）。
//                         直したところは repairs に書く。それでも読めなければ、何行目の何文字目かを返す。
//   sanitizeTrip(obj)   … しおりの形にそろえる（保存の包み {name, trip} を外す、days などの入れ物がなければ作る、
//                         配列でない・オブジェクトでない要素を外す）。値そのものは変えない。直したところを返す。
//
// どちらも、時刻・料金・予約番号などの値を作ったり変えたりはしない。

const isPlain = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/** JSON.parse の失敗の位置を、行と文字の位置にする。 */
function where(text, err) {
  const msg = String(err?.message || err);
  let pos = null, m;
  if ((m = /position (\d+)/.exec(msg))) pos = Number(m[1]);
  if ((m = /line (\d+) column (\d+)/.exec(msg))) return { line: Number(m[1]), col: Number(m[2]) };
  if (pos === null) return { line: null, col: null };
  const before = text.slice(0, pos).split('\n');
  return { line: before.length, col: before[before.length - 1].length + 1 };
}

/** 文字列の外にあるコメントを消す。 */
function stripComments(s) {
  let out = '', inStr = false, n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { out += c; if (c === '\\') { out += s[++i] ?? ''; } else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; n++; continue; }
    if (c === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i++; n++; continue; }
    out += c;
  }
  return { text: out, n };
}
/** 文字列の外で、} や ] の直前にあるカンマを消す。 */
function stripTrailingCommas(s) {
  let out = '', inStr = false, n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { out += c; if (c === '\\') { out += s[++i] ?? ''; } else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === ',') { let j = i + 1; while (j < s.length && /\s/.test(s[j])) j++; if (s[j] === '}' || s[j] === ']') { n++; continue; } }
    out += c;
  }
  return { text: out, n };
}
/** 途中で切れたファイル：開いたままの文字列・配列・オブジェクトを閉じる（最後の不完全な値は捨てる）。 */
function closeTruncated(s) {
  const stack = [];
  let inStr = false, lastSafe = -1, safeStack = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') { if (stack.pop() !== c) return null; }
    if (c === ',' || c === '{' || c === '[' || c === '}' || c === ']') { lastSafe = c === ',' ? i : i + 1; safeStack = [...stack]; }
  }
  if (!stack.length && !inStr) return null;
  const head = s.slice(0, lastSafe).replace(/,\s*$/, '');
  return { text: head + safeStack.reverse().join(''), closed: safeStack.length };
}

/**
 * @param {string} text
 * @returns {{ ok:boolean, value?:any, repairs:string[], error?:{ message:string, line:number|null, col:number|null, snippet:string } }}
 */
export function parseTripText(text) {
  const repairs = [];
  let s = String(text ?? '');
  if (s.charCodeAt(0) === 0xFEFF) { s = s.slice(1); }
  if (/[​‌‍⁠]/.test(s)) { s = s.replace(/[​‌‍⁠]/g, ''); repairs.push('目に見えない文字（ゼロ幅スペース）を消しました。'); }
  const tryParse = (x) => { try { return { ok: true, value: JSON.parse(x) }; } catch (e) { return { ok: false, e }; } };
  let r = tryParse(s);
  if (r.ok) return { ok: true, value: r.value, repairs };
  const first = r.e;
  const c = stripComments(s);
  if (c.n) { s = c.text; repairs.push(`コメント（// や /* */）を ${c.n} か所消しました。`); r = tryParse(s); if (r.ok) return { ok: true, value: r.value, repairs }; }
  const t = stripTrailingCommas(s);
  if (t.n) { s = t.text; repairs.push(`閉じかっこの前の余計なカンマを ${t.n} か所消しました。`); r = tryParse(s); if (r.ok) return { ok: true, value: r.value, repairs }; }
  const z = closeTruncated(s);
  if (z) {
    const r2 = tryParse(z.text);
    if (r2.ok) { repairs.push(`ファイルが途中で切れていました。最後の書きかけの部分を捨てて、かっこを ${z.closed} 個閉じました。最後の日・項目が欠けていないか確かめてください。`); return { ok: true, value: r2.value, repairs }; }
  }
  const w = where(String(text ?? '').replace(/^﻿/, ''), first);
  const lines = String(text ?? '').split('\n');
  const snippet = w.line ? lines.slice(Math.max(0, w.line - 2), w.line + 1).join('\n').slice(0, 400) : '';
  return { ok: false, repairs, error: { message: String(first?.message || first), line: w.line, col: w.col, snippet } };
}

/**
 * しおりの形にそろえる（その場で直さず、写しを返す）。
 * @returns {{ ok:boolean, trip?:object, repairs:string[], reason?:string }}
 */
export function sanitizeTrip(value) {
  const repairs = [];
  let v = value;
  if (isPlain(v) && isPlain(v.trip) && (isPlain(v.trip.trip) || Array.isArray(v.trip.days))) { v = v.trip; repairs.push('保存の包み（name と trip）を外しました。'); }
  if (isPlain(v) && v.kind === 'shiori-studio-backup') return { ok: false, repairs, reason: 'これはバックアップのファイルです。「バックアップから戻す」で開いてください。' };
  if (!isPlain(v)) return { ok: false, repairs, reason: 'しおりのデータ（{ … } で始まるもの）ではありません。' };
  if (!isPlain(v.trip) && !Array.isArray(v.days)) return { ok: false, repairs, reason: 'しおりのデータに見えません（trip も days もありません）。' };
  const t = JSON.parse(JSON.stringify(v));
  if (t.version === undefined) { t.version = 1; repairs.push('version がなかったので 1 にしました。'); }
  if (!isPlain(t.agency)) { if (t.agency !== undefined) repairs.push('agency の形が違ったので空にしました。'); t.agency = {}; }
  if (!isPlain(t.trip)) { repairs.push('trip がなかったので空にしました。'); t.trip = {}; }
  if (!Array.isArray(t.days)) { if (t.days !== undefined) repairs.push('days の形が違ったので空にしました。'); t.days = []; }
  const before = t.days.length;
  t.days = t.days.filter(isPlain);
  if (t.days.length !== before) repairs.push(`日の中で形の違うもの ${before - t.days.length} 件を外しました。`);
  const fixSections = (holder, where) => {
    if (holder.sections === undefined) { holder.sections = []; return; }
    if (!Array.isArray(holder.sections)) { holder.sections = []; repairs.push(`${where}のセクションの形が違ったので空にしました。`); return; }
    const n = holder.sections.length;
    holder.sections = holder.sections.filter((s) => isPlain(s) && typeof s.kind === 'string');
    if (holder.sections.length !== n) repairs.push(`${where}のセクションで形の違うもの ${n - holder.sections.length} 件を外しました。`);
    for (const s of holder.sections) for (const k of ['items', 'steps', 'cands', 'legs']) if (s[k] !== undefined && !Array.isArray(s[k])) { s[k] = []; repairs.push(`${where}の「${s.title || s.kind}」の ${k} の形が違ったので空にしました。`); }
  };
  t.days.forEach((d, i) => fixSections(d, `${i + 1}日目`));
  if (t.memo !== undefined) { if (!isPlain(t.memo)) { delete t.memo; repairs.push('共通メモの形が違ったので外しました。'); } else fixSections(t.memo, '共通メモ'); }
  return { ok: true, trip: t, repairs };
}

/** parseTripText と sanitizeTrip をまとめて。 */
export function readTripText(text) {
  const p = parseTripText(text);
  if (!p.ok) return { ok: false, repairs: p.repairs, error: p.error };
  const s = sanitizeTrip(p.value);
  if (!s.ok) return { ok: false, repairs: [...p.repairs, ...s.repairs], error: { message: s.reason, line: null, col: null, snippet: '' } };
  return { ok: true, trip: s.trip, repairs: [...p.repairs, ...s.repairs] };
}
