// 日程表（Excel・Google スプレッドシート・CSV）の貼り付けを、日程のタイムラインにする（純関数。AI は使わない）。
// ブラウザ（app.html）と Node（テスト・代役スクリプト）の両方で使う。依存は ops.mjs だけ。
//
//   1行目が見出し（日付・時刻・内容・補足・出典・出典の確認先・確認日・強調。名前の言い換えも読む）。
//   日付の欄が空の行は、上の行と同じ日（Excel の結合したセル）。
//   出典の欄がない・空の行は、出典なしで入れる（時刻があればチェックでエラーになる。勝手に「予定・見積もり」にはしない）。
//   読めない行は入れずに、problems に行番号と理由を書く。

import { SRC_LABEL, isISODate, addDays, getAt, withoutPlanned } from './ops.mjs';

// ---------------------------------------------------------------- 区切りのある文字を表にする
/** タブ区切り（Excel・スプレッドシートからのコピー）か、カンマ区切り（CSV）。"…" で囲んだセルの中の改行・区切りも読む。 */
export function parseDelimited(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const firstLine = s.split(/\r?\n/).find((l) => l.trim()) || '';
  const delim = firstLine.includes('\t') ? '\t' : firstLine.includes(',') ? ',' : firstLine.includes('，') ? '，' : '\t';
  const rows = [];
  let row = [], cell = '', q = false, line = 1, rowLine = 1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else { if (c === '\n') line++; cell += c; }
      continue;
    }
    if (c === '"' && cell.trim() === '') { q = true; cell = ''; continue; }
    if (c === delim) { row.push(cell); cell = ''; continue; }
    if (c === '\r') continue;
    if (c === '\n') { row.push(cell); rows.push({ line: rowLine, cells: row }); row = []; cell = ''; line++; rowLine = line; continue; }
    cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push({ line: rowLine, cells: row }); }
  return { delimiter: delim === '\t' ? 'tab' : 'comma', rows: rows.map((r) => ({ line: r.line, cells: r.cells.map((x) => x.replace(/\r/g, '').trim()) })).filter((r) => r.cells.some((x) => x !== '')) };
}

// ---------------------------------------------------------------- 見出し
const COLS = [
  ['date', /^(日付|日|月日|日程|年月日|date|day|日にち)$/i],
  ['time', /^(時刻|時間|開始|開始時刻|時|time|start|start time)$/i],
  ['title', /^(内容|予定|タイトル|行程|項目|行動|スケジュール|title|activity|plan|schedule|what)$/i],
  ['note', /^(補足|メモ|備考|詳細|説明|注意|note|notes|memo|details|remarks)$/i],
  ['srcKind', /^(出典|出典の種類|情報源|source)$/i],
  ['srcRef', /^(出典の確認先|確認先|確認したところ|reference|source ref)$/i],
  ['checked', /^(確認日|確かめた日|checked|checked on)$/i],
  ['hi', /^(強調|重要|★|☆|highlight)$/i],
];
export const SHEET_COLUMNS = { date: '日付', time: '時刻', title: '内容', note: '補足', srcKind: '出典', srcRef: '出典の確認先', checked: '確認日', hi: '強調' };
function headerOf(cells) {
  const map = {}, ignored = [];
  cells.forEach((c, i) => {
    const name = c.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const hit = COLS.find(([, re]) => re.test(name));
    if (hit && map[hit[0]] === undefined) map[hit[0]] = i; else if (name) ignored.push(c);
  });
  return { map, ignored };
}

// ---------------------------------------------------------------- 値
const pad = (n) => String(n).padStart(2, '0');
/**
 * 日付のセル → YYYY-MM-DD。年がなければ出発日の年（出発日より半年以上前になるなら翌年）。
 * 「1日目」「DAY 2」は出発日から数える（出発日がなければ読めない）。Excel の日付の数（46298 など）も読む。
 */
export function sheetDate(raw, start) {
  const s = String(raw ?? '').normalize('NFKC').trim().replace(/[(（][^)）]*[)）]\s*$/, '').trim();
  if (!s) return { ok: true, value: null };
  let m;
  const mk = (y, mo, d) => { const iso = `${y}-${pad(mo)}-${pad(d)}`; return isISODate(iso) ? { ok: true, value: iso } : { ok: false }; };
  if ((m = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(s))) return mk(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})\s*[/.月]\s*(\d{1,2})\s*日?$/.exec(s))) {
    if (!isISODate(start)) return { ok: false, reason: '年がありません（先に「基本」の出発日を入れるか、年つきで書いてください）' };
    let y = +start.slice(0, 4);
    const r = mk(y, +m[1], +m[2]);
    if (r.ok && r.value < addDays(start, -183)) return mk(y + 1, +m[1], +m[2]);
    return r;
  }
  if ((m = /^(?:day\s*(\d{1,2})|(\d{1,2})\s*日目)$/i.exec(s))) {
    if (!isISODate(start)) return { ok: false, reason: '「何日目」を日付にするには、「基本」の出発日が要ります' };
    return { ok: true, value: addDays(start, Number(m[1] || m[2]) - 1) };
  }
  if ((m = /^(\d{5})(?:\.0+)?$/.exec(s)) && +m[1] > 36000 && +m[1] < 73000) return { ok: true, value: addDays('1899-12-30', +m[1]) };
  return { ok: false };
}
/** 時刻のセル → { time:'HH:MM'|null, rest:'〜10:00' など } */
export function sheetTime(raw) {
  const s = String(raw ?? '').normalize('NFKC').trim();
  if (!s || /^(-|—|―|ー|なし|時刻なし|未定|tbd|n\/a)$/i.test(s)) return { ok: true, time: null, rest: '' };
  let m;
  if ((m = /^0?\.\d+$/.exec(s)) || (m = /^0(?:\.\d+)?$/.exec(s))) {                 // Excel の時刻の数（0.354166…）
    const mins = Math.round(Number(s) * 24 * 60);
    if (mins >= 0 && mins < 24 * 60) return { ok: true, time: `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`, rest: '' };
  }
  m = /^(午前|午後|am|pm)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{2})|時\s*(?:(\d{1,2})\s*分|(半))?)\s*(am|pm)?(?::\d{2})?\s*(.*)$/i.exec(s);
  if (!m) return { ok: false };
  let h = +m[2];
  const mi = m[3] !== undefined ? +m[3] : m[4] !== undefined ? +m[4] : m[5] ? 30 : 0;
  const mer = (m[1] || m[6] || '').toLowerCase();
  if ((mer === '午後' || mer === 'pm') && h < 12) h += 12;
  if ((mer === '午前' || mer === 'am') && h === 12) h = 0;
  if (h > 29 || mi > 59) return { ok: false };
  return { ok: true, time: `${pad(h)}:${pad(mi)}`, rest: (m[7] || '').trim() };
}
const SRC_KEY = { ...Object.fromEntries(Object.entries(SRC_LABEL).map(([k, l]) => [l, k])), 予約確認: 'booking', 予約確認書: 'booking', 時刻表: 'timetable', 公式サイト: 'official', 公式: 'official', お客様: 'user', 顧客: 'user', AI: 'ai', 'AI(未確認)': 'ai', 未確認: 'ai', booking: 'booking', official: 'official', timetable: 'timetable', user: 'user', ai: 'ai' };
const isYes = (s) => /^(はい|yes|true|1|○|◯|★|☆|!|！|y)$/i.test(String(s ?? '').normalize('NFKC').trim());

/**
 * 貼り付けた表を読む。
 * @param {string} text
 * @param {{start?:string}} opts  start は旅行の出発日（年のない日付・「何日目」に使う）
 * @returns {{ rows:[{line,date,item}], problems:[{line,text,reason}], columns:{used:string[], ignored:string[]}, delimiter, header:boolean }}
 */
export function parseSheet(text, opts = {}) {
  const { rows: table, delimiter } = parseDelimited(text);
  const problems = [], rows = [];
  if (!table.length) return { rows, problems, columns: { used: [], ignored: [] }, delimiter, header: false };
  let { map, ignored } = headerOf(table[0].cells);
  let body = table.slice(1), header = true;
  if (map.title === undefined) {
    // 見出しがない：「日付・時刻・内容・補足」か「時刻・内容・補足」の並びとみなす（1行目も中身）
    header = false; ignored = [];
    const first = table[0].cells;
    map = sheetTime(first[0]).ok && sheetTime(first[0]).time ? { time: 0, title: 1, note: 2 } : { date: 0, time: 1, title: 2, note: 3 };
    body = table;
  }
  const used = Object.keys(map).map((k) => SHEET_COLUMNS[k]);
  let curDate = null;
  const cell = (r, k) => (map[k] === undefined ? '' : r.cells[map[k]] ?? '');
  for (const r of body) {
    const bad = (reason) => problems.push({ line: r.line, text: r.cells.join(' | '), reason });
    const d = sheetDate(cell(r, 'date'), opts.start);
    if (!d.ok) { bad(`日付「${cell(r, 'date')}」が読めません${d.reason ? '：' + d.reason : '（2026/10/3、10/3、10月3日、1日目 などで書いてください）'}`); continue; }
    if (d.value) curDate = d.value;
    if (!curDate) { bad('日付がありません（最初の行には日付が要ります）'); continue; }
    const t = sheetTime(cell(r, 'time'));
    if (!t.ok) { bad(`時刻「${cell(r, 'time')}」が読めません（8:30、8時30分 などで書いてください）`); continue; }
    const title = cell(r, 'title').trim();
    if (!title) { if (t.time || cell(r, 'note').trim()) bad('内容が空です'); continue; }
    const item = {};
    if (t.time) item.time = t.time;
    item.title = title;
    const note = [t.rest, cell(r, 'note').trim()].filter(Boolean).join(' ');
    if (note) item.note = note;
    if (isYes(cell(r, 'hi'))) item.hi = true;
    const kindRaw = cell(r, 'srcKind').normalize('NFKC').trim();
    if (kindRaw) {
      const kind = SRC_KEY[kindRaw] || SRC_KEY[kindRaw.replace(/\s+/g, '')];
      if (!kind) { bad(`出典の種類「${kindRaw}」は使えません（${Object.values(SRC_LABEL).join('・')} のどれか）`); continue; }
      const ch = cell(r, 'checked').trim();
      let checked = '';
      if (ch) { const c = sheetDate(ch, opts.start); if (!c.ok || !c.value) { bad(`確認日「${ch}」が読めません`); continue; } checked = c.value; }
      item.src = { kind, ref: cell(r, 'srcRef').trim(), checked };
    } else if (cell(r, 'srcRef').trim() || cell(r, 'checked').trim()) { bad('出典の確認先・確認日があるのに、出典の種類がありません'); continue; }
    rows.push({ line: r.line, date: curDate, item: withoutPlanned(item) });
  }
  return { rows, problems, columns: { used, ignored }, delimiter, header };
}

/**
 * 読んだ行を日程に入れる。日がなければ作る。その日の「title」という名前のタイムラインに続けて入れる（なければ作る）。
 * 出発日・帰着日が空なら、表の最初と最後の日付を入れる。
 * 戻り値 { added, newDays:[date], outside:[date], setRange:boolean }
 */
export function applySheet(trip, rows, { title = '予定' } = {}) {
  trip.trip = trip.trip || {};
  trip.days = Array.isArray(trip.days) ? trip.days : [];
  const res = { added: 0, newDays: [], outside: [], setRange: false };
  const dates = rows.map((r) => r.date).filter(isISODate).sort();
  if (dates.length && !isISODate(trip.trip.start) && !isISODate(trip.trip.end)) {
    trip.trip.start = dates[0]; trip.trip.end = dates[dates.length - 1]; res.setRange = true;
  }
  for (const r of rows) {
    if (!isISODate(r.date)) continue;
    let day = trip.days.find((d) => d.date === r.date);
    if (!day) {
      day = { date: r.date, label: '', title: '', sections: [] };
      trip.days.push(day);
      trip.days.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      trip.days.forEach((d, i) => { if (!d.label || /^DAY \d+$/.test(d.label)) d.label = `DAY ${i + 1}`; });
      res.newDays.push(r.date);
      const { start, end } = trip.trip;
      if ((isISODate(start) && r.date < start) || (isISODate(end) && r.date > end)) res.outside.push(r.date);
    }
    day.sections = Array.isArray(day.sections) ? day.sections : [];
    let sec = day.sections.find((s) => s.kind === 'timeline' && s.title === title);
    if (!sec) { sec = { kind: 'timeline', title, open: true, items: [] }; day.sections.push(sec); }
    if (!Array.isArray(sec.items)) sec.items = [];
    sec.items.push(withoutPlanned(JSON.parse(JSON.stringify(r.item))));
    res.added++;
  }
  return res;
}

/** 表の行を日程に入れたあと、その日のタイムラインを時刻の順に並べ替える（時刻のない行は前の行のあとに残す）。 */
export function sortTimeline(trip, dayPath) {
  const day = getAt(trip, dayPath);
  for (const s of day?.sections || []) {
    if (s.kind !== 'timeline' || !Array.isArray(s.items)) continue;
    let last = '';
    const keyed = s.items.map((it, i) => { if (it?.time) last = it.time; return { it, k: (it?.time || last) + String(i).padStart(4, '0') }; });
    s.items = keyed.sort((a, b) => a.k.localeCompare(b.k)).map((x) => x.it);
  }
}
