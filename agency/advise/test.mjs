// node agency/advise/test.mjs
// にせ Claude（fake_claude.mjs）を使う単体テスト。本物の claude は呼ばない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { advise, mergeAdvice, extractTokens, buildIndex, digest, guardNote, checkAdvice, parseModelJson, NOTES_TITLE } from './advise.mjs';
import { render } from '../render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const load = f => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', f), 'utf8'));
const trip = load('domestic_trip.json');
const profile = load('domestic_profile.json');
const events = load('domestic_events.json');
const sg = JSON.parse(fs.readFileSync(path.join(here, '..', 'fixtures', 'sg_trip.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shiori-advise-'));
const reply = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj)); return p; };
process.env.SHIORI_CLAUDE_CMD = JSON.stringify([process.execPath, path.join(here, 'fake_claude.mjs')]);

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const keys = text => extractTokens(text).map(t => t.keys[0]);

// ---------- 値の取り出し ----------
test('times: 9:05, full-width, Japanese', () => {
  assert.deepEqual(keys('9:05 に出て １８：３０ に着く'), ['time:09:05', 'time:18:30']);
  assert.deepEqual(extractTokens('午後9時に終了')[0].keys, ['time:21:00']);
  assert.deepEqual(extractTokens('8時半')[0].keys, ['time:08:30', 'time:20:30']);
  assert.deepEqual(keys('13時10分のバス'), ['time:13:10']);
  assert.deepEqual(keys('所要1時間').filter(k => k.startsWith('time:')), []);
});
test('prices: yen, S$, ranges, 万', () => {
  assert.deepEqual(keys('2,400円'), ['price:JPY:2400']);
  assert.deepEqual(keys('S$30〜45'), ['price:SGD:30', 'price:SGD:45']);
  assert.deepEqual(keys('1〜2 SGD'), ['price:SGD:1', 'price:SGD:2']);
  assert.deepEqual(keys('NT$1,920'), ['price:TWD:1920']);
  assert.deepEqual(keys('罰金は100万円以下'), ['price:JPY:1000000']);
  assert.deepEqual(extractTokens('$20')[0].keys.slice(0, 2), ['price:$:20', 'price:SGD:20']);
});
test('dates, phones, codes, quantities', () => {
  assert.deepEqual(keys('3/14 と 2030-03-15 と 3月16日').sort(), ['date:03-14', 'date:03-15', 'date:03-16']);
  assert.deepEqual(keys('電話 +65 6000 0000'), ['phone:6560000000']);
  assert.deepEqual(keys('予約番号 #DEMO-7305、便は XX101、宿は HTG-58213'), ['code:DEMO7305', 'code:XX101', 'code:HTG58213']);
  assert.deepEqual(keys('徒歩8〜9分、約120段、観客1万8千人'), ['q:分:8', 'q:分:9', 'q:段:120', 'q:人:18000']);
  assert.deepEqual(keys('MRT と ATM と T2 は値ではない'), []);
});

// ---------- 旅程の ID ----------
test('index: ids resolve to itinerary rows; ai-sourced rows are marked', () => {
  const ix = buildIndex(sg, {}, []);
  assert.match(ix.entries.get('d1.s2.i1').text, /^17:50 \/ チャンギ空港 着/);
  const fourFingers = [...ix.entries.values()].find(e => e.text.includes('フォーク＆ウィング'));
  assert.equal(fourFingers.unverified, true);
  const ix2 = buildIndex(trip, profile, events);
  assert.ok(ix2.entries.has('profile.needs.2') && ix2.entries.has('event.1') && ix2.entries.has('profile.party'));
  const d = digest(ix2);
  assert.match(d, /\[d1\.s2\.i7\] 18:30 \/ 夕食 郷土料理「汐見亭」/);
  assert.match(d, /## 2026-10-10（土）/);
  assert.ok(!d.includes('32.75'), 'coordinates must not be sent');
});

// ---------- guard ----------
const ix = buildIndex(trip, profile, events);
const g = (body, basis, date = '2026-10-10', title = 'メモ') => guardNote({ title, body, basis }, ix, date);

test('guard: values that exist in the data pass', () => {
  assert.deepEqual(g('19:00 開演。18:30 の夕食は店の前が混む。観客は約18,000人', ['event.1', 'd1.s2.i7']), []);
  assert.deepEqual(g('19時開演。#DEMO-3307 の予約', ['event.1']), []);
  assert.deepEqual(g('運賃は均一180円', ['d1.s2.i5']), []);
});
test('guard: invented time is caught', () => {
  const u = g('公演は21:15ごろ終わるので、その時間帯の移動は避ける', ['event.1']);
  assert.deepEqual(u, [{ token: '21:15', type: 'time', reason: 'not_in_data' }]);
  // 21:00 は2日目の店の営業時間としてデータにあるが、1日目のメモの根拠にはならない
  assert.deepEqual(g('公演は21:00ごろ終わる', ['event.1']), [{ token: '21:00', type: 'time', reason: 'not_in_cited_scope' }]);
  assert.equal(g('午後9時に公演が終わる', ['event.1'])[0].token, '午後9時');
});
test('guard: invented price is caught', () => {
  const u = g('坂の上まではタクシーで約1,200円', ['d1.s2.i6']);
  assert.deepEqual(u.map(x => [x.type, x.reason]), [['price', 'not_in_data']]);
  assert.match(u[0].token, /1,?200円/);
  assert.equal(g('罰金は100万円以下', ['d1'])[0].type, 'price');
});
test('guard: invented phone, booking code and date are caught', () => {
  assert.equal(g('店の電話は 095-555-0199', ['d1.s2.i7'])[0].type, 'phone');
  assert.deepEqual(g('ホテルの電話は 000-555-0100', ['trip']), []);
  assert.equal(g('予約番号は ZZ-99999', ['d1.s2.i7'])[0].type, 'code');
  assert.equal(g('10/13 に延期になることがある', ['event.1'])[0].type, 'date');
  assert.deepEqual(g('10/11 のクルーズに備えて早く寝る', ['d2.s1.i4']), []);
});
test('guard: a value from another day must be cited', () => {
  const u = g('明日のクルーズは14:40に戻る', ['d1']);
  assert.deepEqual(u, [{ token: '14:40', type: 'time', reason: 'not_in_cited_scope' }]);
  assert.deepEqual(g('明日のクルーズは14:40に戻る', ['d2.s1.i5']), []);
});
test('guard: invented durations and counts are caught, advice margins are not', () => {
  assert.deepEqual(g('18:30 の夕食は10分早めにホテルを出る', ['d1.s2.i7']), []);
  assert.equal(g('坂の上までは徒歩25分かかる', ['d1.s2.i6'])[0].token, '25分');
  assert.equal(g('観客は3万人', ['event.1'])[0].type, 'number');
  assert.deepEqual(g('5人のうち2人は下で待つ', ['d1.s2.i6']), []);
});
test('guard: a value whose only source is kind "ai" is not trusted', () => {
  const sx = buildIndex(sg, {}, []);
  const u = guardNote({ title: '営業時間', body: 'フォーク＆ウィング は 11:00 に開く', basis: ['d1.s5.i3'] }, sx, '2030-03-12');
  assert.equal(u.length, 1);
  assert.equal(u[0].reason, 'source_unverified');
});

// ---------- basis ----------
test('basis: notes that cite nothing real are dropped; unknown ids are stripped', () => {
  const r = checkAdvice({ days: [
    { date: '2026-10-10', notes: [
      { title: 'A', body: '根拠なし', kind: 'crowd', basis: [] },
      { title: 'B', body: '存在しない行', kind: 'crowd', basis: ['d9.s9.i9', 'hotel'] },
      { title: 'C', body: '文字列でない', kind: 'crowd', basis: [3, null] },
      { title: 'D', body: '半分だけ本物', kind: 'なにか', basis: ['d1.s2.i7', 'd1.s99'] },
      { title: 'E', body: '角かっこ付きでも通す', kind: 'local', basis: '[profile.needs.2]' },
    ] },
    { date: '2026-12-31', notes: [{ title: 'F', body: '旅程にない日', kind: 'local', basis: ['d1'] }] },
  ] }, ix);
  const d1 = r.days[0].notes;
  assert.deepEqual(d1.map(n => n.title), ['D', 'E']);
  assert.deepEqual(d1[0].basis.map(b => b.ref), ['d1.s2.i7']);
  assert.deepEqual(d1[0].unknownBasis, ['d1.s99']);
  assert.equal(d1[0].kind, 'local');
  assert.match(d1[0].basis[0].label, /汐見亭/);
  assert.deepEqual(r.dropped.map(x => [x.title, x.reason]), [['A', 'no_valid_basis'], ['B', 'no_valid_basis'], ['C', 'no_valid_basis'], ['F', 'unknown_date']]);
  assert.equal(r.days.length, 3);
});

// ---------- advise（にせ Claude 経由） ----------
const modelReply = { days: [
  { date: '2026-10-10', notes: [
    { title: '公演前の人出', body: '19:00 開演。18:30 の夕食は店の前が混むので10分早めに出る。', kind: 'crowd', basis: ['event.1', 'd1.s2.i7'] },
    { title: '公演後の混雑', body: '公演は21:00ごろ終わる。帰りは人波と重なる。', kind: 'crowd', basis: ['event.1'] },
    { title: '坂はタクシーで', body: '坂の上まではタクシーで約1,200円。', kind: 'access', basis: ['d1.s2.i6', 'profile.needs.1'] },
    { title: '根拠なし', body: 'なんとなく注意。', kind: 'local', basis: ['nothing'] },
  ] },
  { date: '2026-10-11', notes: [] },
] };

test('advise: guard flags invented time and price, drops baseless note, sums usage', async () => {
  process.env.FAKE_CLAUDE_REPLY = reply('r1.json', '```json\n' + JSON.stringify(modelReply) + '\n```');
  process.env.FAKE_CLAUDE_LOG = path.join(tmp, 'log.txt');
  const a = await advise(trip, { profile, events });
  delete process.env.FAKE_CLAUDE_LOG;
  const [n1, n2, n3] = a.days[0].notes;
  assert.equal(a.days[0].notes.length, 3);
  assert.equal(n1.needsCheck, false);
  assert.equal(n2.needsCheck, true);
  assert.deepEqual(n2.unsupported.map(u => u.token), ['21:00']);
  assert.equal(n3.needsCheck, true);
  assert.equal(n3.unsupported[0].type, 'price');
  assert.deepEqual(a.dropped, [{ date: '2026-10-10', title: '根拠なし', reason: 'no_valid_basis', basis: ['nothing'] }]);
  assert.deepEqual(a.days.map(d => d.date), ['2026-10-10', '2026-10-11', '2026-10-12']);
  assert.equal(a.meta.runs, 1);
  assert.deepEqual(a.meta.usage, { input: 100, output: 50, cacheRead: 10, cacheCreate: 5 });
  assert.equal(a.meta.costUsd, 0.0123);
  const sent = fs.readFileSync(path.join(tmp, 'log.txt'), 'utf8');
  assert.match(sent, /\[profile\.needs\.1\] 高齢の2人は坂と階段がきつい/);
  assert.match(sent, /\[event\.1\] 2026-10-10 \/ 汐見スタジアム/);
});

test('advise: reprompt replaces a note only when the rewrite passes the guard', async () => {
  process.env.FAKE_CLAUDE_REPLY = reply('r1.json', modelReply);
  process.env.FAKE_CLAUDE_REPLY2 = reply('r2.json', { notes: [
    { id: 'n1', title: '公演後の混雑', body: '公演の終了時刻は手配データにない。帰りが人波と重なるので事前に確認を。' },
    { id: 'n2', title: '坂はタクシーで', body: '坂の上まではタクシーで約1,500円。' },
  ] });
  const a = await advise(trip, { profile, events, reprompt: true });
  const [, n2, n3] = a.days[0].notes;
  assert.equal(n2.needsCheck, false);
  assert.equal(n2.rewritten, true);
  assert.match(n2.body, /手配データにない/);
  assert.equal(n3.needsCheck, true, 'a rewrite with a new invented price must not be accepted');
  assert.match(n3.body, /1,200円/);
  assert.equal(a.meta.runs, 2);
  assert.equal(a.meta.rewritten, 1);
});

test('parseModelJson: tolerates fences and preamble, rejects non-JSON', () => {
  assert.deepEqual(parseModelJson('はい。\n```json\n{"days":[]}\n```'), { days: [] });
  assert.throws(() => parseModelJson('すみません、できません'));
});

// ---------- merge ----------
test('merge: adds a notes section, labels unchecked notes, keeps the original, is idempotent, renders', async () => {
  process.env.FAKE_CLAUDE_REPLY = reply('r1.json', modelReply);
  const a = await advise(trip, { profile, events });
  const before = JSON.stringify(trip);
  const merged = mergeAdvice(trip, a);
  assert.equal(JSON.stringify(trip), before, 'input trip must not change');
  const sec = merged.days[0].sections.at(-1);
  assert.equal(sec.kind, 'notes');
  assert.equal(sec.title, NOTES_TITLE);
  assert.equal(sec.items.length, 3);
  assert.match(sec.items[0], /^\*\*【混雑】公演前の人出\*\* /);
  assert.ok(!sec.items[0].includes('要確認'));
  assert.match(sec.items[1], /^\*\*【要確認】【混雑】公演後の混雑\*\*/);
  assert.match(sec.items[1], /（要確認：21:00 は手配データで確かめられていません）$/);
  assert.match(sec.tip, /要確認/);
  assert.equal(merged.days[1].sections.length, trip.days[1].sections.length, 'a day without notes gets no section');
  const again = mergeAdvice(merged, a);
  assert.equal(again.days[0].sections.filter(s => s.title === NOTES_TITLE).length, 1);
  const html = render(merged);
  assert.ok(html.includes('この日のメモ') && html.includes('<b>【要確認】【混雑】公演後の混雑</b>'));
});

// ---------- CLI ----------
test('cli: prints a merged trip to stdout and a summary to stderr', () => {
  const r = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), path.join(here, 'fixtures', 'domestic_trip.json'),
    '--profile', path.join(here, 'fixtures', 'domestic_profile.json'), '--events', path.join(here, 'fixtures', 'domestic_events.json')],
  { encoding: 'utf8', env: { ...process.env, FAKE_CLAUDE_REPLY: reply('r1.json', modelReply) } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.days[0].sections.at(-1).title, NOTES_TITLE);
  assert.match(r.stderr, /notes: 3 \/ needsCheck: 2 \/ dropped: 1/);
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').join('\n     ')); }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed}/${tests.length} passed`);
process.exit(passed === tests.length ? 0 : 1);
