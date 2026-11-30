// 操作の数え方と、人の時間の見積もり（代役テスト v1・v3 で共通）。
//
// manualCost(trip, today) … v2 までの画面で、そのしおりを「欄に1つずつ入れて」作ると何操作かかるかを、
//   run.mjs（v1 の代役）と同じ数え方で数える（＋追加 1、セクションを足す 2、欄 1、選ぶ・チェック 1、
//   出典＝種類を選ぶ 1＋確認先 1＋確認日 1（今日の日付なら 0）、すでに既定の値なら 0）。
//   sg_trip.json で v1 の代役の実際の回数（694）と同じになることを、テストで確かめている。
// klm(count) … キーストローク・レベル・モデルでの人の時間（v1 と同じ係数。実測ではない）。

import * as ops from '../ops.mjs';

export const KLM = { act: 2.65, home: 0.4, ascii: 0.28, wide: 0.9, paste: 4.6 };
export function newCount() { return { clicks: 0, fields: 0, pastes: 0, wide: 0, ascii: 0, byKind: {} }; }
export function bump(c, k, n = 1) { c.byKind[k] = (c.byKind[k] || 0) + n; }
export function click(c, what) { c.clicks++; bump(c, 'click:' + what); }
/** 欄に打つ（typed=true）か、貼り付ける（paste=true：どこかからコピーした文字）。 */
export function field(c, what, value, { paste = false } = {}) {
  c.fields++; bump(c, 'field:' + what);
  if (paste) { c.pastes++; return; }
  for (const ch of String(value ?? '')) { if (ch.charCodeAt(0) > 255) c.wide++; else c.ascii++; }
}
export function total(c) { return c.clicks + c.fields; }
/** 人の時間（秒）。typing：全部打つ。paste：打つ欄も貼り付けで入れる（v1 の「欄ごとに貼り付け」）。 */
export function klm(c) {
  const typedFields = c.fields - c.pastes;
  const base = c.clicks * KLM.act + c.pastes * (KLM.act + KLM.home + KLM.paste);
  const typing = base + typedFields * (KLM.act + KLM.home) + c.ascii * KLM.ascii + c.wide * KLM.wide;
  const pasting = base + typedFields * (KLM.act + KLM.home + KLM.paste);
  return { typingSeconds: Math.round(typing), pasteSeconds: Math.round(pasting), typingMinutes: +(typing / 60).toFixed(1), pasteMinutes: +(pasting / 60).toFixed(1) };
}

const shown = (f, v) => (f.type === 'lines' || f.type === 'coords' || f.type === 'coord' ? ops.formatValue(f.type, v) : String(v));
function enterFields(c, list, obj, defaults = {}) {
  for (const f of list) {
    const v = ops.getAt(obj, f.key);
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (JSON.stringify(v) === JSON.stringify(ops.getAt(defaults, f.key))) continue;
    if (f.type === 'select' || f.type === 'bool') { click(c, 'choose'); continue; }
    field(c, f.type, shown(f, v));
  }
}
function srcCost(c, src, today) {
  if (!src) return;
  click(c, 'choose');
  if (src.ref) field(c, 'text', src.ref);
  if (src.checked && src.checked !== today) field(c, 'date', src.checked);
}

/** v2 までの画面で、このしおりを欄ごとに入れたときの操作の数（v1 の代役と同じ数え方）。 */
export function manualCost(trip, today = ops.isoToday()) {
  const c = newCount();
  const blank = ops.newTrip();
  enterFields(c, [...ops.AGENCY_FIELDS, ...ops.TRIP_FIELDS], trip, blank);
  srcCost(c, trip.trip?.currency?.rateSrc, today);
  const days = trip.days || [];
  if (days.length) click(c, 'days-from-range');
  days.forEach((d, i) => {
    click(c, 'day');
    enterFields(c, ops.DAY_FIELDS, d, { date: d.date, label: `DAY ${i + 1}` });
    enterFields(c, ops.ROUTELINK_FIELDS, d, {});
    enterFields(c, [ops.MAP_CAPTION], d, {});
    for (const [spec, list] of [[ops.MAP_PINS, d.map?.pins], [ops.MAP_LINES, d.map?.lines]]) for (const it of list || []) { click(c, 'item-add'); enterFields(c, spec.fields, it, {}); }
    sections(c, d.sections, today);
  });
  if (trip.memo) {
    click(c, 'day');
    if (trip.memo.title) field(c, 'text', trip.memo.title);
    sections(c, trip.memo.sections, today);
  }
  return c;
}
function sections(c, list, today) {
  for (const s of list || []) {
    const spec = ops.SECTION_SPEC[s.kind];
    if (!spec) continue;
    click(c, 'choose'); click(c, 'sec-add');
    if (s.title && s.title !== spec.label) field(c, 'text', s.title);
    if (s.open !== true) click(c, 'choose');
    if (spec.own) enterFields(c, spec.own, s, {});
    if (spec.ownSrc) srcCost(c, s.src, today);
    if (!spec.list) continue;
    for (const it of s[spec.list] || []) {
      click(c, 'item-add');
      if (spec.strings) { field(c, 'text', it); continue; }
      const fl = ops.itemFields(s.kind, it);
      enterFields(c, fl, it, spec.variantKey ? { [spec.variantKey]: it[spec.variantKey] } : {});
      if (spec.src) srcCost(c, it.src, today);
    }
  }
}
