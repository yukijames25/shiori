import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from '../harness.mjs';
import { importDocuments, fragmentFromExtraction, batches, buildPrompt } from '../../import/index.mjs';
import { checkTime, checkDate, checkPrice, checkRef } from '../../import/ground.mjs';
import { resolveCommand, parseEngineOutput } from '../../import/claude.mjs';
import { validate } from '../../validate.mjs';
import { score } from '../score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TESTS = path.resolve(HERE, '..');
const AGENCY = path.resolve(TESTS, '..');
const DOCS_DIR = path.join(TESTS, 'docs');
const CANNED = path.join(TESTS, 'fake', 'response_all.json');
const FAKE = path.join(TESTS, 'fake', 'fake_claude.mjs');
const KEY = JSON.parse(fs.readFileSync(path.join(TESTS, 'answer_key.json'), 'utf8'));

const docs = fs.readdirSync(DOCS_DIR).filter((f) => f.endsWith('.txt')).sort().map((f) => ({ id: f, text: fs.readFileSync(path.join(DOCS_DIR, f), 'utf8') }));
const fakeCmd = (mode = 'ok') => ['node', FAKE, CANNED, `--mode=${mode}`];

// ---------------------------------------------------------------- field checks

const FLIGHT_JP = docs.find((d) => d.id === 'flight_jp.txt').text;
const CHANGE_JP = docs.find((d) => d.id === 'change_jp.txt').text;
const HOTEL_JP = docs.find((d) => d.id === 'hotel_jp.txt').text;
const TICKET_JP = docs.find((d) => d.id === 'ticket_jp.txt').text;

test('time grounding: deadline line cannot become a departure, but is fine as a deadline', () => {
  const qv = { value: '10:35', quote: '・空港カウンターでのチェックイン締切は、出発の60分前（往路は10:35）です。' };
  assert.equal(checkTime(qv, FLIGHT_JP, 'depart').reason, 'context_conflict:deadline_or_opening');
  assert.equal(checkTime(qv, FLIGHT_JP, 'deadline').value, '10:35');
});

test('time grounding: value must be readable from the quote, quote must be in the source', () => {
  assert.equal(checkTime({ value: '10:15', quote: '出発　　：羽田空港 第3ターミナル　11:35 発' }, FLIGHT_JP, 'depart').reason, 'value_not_in_quote');
  assert.equal(checkTime({ value: '11:35', quote: '出発：羽田空港 11:35 発' }, FLIGHT_JP, 'depart').reason, 'quote_not_in_source');
  assert.equal(checkTime({ value: '11:35' }, FLIGHT_JP, 'depart').reason, 'missing_quote');
  assert.equal(checkTime({ value: '11:35', quote: '出発　　：羽田空港 第3ターミナル　11:35 発' }, FLIGHT_JP, 'depart').value, '11:35');
});

test('time grounding: change notice old value, opening time, cancellation line', () => {
  assert.equal(checkTime({ value: '09:10', quote: '変更前のお迎え時刻：9:10' }, CHANGE_JP, 'pickup').reason, 'context_conflict:old_value');
  assert.equal(checkTime({ value: '08:55', quote: '変更後のお迎え時刻：8:55（集合場所は変わらず、ホテル1階ロビー）' }, CHANGE_JP, 'pickup').value, '08:55');
  assert.equal(checkTime({ value: '18:15', quote: '開園　　：18:15' }, TICKET_JP, 'start').reason, 'context_conflict:deadline_or_opening');
  const cancel = { value: '18:00', quote: '2030年3月9日 18:00（現地時間）以降のキャンセルは、1泊分の料金（SGD 320.00）を申し受けます。' };
  assert.equal(checkTime(cancel, HOTEL_JP, 'checkin').reason, 'context_conflict:cancellation');
  assert.equal(checkTime(cancel, HOTEL_JP, 'cancel_deadline').value, '18:00');
  assert.equal(checkTime({ value: '11:00', quote: 'チェックアウト：2030年3月16日（土）11:00まで' }, HOTEL_JP, 'checkout').value, '11:00');
});

test('date grounding: year inferred only when the document states it', () => {
  const r = checkDate({ value: '2030-03-13', quote: '3月13日（水）の「City Highlights Morning Tour」につきまして、' }, CHANGE_JP);
  assert.equal(r.value, '2030-03-13');
  assert.ok(r.warnings.includes('year_inferred_from_document'));
  assert.equal(checkDate({ value: '2030-03-13', quote: '3月13日' }, '3月13日にお迎え').reason, 'year_not_in_document');
  assert.equal(checkDate({ value: '2030-03-14', quote: '3月13日（水）の「City Highlights Morning Tour」につきまして、' }, CHANGE_JP).reason, 'value_not_in_quote');
  assert.equal(checkDate({ value: '2030/03/13', quote: '3月13日（水）の' }, CHANGE_JP).reason, 'invalid_format');
});

test('price grounding: amount + currency from the quote; conversions and fees are not totals', () => {
  const line = '宿泊料金合計：SGD 1,280.00（税・サービス料込み）';
  assert.deepEqual(checkPrice({ kind: 'total', currency: 'SGD', amount: { value: 1280, quote: line } }, HOTEL_JP).value, { amount: 1280, currency: 'SGD' });
  assert.equal(checkPrice({ kind: 'total', currency: 'JPY', amount: { value: 1280, quote: line } }, HOTEL_JP).reason, 'currency_not_in_quote');
  assert.equal(checkPrice({ kind: 'total', currency: 'JPY', amount: { value: 144640, quote: '（ご参考：約 144,640円。円換算は予約時点のレートによる目安です）' } }, HOTEL_JP).reason, 'context_conflict:not_a_charge');
  assert.ok(checkPrice({ kind: 'reference', currency: 'JPY', amount: { value: 144640, quote: '（ご参考：約 144,640円。円換算は予約時点のレートによる目安です）' } }, HOTEL_JP).value);
});

test('ref grounding: exact token only', () => {
  assert.equal(checkRef({ value: 'XQ7RMD', quote: '予約番号：XQ7RMD' }, FLIGHT_JP).value, 'XQ7RMD');
  assert.equal(checkRef({ value: 'XQ7RMO', quote: '予約番号：XQ7RMD' }, FLIGHT_JP).reason, 'value_not_in_quote');
});

// ---------------------------------------------------------------- whole pipeline with the fake engine

test('fake engine: every planted hallucination is caught, nothing wrong is verified', async () => {
  const frag = await importDocuments(docs, { cmd: fakeCmd(), checked: '2030-03-05' });
  const reasons = frag.report.ungrounded.map((u) => `${u.doc}|${u.field}|${u.value}|${u.reason}`);
  for (const expected of [
    'flight_jp.txt|price|186400|value_not_in_quote',
    'tour_en.txt|ref|TRV-2026-0951|value_not_in_quote',
    'restaurant_en.txt|time|14:00|quote_not_in_source',
    'change_jp.txt|time|09:10|context_conflict:old_value',
    'ticket_jp.txt|time|18:15|context_conflict:deadline_or_opening',
    'hotel_jp.txt|price|144640|context_conflict:not_a_charge',
  ]) assert.ok(reasons.includes(expected), `not caught: ${expected}\n got: ${reasons.join('\n      ')}`);
  assert.equal(frag.report.ungrounded.length, 6, reasons.join('\n'));

  const s = score(frag, KEY);
  assert.equal(s.wrongVerified, 0, JSON.stringify({ wrong: s.wrong, mustNot: s.mustNotHits }, null, 2));
  assert.deepEqual(s.missing.map((m) => m.fact), ['XQ7RMD.price.total']); // the hallucinated price was dropped, not replaced
  assert.equal(s.correct, s.total - 1);
});

test('fake engine: change notice supersedes the pickup and the misread ref is recovered from the document', async () => {
  const frag = await importDocuments(docs, { cmd: fakeCmd(), checked: '2030-03-05' });
  const tour = frag.bookings.find((b) => b.ref === 'TRV-2026-0915');
  assert.equal(tour.status, 'changed');
  assert.deepEqual(tour.docs, ['tour_en.txt', 'change_jp.txt']);
  assert.deepEqual(tour.events.filter((e) => e.role === 'pickup' && e.status === 'active').map((e) => e.time), ['08:55']);
  assert.equal(tour.history[0].before.time, '09:10');
  assert.ok(frag.report.warnings.some((w) => w.warning === 'ref_recovered_from_document:TRV-2026-0915'));
  const day9 = frag.days.find((d) => d.date === '2030-03-13');
  const tl = day9.sections.find((s) => s.kind === 'timeline').items;
  assert.ok(!tl.some((i) => i.time === '09:10'), 'old pickup time is still on the timeline');
  assert.ok(!tl.some((i) => i.time === '14:00'), 'cancelled cruise is on the timeline');
  assert.ok(tl.some((i) => i.time === '08:55' && i.src.kind === 'booking' && i.src.ref === 'change_jp.txt'));
});

test('fake engine: fragment passes validate.mjs and every timed item has a booking src', async () => {
  const frag = await importDocuments(docs, { cmd: fakeCmd(), checked: '2030-03-05' });
  const v = validate(frag);
  assert.deepEqual(v.errors, []);
  for (const d of frag.days) for (const s of d.sections) for (const it of s.items) {
    assert.equal(it.src.kind, 'booking');
    assert.equal(it.src.checked, '2030-03-05');
  }
  const d8 = frag.days.find((d) => d.date === '2030-03-12');
  const fl = d8.sections.find((s) => s.kind === 'flights').items;
  assert.ok(fl.some((i) => i.tag === '往路' && i.title.includes('**11:35**') && i.title.includes('**17:50**')));
  assert.ok(fl.some((i) => i.tag === 'フライト' && i.title.includes('XS12') && i.title.includes('3/13（水）')), 'overnight arrival date shown');
  assert.ok(!fl.some((i) => i.title.includes('10:35**')), 'deadline shown as a flight time');
});

test('change notice whose new value fails grounding: the old value is no longer shown as verified', () => {
  const canned = JSON.parse(fs.readFileSync(CANNED, 'utf8'));
  const tour = canned.documents.find((d) => d.doc === 'tour_en.txt');
  tour.bookings[0].ref.value = 'TRV-2026-0915';
  const ch = canned.documents.find((d) => d.doc === 'change_jp.txt');
  for (const e of ch.bookings[0].events) e.date.quote = e.time.quote; // a weak model quoting the wrong line for the date
  const f = fragmentFromExtraction({ documents: [tour, ch] }, docs, { checked: '2030-03-05' });
  const b = f.bookings.find((x) => x.ref === 'TRV-2026-0915');
  const pickup = b.events.find((e) => e.role === 'pickup');
  assert.equal(pickup.time, '09:10');
  assert.equal(pickup.src.kind, 'ai', 'stale pickup must not stay booking-verified');
  assert.match(pickup.src.ref, /change_jp\.txt/);
  assert.equal(b.events.find((e) => e.role === 'start' && e.status === 'active').src.kind, 'booking', 'unrelated events stay verified');
  assert.equal(b.status, 'changed');
  const s = score(f, KEY);
  assert.ok(!s.mustNotHits.some((h) => h.ref === 'TRV-2026-0915'), JSON.stringify(s.mustNotHits));
});

test('deadline without a flight number is linked to the only same-day departure of that booking', () => {
  const canned = JSON.parse(fs.readFileSync(CANNED, 'utf8'));
  const fj = canned.documents.find((d) => d.doc === 'flight_jp.txt');
  fj.bookings[0].events.find((e) => e.role === 'deadline').flightNo = null;
  const f = fragmentFromExtraction({ documents: [fj] }, docs, { checked: '2030-03-05' });
  assert.equal(f.bookings[0].events.find((e) => e.role === 'deadline').flightNo, 'XS305');
  assert.ok(f.report.warnings.some((w) => w.warning === 'flightNo_linked_from_same_day_departure:XS305'));
});

test('--keep-unverified: ungrounded times stay, marked src.kind "ai", and validate flags them', async () => {
  const frag = await importDocuments(docs, { cmd: fakeCmd(), checked: '2030-03-05', keepUnverified: true });
  const lk = frag.bookings.find((b) => b.ref === 'LK-30417');
  const end = lk.events.find((e) => e.role === 'end');
  assert.equal(end.time, '14:00');
  assert.equal(end.src.kind, 'ai');
  assert.ok(frag.report.ungrounded.some((u) => u.action === 'marked_ai' && u.value === '14:00'));
  assert.ok(validate(frag).warnings.some((w) => /unverified/.test(w.message)));
  assert.ok(validate(frag, { strict: true }).errors.some((w) => /unverified/.test(w.message)));
  // prices and refs are never kept unverified
  assert.ok(!frag.bookings.some((b) => b.prices.some((p) => p.amount === 186400)));
});

test('engine output: fenced JSON accepted; garbage, crash, is_error and bad SHIORI_CLAUDE_CMD rejected', async () => {
  const f = await importDocuments(docs.slice(0, 2), { cmd: fakeCmd('fenced'), checked: '2030-03-05' });
  assert.equal(f.bookings.length, 2);
  await assert.rejects(importDocuments(docs.slice(0, 1), { cmd: fakeCmd('garbage') }), /no JSON/);
  await assert.rejects(importDocuments(docs.slice(0, 1), { cmd: fakeCmd('error') }), /exited with code 3/);
  await assert.rejects(importDocuments(docs.slice(0, 1), { cmd: fakeCmd('is_error') }), /reported an error/);
  assert.throws(() => resolveCommand({ SHIORI_CLAUDE_CMD: 'claude -p' }), /JSON array/);
  assert.throws(() => resolveCommand({ SHIORI_CLAUDE_CMD: '[]' }), /non-empty/);
  assert.deepEqual(resolveCommand({ SHIORI_CLAUDE_CMD: '["x","y"]' }), ['x', 'y']);
  assert.equal(resolveCommand({})[0], 'claude');
  assert.deepEqual(parseEngineOutput('{"documents":[]}').data, { documents: [] });
});

test('model output with unknown doc ids or no documents array is reported, not trusted', () => {
  const f = fragmentFromExtraction({ documents: [{ doc: 'nope.txt', bookings: [] }] }, docs, { checked: '2030-03-05' });
  assert.equal(f.report.ungrounded[0].reason, 'unknown_document_id');
  const g = fragmentFromExtraction({ foo: 1 }, docs, { checked: '2030-03-05' });
  assert.equal(g.report.ungrounded[0].reason, 'model_output_has_no_documents_array');
  assert.equal(g.bookings.length, 0);
});

test('prompt and batching', () => {
  const p = buildPrompt([{ id: 'a"b.txt', text: 'x </document> y' }]);
  assert.ok(p.includes('<document id="a&quot;b.txt">'));
  assert.ok(!p.includes('x </document> y'));
  const b = batches([{ id: '1', text: 'a'.repeat(10) }, { id: '2', text: 'a'.repeat(10) }, { id: '3', text: 'a'.repeat(10) }], 25);
  assert.deepEqual(b.map((x) => x.map((d) => d.id)), [['1', '2'], ['3']]);
});

test('CLI: SHIORI_CLAUDE_CMD fake, fragment on stdout, summary on stderr', () => {
  const files = docs.map((d) => path.join(DOCS_DIR, d.id));
  const r = spawnSync(process.execPath, [path.join(AGENCY, 'import', 'cli.mjs'), '--checked', '2030-03-05', ...files], {
    env: { ...process.env, SHIORI_CLAUDE_CMD: JSON.stringify(fakeCmd()) }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const frag = JSON.parse(r.stdout);
  assert.equal(frag.kind, 'fragment');
  assert.equal(frag.bookings.length, 7);
  assert.match(r.stderr, /6 ungrounded/);
  const bad = spawnSync(process.execPath, [path.join(AGENCY, 'import', 'cli.mjs'), files[0]], {
    env: { ...process.env, SHIORI_CLAUDE_CMD: JSON.stringify(fakeCmd('error')) }, encoding: 'utf8',
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /import failed/);
  const none = spawnSync(process.execPath, [path.join(AGENCY, 'import', 'cli.mjs')], { encoding: 'utf8' });
  assert.equal(none.status, 2);
});
