// 前回のしおりを複製して、次のお客様のしおりを始める（純関数。AI は使わない）。
// ブラウザ（app.html）と Node（テスト・代役スクリプト）の両方で使う。依存は ops.mjs だけ。
//
//   shiftTrip     … 日付をずらす（旅行の期間・各日の日付と、文の中の「3/12（火）」「3.12」「3月12日」など、
//                   前回の旅行の期間の中の日付だけ）。曜日は付け直す。変えたところをすべて返す。
//   prepareCopy   … 複製を作る。前のお客様の事実（出典が「予約」「お客様」の行）は「AI（未確認）」にして
//                   「前回のしおりの写し」と書く。「予定・見積もり」の確認は引き継がない。版は v1 に戻す。
//   mergeIntoCopy … 今回の予約の候補を入れるとき、同じ便・同じ時刻の「前回の写し」の行を置き換える。

import { SECTION_SPEC, isISODate, addDays, withoutPlanned, isoToday } from './ops.mjs';

export const COPY_PREFIX = '前回のしおりの写し';
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const clone = (x) => JSON.parse(JSON.stringify(x));
const isPlain = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const dayDiff = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
const wdOf = (iso) => WD[new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay()];

/** 文字や数を残すキー（色・座標・出典の確認日・予定の確認日などは日付として読まない）。 */
const SKIP_KEYS = new Set(['color', 'at', 'from', 'to', 'via', 'checked', 'plannedChecked', 'href', 'brandBar', 'kind', 'mode', 'code', 'n', 'rank', 'timezone', 'version']);

/**
 * 文の中の日付を、期間 [lo, hi] の中にあるものだけ offset 日ずらす。戻り値 { text, hits }。
 * 書き方は元のまま（3/12（火）→ 4/16（火）、3.12 → 4.16、3月12日 → 4月16日、2030-03-12 → 2030-04-16）。
 */
export function shiftTextDates(text, lo, hi, offset) {
  const y0 = +lo.slice(0, 4);
  let hits = 0;
  const within = (y, m, d) => {
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return isISODate(iso) && iso >= lo && iso <= hi ? iso : null;
  };
  const fix = (iso) => addDays(iso, offset);
  const wd = (after, iso) => after.replace(/^([(（]\s*)[日月火水木金土](\s*[)）])/, (_, a, b) => `${a}${wdOf(iso)}${b}`).replace(/^[日月火水木金土](曜日?)/, (_, s) => `${wdOf(iso)}${s}`);
  let s = String(text);
  // 2030-03-12 / 2030/3/12 / 2030年3月12日
  s = s.replace(/(?<!\d)(\d{4})([-/年])(\d{1,2})([-/月])(\d{1,2})(日?)(?!\d)/g, (all, y, a, m, b, d, e) => {
    const iso = within(+y, +m, +d); if (!iso) return all;
    hits++; const n = fix(iso);
    const pm = m.length === 2 ? n.slice(5, 7) : String(+n.slice(5, 7)), pd = d.length === 2 ? n.slice(8, 10) : String(+n.slice(8, 10));
    return `${n.slice(0, 4)}${a}${pm}${b}${pd}${e}`;
  });
  // 3月12日（火）
  s = s.replace(/(?<![\d年])(\d{1,2})月(\d{1,2})日([(（]\s*[日月火水木金土]\s*[)）]|[日月火水木金土]曜日?)?/g, (all, m, d, w) => {
    const iso = within(y0, +m, +d) || within(y0 + 1, +m, +d); if (!iso) return all;
    hits++; const n = fix(iso);
    return `${+n.slice(5, 7)}月${+n.slice(8, 10)}日${w ? wd(w, n) : ''}`;
  });
  // 3/12（火） / 3/12
  s = s.replace(/(?<![\d/.$¥€£])(\d{1,2})\/(\d{1,2})(?![\d/])([(（]\s*[日月火水木金土]\s*[)）])?/g, (all, m, d, w) => {
    const iso = within(y0, +m, +d) || within(y0 + 1, +m, +d); if (!iso) return all;
    hits++; const n = fix(iso);
    return `${+n.slice(5, 7)}/${+n.slice(8, 10)}${w ? wd(w, n) : ''}`;
  });
  // 3.12（日は2桁のときだけ。S$3.50 のような金額は避ける）
  s = s.replace(/(?<![\d.$¥€£]|S\$|US\$)(\d{1,2})\.(\d{2})(?![\d.%])/g, (all, m, d) => {
    const iso = within(y0, +m, +d) || within(y0 + 1, +m, +d); if (!iso) return all;
    hits++; const n = fix(iso);
    return `${+n.slice(5, 7)}.${n.slice(8, 10)}`;
  });
  return { text: s, hits };
}

/**
 * 旅行の日付を newStart から始まるようにずらす（その場で書き換える）。
 * 戻り値 { offset, changes:[{ path, before, after }] }。出発日がなければ何もしない（offset: null）。
 */
export function shiftTrip(trip, newStart) {
  const start = trip?.trip?.start, end = trip?.trip?.end;
  if (!isISODate(start) || !isISODate(newStart)) return { offset: null, changes: [] };
  const offset = dayDiff(start, newStart);
  const changes = [];
  if (!offset) return { offset, changes };
  const lo = start, hi = isISODate(end) ? end : start;
  const walk = (o, p) => {
    if (Array.isArray(o)) { o.forEach((v, i) => { if (typeof v === 'string') { const r = shiftTextDates(v, lo, hi, offset); if (r.hits) { changes.push({ path: `${p}[${i}]`, before: v, after: r.text }); o[i] = r.text; } } else walk(v, `${p}[${i}]`); }); return; }
    if (!isPlain(o)) return;
    for (const [k, v] of Object.entries(o)) {
      const q = p ? `${p}.${k}` : k;
      if (k === 'src' || k === 'rateSrc' || SKIP_KEYS.has(k)) continue;
      if (k === 'date' && isISODate(v)) { const n = addDays(v, offset); changes.push({ path: q, before: v, after: n }); o[k] = n; continue; }
      if (typeof v === 'string') { const r = shiftTextDates(v, lo, hi, offset); if (r.hits) { changes.push({ path: q, before: v, after: r.text }); o[k] = r.text; } }
      else walk(v, q);
    }
  };
  for (const k of ['start', 'end']) if (isISODate(trip.trip[k])) { const n = addDays(trip.trip[k], offset); changes.push({ path: `trip.${k}`, before: trip.trip[k], after: n }); trip.trip[k] = n; }
  // 表紙の文（小見出し・旅行名・副題）。版・通貨・宿・帯の色・タイムゾーンは日付を持たない
  for (const k of Object.keys(trip.trip)) {
    if (typeof trip.trip[k] !== 'string' || ['start', 'end', 'timezone'].includes(k)) continue;
    const r = shiftTextDates(trip.trip[k], lo, hi, offset);
    if (r.hits) { changes.push({ path: `trip.${k}`, before: trip.trip[k], after: r.text }); trip.trip[k] = r.text; }
  }
  walk(trip.agency, 'agency');
  walk(trip.days, 'days');
  walk(trip.memo, 'memo');
  return { offset, changes };
}

/**
 * 前回のしおりから、次のお客様のしおりを作る（元のデータは変えない）。
 * @param {object} trip   前回のしおり
 * @param {{newStart?:string, from?:string, today?:string}} opts  from は前回の保存名（出典の説明に書く）
 * @returns {{ trip, offset, changes, converted:[{path, before}], plannedRemoved:number }}
 */
export function prepareCopy(trip, opts = {}) {
  const t = clone(trip);
  const today = opts.today || isoToday();
  const from = opts.from ? `「${opts.from}」` : '';
  let plannedRemoved = 0;
  const countPlanned = (o) => { if (Array.isArray(o)) o.forEach(countPlanned); else if (isPlain(o)) { if (o.planned === true) plannedRemoved++; Object.values(o).forEach(countPlanned); } };
  countPlanned(t);
  withoutPlanned(t);
  const { offset, changes } = opts.newStart ? shiftTrip(t, opts.newStart) : { offset: null, changes: [] };
  // 前のお客様の事実（予約・お客様から聞いたこと）は、今回は確かめていない
  const converted = [];
  const walk = (o, p) => {
    if (Array.isArray(o)) { o.forEach((v, i) => walk(v, `${p}[${i}]`)); return; }
    if (!isPlain(o)) return;
    for (const key of ['src', 'rateSrc']) {
      const s = o[key];
      if (isPlain(s) && (s.kind === 'booking' || s.kind === 'user')) {
        converted.push({ path: `${p}.${key}`, before: { ...s } });
        o[key] = { kind: 'ai', ref: `${COPY_PREFIX}${from}（前回：${s.kind === 'booking' ? '予約' : 'お客様'}・${s.ref || '確認先なし'}）。今回の予約・お客様で確かめる`, checked: today };
      }
    }
    for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object' && k !== 'src' && k !== 'rateSrc') walk(v, p ? `${p}.${k}` : k);
  };
  walk(t, '');
  if (t.trip) t.trip.rev = { version: 'v1', note: '' };
  return { trip: t, offset, changes, converted, plannedRemoved, oldRefs: oldRefMentions(trip, t) };
}

/**
 * 前回のしおりの予約番号（出典が「予約」の行に書かれた「予約番号 XXX」「#XXX」）が、複製の中のどの文に残っているか。
 * 戻り値 [{ path, ref, text }]。担当者が消すか書き換える（自動では消さない）。
 */
export function oldRefMentions(prev, copy) {
  const refs = new Set();
  const RE = /(?:予約番号|予約\s*No\.?|booking (?:ref|no)\.?|#)\s*[:：]?\s*\**([A-Z0-9][A-Z0-9-]{3,})/gi;
  const collect = (o) => {
    if (Array.isArray(o)) { o.forEach(collect); return; }
    if (!isPlain(o)) return;
    if (isPlain(o.src) && o.src.kind === 'booking') for (const v of Object.values(o)) if (typeof v === 'string') for (const m of v.normalize('NFKC').matchAll(RE)) refs.add(m[1].toUpperCase());
    Object.values(o).forEach(collect);
  };
  collect(prev);
  const out = [];
  if (!refs.size) return out;
  const walk = (o, p) => {
    if (typeof o === 'string') { const up = o.normalize('NFKC').toUpperCase(); for (const r of refs) if (new RegExp('(^|[^A-Z0-9])' + r.replace(/[-]/g, '\\-') + '([^A-Z0-9]|$)').test(up)) out.push({ path: p, ref: r, text: o }); return; }
    if (Array.isArray(o)) { o.forEach((v, i) => walk(v, `${p}[${i}]`)); return; }
    if (isPlain(o)) for (const [k, v] of Object.entries(o)) if (k !== 'src') walk(v, p ? `${p}.${k}` : k);
  };
  walk(copy, '');
  return out;
}

export const isCopied = (it) => isPlain(it) && isPlain(it.src) && it.src.kind === 'ai' && String(it.src.ref || '').startsWith(COPY_PREFIX);
const plain = (s) => String(s ?? '').replace(/\*\*/g, '').normalize('NFKC');
const flightNos = (s) => new Set([...plain(s).toUpperCase().matchAll(/(?<![A-Z0-9])([A-Z][A-Z0-9]|[0-9][A-Z])\s?(\d{1,4})(?!\d)/g)].map((m) => m[1] + Number(m[2])));

/**
 * 取り込みの候補を入れる。同じ便（フライトの行。日はまたいでよい）・同じ日の同じ時刻（タイムライン）の
 * 「前回の写し」の行があれば、その行を今回の予約の行で置き換える。なければ ops.mergeProposals と同じように足す。
 * 置き換えるとき、前の行の補足は数字（時刻・金額・番号）を含まないときだけ残す。
 * @returns {{ added, replaced:[{path, before, after}], newDays, outside }}
 */
export function mergeIntoCopy(trip, proposals, mergeProposals) {
  const replaced = [], rest = [];
  const days = trip.days || [];
  for (const p of proposals) {
    const item = withoutPlanned(clone(p.item)); delete item.quotes;
    let hit = null;
    if (p.kind === 'flights') {
      const want = flightNos(item.title);
      days.forEach((d, di) => (d.sections || []).forEach((s, si) => { if (hit || s.kind !== 'flights') return; (s.items || []).forEach((it, ii) => {
        if (hit || !isCopied(it)) return;
        const same = (item.tag === '予約' && it.tag === '予約') || (want.size && [...flightNos(it.title)].some((f) => want.has(f)) && it.tag !== '予約');
        if (same) hit = { path: `days[${di}].sections[${si}].items[${ii}]`, list: s.items, ii };
      }); }));
    } else if (p.kind === 'timeline' && item.time) {
      const di = days.findIndex((d) => d.date === p.date);
      if (di >= 0) (days[di].sections || []).forEach((s, si) => { if (hit || s.kind !== 'timeline') return; (s.items || []).forEach((it, ii) => { if (!hit && isCopied(it) && it.time === item.time) hit = { path: `days[${di}].sections[${si}].items[${ii}]`, list: s.items, ii }; }); });
    }
    if (!hit) { rest.push(p); continue; }
    const before = hit.list[hit.ii];
    const next = { ...item };
    if (p.kind === 'timeline' && before.note && !/\d/.test(before.note.normalize('NFKC'))) next.note = [before.note, item.note].filter(Boolean).join(' / ');
    if (p.kind === 'flights' && before.tag && !next.tag) next.tag = before.tag;
    if (before.hi && next.hi === undefined) next.hi = before.hi;
    hit.list[hit.ii] = next;
    replaced.push({ path: hit.path, before, after: next });
  }
  const r = rest.length ? mergeProposals(trip, rest) : { added: 0, newDays: [], outside: [] };
  return { added: r.added + replaced.length, replaced, newDays: r.newDays, outside: r.outside };
}

/** しおりの中の「前回の写し」の行の数（取り込みの画面で「置き換える」を出すかどうか）。 */
export function countCopied(trip) {
  let n = 0;
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (isPlain(o)) { if (isCopied(o)) n++; Object.values(o).forEach(walk); } };
  walk(trip);
  return n;
}
export { SECTION_SPEC };
