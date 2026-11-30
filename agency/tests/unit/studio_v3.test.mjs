// Studio v3 の純関数：日程表の貼り付け（sheet.mjs）、前回のしおりの複製（template.mjs）、
// 壊れた JSON の回復（recover.mjs）、QR コード（qr.mjs）。どれも AI を使わず、通信しない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from '../harness.mjs';
import { parseSheet, applySheet, sheetDate, sheetTime, parseDelimited } from '../../studio/sheet.mjs';
import { prepareCopy, shiftTextDates, mergeIntoCopy, countCopied, isCopied, COPY_PREFIX } from '../../studio/template.mjs';
import { parseTripText, sanitizeTrip, readTripText } from '../../studio/recover.mjs';
import { qrMatrix, qrSvg } from '../../studio/qr.mjs';
import * as ops from '../../studio/ops.mjs';
import { importLocal } from '../../import/local.mjs';
import { validate } from '../../validate.mjs';
import { render } from '../../render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENCY = path.resolve(HERE, '..', '..');
const fixture = () => JSON.parse(fs.readFileSync(path.join(AGENCY, 'fixtures', 'sg_trip.json'), 'utf8'));
const planned = (t) => JSON.stringify(t).includes('"planned"');

// ---------------------------------------------------------------- 日程表
test('sheet: TSV from Excel with merged date cells, sources and a bad row', () => {
  const text = fs.readFileSync(path.join(AGENCY, 'studio', 'standin', 'v3', 'schedule_okinawa.tsv'), 'utf8');
  const r = parseSheet(text, {});
  assert.equal(r.rows.length, 14);
  assert.equal(r.problems.length, 0);
  assert.deepEqual([...new Set(r.rows.map((x) => x.date))], ['2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07']);
  const castle = r.rows.find((x) => x.item.title === '大阪城 天守閣').item;
  assert.deepEqual(castle.src, { kind: 'official', ref: '大阪城天守閣 公式サイト', checked: '2026-09-14' });
  assert.equal(r.rows.filter((x) => x.item.time && !x.item.src).length, 5);
  assert.ok(!planned(r.rows));
});
test('sheet: CSV with quotes, year-less dates from the start date, 「1日目」, Excel serials, bad cells are reported not guessed', () => {
  const csv = '日付,時刻,内容,補足\n10/3,8:30,"集合, 受付",\n,午後2時半,散歩,"2行\nの補足"\n2日目,9時,出発,\n46298,10:00,見学,\n10/32,9:00,だめ,\n,25:99,だめ,\n,8:00,,内容なし';
  const r = parseSheet(csv, { start: '2026-10-03' });
  assert.deepEqual(r.rows.map((x) => [x.date, x.item.time ?? null, x.item.title]), [
    ['2026-10-03', '08:30', '集合, 受付'], ['2026-10-03', '14:30', '散歩'], ['2026-10-04', '09:00', '出発'], ['2026-10-03', '10:00', '見学']]);
  assert.equal(r.rows[1].item.note, '2行\nの補足');
  assert.equal(r.problems.length, 3);
  assert.equal(sheetDate('10/3', '').ok, false, '年も出発日もなければ読まない');
  assert.equal(sheetDate('1/5', '2026-12-28').value, '2027-01-05', '年末の旅で1月は翌年');
  assert.deepEqual(sheetTime('9:00〜10:00'), { ok: true, time: '09:00', rest: '〜10:00' });
  assert.deepEqual(sheetTime('0.375'), { ok: true, time: '09:00', rest: '' });
  assert.equal(sheetTime('—').time, null);
  assert.equal(parseDelimited('a\tb\n"x\ty"\tz').rows[1].cells[0], 'x\ty');
});
test('sheet: unknown source kinds are rejected; applySheet never sets planned and fills the trip range', () => {
  const r = parseSheet('日付\t時刻\t内容\t出典\n2026/10/3\t9:00\t見学\tネット\n2026/10/3\t10:00\t見学2\t公式', {});
  assert.equal(r.rows.length, 1);
  assert.match(r.problems[0].reason, /出典の種類「ネット」/);
  const t = ops.newTrip();
  const res = applySheet(t, r.rows);
  assert.equal(res.setRange, true);
  assert.equal(t.trip.start, '2026-10-03');
  assert.equal(t.days[0].sections[0].kind, 'timeline');
  assert.ok(!planned(t));
});

// ---------------------------------------------------------------- 複製
test('copy: dates shift (also inside text, with weekdays), customer facts become unconfirmed, the original is untouched', () => {
  const prev = fixture(), before = JSON.stringify(prev);
  const c = prepareCopy(prev, { newStart: '2030-04-16', from: 'sg-2030-03', today: '2026-11-30' });
  assert.equal(JSON.stringify(prev), before);
  assert.equal(c.offset, 35);
  assert.deepEqual(c.trip.days.map((d) => d.date), ['2030-04-16', '2030-04-17', '2030-04-18', '2030-04-19', '2030-04-20']);
  const s = JSON.stringify(c.trip);
  for (const x of ['4/16（火）', '4/20（土）', '4.16', '4.20']) assert.ok(s.includes(x), x);
  for (const x of ['3/12（火）', '3/16（土）', '3.12 →']) assert.ok(!s.includes(x), x);
  // 前のお客様の「予約」「お客様」の出典は1つも残らない
  const kinds = []; JSON.stringify(c.trip, (k, v) => { if ((k === 'src' || k === 'rateSrc') && v?.kind) kinds.push(v.kind); return v; });
  assert.ok(!kinds.includes('booking') && !kinds.includes('user'));
  assert.equal(c.converted.length, 10);
  assert.equal(countCopied(c.trip), 9);
  // 公式・時刻表の出典と確認日は、そのまま（世の中の事実で、確認した日は変わらない）
  assert.equal(c.trip.days[2].sections[0].items[1].src.checked, prev.days[2].sections[0].items[1].src.checked);
  assert.deepEqual(c.trip.trip.rev, { version: 'v1', note: '' });
  assert.deepEqual([...new Set(c.oldRefs.map((x) => x.ref))].sort(), ['DEMO-7305', 'DEMO2B']);
  assert.doesNotThrow(() => render(c.trip));
});
test('copy: text dates outside the old trip, prices and colours are not touched', () => {
  const r = shiftTextDates('S$3.12、3.50、12/31、1/2日、#00873C、3/12（火）', '2030-03-12', '2030-03-16', 35);
  assert.equal(r.text, 'S$3.12、3.50、12/31、1/2日、#00873C、4/16（火）');
  assert.equal(r.hits, 1);
});
test('copy: planned confirmations are never carried over', () => {
  const prev = fixture();
  ops.setPlanned(prev, 'days[1].sections[0].items[0]', '起床はお客様と決めた予定', '2030-03-05');
  const c = prepareCopy(prev, { newStart: '2030-04-16' });
  assert.equal(c.plannedRemoved, 1);
  assert.ok(!planned(c.trip));
});
test('copy: new booking rows replace the copied rows (same flight / same time), others are added', () => {
  const c = prepareCopy(fixture(), { newStart: '2030-04-16', today: '2026-11-30' });
  const dir = path.join(AGENCY, 'studio', 'standin', 'v3', 'repeat');
  const docs = fs.readdirSync(dir).map((f) => ({ id: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
  const props = ops.proposalsFromFragment(importLocal(docs, { checked: '2026-11-30' }));
  const r = mergeIntoCopy(c.trip, props, ops.mergeProposals);
  assert.equal(r.replaced.length, 8);
  assert.equal(r.added, props.length);
  const fl = c.trip.days[0].sections[0].items;
  assert.match(fl[0].title, /XX101.*4\/16.*11:35.*17:50/);
  assert.match(fl[1].title, /XX102.*4\/20.*15:20.*23:10/);
  assert.match(fl[2].title, /QX8N4R/);
  for (const it of fl) assert.equal(it.src.kind, 'booking');
  // 前の行の補足は、数字のない文だけ残る（「現地時間。日本より1時間遅い」は数字があるので残らない）
  const arr = c.trip.days[0].sections[1].items.find((x) => x.time === '17:50');
  assert.equal(arr.src.kind, 'booking'); assert.ok(!/1時間遅い/.test(arr.note));
  // 前のお客様の予約番号が、予約の出典つきで残っていない
  JSON.stringify(c.trip, (k, v) => { if (v && typeof v === 'object' && v.src?.kind === 'booking') assert.ok(!/DEMO2B|DEMO-7305/.test(JSON.stringify(v)), JSON.stringify(v)); return v; });
  // まだ確かめていない写しの行（2日目のお迎え）は、未確認のまま
  assert.ok(isCopied(c.trip.days[1].sections[0].items[3]));
  assert.ok(String(c.trip.days[1].sections[0].items[3].src.ref).startsWith(COPY_PREFIX));
  assert.ok(!planned(c.trip));
  const v = validate(c.trip);
  assert.ok(v.warnings.some((w) => /unverified/.test(w.message)));
});

// ---------------------------------------------------------------- 回復
test('recover: BOM, comments, trailing commas and a cut-off file are repaired and reported; bad JSON gives line and column', () => {
  const good = fs.readFileSync(path.join(AGENCY, 'fixtures', 'sg_trip.json'), 'utf8');
  assert.deepEqual(parseTripText('﻿' + good).repairs, []);
  const tc = parseTripText('{"a": [1, 2,], "b": {"c": 1,},}');
  assert.ok(tc.ok); assert.deepEqual(tc.value, { a: [1, 2], b: { c: 1 } }); assert.match(tc.repairs[0], /カンマを 3 か所/);
  const cm = parseTripText('// メモ\n{"a": "http://x" /* c */}');
  assert.ok(cm.ok); assert.equal(cm.value.a, 'http://x');
  const cut = readTripText(good.slice(0, Math.floor(good.length * 0.6)));
  assert.ok(cut.ok); assert.match(cut.repairs.join(' '), /途中で切れて/);
  assert.ok(cut.trip.days.length >= 1 && cut.trip.days.length < 5);
  const bad = parseTripText('{\n  "trip": {"title": "x"},\n  days: []\n}');
  assert.equal(bad.ok, false); assert.equal(bad.error.line, 3);
  assert.equal(readTripText('[1,2]').ok, false);
  assert.equal(readTripText('{"kind":"shiori-studio-backup","trips":[]}').ok, false);
});
test('recover: sanitizeTrip unwraps {name, trip}, fixes shapes, never changes values', () => {
  const t = fixture();
  const r = sanitizeTrip({ name: 'x', trip: t });
  assert.ok(r.ok); assert.deepEqual(r.trip, t);
  const odd = sanitizeTrip({ trip: { title: 'x' }, days: [null, { date: '2026-10-01', sections: 'oops' }, 3] });
  assert.ok(odd.ok);
  assert.equal(odd.trip.days.length, 1); assert.deepEqual(odd.trip.days[0].sections, []);
  assert.ok(odd.repairs.length >= 2);
});

// ---------------------------------------------------------------- QR
test('qr: sizes by length, finder patterns in three corners, deterministic, too long throws', () => {
  const m = qrMatrix('https://www.example.co.jp/shiori/x7k2.html');
  assert.equal(m.length, 29);   // 型番 3
  const finder = (r0, c0) => [0, 6].every((i) => [0, 1, 2, 3, 4, 5, 6].every((j) => m[r0 + i][c0 + j] && m[r0 + j][c0 + i]));
  assert.ok(finder(0, 0) && finder(0, m.length - 7) && finder(m.length - 7, 0));
  assert.ok(m[m.length - 8][8], '黒の1セル');
  assert.deepEqual(qrMatrix('tel:03-0000-0000'), qrMatrix('tel:03-0000-0000'));
  assert.equal(qrMatrix('x'.repeat(213)).length, 57);
  assert.throws(() => qrMatrix('x'.repeat(214)), /長すぎます/);
  assert.match(qrSvg('A'), /^<svg [^>]*viewBox="0 0 29 29"/);
});

// ---------------------------------------------------------------- 代役テストの数え方
test('stand-in cost: manualCost counts sg_trip.json exactly like the v1 stand-in (694 operations, same breakdown)', async () => {
  const { manualCost, total } = await import('../../studio/standin/cost.mjs');
  const v1 = JSON.parse(fs.readFileSync(path.join(AGENCY, 'studio', 'standin', 'result.json'), 'utf8')).steps;
  const c = manualCost(fixture(), '2026-11-29');
  assert.equal(total(c), v1.total);
  assert.deepEqual(c.byKind, v1.byKind);
  assert.equal(c.wide + c.ascii, v1.typedChars);
});
