#!/usr/bin/env node
// node agency/studio/ui_drive.mjs
// 本物のブラウザ（ヘッドレスの Edge / Chrome）で画面を動かして確かめ、スクリーンショットを agency/studio/shots/ に残す。
// DevTools プロトコルを直接話すので依存はないが、Node 22 以上が要る（組み込みの WebSocket を使う）。
// ブラウザの場所は環境変数 SHIORI_BROWSER で変えられる。AI は「にせ claude」（fake_claude.mjs）で、外には何も送らない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { render } from '../render.mjs';
import { startServer, request, readJson, here, repo } from './testlib.mjs';

const BROWSER = process.env.SHIORI_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SHOTS = path.join(here, 'shots');
const fixture = readJson(path.join(repo, 'agency', 'fixtures', 'sg_trip.json'));
const flightDoc = fs.readFileSync(path.join(repo, 'agency', 'tests', 'docs', 'flight_jp.txt'), 'utf8');
const ADVISE_REPLY = JSON.stringify({ days: [
  { date: '2030-03-12', notes: [{ title: '到着後は時間に余裕を', body: '17:50着のあと、入国審査と荷物の受け取りで時間がかかります。', kind: 'crowd', basis: ['d1.s2.i1'] }] },
  { date: '2030-03-14', notes: [{ title: '帰りのシャトル', body: '最終シャトルは23:45発です。乗り遅れに注意。', kind: 'deadline', basis: ['d3.s1.i8'] }] },
] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Windows の msedge.exe は起動し直して別のプロセスになるので、browser.kill() だけでは子が残る。
 * この一時プロファイルを使うプロセスを、まとめて止める。
 */
function killByProfile(dir) {
  if (process.platform !== 'win32') return;
  const base = path.basename(dir).replace(/[^\w-]/g, '');
  spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${base}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true, timeout: 30000 });
}

if (typeof WebSocket === 'undefined') { console.error('Node 22 以上で実行してください（組み込みの WebSocket が要ります）。'); process.exit(2); }
if (!fs.existsSync(BROWSER)) { console.error('ブラウザが見つかりません：' + BROWSER); process.exit(2); }

// ---------------------------------------------------------------- 準備
const srv = await startServer({ adviseReply: ADVISE_REPLY });
await request(srv, 'PUT', '/api/trips/sg-demo', { body: { trip: fixture } });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiori-edge-'));
const dl = path.join(profile, 'downloads');
fs.mkdirSync(dl);
fs.mkdirSync(SHOTS, { recursive: true });
const browser = spawn(BROWSER, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore', windowsHide: true });

let cdpPort = null;
for (let i = 0; i < 100 && !cdpPort; i++) {
  await sleep(100);
  try { cdpPort = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { /* まだ */ }
}
if (!cdpPort) throw new Error('ブラウザの DevTools につながりません');
const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
const dialogs = [];    // alert / confirm（自動で「はい」を押し、文を記録する）
const problems = [];   // ページの例外と、console の error（CSP 違反もここに出る）
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
  if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params.message); cdp('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); }
  if (m.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push('log: ' + m.params.entry.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
};
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable');
await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + '\n  in: ' + expr.slice(0, 200));
  return r.result.value;
}
async function until(expr, what, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(`!!(${expr})`)) return; await sleep(80); }
  throw new Error('待っても起きなかった：' + what);
}
async function open(query = '', hash = '') {
  await cdp('Page.navigate', { url: 'about:blank' });      // 同じページの # だけの移動にならないよう、いったん離れる
  await sleep(100);
  await cdp('Page.navigate', { url: `${srv.base}/?t=${srv.token}${query}${hash}` });
  await until(`document.documentElement.dataset.ready === '1'`, '画面の準備');
  await sleep(350);
}
/** 本物のマウスのクリック（要素の真ん中）。隠れた要素・無効なボタンは押せない。 */
async function click(sel) {
  const box = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; })()`);
  if (!box || !box.w) throw new Error('押す相手が見つからない：' + sel);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(60);
}
/** 欄を押して、キーボードから入れるのと同じ経路で文字を入れる。 */
async function type(sel, text) {
  await click(sel);
  await ev(`document.activeElement.select && document.activeElement.select()`);
  await cdp('Input.insertText', { text });
  await sleep(30);
}
/** 日付の欄・選択肢は、値を入れて input イベントを起こす（キー入力の再現はしない）。 */
const setValue = (sel, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const badge = () => text('#hCheck');
async function shot(name) {
  await sleep(500);
  const r = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
}
const P = (p) => `[data-path="${p}"]`;

const results = [];
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ok   ' + name); }
  catch (e) { results.push({ name, ok: false, error: String(e.message) }); console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 3).join('\n       ')); }
}

// ---------------------------------------------------------------- 画面を動かす
try {
  await open();
  await step('開いた直後：ローカルのみ。取り込みの既定は「AIを使わない」で、AI のボタンは出ていない', async () => {
    assert.match(await text('#hNet'), /外部送信：なし/);
    await click('[data-pane="import"]');
    assert.equal(await ev(`document.querySelector('input[name=impmode][value=local]').checked`), true);
    assert.equal(await ev(`document.querySelector('input[name=impmode][value=ai]').checked`), false);
    assert.equal(await ev(`!!document.querySelector('[data-act="import-run"]')`), false);
    assert.equal(await ev(`!!document.querySelector('[data-ui="imp.consent"]')`), false);
  });
  await step('render.mjs をブラウザがそのまま読み込めている（サーバーで描く予備は使っていない）', async () => {
    assert.equal(await ev(`(async () => typeof (await import('/render.mjs?t=${srv.token}')).render)()`), 'function');
  });
  await step('基本を入れて「日程を作る」→ 5 日分のタブができる', async () => {
    await click('[data-pane="basics"]');
    await type(P('agency.name'), 'テスト旅行社');
    await type(P('trip.title'), 'シンガポール 5日間');
    await setValue(P('trip.start'), '2030-03-12');
    await setValue(P('trip.end'), '2030-03-16');
    await click('[data-act="days-from-range"]');
    assert.equal(await ev(`document.querySelectorAll('.daytab[data-day]').length`), 6);      // 5 日 + 共通メモ
    assert.equal(await ev(`__studio.trip.days.length`), 5);
    assert.equal(await ev(`__studio.trip.agency.name`), 'テスト旅行社');
  });
  await step('タイムラインに時刻つきの予定を足す → 右のプレビューに出て、上の件数が「エラー 1」になる', async () => {
    await setValue('#newKind', 'timeline');
    await click('[data-act="sec-add"]');
    await click('[data-act="item-add"][data-list="days[0].sections[0].items"]');
    await type(P('days[0].sections[0].items[0].time'), '11:35');
    await type(P('days[0].sections[0].items[0].title'), 'XS305 羽田空港 発');
    await until(`/エラー 1/.test(document.querySelector('#hCheck').textContent)`, 'エラー 1 の表示');
    const srcdoc = await ev(`document.querySelector('#preview').srcdoc`);
    assert.ok(srcdoc.includes('XS305 羽田空港 発') && srcdoc.includes('11:35'));
    assert.equal(await ev(`document.querySelector('#steps .cnt')?.textContent`), '1');
    assert.equal(await ev(`!!document.querySelector('.item.has-err')`), true, 'エラーのある項目に赤い印');
  });
  await step('上の件数を押す → チェックの一覧。行を押す → その項目の「出典」の欄にカーソルが移る', async () => {
    await click('#hCheck');
    assert.equal(await ev(`document.querySelectorAll('.issue.e').length`), 1);
    assert.match(await text('.issue.e'), /1日目.*時刻（11:35）があるのに、出典がありません/);
    await click('.issue.e');
    assert.equal(await ev(`__studio.pane`), 'days');
    assert.equal(await ev(`document.activeElement.dataset.path`), 'days[0].sections[0].items[0].src.kind');
  });
  await step('出典を「予約」にして確認先を入れる → 「エラー 0」になる', async () => {
    await setValue(P('days[0].sections[0].items[0].src.kind'), 'booking');
    await type(P('days[0].sections[0].items[0].src.ref'), '航空券の予約確認');
    await until(`/エラー 0/.test(document.querySelector('#hCheck').textContent)`, 'エラー 0 の表示');
    assert.deepEqual(await ev(`Object.keys(__studio.trip.days[0].sections[0].items[0].src)`), ['kind', 'ref', 'checked']);
  });
  await step('並べ替えと削除：項目を足して上へ動かし、消す', async () => {
    await click('[data-act="item-add"][data-list="days[0].sections[0].items"]');
    await type(P('days[0].sections[0].items[1].title'), '朝食');
    await click('[data-act="mv"][data-path="days[0].sections[0].items[1]"][data-delta="-1"]');
    assert.deepEqual(await ev(`__studio.trip.days[0].sections[0].items.map(i => i.title)`), ['朝食', 'XS305 羽田空港 発']);
    await click('[data-act="rm"][data-path="days[0].sections[0].items[0]"]');
    assert.deepEqual(await ev(`__studio.trip.days[0].sections[0].items.map(i => i.title)`), ['XS305 羽田空港 発']);
  });
  await step('ローカルのみの取り込み：手で入れた時刻と予約番号の行を原文から探す。claude は呼ばれない', async () => {
    await click('[data-pane="import"]');
    await type('[data-ui="imp.docs[0].id"]', 'flight_jp.txt');
    await setValue('[data-ui="imp.docs[0].text"]', flightDoc);
    await click('#manualbox > summary');                       // v3：手で入れる欄は、たたんだ「読めなかった項目を手で入れる」の中
    await setValue('[data-ui="imp.manual.date"]', '2030-03-12');
    await type('[data-ui="imp.manual.time"]', '10:35');
    await type('[data-ui="imp.manual.title"]', '搭乗手続きの締切');
    await type('[data-ui="imp.manual.ref"]', 'XQ7RMD');
    await click('[data-act="manual-add"]');
    assert.equal(await ev(`__studio.imp.proposals.length`), 1);
    const q = await ev(`__studio.imp.proposals[0].quotes.map(q => q.quote)`);
    assert.ok(q.some((x) => x.includes('10:35')) && q.some((x) => x.includes('XQ7RMD')), JSON.stringify(q));
    assert.equal(await ev(`document.querySelectorAll('blockquote.q').length`), 2);
    // 原文にない値は赤く知らせる
    await setValue('[data-ui="imp.manual.date"]', '2030-03-12');
    await type('[data-ui="imp.manual.time"]', '11:11');
    await type('[data-ui="imp.manual.title"]', 'わざと間違えた時刻');
    await click('[data-act="manual-add"]');
    assert.deepEqual(await ev(`__studio.imp.proposals[1].missing`), ['11:11']);
    await click('[data-act="prop-rm"][data-i="1"]');
    await click('[data-act="prop-apply"]');
    assert.equal(await ev(`__studio.trip.days[0].sections.at(-1).title`), '手配済みの予定');
    assert.equal(srv.calls().length, 0);
  });
  await step('AI で読み取る：同意のチェックを入れるまでボタンは押せない。押しても送られない', async () => {
    await click('input[name=impmode][value=ai]');
    assert.equal(await ev(`document.querySelector('[data-act="import-run"]').disabled`), true);
    assert.equal(await ev(`document.querySelector('[data-ui="imp.consent"]').checked`), false);
    assert.match(await text('.consent label'), /予約確認書の内容がAnthropicのサーバーに送られます/);
    await ev(`document.querySelector('[data-act="import-run"]').click()`);     // 無効なボタンを無理に押す
    await sleep(300);
    assert.equal(srv.calls().length, 0);
    assert.match(await text('#hNet'), /外部送信：なし/);
  });
  await step('同意して読み取る → claude を1回だけ呼ぶ。候補に原文の引用が付き、作り話の代金は出ない', async () => {
    await click('[data-ui="imp.consent"]');
    assert.match(await text('#hNet'), /同意済み/);
    assert.equal(await ev(`document.querySelector('[data-act="import-run"]').disabled`), false);
    await click('[data-act="import-run"]');
    await until(`__studio.imp.busy === false && __studio.imp.proposals.length > 0`, '読み取りの完了', 20000);
    assert.equal(srv.calls().length, 1);
    assert.ok(await ev(`__studio.imp.proposals.length`) >= 4);
    assert.ok(await ev(`document.querySelectorAll('blockquote.q:not(.ng)').length`) >= 3);
    assert.equal(await ev(`document.querySelectorAll('blockquote.q.ng').length`), 0);
    assert.ok(!(await ev(`document.querySelector('#editor').textContent`)).includes('186,400'));
    assert.match(await ev(`document.querySelector('.msg.warn')?.textContent || ''`), /捨てた値 1 件/);
    await ev(`document.querySelector('#editor').scrollTop = 0`);
  });
  await shot('02_import_ai_consent.png');
  await step('1件だけ外して日程に入れる → 外した候補は入らない', async () => {
    const n = await ev(`__studio.imp.proposals.length`);
    await click('[data-ui="imp.proposals[0].accept"]');
    const first = await ev(`__studio.imp.proposals[0].item.title`);
    await click('[data-act="prop-apply"]');
    assert.equal(await ev(`__studio.imp.proposals.length`), 1);
    assert.ok(!(await ev(`JSON.stringify(__studio.trip.days)`)).includes(JSON.stringify(first).slice(1, -1)) || n === 1);
    await until(`/エラー 0/.test(document.querySelector('#hCheck').textContent)`, '取り込み後もエラー 0');
  });
  await step('ページを開き直すと、同意は外れ、取り込みは「ローカルのみ」に戻る', async () => {
    await open('', '#import');
    assert.equal(await ev(`__studio.imp.mode`), 'local');
    assert.equal(await ev(`__studio.imp.consent`), false);
    assert.equal(await ev(`__studio.adv.consent`), false);
    assert.match(await text('#hNet'), /外部送信：なし/);
  });

  await open('&open=sg-demo', '#days');
  await step('保存したしおりを開く：日程の編集欄と、スマホ幅のプレビューが並ぶ', async () => {
    assert.equal(await ev(`__studio.trip.days.length`), 5);
    assert.equal(await ev(`document.querySelectorAll('details.sec').length`), 6);
    await until(`/エラー \\d+/.test(document.querySelector('#hCheck').textContent)`, '件数の表示');
    assert.ok((await ev(`document.querySelector('#preview').srcdoc`)).includes('Hotel Sample Orchard'));
    assert.equal(await ev(`document.querySelector('#preview').getBoundingClientRect().width`), 390);
  });
  await shot('01_days_editor.png');
  await step('チェックの一覧：件数は validate() と同じ。行を押すと、別の日のその欄へ移る', async () => {
    await click('#hCheck');
    const want = (await request(srv, 'POST', '/api/validate', { body: { trip: fixture } })).json;
    assert.equal(await ev(`document.querySelectorAll('.issue.e').length`), want.errors.length);
    assert.equal(await ev(`document.querySelectorAll('.issue.w').length`), want.warnings.length);
    assert.equal(await badge(), `チェック：エラー ${want.errors.length}・注意 ${want.warnings.length}`);
  });
  await shot('03_check_panel.png');
  await step('（つづき）最後のエラーを押す → 5日目のその項目へ', async () => {
    const last = await ev(`[...document.querySelectorAll('.issue.e')].at(-1).dataset.path`);
    await click(`.issue.e[data-path="${last}"]`);
    const m = /^days\[(\d+)\]/.exec(last);
    assert.equal(await ev(`__studio.day`), Number(m[1]));
    assert.ok((await ev(`document.activeElement.dataset.path || ''`)).startsWith(last), `focus=${await ev(`document.activeElement.dataset.path`)} want=${last}`);
    await sleep(900);                                   // なめらかなスクロールが終わるのを待つ
    assert.equal(await ev(`(() => { const r = document.activeElement.getBoundingClientRect(); return r.top > 50 && r.bottom < innerHeight; })()`), true, '見える位置にある');
  });
  await step('座標のないピンを足しても画面は止まらない：番号は続きが入り、座標が空だと項目の横にエラーが出る', async () => {
    await click('[data-act="item-add"][data-list="days[4].map.pins"]');
    assert.equal(await ev(`__studio.trip.days[4].map.pins[4].n`), '5');
    await until(`document.querySelector('.item[data-anchor="days[4].map.pins[4]"] .inlmsg.e')`, '項目の横のエラー');
    assert.match(await text('.item[data-anchor="days[4].map.pins[4]"] .inlmsg.e'), /座標が空/);
    assert.ok((await ev(`document.querySelector('#preview').srcdoc`)).includes('JEWEL'));
    await click('[data-act="rm"][data-path="days[4].map.pins[4]"]');
    await until(`!document.querySelector('.item[data-anchor="days[4].map.pins[4]"]')`, 'ピンが消える');
  });
  await step('AI メモ：同意するまで押せない → 同意して作る → 「要確認」は最初は外れている → 採用分だけ入る', async () => {
    const before = srv.calls().length;
    await click('[data-pane="advise"]');
    assert.equal(await ev(`document.querySelector('[data-act="advise-run"]').disabled`), true);
    await click('[data-ui="adv.consent"]');
    await click('[data-act="advise-run"]');
    await until(`__studio.adv.busy === false && __studio.adv.advice`, 'メモの完成', 20000);
    assert.equal(srv.calls().length, before + 1);
    assert.deepEqual(await ev(`[...document.querySelectorAll('[data-pick]')].map(c => c.checked)`), [true, false]);
    assert.equal(await ev(`document.querySelectorAll('.tag.ng').length`), 1);
    assert.match(await ev(`document.querySelector('#editor').textContent`), /手配データで確かめられない値：23:45/);
    await click('[data-act="advise-apply"]');
    await until(`__studio.adv.advice === null`, 'メモの反映');
    assert.equal(await ev(`__studio.trip.days[0].sections.at(-1).title`), 'この日のメモ');
    assert.equal(await ev(`__studio.trip.days[2].sections.some(s => s.title === 'この日のメモ')`), false);
    assert.equal(srv.calls().length, before + 1);
  });

  await open('&open=sg-demo', '#export');
  await step('書き出し：エラーが残っていると押せない → 承知のチェックで押せる → 落ちた HTML は render() と同じ', async () => {
    await until(`/エラー \\d+/.test(document.querySelector('#hCheck').textContent)`, '件数の表示');
    await sleep(300);
    assert.equal(await ev(`document.querySelector('[data-act="export-html"]').disabled`), true);
    await click('[data-ui="exp.force"]');
    await click('[data-act="export-html"]');
    const file = path.join(dl, 'sg-demo.html');
    for (let i = 0; i < 50 && !fs.existsSync(file); i++) await sleep(100);
    assert.equal(fs.readFileSync(file, 'utf8'), render(fixture));
    await click('[data-act="save-json"]');
    const jf = path.join(dl, 'sg-demo.json');
    for (let i = 0; i < 50 && !fs.existsSync(jf); i++) await sleep(100);
    assert.deepEqual(JSON.parse(fs.readFileSync(jf, 'utf8')), fixture);
  });
  await step('この PC に保存 → 一覧に出る → サーバーのフォルダにファイルができる', async () => {
    await type('[data-ui="name"]', 'sg-copy');
    await click('[data-act="save-server"]');
    await until(`[...document.querySelectorAll('table.saved td:first-child')].some(td => td.textContent === 'sg-copy')`, '一覧への追加');
    assert.deepEqual(readJson(path.join(srv.dataDir, 'sg-copy.json')), fixture);
  });
  // ---------------------------------------------------------------- v2
  await open('&open=sg-demo', '#days');
  const P5 = 'days[4].sections[0].items';
  const errCount = () => ev(`__studio.issues.errors.length`);
  await step('v2：点検のエラーが、その項目のすぐ横に出る。日のタブとセクションに件数。押すとその欄へ', async () => {
    await click('[data-act="day"][data-day="4"]');
    await until(`document.querySelector('.item[data-anchor="${P5}[0]"] .inl .inlmsg.e')`, '項目の横のエラー');
    assert.match(await text(`.item[data-anchor="${P5}[0]"] .inlmsg.e`), /時刻（10:00）があるのに、出典がありません/);
    assert.ok(await ev(`!!document.querySelector('.daytab[data-day="4"] .cnt')`), '5日目のタブに件数');
    assert.ok(await ev(`!!document.querySelector('details.sec[data-anchor="days[4].sections[0]"] summary .cnt')`), 'セクションの見出しに件数');
    await click(`.item[data-anchor="${P5}[0]"] .inlmsg.e`);
    assert.equal(await ev(`document.activeElement.dataset.path`), `${P5}[0].src.kind`);
  });
  await shot('04_v2_inline_issues.png');
  await step('v2：出典帳から出典を付ける → kind/ref/checked がそのまま入り、エラーが1つ減る（AI の出典は「未確認」の注意で残る）', async () => {
    const before = await errCount();
    // 確かめていない値なので、出典帳の中の「AI（未確認）」を選ぶ（予約や公式の出典を作らない）
    const opt = await ev(`[...document.querySelector('[data-srcpick="${P5}[1].src"]').options].find(o => /^AI/.test(o.textContent))?.value`);
    assert.ok(opt !== undefined, '出典帳に AI（未確認）の候補がある');
    await setValue(`[data-srcpick="${P5}[1].src"]`, opt);
    const src = await ev(`__studio.trip.days[4].sections[0].items[1].src`);
    assert.deepEqual(Object.keys(src), ['kind', 'ref', 'checked']);
    assert.equal(src.kind, 'ai');
    await until(`document.querySelector('.item[data-anchor="${P5}[1]"] .inlmsg.w')`, '未確認の注意');
    await until(`__studio.issues.errors.length === ${before - 1}`, 'エラーが1つ減る');
    assert.equal(await ev(`!!document.querySelector('.item[data-anchor="${P5}[1]"] .inlmsg.e')`), false);
  });
  await step('v2：「予定・見積もり」は自動では付かない。理由と確認のチェックがそろうまで確定できない', async () => {
    const before = await errCount();
    assert.equal(await ev(`__studio.trip.days.some(d => d.sections.some(s => (s.items || []).some(i => i && i.planned)))`), false);
    await click(`[data-act="planned-ask"][data-path="${P5}[0]"]`);
    await until(`document.querySelector('.askbox')`, '確認の欄');
    assert.equal(await ev(`document.querySelector('[data-act="planned-ok"]').disabled`), true);
    assert.match(await text('.askbox ul'), /乗り物の時刻に見えます/);   // 「駅」があるので注意が出る
    await type('[data-ui="ask.note"]', 'ホテルを出る時刻はお客様と決めた予定');
    assert.equal(await ev(`document.querySelector('[data-act="planned-ok"]').disabled`), true, 'チェックがまだ');
    assert.equal(await ev(`__studio.trip.days[4].sections[0].items[0].planned`), undefined);
  });
  await shot('05_v2_planned_confirm.png');
  await step('v2：（つづき）確認のチェック → 確定 → planned と理由が入り、その行のエラーが消える。取り消すと戻る', async () => {
    const before = await errCount();
    await click('[data-ui="ask.sure"]');
    assert.equal(await ev(`document.querySelector('[data-act="planned-ok"]').disabled`), false);
    await click('[data-act="planned-ok"]');
    const it = await ev(`__studio.trip.days[4].sections[0].items[0]`);
    assert.equal(it.planned, true);
    assert.equal(it.plannedNote, 'ホテルを出る時刻はお客様と決めた予定');
    assert.match(it.plannedChecked, /^\d{4}-\d{2}-\d{2}$/);
    await until(`__studio.issues.errors.length === ${before - 1}`, 'その行のエラーが消える');
    assert.ok(await ev(`!!document.querySelector('.item[data-anchor="${P5}[0]"] .planned')`));
    await click('[data-act="dup"][data-path="' + P5 + '[0]"]');
    assert.equal(await ev(`__studio.trip.days[4].sections[0].items[1].planned`), undefined, '複製には引き継がない');
    await click('[data-act="rm"][data-path="' + P5 + '[1]"]');
    await click('#hCheck');
    assert.match(await text('#editor'), /予定・見積もりとして扱っている行（1 件）/);
    await click('[data-act="pane"][data-pane="days"]');
    await click(`[data-act="planned-off"][data-path="${P5}[0]"]`);
    assert.equal(await ev(`'planned' in __studio.trip.days[4].sections[0].items[0]`), false);
    await until(`__studio.issues.errors.length === ${before}`, 'エラーが戻る');
  });
  await step('v2：自動保存の下書きはサーバーのフォルダに1つ。開き直すと「下書きを開く／捨てる」が出る', async () => {
    await until(`!!__studio.draftSavedAt`, '下書きの保存', 6000);
    assert.ok(fs.existsSync(path.join(srv.dataDir, '.autosave.json')));
    await open('', '#days');
    await until(`document.querySelector('[data-act="draft-restore"]')`, '下書きの案内');
    await click('[data-act="draft-restore"]');
    assert.equal(await ev(`__studio.trip.days.length`), 5);
    assert.equal(await ev(`__studio.trip.days[4].sections[0].items[1].src.kind`) !== undefined, true, '出典帳で付けた出典が残っている');
    await open('', '#days');
    await click('[data-act="draft-discard"]');
    await sleep(300);
    assert.ok(!fs.existsSync(path.join(srv.dataDir, '.autosave.json')));
  });
  // ---------------------------------------------------------------- v3
  const docs2 = (f) => fs.readFileSync(path.join(repo, 'agency', 'tests', 'docs2', f), 'utf8');
  await step('v3：予約確認メールを「この PC の中で読み取る」→ 候補に原文の行。変更前の時刻は出ない。claude は呼ばれない', async () => {
    const calls = srv.calls().length;
    await open('', '#import');
    await click('[data-act="new-trip"]').catch(() => {});
    await ev(`__studio.imp.docs = [{ id: 'flight_dom_jp.txt', text: ${JSON.stringify(docs2('flight_dom_jp.txt'))} }, { id: 'change_flight_jp.txt', text: ${JSON.stringify(docs2('change_flight_jp.txt'))} }]; document.querySelector('[data-act="pane"][data-pane="import"]').click()`);
    await click('[data-act="import-local"]');
    await until(`__studio.imp.proposals.length > 0`, '候補');
    const props = await ev(`__studio.imp.proposals.map(p => ({ t: p.item.time || '', title: p.item.title, src: p.item.src.kind, q: p.quotes.length }))`);
    assert.ok(props.every((p) => p.src === 'booking'));
    assert.ok(props.some((p) => p.t === '18:50') && !props.some((p) => p.t === '18:20'), JSON.stringify(props));
    assert.ok(props.some((p) => p.q > 0));
    assert.match(await text('#editor'), /この PC の中での読み取り/);
    await click('[data-act="prop-apply"]');
    await until(`__studio.trip.days.length === 2`, '日ができる');
    assert.equal(srv.calls().length, calls);
    await shot('09_v3_local_read.png');
  });
  await step('v3：日程表（タブ区切り）を貼る → 表を読む → 読めない行は理由つき → 入れると日ごとの予定になる', async () => {
    await open('', '#import');
    await setValue('[data-ui="imp.sheet.text"]', '日付\t時刻\t内容\t補足\n2026/10/5\t8:30\t集合\tロビー\n\t\t散策\t\n2026/10/6\t9:00\t出発\t\n2026/10/xx\t9:00\t変\t');
    await click('[data-act="sheet-read"]');
    assert.match(await text('#editor'), /読めた行 3・読めなかった行 1/);
    await click('[data-act="sheet-apply"]');
    await until(`__studio.trip.days.length === 2 && __studio.trip.days.every(d => d.sections.some(s => s.title === '予定'))`, '予定のセクション');
    assert.equal(await ev(`JSON.stringify(__studio.trip).includes('"planned"')`), false);
  });
  await step('v3：まとめて貼り付け（タイムライン）→ 読めた行だけ入り、読めない行は理由が出る', async () => {
    await click('[data-act="pane"][data-pane="days"]');
    await click('[data-act="bulk-open"][data-target="timeline"]');
    await setValue('[data-ui="bulk.text"]', '15:00 宿に到着 / 荷物を置く\n★18:30 夕食\n99:99 だめ');
    await click('[data-act="bulk-apply"]');
    assert.match(await text('.bulk'), /2 件を入れました/);
    assert.match(await text('.bulk'), /ありえない値/);
  });
  await step('v3：保存の一覧を探す → 複製 → 新しい出発日 → 日付がずれ、前のお客様の予約は「未確認・前回の写し」になる', async () => {
    await open('', '#export');
    await until(`document.querySelector('[data-act="copy-open"][data-name="sg-demo"]')`, '一覧');
    await type('[data-ui="exp.q"]', 'シンガポール');
    assert.ok(await ev(`!!document.querySelector('[data-act="copy-open"][data-name="sg-demo"]')`));
    await click('[data-act="copy-open"][data-name="sg-demo"]');
    await setValue('[data-ui="exp.copy.newStart"]', '2030-04-16');
    await click('[data-act="copy-run"]');
    await until(`__studio.pane === 'import' && __studio.copyInfo`, '複製');
    assert.equal(await ev(`__studio.trip.trip.start`), '2030-04-16');
    assert.equal(await ev(`__studio.trip.days[0].sections[0].items[0].src.kind`), 'ai');
    assert.match(await text('#editor'), /前のお客様の予約番号が残っている文が 3 か所/);
    await shot('10_v3_copy_previous.png');
  });
  await step('v3：書き出し → 保存先と次にすること・社内の置き場所の案内、お客様への渡し方、この PC の中で作る QR コード', async () => {
    await click('[data-act="pane"][data-pane="export"]');
    await click('[data-ui="exp.force"]').catch(() => {});
    await click('[data-act="export-html"]');
    await until(`__studio.exp.lastHtml`, '書き出し');
    // 利用者の声（保存先が分からなかった）への対応：書き出しの直後に、保存先・次にすること・社内の置き場所が出る
    const ex = await text('#exported');
    for (const w of ['ダウンロード', 'メールに添付', 'QR コード', '送付済み', '共有フォルダ・クラウドには置かない']) assert.ok(ex.includes(w), w);
    await type('[data-ui="exp.qrText"]', 'https://www.example.co.jp/shiori/x7k2.html');
    await until(`document.querySelector('.qrbox svg')`, 'QR コード');
    assert.equal(await ev(`document.activeElement.dataset.ui`), 'exp.qrText', '打っている欄から外れない');
    assert.match(await text('#editor'), /メールに添付/);
    await shot('11_v3_distribute_qr.png');
  });
  await step('v3：ごみ箱へ → ごみ箱から戻す', async () => {
    await open('', '#export');
    await until(`document.querySelector('[data-act="del-server"][data-name="sg-copy"]')`, '一覧');
    await click('[data-act="del-server"][data-name="sg-copy"]');
    await until(`!document.querySelector('[data-act="del-server"][data-name="sg-copy"]')`, 'ごみ箱へ');
    await click('[data-act="trash-open"]');
    await until(`document.querySelector('[data-act="trash-restore"]')`, 'ごみ箱');
    await click('[data-act="trash-restore"]');
    await until(`document.querySelector('[data-act="del-server"][data-name="sg-copy"]')`, '戻った');
  });
  await step('ページの例外・console のエラー・CSP 違反が1件もない', async () => {
    assert.deepEqual(problems, []);
  });
} finally {
  try { ws.close(); } catch { /* 閉じられなくても進む */ }
  browser.kill();
  killByProfile(profile);
  await srv.stop();
  await sleep(1000);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { console.log('一時プロファイルを消せませんでした：' + profile); }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed, ${results.length} total（にせ claude の呼び出し：取り込み 1 回・メモ 1 回のはず）`);
fs.writeFileSync(path.join(here, 'standin', 'ui_drive_result.json'), JSON.stringify({ node: process.version, browser: path.basename(BROWSER), results }, null, 2) + '\n');
process.exit(failed.length ? 1 : 0);
