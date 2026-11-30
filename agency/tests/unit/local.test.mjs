// AI を使わない読み取り（import/local.mjs）。エンジンは一度も呼ばない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from '../harness.mjs';
import { importLocal, extractLocal, splitLine } from '../../import/local.mjs';
import { validate } from '../../validate.mjs';
import { scoreSet } from '../score_local.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENCY = path.resolve(HERE, '..', '..');

test('local reader: docs/ (8 fictional confirmations) scores 59/59 with no verified error', () => {
  const r = scoreSet('docs', 'answer_key.json');
  assert.equal(r.res.correct, r.res.total, JSON.stringify(r.res.missing.concat(r.res.wrong)));
  assert.equal(r.res.total, 59);
  assert.equal(r.res.wrongVerified, 0);
  assert.equal(r.res.mustNotHits.length, 0);
});
test('local reader: docs2/ (rail, ryokan, flight table, booking-site hotel, transfer, flight change) scores 44/44', () => {
  const r = scoreSet('docs2', 'answer_key2.json');
  assert.equal(r.res.correct, r.res.total, JSON.stringify(r.res.missing.concat(r.res.wrong)));
  assert.equal(r.res.wrongVerified, 0);
  assert.equal(r.res.mustNotHits.length, 0);
});
test('local reader: never loads the engine (no child_process, no claude.mjs, no network)', () => {
  const src = fs.readFileSync(path.join(AGENCY, 'import', 'local.mjs'), 'utf8');
  const imports = src.split(String.fromCharCode(10)).filter((l) => l.startsWith('import ')).join(' ');
  assert.ok(!/child_process|claude\.mjs|index\.mjs|node:/.test(imports), imports);
  assert.ok(!['fetch(', 'XMLHttpRequest', 'WebSocket'].some((w) => src.includes(w)));
  const frag = importLocal([{ id: 'a.txt', text: '予約番号：ABC123\n日付：2030年3月12日\n出発：東京 10:00 発' }], { checked: '2030-03-05' });
  assert.equal(frag.report.engine[0].engine, 'local-rules');
  assert.equal(frag.report.engine[0].cost_usd, 0);
});
test('local reader: values go through the same grounding (every timeline item is booking-sourced and validates)', () => {
  const docs = fs.readdirSync(path.join(AGENCY, 'tests', 'docs')).map((f) => ({ id: f, text: fs.readFileSync(path.join(AGENCY, 'tests', 'docs', f), 'utf8') }));
  const frag = importLocal(docs, { checked: '2030-03-05' });
  for (const d of frag.days) for (const s of d.sections) for (const it of s.items) assert.equal(it.src.kind, 'booking', JSON.stringify(it));
  const v = validate(frag);
  assert.equal(v.errors.length, 0, JSON.stringify(v.errors));
});
test('local reader: prose it cannot read gives no events, and the time line is listed as not read', () => {
  const frag = importLocal([{ id: 'p.txt', text: '件名：ご連絡\n\n佐藤様\n明日は10時にロビーでお待ちしています。\n' }], { checked: '2030-03-05' });
  assert.deepEqual(frag.days, []);
  const info = frag.report.local.docs[0];
  assert.equal(info.events, 0);
  assert.equal(info.skipped.length, 1);
  assert.match(info.skipped[0].text, /10時/);
});
test('local reader: an overnight arrival without a written date is not computed', () => {
  const text = '予約番号：ZZ1234\n便名：XS99\n日付：2030年3月12日（火）\n出発：成田 22:00 発\n到着：シンガポール 04:30 着（翌日）\n';
  const { documents, info } = extractLocal([{ id: 'n.txt', text }]);
  const evs = documents[0].bookings[0].events;
  assert.deepEqual(evs.map((e) => e.role), ['depart']);
  assert.match(info[0].skipped[0].reason, /翌日/);
});
test('local reader: change notice moves the old value to history; the superseded line never becomes active', () => {
  const docs = ['flight_dom_jp.txt', 'change_flight_jp.txt'].map((f) => ({ id: f, text: fs.readFileSync(path.join(AGENCY, 'tests', 'docs2', f), 'utf8') }));
  const frag = importLocal(docs, { checked: '2026-09-28' });
  const b = frag.bookings.find((x) => x.ref === '8QW3LT');
  assert.equal(b.status, 'changed');
  const dep = b.events.filter((e) => e.role === 'depart' && e.flightNo === 'MN112' && e.status === 'active');
  assert.deepEqual(dep.map((e) => e.time), ['18:50']);
  assert.ok(b.history.some((h) => h.before.time === '18:20' && h.after.time === '18:50'));
  const items = frag.days.flatMap((d) => d.sections.flatMap((s) => s.items));
  assert.ok(!items.some((i) => /18:20/.test(i.time || '') ), 'old departure is not a timeline row');
});
test('local reader: a value the rules misread is still dropped by grounding (tampered quote)', () => {
  // 原文に「11:35 発」とあるのに、引用ごと別の時刻に書き換えた抽出結果を、同じ裏取りに通す
  const text = '予約番号：ABC123\n便名：XS1\n日付：2030年3月12日\n出発：羽田 11:35 発\n';
  const { documents } = extractLocal([{ id: 'x.txt', text }]);
  documents[0].bookings[0].events[0].time = { value: '11:50', quote: '出発：羽田 11:50 発' };
  return import('../../import/ground.mjs').then(({ groundExtraction }) => {
    const g = groundExtraction({ documents }, [{ id: 'x.txt', text }]);
    assert.equal(g.bookings[0].events.length, 0);
    assert.equal(g.issues[0].reason, 'quote_not_in_source');
  });
});
test('local reader: splitLine handles 「ラベル：値」, wide spaces, tabs and bullets, and never splits inside 11:35', () => {
  assert.deepEqual(splitLine('便名　　：XS305'), { label: '便名', value: 'XS305' });
  assert.deepEqual(splitLine('■チェックイン　15:00〜18:00'), { label: 'チェックイン', value: '15:00〜18:00' });
  assert.deepEqual(splitLine('Check-in     Mon 5 Oct 2026'), { label: 'Check-in', value: 'Mon 5 Oct 2026' });
  assert.equal(splitLine('11:35 発').label, '');
  assert.equal(splitLine('').label, '');
});
test('local reader: empty, huge and odd input do not throw', () => {
  assert.deepEqual(importLocal([], {}).days, []);
  assert.deepEqual(importLocal([{ id: 'e', text: '' }], {}).days, []);
  const big = ('予約番号：Q' + 'X'.repeat(5) + '\n日付：2030年3月12日\n').repeat(3000);
  assert.ok(importLocal([{ id: 'big', text: big }], {}).bookings.length >= 1);
  assert.doesNotThrow(() => importLocal([{ id: 'odd', text: '：：：\n\t\t\n■\n12:\n99:99 → 25:61\n' }], {}));
});
