#!/usr/bin/env node
// node agency/studio/test.mjs
// サーバーを子プロセスで起動し（にせ claude つき）、安全の決まり・API・同意の関門・編集操作を確かめる。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, runAll } from '../tests/harness.mjs';
import { render } from '../render.mjs';
import { validate } from '../validate.mjs';
import * as ops from './ops.mjs';
import { startServer, request, readJson, here, repo } from './testlib.mjs';

const fixture = readJson(path.join(repo, 'agency', 'fixtures', 'sg_trip.json'));
const docText = (f) => fs.readFileSync(path.join(repo, 'agency', 'tests', 'docs', f), 'utf8');
const ADVISE_REPLY = JSON.stringify({ days: [
  { date: '2030-03-12', notes: [{ title: '到着後は時間に余裕を', body: '17:50着のあと、入国審査と荷物の受け取りで時間がかかります。', kind: 'crowd', basis: ['d1.s2.i1'] }] },
  { date: '2030-03-14', notes: [{ title: '帰りのシャトル', body: '最終シャトルは23:45発です。乗り遅れに注意。', kind: 'deadline', basis: ['d3.s1.i8'] }] },
] });

const srv = await startServer({ adviseReply: ADVISE_REPLY });
const call = (m, p, o) => request(srv, m, p, o);

// ---------------------------------------------------------------- 安全
test('起動時のアドレスは 127.0.0.1 で、合言葉は 32 文字', () => {
  assert.equal(srv.host, '127.0.0.1');
  assert.equal(srv.token.length, 32);
});
test('合言葉なし → 403（画面・API・レンダラー）', async () => {
  for (const p of ['/', '/api/config', '/render.mjs', '/ops.mjs', '/api/trips']) assert.equal((await call('GET', p, { token: '' })).status, 403, p);
  assert.equal((await call('POST', '/api/validate', { token: '', body: { trip: fixture } })).status, 403);
});
test('合言葉が違う → 403（長さが違う場合も）', async () => {
  assert.equal((await call('GET', '/api/config', { token: 'b'.repeat(32) })).status, 403);
  assert.equal((await call('GET', '/api/config', { token: 'short' })).status, 403);
  assert.equal((await call('GET', '/?t=' + 'b'.repeat(32), { token: '' })).status, 403);
});
test('Host が 127.0.0.1 / localhost 以外 → 403（合言葉が合っていても）', async () => {
  assert.equal((await call('GET', '/api/config', { headers: { Host: 'evil.example.com' } })).status, 403);
  assert.equal((await call('GET', '/api/config', { headers: { Host: `evil.example.com:${srv.port}` } })).status, 403);
  assert.equal((await call('GET', '/api/config', { headers: { Host: `127.0.0.1.evil.example.com:${srv.port}` } })).status, 403);
  assert.equal((await call('GET', '/api/config', { headers: { Host: `localhost:${srv.port}` } })).status, 200);
});
test('127.0.0.1 にだけ待ち受ける（この PC のほかのアドレスからはつながらない）', async () => {
  const others = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === 'IPv4').map((i) => i.address);
  const tryConnect = (host) => new Promise((resolve) => {
    const s = net.connect({ host, port: srv.port });
    const done = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(1500, () => done('timeout'));
    s.on('connect', () => done('connected'));
    s.on('error', (e) => done(e.code));
  });
  assert.equal(await tryConnect('127.0.0.1'), 'connected');
  for (const a of others) assert.notEqual(await tryConnect(a), 'connected', `listening on ${a}`);
  assert.notEqual(await tryConnect('::1'), 'connected', 'listening on ::1');
  if (!others.length) process.stdout.write('       (この PC に外向きの IPv4 アドレスがないので、::1 だけ確かめた)\n');
});
test('合言葉つきなら画面を返す：合言葉を埋め込み、CSP と no-store を付ける', async () => {
  const r = await call('GET', '/?t=' + srv.token, { token: '' });
  assert.equal(r.status, 200);
  assert.ok(r.text.includes(srv.token) && !r.text.includes('__SHIORI_TOKEN__'));
  assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  assert.match(r.headers['content-security-policy'], /connect-src 'self'/);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
});
test('render.mjs をそのままブラウザに渡す（中身は元のファイルと同じ）', async () => {
  const r = await call('GET', '/render.mjs');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /javascript/);
  assert.equal(r.text, fs.readFileSync(path.join(repo, 'agency', 'render.mjs'), 'utf8'));
});

// ---------------------------------------------------------------- API
test('validate：直接呼んだ validate() と同じ結果（strict も）', async () => {
  const r = await call('POST', '/api/validate', { body: { trip: fixture } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, validate(fixture));
  const s = await call('POST', '/api/validate', { body: { trip: fixture, strict: true } });
  assert.deepEqual(s.json, validate(fixture, { strict: true }));
  assert.ok(s.json.errors.length > r.json.errors.length);
});
test('render：直接呼んだ render() と同じ HTML。描けないデータは 422', async () => {
  const r = await call('POST', '/api/render', { body: { trip: fixture } });
  assert.equal(r.json.html, render(fixture));
  // 日付や座標の欠けは描けるようになった（編集途中のため）。描けないのは trip 自体がない場合
  const bad = await call('POST', '/api/render', { body: { trip: { days: [{ sections: [] }] } } });
  assert.equal(bad.status, 422);
  assert.equal(bad.json.error, 'render_failed');
});
test('保存 → 一覧 → 読み込み → 削除（中身は変わらない）', async () => {
  const put = await call('PUT', '/api/trips/' + encodeURIComponent('sg-テスト_1'), { body: { trip: fixture } });
  assert.equal(put.status, 200);
  assert.ok(fs.existsSync(path.join(srv.dataDir, 'sg-テスト_1.json')));
  const list = await call('GET', '/api/trips');
  assert.deepEqual(list.json.trips.map((t) => t.name), ['sg-テスト_1']);
  const get = await call('GET', '/api/trips/' + encodeURIComponent('sg-テスト_1'));
  assert.deepEqual(get.json.trip, fixture);
  assert.equal((await call('DELETE', '/api/trips/' + encodeURIComponent('sg-テスト_1'))).status, 200);
  assert.equal((await call('GET', '/api/trips/' + encodeURIComponent('sg-テスト_1'))).status, 404);
});
test('保存の名前でフォルダの外に出られない', async () => {
  for (const name of ['..%2Fx', '..%5Cx', 'a.b', 'a%2Fb', '%2E%2E', 'x'.repeat(61)]) {
    const r = await call('PUT', '/api/trips/' + name, { body: { trip: fixture } });
    assert.ok([400, 404].includes(r.status), `${name} → ${r.status}`);   // %2E%2E は URL の段階で「..」として畳まれ、404 になる
  }
  assert.ok(!fs.existsSync(path.join(srv.tmp, 'x.json')));
  // 「.trash」「.history」は前のテストで消した・上書きした保存の置き場（v3）。しおりのファイルは1つもない
  const files = fs.existsSync(srv.dataDir) ? fs.readdirSync(srv.dataDir).filter((f) => !f.startsWith('.')) : [];
  assert.deepEqual(files, []);
});
test('壊れた入力：JSON でない → 400、trip なし → 400、知らないアドレス → 404', async () => {
  assert.equal((await call('POST', '/api/validate', { raw: '{oops' })).status, 400);
  assert.equal((await call('POST', '/api/validate', { body: {} })).status, 400);
  assert.equal((await call('PUT', '/api/trips/ok', { body: { trip: [] } })).status, 400);
  assert.equal((await call('GET', '/api/nope')).status, 404);
  assert.equal((await call('GET', '/app.html')).status, 404);
});

// ---------------------------------------------------------------- 同意の関門と「ローカルのみ」
const docs = [{ id: 'flight_jp.txt', text: docText('flight_jp.txt') }, { id: 'tour_en.txt', text: docText('tour_en.txt') }, { id: 'change_jp.txt', text: docText('change_jp.txt') }];

test('ローカルのみ（既定）：取り込みを呼んでも claude を起動しない', async () => {
  const a = await call('POST', '/api/import', { body: { docs } });                       // mode なし = local
  assert.equal(a.status, 200);
  assert.equal(a.json.mode, 'local');
  assert.equal(a.json.engineCalled, false);
  assert.deepEqual(a.json.fragment.days, []);
  const b = await call('POST', '/api/import', { body: { mode: 'local', consent: true, docs } }); // 同意があっても local は送らない
  assert.equal(b.json.engineCalled, false);
  assert.equal(srv.calls().length, 0);
});
test('同意なしの AI 取り込み → 403、claude は起動しない', async () => {
  for (const consent of [undefined, false, 'true', 1, 'yes']) {
    const r = await call('POST', '/api/import', { body: { mode: 'ai', consent, docs } });
    assert.equal(r.status, 403, String(consent));
    assert.equal(r.json.error, 'consent_required');
  }
  assert.equal(srv.calls().length, 0);
});
test('同意なしの AI メモ → 403、claude は起動しない', async () => {
  for (const consent of [undefined, false, 'true']) {
    const r = await call('POST', '/api/advise', { body: { consent, trip: fixture } });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'consent_required');
  }
  assert.equal(srv.calls().length, 0);
});
test('知らない mode → 400（AI にも送らない）', async () => {
  assert.equal((await call('POST', '/api/import', { body: { mode: 'cloud', consent: true, docs } })).status, 400);
  assert.equal(srv.calls().length, 0);
});
test('ここまでの操作（点検・描画・保存・一覧）で claude は一度も起動していない', () => {
  assert.equal(srv.calls().length, 0);
});
test('同意ありの AI 取り込み：claude を1回呼び、裏取り済みの項目に原文の引用が付く', async () => {
  const r = await call('POST', '/api/import', { body: { mode: 'ai', consent: true, docs, checked: '2030-02-21' } });
  assert.equal(r.status, 200, r.text.slice(0, 300));
  assert.equal(r.json.engineCalled, true);
  const calls = srv.calls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'import');
  assert.deepEqual(calls[0].docs.sort(), docs.map((d) => d.id).sort());
  const f = r.json.fragment;
  assert.equal(f.report.raw, undefined, 'モデルの生の出力は画面に返さない');
  const props = ops.proposalsFromFragment(f);
  assert.ok(props.length >= 5);
  const dep = props.find((p) => p.kind === 'timeline' && p.item.time === '11:35');
  assert.ok(dep, '11:35 発の予定がある');
  assert.equal(dep.item.src.kind, 'booking');
  assert.equal(dep.item.src.checked, '2030-02-21');
  assert.ok(dep.quotes.length >= 1 && dep.quotes.every((q) => q.inSource), '引用は貼り付けた原文にある');
  assert.ok(dep.quotes.some((q) => q.quote.includes('11:35')));
  // にせ claude の返答に仕込んである作り話（代金 186400、予約番号 0951）は、裏取りで捨てられて出てこない
  const all = JSON.stringify(f.days) + JSON.stringify(f.bookings);
  assert.ok(!all.includes('186400') && !all.includes('TRV-2026-0951'));
  assert.ok(f.report.stats.dropped >= 2);
  assert.deepEqual(validate(f).errors, []);
});
test('取り込みの候補を日程に入れる：日とセクションを作り、点検でエラーを増やさない', async () => {
  const r = await call('POST', '/api/import', { body: { mode: 'ai', consent: true, docs: docs.slice(0, 1), checked: '2030-02-21' } });
  const props = ops.proposalsFromFragment(r.json.fragment);
  const trip = ops.newTrip();
  ops.setField(trip, 'agency.name', 'text', 'テスト旅行社');
  ops.setField(trip, 'trip.title', 'area', 'テスト');
  ops.setField(trip, 'trip.start', 'date', '2030-03-12');
  ops.setField(trip, 'trip.end', 'date', '2030-03-16');
  const m = ops.mergeProposals(trip, props);
  assert.equal(m.added, props.length);
  assert.deepEqual(m.outside, []);
  assert.ok(trip.days.every((d) => d.sections.length >= 1));
  assert.ok(!JSON.stringify(trip).includes('"quotes"'));
  assert.deepEqual((await call('POST', '/api/validate', { body: { trip } })).json.errors, []);
});
test('同意ありの AI メモ：作られた時刻のあるメモに「要確認」が付く。採用分だけ入れる', async () => {
  const before = srv.calls().length;
  const r = await call('POST', '/api/advise', { body: { consent: true, trip: fixture, profile: { party: ['本人', '友人'], needs: [] } } });
  assert.equal(r.status, 200, r.text.slice(0, 300));
  assert.equal(srv.calls().length, before + 1);
  assert.equal(srv.calls().at(-1).kind, 'advise');
  const notes = r.json.advice.days.flatMap((d) => d.notes);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].needsCheck, false);
  assert.equal(notes[1].needsCheck, true);
  assert.ok(notes[1].unsupported.some((u) => u.token.includes('23:45')));
  // 1件目だけ採用
  const days = [{ date: '2030-03-12', notes: [notes[0]] }];
  const m = await call('POST', '/api/advise/merge', { body: { trip: fixture, advice: { days } } });
  const d1 = m.json.trip.days[0].sections.at(-1);
  assert.equal(d1.title, 'この日のメモ');
  assert.equal(d1.items.length, 1);
  assert.ok(!m.json.trip.days[2].sections.some((s) => s.title === 'この日のメモ'));
  assert.equal(srv.calls().length, before + 1, 'メモを入れる操作は AI を呼ばない');
});
test('サーバーの記録に、外部送信の行が残る（中身は書かない）', () => {
  const out = srv.stdout();
  assert.match(out, /\[外部送信\] 予約の取り込み：3 通/);
  assert.match(out, /\[外部送信\] AI メモ/);
  assert.ok(!out.includes('XQ7RMD'));
});
test('SHIORI_STUDIO_NO_AI=1：同意があっても AI の API は 403', async () => {
  const s2 = await startServer({ env: { SHIORI_STUDIO_NO_AI: '1' } });
  try {
    assert.equal((await request(s2, 'GET', '/api/config')).json.aiEnabled, false);
    const a = await request(s2, 'POST', '/api/import', { body: { mode: 'ai', consent: true, docs } });
    const b = await request(s2, 'POST', '/api/advise', { body: { consent: true, trip: fixture } });
    assert.equal(a.status, 403); assert.equal(a.json.error, 'ai_disabled');
    assert.equal(b.status, 403); assert.equal(b.json.error, 'ai_disabled');
    assert.equal(s2.calls().length, 0);
  } finally { await s2.stop(); }
});

// ---------------------------------------------------------------- 画面のファイル
test('app.html：既定はローカルのみ、同意は保存しない、外のサーバーを読み込まない', () => {
  const html = fs.readFileSync(path.join(here, 'app.html'), 'utf8');
  assert.ok(html.includes('予約確認書の内容がAnthropicのサーバーに送られます'));
  assert.ok(html.includes('ローカルのみ（AIを使わない）') && html.includes('AIで読み取る（外部に送信）'));
  assert.match(html, /imp: \{ mode: 'local', consent: false/);
  assert.match(html, /adv: \{ consent: false/);
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(html), '同意も旅程もブラウザに保存しない');
  assert.ok(!/(src|href)\s*=\s*["']https?:/i.test(html) && !/@import|url\(\s*["']?https?:/i.test(html), '外部の読み込みなし');
});

test('app.html（v2）：planned を自分では付けない。付けるのは ops.setPlanned（理由と確認のチェックが要る）だけ', () => {
  const html = fs.readFileSync(path.join(here, 'app.html'), 'utf8');
  assert.ok(!/\.planned\s*=\s*true|planned:\s*true\s*[,}]|\[['"]planned['"]\]\s*=/.test(html), '画面のコードが planned を直接入れない');
  assert.equal((html.match(/ops\.setPlanned\(/g) || []).length, 1, 'setPlanned を呼ぶのは確定ボタンの1か所だけ');
  assert.match(html, /if \(!A\.sure\)/, '確認のチェックがないと確定しない');
  assert.ok(html.includes("import * as assist from '/assist.mjs?t=__SHIORI_TOKEN__'"));
});

// ---------------------------------------------------------------- v2：自動保存の下書き・場所帳・assist.mjs
test('assist.mjs：合言葉つきで配り、ops.mjs の読み込みを合言葉つきのアドレスに書き換える。合言葉なし → 403', async () => {
  const r = await call('GET', '/assist.mjs');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /javascript/);
  assert.ok(r.text.includes(`from '/ops.mjs?t=${srv.token}'`) && !r.text.includes("from './ops.mjs'"));
  assert.equal((await call('GET', '/assist.mjs', { token: '' })).status, 403);
  assert.equal((await call('GET', '/api/draft', { token: '' })).status, 403);
  assert.equal((await call('GET', '/api/places', { token: '' })).status, 403);
});
test('下書き：PUT → GET で同じ中身。保存の一覧には出ない。DELETE で消える', async () => {
  assert.equal((await call('GET', '/api/config')).json.autosave, true);
  assert.deepEqual((await call('GET', '/api/draft')).json, { draft: null });
  const put = await call('PUT', '/api/draft', { body: { trip: fixture, name: 'sg-demo' } });
  assert.equal(put.status, 200);
  const got = (await call('GET', '/api/draft')).json.draft;
  assert.deepEqual(got.trip, fixture);
  assert.equal(got.name, 'sg-demo');
  assert.ok(fs.existsSync(path.join(srv.dataDir, '.autosave.json')));
  assert.deepEqual((await call('GET', '/api/trips')).json.trips, [], '下書きは保存の一覧に出ない');
  assert.equal((await call('PUT', '/api/draft', { body: { trip: [] } })).status, 400);
  assert.equal((await call('DELETE', '/api/draft')).status, 200);
  assert.ok(!fs.existsSync(path.join(srv.dataDir, '.autosave.json')));
  assert.deepEqual((await call('GET', '/api/draft')).json, { draft: null });
});
test('場所帳：保存したしおりの名前つきの場所を返す（下書きは読まない）', async () => {
  await call('PUT', '/api/trips/places-test', { body: { trip: fixture } });
  try {
    const r = await call('GET', '/api/places');
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.json.places) && r.json.places.length > 0);
    assert.ok(r.json.places.every((p) => typeof p.name === 'string' && Array.isArray(p.at)));
  } finally { await call('DELETE', '/api/trips/places-test'); }
});
test('SHIORI_STUDIO_NO_AUTOSAVE=1：下書きを書かない（403）、読んでも null', async () => {
  const s2 = await startServer({ env: { SHIORI_STUDIO_NO_AUTOSAVE: '1' } });
  try {
    assert.equal((await request(s2, 'GET', '/api/config')).json.autosave, false);
    const r = await request(s2, 'PUT', '/api/draft', { body: { trip: fixture } });
    assert.equal(r.status, 403); assert.equal(r.json.error, 'autosave_disabled');
    assert.deepEqual((await request(s2, 'GET', '/api/draft')).json, { draft: null });
    assert.ok(!fs.existsSync(path.join(s2.dataDir, '.autosave.json')));
  } finally { await s2.stop(); }
});

// ---------------------------------------------------------------- v3：AI なしの読み取り・一覧・前の版・ごみ箱・バックアップ・回復
const docs2 = (f) => fs.readFileSync(path.join(repo, 'agency', 'tests', 'docs2', f), 'utf8');
test('v3 読み取り（ローカル）：read:true で決まった書き方を読む。claude は起動しない。引用は原文にある', async () => {
  const before = srv.calls().length;
  const r = await call('POST', '/api/import', { body: { mode: 'local', read: true, docs: [{ id: 'flight_dom_jp.txt', text: docs2('flight_dom_jp.txt') }, { id: 'change_flight_jp.txt', text: docs2('change_flight_jp.txt') }] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.engineCalled, false);
  assert.equal(srv.calls().length, before);
  const items = r.json.fragment.days.flatMap((d) => d.sections.flatMap((s) => s.items));
  assert.ok(items.length >= 5);
  assert.ok(items.every((i) => i.src.kind === 'booking'));
  assert.ok(items.some((i) => (i.quotes || []).some((q) => q.inSource)));
  assert.ok(!items.some((i) => i.time === '18:20'), '変更前の時刻は出ない');
  assert.equal(r.json.fragment.report.raw, undefined, '生の抽出結果は返さない');
  assert.ok(Array.isArray(r.json.fragment.report.local.docs));
  // 文書なしは 400、consent を付けても local は送らない
  assert.equal((await call('POST', '/api/import', { body: { mode: 'local', read: true, docs: [] } })).status, 400);
  assert.equal(srv.calls().length, before);
});
test('v3 モジュール：sheet / template / recover / qr は合言葉つきで配り、中の読み込みも合言葉つきに書き換える', async () => {
  for (const f of ['sheet.mjs', 'template.mjs', 'recover.mjs', 'qr.mjs']) {
    const r = await call('GET', '/' + f);
    assert.equal(r.status, 200, f);
    assert.ok(!r.text.includes("from './ops.mjs'"), f);
    assert.equal((await call('GET', '/' + f, { token: '' })).status, 403, f);
  }
  assert.ok((await call('GET', '/sheet.mjs')).text.includes(`from '/ops.mjs?t=${srv.token}'`));
  assert.equal((await call('GET', '/server.mjs')).status, 404, 'サーバーのファイルは配らない');
  assert.equal((await call('GET', '/../render.mjs')).status, 200, 'URL の段階で /render.mjs に畳まれる（中身はレンダラー）');
});
test('v3 一覧：旅行名・期間・日数を返す。壊れたファイルは broken と出る', async () => {
  await call('PUT', '/api/trips/meta-test', { body: { trip: fixture } });
  fs.writeFileSync(path.join(srv.dataDir, 'broken-test.json'), '{"trip": {"title": "x"}, days: []}');
  try {
    const list = (await call('GET', '/api/trips')).json.trips;
    const m = list.find((t) => t.name === 'meta-test');
    assert.equal(m.title, 'シンガポール 5日間のしおり'); assert.equal(m.start, '2030-03-12'); assert.equal(m.days, 5);
    assert.equal(list.find((t) => t.name === 'broken-test').broken, true);
    const g = await call('GET', '/api/trips/broken-test');
    assert.equal(g.status, 422); assert.equal(g.json.error, 'broken_file'); assert.equal(g.json.line, 1);
  } finally { await call('DELETE', '/api/trips/meta-test'); await call('DELETE', '/api/trips/broken-test'); }
});
test('v3 回復：途中で切れた保存は直して開き、直したところを返す（ファイルはそのまま）', async () => {
  const text = JSON.stringify(fixture, null, 2);
  const file = path.join(srv.dataDir, 'cut-test.json');
  fs.writeFileSync(file, text.slice(0, Math.floor(text.length * 0.7)));
  try {
    const g = await call('GET', '/api/trips/cut-test');
    assert.equal(g.status, 200);
    assert.match(g.json.repairs.join(' '), /途中で切れて/);
    assert.equal(fs.readFileSync(file, 'utf8').length, Math.floor(text.length * 0.7), '保存するまでファイルは変えない');
  } finally { await call('DELETE', '/api/trips/cut-test'); }
});
test('v3 前の版：上書きのたびに前の版を残す。版を開ける。名前の外には出られない', async () => {
  const t1 = JSON.parse(JSON.stringify(fixture)); t1.trip.subtitle = '版1';
  const t2 = JSON.parse(JSON.stringify(fixture)); t2.trip.subtitle = '版2';
  await call('PUT', '/api/trips/hist-test', { body: { trip: t1 } });
  assert.deepEqual((await call('GET', '/api/trips/hist-test/history')).json.history, []);
  await call('PUT', '/api/trips/hist-test', { body: { trip: t2 } });
  const h = (await call('GET', '/api/trips/hist-test/history')).json.history;
  assert.equal(h.length, 1);
  const old = await call('GET', `/api/trips/hist-test/history/${h[0].id}`);
  assert.equal(old.json.trip.trip.subtitle, '版1');
  assert.equal((await call('GET', '/api/trips/hist-test')).json.trip.trip.subtitle, '版2');
  for (const bad of ['..%2F..%2Fx', 'abc', '20261130-000000-000%2F..']) assert.ok([400, 404].includes((await call('GET', `/api/trips/hist-test/history/${bad}`)).status), bad);
  await call('DELETE', '/api/trips/hist-test');
});
test('v3 ごみ箱：消すとごみ箱に移り、一覧から消える。戻すと同じ名前で戻る（あれば別の名前）', async () => {
  await call('PUT', '/api/trips/trash-test', { body: { trip: fixture } });
  const d = await call('DELETE', '/api/trips/trash-test');
  assert.equal(d.status, 200);
  assert.equal((await call('GET', '/api/trips/trash-test')).status, 404);
  const tr = (await call('GET', '/api/trash')).json.trash.find((x) => x.name === 'trash-test');
  assert.ok(tr && tr.id === d.json.trash);
  await call('PUT', '/api/trips/trash-test', { body: { trip: fixture } });   // 同じ名前の保存を先に作っておく
  const r = await call('POST', `/api/trash/${encodeURIComponent(tr.id)}/restore`);
  assert.equal(r.json.name, 'trash-test-2');
  assert.equal((await call('GET', '/api/trips/trash-test-2')).status, 200);
  assert.equal((await call('POST', '/api/trash/..%2Fx/restore')).status, 400);
  await call('DELETE', '/api/trips/trash-test'); await call('DELETE', '/api/trips/trash-test-2');
});
test('v3 バックアップ：全部を1つの JSON に。戻すと同じ名前は別の名前で入る。違うファイルは 400', async () => {
  await call('PUT', '/api/trips/bk-a', { body: { trip: fixture } });
  try {
    const b = (await call('GET', '/api/backup')).json;
    assert.equal(b.kind, 'shiori-studio-backup');
    assert.ok(b.trips.some((t) => t.name === 'bk-a' && t.trip.trip.title));
    const r = (await call('POST', '/api/restore', { body: { bundle: { ...b, trips: b.trips.filter((t) => t.name === 'bk-a') } } })).json;
    assert.deepEqual(r.restored.map((x) => [x.from, x.to]), [['bk-a', 'bk-a-2']]);
    assert.equal((await call('POST', '/api/restore', { body: { bundle: fixture } })).status, 400);
    const bad = (await call('POST', '/api/restore', { body: { bundle: { kind: 'shiori-studio-backup', trips: [{ name: '../x', trip: fixture }, { name: 'ok-name', trip: 5 }] } } })).json;
    assert.equal(bad.restored.length, 0); assert.equal(bad.skipped.length, 2);
  } finally { await call('DELETE', '/api/trips/bk-a'); await call('DELETE', '/api/trips/bk-a-2'); }
});
test('v3 起動時の自動バックアップ：保存があれば .backup に1日1つ作る（起動の表示にも出る）', async () => {
  const s3 = await startServer();
  try {
    await request(s3, 'PUT', '/api/trips/x1', { body: { trip: fixture } });
    assert.ok(!s3.stdout().includes('自動バックアップ'), '保存がないときは作らない');
  } finally { await s3.stop(); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shiori-bk-'));
  fs.mkdirSync(path.join(tmp, 'd'));
  fs.writeFileSync(path.join(tmp, 'd', 'x1.json'), JSON.stringify(fixture));
  const s4 = await startServer({ env: { SHIORI_STUDIO_DATA: path.join(tmp, 'd') } });
  try {
    await new Promise((r) => setTimeout(r, 200));
    assert.match(s4.stdout(), /今日の自動バックアップ/);
    const files = fs.readdirSync(path.join(tmp, 'd', '.backup'));
    assert.equal(files.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'd', '.backup', files[0]), 'utf8')).count, 1);
  } finally { await s4.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 編集操作（ops.mjs）
test('ops：欄を空にするとキーを消し、空になった入れ物も消す', () => {
  const t = ops.newTrip();
  ops.setField(t, 'trip.rev.version', 'text', 'v1');
  assert.deepEqual(t.trip.rev, { version: 'v1' });
  ops.setField(t, 'trip.rev.version', 'text', '');
  assert.equal(t.trip.rev, undefined);
  ops.setField(t, 'agency.name', 'text', '');
  assert.ok(t.agency, '最上位の入れ物は残す');
  ops.addDay(t, '2030-03-12');
  ops.addSection(t, 'days[0]', 'notes');
  ops.addItem(t, 'days[0].sections[0].items', '');
  ops.setField(t, 'days[0].sections[0].items[0]', 'text', 'あ');
  ops.setField(t, 'days[0].sections[0].items[0]', 'text', '');
  assert.deepEqual(t.days[0].sections[0].items, [''], '配列の要素は消さない');
});
test('ops：座標・数・複数行の読み取り。書式が違えば入れない', () => {
  const t = ops.newTrip();
  assert.equal(ops.setField(t, 'trip.base.at', 'coord', '1.2834, 103.8607'), true);
  assert.deepEqual(t.trip.base.at, [1.2834, 103.8607]);
  assert.equal(ops.setField(t, 'trip.base.at', 'coord', '１．３、１０３．８'), true);
  assert.deepEqual(t.trip.base.at, [1.3, 103.8]);
  assert.equal(ops.setField(t, 'trip.base.at', 'coord', 'オーチャード'), false);
  assert.deepEqual(t.trip.base.at, [1.3, 103.8]);
  assert.equal(ops.setField(t, 'trip.currency.rate', 'num', '113'), true);
  assert.equal(t.trip.currency.rate, 113);
  assert.equal(ops.setField(t, 'trip.currency.rate', 'num', '百十三'), false);
  ops.setField(t, 'trip.brandBar', 'lines', '#111\n\n #222 \n');
  assert.deepEqual(t.trip.brandBar, ['#111', '#222']);
  ops.addDay(t, '2030-03-12');
  ops.setField(t, 'days[0].routeLink.via', 'coords', '1.2, 103.8\n1.4, 103.9');
  assert.deepEqual(t.days[0].routeLink.via, [[1.2, 103.8], [1.4, 103.9]]);
});
test('ops：日程を期間から作る、並べ替え、出典の付け外し', () => {
  const t = ops.newTrip();
  ops.setField(t, 'trip.start', 'date', '2030-03-12');
  ops.setField(t, 'trip.end', 'date', '2030-03-16');
  assert.equal(ops.daysFromRange(t), 5);
  assert.equal(ops.daysFromRange(t), 0, '2回押しても増えない');
  assert.deepEqual(t.days.map((d) => d.label), ['DAY 1', 'DAY 2', 'DAY 3', 'DAY 4', 'DAY 5']);
  ops.addSection(t, 'days[0]', 'timeline');
  ops.addItem(t, 'days[0].sections[0].items', ops.newItem('timeline'));
  ops.addItem(t, 'days[0].sections[0].items', ops.newItem('timeline'));
  ops.setField(t, 'days[0].sections[0].items[0].title', 'text', 'A');
  ops.setField(t, 'days[0].sections[0].items[1].title', 'text', 'B');
  assert.equal(ops.moveAt(t, 'days[0].sections[0].items[1]', -1), 0);
  assert.equal(ops.moveAt(t, 'days[0].sections[0].items[0]', -1), 0, '端では動かない');
  assert.deepEqual(t.days[0].sections[0].items.map((i) => i.title), ['B', 'A']);
  ops.setSrcKind(t, 'days[0].sections[0].items[0].src', 'official', '2030-02-26');
  assert.deepEqual(t.days[0].sections[0].items[0].src, { kind: 'official', ref: '', checked: '2030-02-26' });
  ops.setSrcKind(t, 'days[0].sections[0].items[0].src', 'booking');
  assert.equal(t.days[0].sections[0].items[0].src.checked, '2030-02-26', '種類を変えても確認日は残す');
  ops.setSrcKind(t, 'days[0].sections[0].items[0].src', '');
  assert.equal(t.days[0].sections[0].items[0].src, undefined);
  ops.removeAt(t, 'days[0].sections[0].items[0]');
  assert.equal(t.days[0].sections[0].items.length, 1);
});
test('ops：原文との照合は全角・半角と空白の違いを無視する', () => {
  const d = [{ id: 'a.txt', text: '予約番号：ＲＳ－２２４５\n出発　11:35 発\n' }];
  assert.deepEqual(ops.findLines('RS-2245', d), [{ doc: 'a.txt', line: '予約番号：ＲＳ－２２４５' }]);
  assert.equal(ops.findLines('10:55', d).length, 0);
  const e = [{ id: 'b.txt', text: '集合 19:50\n締切 9:50\n番号 AXQ7RMD9\n' }];
  assert.deepEqual(ops.findLines('9:50', e).map((x) => x.line), ['締切 9:50'], '19:50 の行には当てない');
  assert.equal(ops.findLines('XQ7RMD', e).length, 0, '長い番号の一部には当てない');
  assert.equal(ops.quoteInText('出発 11:35発', d[0].text), true);
  assert.equal(ops.quoteInText('', d[0].text), false);
});
test('ops：取り込みの候補が旅行の期間の外なら知らせる', () => {
  const t = ops.newTrip();
  ops.setField(t, 'trip.start', 'date', '2030-03-12');
  ops.setField(t, 'trip.end', 'date', '2030-03-16');
  const r = ops.mergeProposals(t, [{ date: '2030-04-01', kind: 'timeline', sectionTitle: '手配済みの予定', item: { time: '09:00', title: 'x' } }]);
  assert.deepEqual(r, { added: 1, newDays: ['2030-04-01'], outside: ['2030-04-01'] });
});

const ok = await runAll();
await srv.stop();
process.exit(ok ? 0 : 1);
