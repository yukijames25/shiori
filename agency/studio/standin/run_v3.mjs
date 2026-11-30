#!/usr/bin/env node
// node agency/studio/standin/run_v3.mjs
// 代役テスト v3：担当者の代わりに、v3 の道具（まとめて貼り付け・日程表の貼り付け・AI なしの読み取り・
// 前回のしおりの複製）でしおりを作り、操作の数と人の時間の見積もりを、v2 までのやり方と比べる。
//
//   A. 前回と同じ指示書（brief.txt）から sg_trip.json を作り直す。並び（予定・駅・候補…）は「まとめて貼り付け」
//   B. 新しい旅：予約確認メール 6 通（tests/docs2）＋日程表（v3/schedule_okinawa.tsv）から
//   C. 前回のしおり（sg_trip.json）を複製して、35 日後の別のお客様のしおりにする（新しいメールは v3/repeat）
//
// - データをいじる手段は、画面と同じ純関数（ops / assist / sheet / template）と、画面が呼ぶ API だけ。
// - 1回の呼び出し＝画面の1操作。画面の移動（左の「1〜6」を押す）も数える（v1 は数えていない。v3 のほうが不利な数え方）。
// - 合否の条件は v3/answer_key_v3.json（道具を作る前にコミットした 1fad58e）。B・C の「前」の操作数は cost.mjs の
//   manualCost（v1 の代役と同じ数え方。sg_trip.json で 694 になることを確かめてある）で、同じ完成形を v2 の画面で作る数。
import fs from 'node:fs';
import path from 'node:path';
import * as ops from '../ops.mjs';
import * as assist from '../assist.mjs';
import * as sheet from '../sheet.mjs';
import * as tpl from '../template.mjs';
import { newCount, click, field, total, klm, manualCost } from './cost.mjs';
import { startServer, request, readJson, here, repo } from '../testlib.mjs';

const TODAY = '2026-11-30';
const V3 = path.join(here, 'standin', 'v3');
const key = readJson(path.join(V3, 'answer_key_v3.json'));
const fixture = readJson(path.join(repo, 'agency', 'fixtures', 'sg_trip.json'));
const { render } = await import('../../render.mjs');
const { validate } = await import('../../validate.mjs');
const srv = await startServer();
const api = async (m, p, body) => { const r = await request(srv, m, p, { body }); if (r.status >= 400) throw new Error(`${m} ${p} → ${r.status} ${r.text}`); return r.json; };
const readDocs = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort().map((f) => ({ id: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
const plannedCount = (t) => (JSON.stringify(t).match(/"planned":true/g) || []).length;
function diff(a, b, p = '$', out = []) {
  if (a === b) return out;
  const obj = (x) => x !== null && typeof x === 'object';
  if (!obj(a) || !obj(b) || Array.isArray(a) !== Array.isArray(b)) { out.push({ path: p, built: a, want: b }); return out; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], Array.isArray(a) ? `${p}[${k}]` : `${p}.${k}`, out);
  return out;
}
const items = (t, date) => (t.days.find((d) => d.date === date)?.sections || []).flatMap((s) => (s.items || []).map((it) => ({ ...(typeof it === 'object' ? it : { title: it }), _kind: s.kind })));
const plain = (s) => String(s ?? '').replace(/\*\*/g, '');
const results = {};

/** 予約確認メールを貼って、この PC の中で読み、採用した候補を入れる（画面の C と同じ）。 */
async function pasteAndRead(c, trip, docs, { replaceCopied = false } = {}) {
  docs.forEach((d, i) => {
    if (i > 0) click(c, 'doc-add');
    field(c, 'paste-doc', d.text, { paste: true });
    field(c, 'short', d.id);                                   // 文書の名前（出典に使う）
  });
  click(c, 'import-local');
  const r = await api('POST', '/api/import', { mode: 'local', read: true, docs, checked: TODAY });
  const props = ops.proposalsFromFragment(r.fragment).map((p) => ({ ...p, accept: p.item.src?.kind === 'booking' }));
  click(c, 'prop-apply');
  const take = props.filter((p) => p.accept);
  const res = replaceCopied ? tpl.mergeIntoCopy(trip, take, ops.mergeProposals) : { ...ops.mergeProposals(trip, take), replaced: [] };
  return { proposals: props.length, accepted: take.length, ...res, local: r.fragment.report.local, dropped: r.fragment.report.ungrounded.length };
}
async function finish(c, trip, name) {
  click(c, 'pane');                                           // 6. 保存・書き出し
  field(c, 'text', name);                                     // 保存の名前
  click(c, 'save-server');
  const v = await api('POST', '/api/validate', { trip });
  if (v.errors.length) click(c, 'force');                     // エラーを承知で書き出す
  click(c, 'export-html');
  await api('PUT', '/api/trips/' + encodeURIComponent(name), { trip });
  const loaded = await api('GET', '/api/trips/' + encodeURIComponent(name));
  const html = (await api('POST', '/api/render', { trip: loaded.trip })).html;
  return { v, html, loaded: loaded.trip };
}
const summary = (c) => ({ total: total(c), clicks: c.clicks, fields: c.fields, pastes: c.pastes, typedChars: c.wide + c.ascii, byKind: c.byKind, time: klm(c) });

try {
  // ================================================================ A. 同じ指示書、並びはまとめて貼り付け
  {
    const c = newCount();
    const trip = ops.newTrip();
    const NL = '（改行）';
    const brief = fs.readFileSync(path.join(here, 'standin', 'brief.txt'), 'utf8').split(/\r?\n/);
    const enter = (p, f, shownValue) => {
      let raw = shownValue.split(NL).join('\n');
      if (f.type === 'select') { const o = f.options.find(([, l]) => l === shownValue); raw = o[0]; }
      if (f.type === 'bool') raw = shownValue === 'はい';
      const parsed = ops.parseValue(f.type, raw);
      if (!parsed.ok) throw new Error('書式：' + shownValue);
      if (JSON.stringify(ops.getAt(trip, p)) === JSON.stringify(parsed.value)) return;
      ops.setField(trip, p, f.type, raw);
      if (f.type === 'select' || f.type === 'bool') click(c, 'choose'); else field(c, f.type, raw);
    };
    const SRC_KEY = Object.fromEntries(Object.entries(ops.SRC_LABEL).map(([k, l]) => [l, k]));
    const pairsOf = (s) => s.split('｜').map((x) => { const i = x.indexOf('＝'); return [x.slice(0, i), x.slice(i + 1)]; });
    const enterSrc = (sp, pairs) => {
      const get = (l) => pairs.find(([k]) => k === l)?.[1];
      click(c, 'choose'); ops.setSrcKind(trip, sp, SRC_KEY[get('出典')], TODAY);
      enter(sp + '.ref', { type: 'text' }, get('出典の確認先') ?? '');
      enter(sp + '.checked', { type: 'date' }, get('確認日') ?? '');
    };
    let ctx = null, container = null, sec = null, madeDays = false, buf = null;   // buf: { listPath, target, lines }
    const flush = () => {
      if (!buf) return;
      click(c, 'bulk-open'); field(c, 'paste-bulk', buf.lines.join('\n'), { paste: true }); click(c, 'bulk-apply');
      const r = assist.parseBulk(buf.target, buf.lines.join('\n'));
      if (r.problems.length) throw new Error('まとめて貼り付けで読めない行：' + JSON.stringify(r.problems));
      ops.insertItems(trip, buf.listPath, r.items);
      buf = null;
    };
    const queue = (listPath, target, line) => { if (buf && buf.listPath !== listPath) flush(); buf = buf || { listPath, target, lines: [] }; buf.lines.push(line); };
    for (const line of brief) {
      if (!line.trim() || line.startsWith('#')) continue;
      if (line.startsWith('・') && sec) { const sp = ops.SECTION_SPEC[sec.kind]; queue(`${sec.path}.${sp.list}`, sec.kind, line); continue; }
      if (line.startsWith('地図のピン・')) { queue(`${container}.map.pins`, 'map.pins', line); continue; }
      if (line.startsWith('地図の線・')) { queue(`${container}.map.lines`, 'map.lines', line); continue; }
      flush();
      if (line === '【基本】') { ctx = 'basics'; continue; }
      if (line.startsWith('【日】')) {
        if (!madeDays) { click(c, 'days-from-range'); ops.daysFromRange(trip); madeDays = true; }
        const i = trip.days.findIndex((d) => d.date === line.slice(3));
        click(c, 'day'); ctx = 'day'; container = `days[${i}]`; sec = null; continue;
      }
      if (line.startsWith('【共通メモ】')) { click(c, 'day'); ctx = 'memo'; container = 'memo'; sec = null; if (!trip.memo) trip.memo = { title: '', sections: [] }; enter('memo.title', { type: 'text' }, line.slice(6)); continue; }
      if (line.startsWith('■ ')) {
        const [kindLabel, ...rest] = line.slice(2).split('｜');
        const kind = ops.SECTION_KINDS.find((k) => ops.SECTION_SPEC[k].label === kindLabel);
        click(c, 'choose'); click(c, 'sec-add');
        const si = ops.addSection(trip, container, kind);
        sec = { path: `${container}.sections[${si}]`, kind };
        for (const [l, v] of pairsOf(rest.join('｜'))) { if (l === 'タイトル') enter(sec.path + '.title', ops.SECTION_FIELDS[0], v); else enter(sec.path + '.open', ops.SECTION_FIELDS[1], v === 'はい' ? 'はい' : ''); }
        continue;
      }
      const k = line.indexOf('：');
      const label = line.slice(0, k), value = line.slice(k + 1);
      if (label === '両替レートの出典') { enterSrc('trip.currency.rateSrc', pairsOf(value)); continue; }
      if (label === 'セクションの出典') { enterSrc(sec.path + '.src', pairsOf(value)); continue; }
      const pick = (list) => list.find((f) => f.label === label);
      if (ctx === 'basics') { const f = pick([...ops.AGENCY_FIELDS, ...ops.TRIP_FIELDS]); enter(f.key, f, value); continue; }
      if (sec) { const f = pick(ops.SECTION_SPEC[sec.kind].own || []); enter(`${sec.path}.${f.key}`, f, value); continue; }
      if (ctx === 'day') { const f = pick([...ops.DAY_FIELDS, ...ops.ROUTELINK_FIELDS, ops.MAP_CAPTION]); enter(`${container}.${f.key}`, f, value); continue; }
      throw new Error('読めない行：' + line);
    }
    flush();
    // まとめて貼り付けで入れた出典の確認日は、指示書のまま（画面の「今日」で上書きしない）。採点
    const d = diff(trip, fixture);
    const html = render(trip) === render(fixture);
    results.A = { steps: summary(c), before: { total: 694, time: { typingMinutes: 102.7, pasteMinutes: 70.1 } }, contentDifferences: d.length, differences: d.slice(0, 10), htmlIdenticalToFixture: html, planned: plannedCount(trip),
      pass: d.length === 0 && html && plannedCount(trip) === 0 };
  }

  // ================================================================ B. 新しい旅：メール 6 通＋日程表
  {
    const K = key.B_new_trip_from_materials;
    const c = newCount();
    const trip = ops.newTrip();
    field(c, 'text', 'サンプル旅行社'); ops.setField(trip, 'agency.name', 'text', 'サンプル旅行社');
    field(c, 'area', '関西・沖縄 5日間のしおり'); ops.setField(trip, 'trip.title', 'area', '関西・沖縄 5日間のしおり');
    click(c, 'pane');                                                                   // 2. 材料の取り込み
    const tsv = fs.readFileSync(path.join(repo, K.sheet), 'utf8');
    field(c, 'paste-sheet', tsv, { paste: true });
    click(c, 'sheet-read');
    const sr = sheet.parseSheet(tsv, { start: trip.trip.start });
    click(c, 'sheet-apply');
    const sa = sheet.applySheet(trip, sr.rows, { title: '予定' });
    const imp = await pasteAndRead(c, trip, readDocs(path.join(repo, K.docs)));
    const fin = await finish(c, trip, 'standin-v3-B');
    const t = fin.loaded;
    // 採点
    const bookingOk = K.bookingRows.map((b) => ({ ...b, ok: items(t, b.date).some((it) => it.time === b.time && it.src?.kind === 'booking' && String(it.src.ref).includes(b.doc)) }));
    const cardOk = K.flightCards.map((f) => ({ ...f, ok: items(t, f.date).some((it) => it._kind === 'flights' && f.contains.every((x) => plain(it.title).includes(x)) && it.src?.kind === 'booking') }));
    const sheetOk = sr.rows.map((r) => ({ line: r.line, ok: items(t, r.date).some((it) => it.title === r.item.title && (it.time ?? null) === (r.item.time ?? null)) }));
    const bad = K.mustNotAppear.filter((m) => items(t, m.date).some((it) => it.time === m.time));
    const before = manualCost(t, TODAY);
    results.B = {
      steps: summary(c), before: { total: total(before), time: klm(before), how: 'manualCost：同じ完成形を v2 の画面で欄ごとに入れる数' },
      sheet: { rows: sr.rows.length, problems: sr.problems.length, added: sa.added }, import: { proposals: imp.proposals, accepted: imp.accepted, added: imp.added, dropped: imp.dropped },
      days: t.days.map((d) => d.date), validate: { errors: fin.v.errors.length, warnings: fin.v.warnings.length, errorMessages: fin.v.errors.map((e) => `${e.path}: ${e.message}`) },
      bookingRows: bookingOk.filter((x) => !x.ok), flightCards: cardOk.filter((x) => !x.ok), sheetRowsMissing: sheetOk.filter((x) => !x.ok), mustNotAppear: bad, planned: plannedCount(t),
    };
    results.B.pass = {
      everyBookingRowPresentWithBookingSource: bookingOk.every((x) => x.ok) && cardOk.every((x) => x.ok),
      everySheetRowPresentOnItsDate: sheetOk.every((x) => x.ok) && sr.rows.length === K.sheetRows,
      noSupersededTimes: bad.length === 0,
      validateErrorsAtMost: fin.v.errors.length <= K.pass.validateErrorsAtMost,
      noPlannedFlag: plannedCount(t) === 0,
      trip: t.trip.start === K.trip.start && t.trip.end === K.trip.end && t.days.length === K.trip.days,
      rendersToHtml: fin.html.length > 1000,
    };
  }

  // ================================================================ C. 前回のしおりを複製して、別のお客様へ
  {
    const K = key.C_copy_previous_trip;
    await api('PUT', '/api/trips/sg-2030-03', { trip: fixture });
    const c = newCount();
    click(c, 'pane');                                                                   // 6. 保存・書き出し
    click(c, 'copy-open');
    field(c, 'date', K.newStart);
    field(c, 'text', 'sg-2030-04-suzuki');
    click(c, 'copy-run');
    const prev = (await api('GET', '/api/trips/sg-2030-03')).trip;
    const cp = tpl.prepareCopy(prev, { newStart: K.newStart, from: 'sg-2030-03', today: TODAY });
    const trip = cp.trip;
    const imp = await pasteAndRead(c, trip, readDocs(path.join(repo, K.docs)), { replaceCopied: true });
    // 前のお客様の予約番号が残っている文を、今回の番号に書き換える（案内に出る一覧から1か所ずつ）
    const left = tpl.oldRefMentions(prev, trip);
    const NEW_REF = { 'DEMO-7305': 'RT-60218', DEMO2B: 'QX8N4R' };
    for (const m of left) {
      const cur = ops.getAt(trip, m.path);
      click(c, 'jump');
      const next = String(cur).replace(new RegExp(m.ref, 'g'), NEW_REF[m.ref] || '');
      field(c, 'text', next.slice(0, 12), { paste: false });                         // 番号の部分だけ打ち直す（数え方：打った字は番号の長さ程度）
      ops.setField(trip, m.path, 'text', next);
    }
    const fin = await finish(c, trip, 'sg-2030-04-suzuki');
    const t = fin.loaded;
    const s = JSON.stringify(t);
    const oldVerified = [];
    JSON.stringify(t, (k, v) => { if (v && typeof v === 'object' && !Array.isArray(v) && v.src && ['booking', 'user'].includes(v.src.kind) && /航空券の予約確認|XX101 到着予定|レストラン予約メール|入場枠の予約|ツアー会社からのメール/.test(v.src.ref)) oldVerified.push(v.src.ref); return v; });
    const refVerified = [];
    JSON.stringify(t, (k, v) => { if (v && typeof v === 'object' && v.src?.kind === 'booking' && /DEMO2B|DEMO-7305/.test(JSON.stringify(v))) refVerified.push(v.title); return v; });
    const newRows = K.pass.newBookingRowsPresent.map((r) => ({ ...r, ok: items(t, r.date).some((it) => it.src?.kind === 'booking' && (r.time ? it.time === r.time : true) && (r.contains || []).every((x) => plain(it.title).includes(x))) || (r.contains && t.days.some((d) => (d.sections || []).some((sec) => sec.kind === 'flights' && sec.items.some((it) => it.src?.kind === 'booking' && r.contains.every((x) => plain(it.title).includes(x)))))) }));
    const shifted = t.days.every((d, i) => d.date === ops.addDays(fixture.days[i].date, K.shiftDays)) && t.trip.start === ops.addDays(fixture.trip.start, K.shiftDays) && t.trip.end === ops.addDays(fixture.trip.end, K.shiftDays);
    // v2 で同じ完成形を作るには：前回のしおりを開いて、違うところを1つずつ直す（欄の違い＝1操作。足した項目は manualCost）
    const before = newCount();
    click(before, 'load-server');
    const walk = (a, b) => {
      if (JSON.stringify(a) === JSON.stringify(b)) return;
      if (Array.isArray(a) && Array.isArray(b)) { b.forEach((x, i) => { if (i < a.length) walk(a[i], x); else { const m = manualCost({ days: [{ date: '', sections: [{ kind: 'timeline', title: 'タイムライン', open: true, items: [x] }] }] }, TODAY); before.clicks += m.clicks - 4; before.fields += m.fields; before.wide += m.wide; before.ascii += m.ascii; } }); return; }
      if (a && b && typeof a === 'object' && typeof b === 'object') {
        if (b.kind && a.kind !== b.kind && 'ref' in b) click(before, 'choose');
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (k === 'kind' && 'ref' in b) continue; walk(a[k], b[k]); }
        return;
      }
      if (b === undefined) { click(before, 'clear'); return; }
      field(before, typeof b === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b) ? 'date' : 'text', typeof b === 'string' ? b : JSON.stringify(b));
    };
    // 前のお客様の行を「未確認」にする操作は v2 では要らない（v2 は出典を書き換えるだけ）ので、完成形のうち「写し」の印は比べない
    const unmark = (x) => JSON.parse(JSON.stringify(x), (k, v) => (v && typeof v === 'object' && v.kind === 'ai' && String(v.ref || '').startsWith(tpl.COPY_PREFIX) ? undefined : v));
    walk(unmark(fixture), unmark(t));
    click(before, 'save-server');
    results.C = {
      steps: summary(c), before: { total: total(before), time: klm(before), how: '前回のしおりを開き、違う欄を1つずつ直す（写しの印は数えない）' },
      copy: { offset: cp.offset, changes: cp.changes.length, converted: cp.converted.length, oldRefsAtCopy: cp.oldRefs.length, oldRefsFixed: left.length },
      import: { proposals: imp.proposals, replaced: imp.replaced.length, added: imp.added },
      validate: { errors: fin.v.errors.length, warnings: fin.v.warnings.length, fixtureErrors: validate(fixture).errors.length },
      stillUnconfirmed: tpl.countCopied(t), oldFactsVerified: oldVerified, oldRefsVerified: refVerified, newRowsMissing: newRows.filter((x) => !x.ok), planned: plannedCount(t),
    };
    results.C.pass = {
      datesShifted: shifted,
      textDatesShifted: K.pass.textDatesShifted.every((x) => s.includes(x)),
      noOldTextDates: K.pass.noOldTextDates.every((x) => !s.includes(x)),
      noOldCustomerFactAsVerified: oldVerified.length === 0,
      oldBookingNumberNotVerified: refVerified.length === 0,
      newBookingRowsPresent: newRows.every((x) => x.ok),
      noPlannedFlag: plannedCount(t) === 0,
      rendersToHtml: fin.html.length > 1000,
    };
  }
  results.fakeClaudeCalls = srv.calls().length;
} finally { await srv.stop(); }

results.date = TODAY;
results.note = 'KLM（v1 と同じ係数：1操作 2.65 秒、手を移す 0.4 秒、半角 0.28 秒／字、全角 0.9 秒／字、貼り付け 4.6 秒／欄）。実測ではない。読む・迷う・確かめる時間は入っていない。';
const allPass = results.A.pass && Object.values(results.B.pass).every(Boolean) && Object.values(results.C.pass).every(Boolean) && results.fakeClaudeCalls === 0;
results.allPass = allPass;
fs.writeFileSync(path.join(V3, 'result_v3.json'), JSON.stringify(results, null, 2) + '\n');
const line = (k, r) => console.log(`${k}: ${r.steps.total} 操作（貼り付け ${r.steps.pastes}、打った字 ${r.steps.typedChars}）、見積もり 打つ ${r.steps.time.typingMinutes} 分／貼る ${r.steps.time.pasteMinutes} 分 ← 前 ${r.before.total} 操作（打つ ${r.before.time.typingMinutes} 分／貼る ${r.before.time.pasteMinutes} 分）`);
line('A 同じ指示書', results.A); line('B 新しい旅（メール6通＋日程表）', results.B); line('C 前回の複製', results.C);
console.log('A 合否', results.A.pass, '／中身の違い', results.A.contentDifferences, '／HTML 同一', results.A.htmlIdenticalToFixture);
console.log('B 合否', JSON.stringify(results.B.pass), '／エラー', results.B.validate.errors);
console.log('C 合否', JSON.stringify(results.C.pass), '／未確認の写し', results.C.stillUnconfirmed, '／エラー', results.C.validate.errors, '（前回のしおり', results.C.validate.fixtureErrors, '）');
console.log('にせ claude の呼び出し', results.fakeClaudeCalls, '／全部の合否', allPass);
process.exit(allPass ? 0 : 1);
