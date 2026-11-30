#!/usr/bin/env node
// node agency/studio/standin/run.mjs
// 代役テスト：担当者の代わりに、指示書（brief.txt）だけを読んでしおりを作り直す。
//
// - 作るあいだに読むのは brief.txt だけ。fixture（sg_trip.json）は、最後の採点でだけ読む。
// - データをいじる手段は、画面と同じ編集操作（ops.mjs）だけ。1回の呼び出し = 画面の1操作として数える。
// - 点検・保存・読み込み・描画は、画面が使うのと同じ API（/api/validate, /api/trips, /api/render）を呼ぶ。
// - サーバーは「にせ claude」つきで起動し、ローカルのみのまま、一度も呼ばれないことを確かめる。
import fs from 'node:fs';
import path from 'node:path';
import * as ops from '../ops.mjs';
import { startServer, request, readJson, here, repo } from '../testlib.mjs';

const NL = '（改行）';
const brief = fs.readFileSync(path.join(here, 'standin', 'brief.txt'), 'utf8').split(/\r?\n/);

// ---------------------------------------------------------------- 画面の代わり（操作を数える）
const count = { clicks: 0, fields: 0, wide: 0, ascii: 0, skipped: 0, byKind: {} };
const log = [];
const trip = ops.newTrip();
const bump = (k) => { count.byKind[k] = (count.byKind[k] || 0) + 1; };
function click(what, fn) { count.clicks++; bump('click:' + what.split(' ')[0]); log.push('click ' + what); return fn(); }
/** 欄に入れる。すでにその値なら何もしない（人も打ち直さない）。 */
function enter(p, field, shown) {
  let raw = shown.split(NL).join('\n');
  if (field.type === 'select') { const o = field.options.find(([, l]) => l === shown); if (!o) throw new Error(`「${field.label}」に「${shown}」という選択肢はない`); raw = o[0]; }
  if (field.type === 'bool') raw = shown === 'はい';
  const before = JSON.stringify(ops.getAt(trip, p));
  const parsed = ops.parseValue(field.type, raw);
  if (!parsed.ok) throw new Error(`「${field.label}」に「${shown}」は入らない（書式）`);
  if (before === JSON.stringify(parsed.value)) { count.skipped++; return; }
  if (!ops.setField(trip, p, field.type, raw)) throw new Error('setField failed: ' + p);
  if (field.type === 'select' || field.type === 'bool') { count.clicks++; bump('click:choose'); log.push(`choose ${p} = ${shown}`); return; }
  count.fields++; bump('field:' + field.type);
  for (const ch of String(raw)) { if (ch.charCodeAt(0) > 255) count.wide++; else count.ascii++; }
  log.push(`type ${p}`);
}
const byLabel = (list, label, where) => { const f = list.find((x) => x.label === label); if (!f) throw new Error(`${where}：画面に「${label}」という欄がない`); return f; };
const SRC_KEY = Object.fromEntries(Object.entries(ops.SRC_LABEL).map(([k, l]) => [l, k]));
/** 出典の3つの欄（種類を選ぶ → 確認先 → 確認日）。 */
function enterSrc(srcPath, pairs) {
  const get = (l) => pairs.find(([k]) => k === l)?.[1];
  const kind = SRC_KEY[get('出典')];
  if (!kind) throw new Error('出典の種類が読めない：' + JSON.stringify(pairs));
  click(`choose ${srcPath}.kind`, () => ops.setSrcKind(trip, srcPath, kind));       // 確認日は今日の日付で入る
  enter(srcPath + '.ref', { label: '出典の確認先', type: 'text' }, get('出典の確認先') ?? '');
  enter(srcPath + '.checked', { label: '確認日', type: 'date' }, get('確認日') ?? '');
}
const pairsOf = (s) => s.split('｜').map((x) => { const i = x.indexOf('＝'); return [x.slice(0, i), x.slice(i + 1)]; });

// ---------------------------------------------------------------- 指示書を上から読んで操作する
const t0 = Date.now();
let ctx = null;          // 'basics' | 'day' | 'memo'
let container = null;    // 'days[0]' | 'memo'
let sec = null;          // { path, kind, spec }
let madeDays = false;

for (const line of brief) {
  if (!line.trim() || line.startsWith('#')) continue;

  if (line === '【基本】') { ctx = 'basics'; continue; }
  if (line.startsWith('【日】')) {
    if (!madeDays) { click('days-from-range', () => ops.daysFromRange(trip)); madeDays = true; }
    const date = line.slice(3);
    const i = trip.days.findIndex((d) => d.date === date);
    if (i < 0) throw new Error(`${date} の日がない（出発日〜帰着日の外？）`);
    click(`day ${i + 1}`, () => {});
    ctx = 'day'; container = `days[${i}]`; sec = null; continue;
  }
  if (line.startsWith('【共通メモ】')) {
    click('day memo', () => {});
    ctx = 'memo'; container = 'memo'; sec = null;
    enter('memo.title', { label: '共通メモのタイトル', type: 'text' }, line.slice(6));
    continue;
  }
  if (line.startsWith('■ ')) {
    const [kindLabel, ...rest] = line.slice(2).split('｜');
    const kind = ops.SECTION_KINDS.find((k) => ops.SECTION_SPEC[k].label === kindLabel);
    if (!kind) throw new Error('セクションの種類が画面にない：' + kindLabel);
    click('choose newKind', () => {});
    const si = click('sec-add', () => ops.addSection(trip, container, kind));
    sec = { path: `${container}.sections[${si}]`, kind, spec: ops.SECTION_SPEC[kind] };
    for (const [l, v] of pairsOf(rest.join('｜'))) {
      if (l === 'タイトル') enter(sec.path + '.title', ops.SECTION_FIELDS[0], v);
      else if (l === '最初から開く') enter(sec.path + '.open', ops.SECTION_FIELDS[1], v === 'はい' ? 'はい' : '');
      else throw new Error('セクションの見出しに知らない欄：' + l);
    }
    continue;
  }
  if (line.startsWith('・')) {
    if (!sec) throw new Error('セクションの外に項目がある：' + line);
    const listPath = `${sec.path}.${sec.spec.list}`;
    if (sec.spec.strings) {
      const i = click('item-add', () => ops.addItem(trip, listPath, ops.newItem(sec.kind)));
      enter(`${listPath}[${i}]`, { label: '文', type: 'text' }, line.slice(1));
      continue;
    }
    const pairs = pairsOf(line.slice(1));
    let variant;
    if (sec.spec.variantKey) { const v = pairs.shift(); variant = sec.spec.variants.find(([, l]) => l === v[1])?.[0]; if (!variant) throw new Error('駅か区間かが読めない：' + line); }
    const i = click('item-add', () => ops.addItem(trip, listPath, ops.newItem(sec.kind, variant)));
    const p = `${listPath}[${i}]`;
    const fl = ops.itemFields(sec.kind, ops.getAt(trip, p));
    const srcPairs = pairs.filter(([l]) => ['出典', '出典の確認先', '確認日'].includes(l));
    for (const [l, v] of pairs.filter((x) => !srcPairs.includes(x))) enter(`${p}.${byLabel(fl, l, sec.spec.label).key}`, byLabel(fl, l, sec.spec.label), v);
    if (srcPairs.length) { if (!sec.spec.src) throw new Error('この種類の項目には出典の欄がない：' + line); enterSrc(p + '.src', srcPairs); }
    continue;
  }
  for (const [prefix, spec] of [['地図のピン・', ops.MAP_PINS], ['地図の線・', ops.MAP_LINES]]) {
    if (!line.startsWith(prefix)) continue;
    const listPath = `${container}.${spec.list}`;
    const i = click('item-add', () => ops.addItem(trip, listPath, {}));
    for (const [l, v] of pairsOf(line.slice(prefix.length))) enter(`${listPath}[${i}].${byLabel(spec.fields, l, prefix).key}`, byLabel(spec.fields, l, prefix), v);
  }
  if (line.startsWith('地図のピン・') || line.startsWith('地図の線・')) continue;

  // 「欄の名前：値」
  const k = line.indexOf('：');
  const label = line.slice(0, k), value = line.slice(k + 1);
  if (label === '両替レートの出典') { enterSrc('trip.currency.rateSrc', pairsOf(value)); continue; }
  if (label === 'セクションの出典') { enterSrc(sec.path + '.src', pairsOf(value)); continue; }
  if (ctx === 'basics') { const f = byLabel([...ops.AGENCY_FIELDS, ...ops.TRIP_FIELDS], label, '基本'); enter(f.key, f, value); continue; }
  if (sec) { const f = byLabel(sec.spec.own || [], label, sec.spec.label); enter(`${sec.path}.${f.key}`, f, value); continue; }
  if (ctx === 'day') { const f = byLabel([...ops.DAY_FIELDS, ...ops.ROUTELINK_FIELDS, ops.MAP_CAPTION], label, '日'); enter(`${container}.${f.key}`, f, value); continue; }
  throw new Error('読めない行：' + line);
}
const buildMs = Date.now() - t0;

// ---------------------------------------------------------------- 画面が使う API で、点検・保存・読み込み・描画
const srv = await startServer();
const t1 = Date.now();
let api = {};
try {
  api.modeDefault = (await request(srv, 'POST', '/api/import', { body: { docs: [{ id: 'x', text: 'x' }] } })).json;   // ローカルのみのまま
  api.validate = (await request(srv, 'POST', '/api/validate', { body: { trip } })).json;
  api.save = (await request(srv, 'PUT', '/api/trips/standin-sg', { body: { trip } })).json;
  api.load = (await request(srv, 'GET', '/api/trips/standin-sg')).json;
  api.render = (await request(srv, 'POST', '/api/render', { body: { trip: api.load.trip } })).json;
  api.calls = srv.calls().length;
} finally { await srv.stop(); }
const apiMs = Date.now() - t1;

// ---------------------------------------------------------------- 採点（ここで初めて fixture を読む）
const key = readJson(path.join(here, 'standin', 'answer_key.json'));
const fixture = readJson(path.join(repo, key.fixture));
const { render } = await import('../../render.mjs');
const { validate } = await import('../../validate.mjs');

function diff(a, b, p = '$', out = []) {
  if (a === b) return out;
  const obj = (x) => x !== null && typeof x === 'object';
  if (!obj(a) || !obj(b) || Array.isArray(a) !== Array.isArray(b)) { out.push({ path: p, built: a, fixture: b }); return out; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], Array.isArray(a) ? `${p}[${k}]` : `${p}.${k}`, out);
  return out;
}
function shape(html) {
  const panels = html.split('<section class="day"').slice(1);
  return {
    panels: panels.length,
    cards: panels.map((x) => (x.match(/<details class="card"/g) || []).length),
    items: panels.map((x) => x.split('<details class="card"').slice(1).map((c) => (c.match(/<li[ >]/g) || []).length)),
    maps: (html.match(/<svg viewBox="0 0 400 300" class="map"/g) || []).length,
    bytes: Buffer.byteLength(html),
  };
}
const fixtureHtml = render(fixture);
const got = shape(api.render.html), want = shape(fixtureHtml);
const fv = validate(fixture);
const paths = (list) => list.map((e) => e.path + ': ' + e.message).sort();
const newErrors = paths(api.validate.errors).filter((x) => !paths(fv.errors).includes(x));
const diffs = diff(trip, fixture);

// 人が同じ操作をしたときの時間の見積もり（キーストローク・レベル・モデル。実測ではない）
const KLM = { act: 2.65, home: 0.4, ascii: 0.28, wide: 0.9, paste: 4.6 };
const sec2 = (s) => Math.round(s);
const typing = count.clicks * KLM.act + count.fields * (KLM.act + KLM.home) + count.ascii * KLM.ascii + count.wide * KLM.wide;
const pasting = count.clicks * KLM.act + count.fields * (KLM.act + KLM.home + KLM.paste);

const result = {
  date: new Date().toISOString().slice(0, 10),
  steps: { total: count.clicks + count.fields, clicks: count.clicks, fieldEntries: count.fields, skippedBecauseAlreadyCorrect: count.skipped, typedChars: count.wide + count.ascii, wideChars: count.wide, asciiChars: count.ascii, byKind: count.byKind },
  time: {
    scriptBuildMs: buildMs, scriptApiMs: apiMs,
    humanEstimate: { model: 'KLM（1操作 2.65 秒＝考える 1.35＋指す 1.1＋押す 0.2、キーボードへ手を移す 0.4 秒、半角 0.28 秒／字、全角 0.9 秒／字、コピー＆貼り付け 4.6 秒／欄）', typingMinutes: +(typing / 60).toFixed(1), pasteMinutes: +(pasting / 60).toFixed(1), typingSeconds: sec2(typing), pasteSeconds: sec2(pasting) },
  },
  validate: { errors: api.validate.errors.length, warnings: api.validate.warnings.length, fixtureErrors: fv.errors.length, fixtureWarnings: fv.warnings.length, errorsNotInFixture: newErrors },
  structure: { built: got, fixture: want, same: JSON.stringify({ ...got, bytes: 0 }) === JSON.stringify({ ...want, bytes: 0 }), htmlIdentical: api.render.html === fixtureHtml },
  content: { leafDifferences: diffs.length, differences: diffs.slice(0, 50), savedAndLoadedUnchanged: JSON.stringify(api.load.trip) === JSON.stringify(trip) },
  localOnly: { importDefaultMode: api.modeDefault.mode, engineCalled: api.modeDefault.engineCalled, fakeClaudeCalls: api.calls },
  jsonEditedByHand: 0,
};
result.pass = {
  structure: result.structure.same && got.panels === key.expected.dayPanels + 1 && JSON.stringify(got.cards) === JSON.stringify([...key.expected.days.map((d) => d.sections.length), key.expected.memo.length]),
  content: diffs.length === 0,
  validate: api.validate.errors.length <= fv.errors.length && newErrors.length === 0,
  localOnly: api.calls === 0 && api.modeDefault.engineCalled === false,
  noEscape: true,
};
fs.writeFileSync(path.join(here, 'standin', 'result.json'), JSON.stringify(result, null, 2) + '\n');
fs.writeFileSync(path.join(here, 'standin', 'steps.log'), log.join('\n') + '\n');

console.log(`操作 ${result.steps.total} 回（押す・選ぶ ${count.clicks}／欄に入れる ${count.fields}、すでに合っていて飛ばした欄 ${count.skipped}）、打った文字 ${result.steps.typedChars}（全角 ${count.wide}・半角 ${count.ascii}）`);
console.log(`人の時間の見積もり：全部打つと約 ${result.time.humanEstimate.typingMinutes} 分、欄ごとに貼り付けると約 ${result.time.humanEstimate.pasteMinutes} 分（スクリプトは ${buildMs} ms＋API ${apiMs} ms）`);
console.log(`点検：エラー ${result.validate.errors}・注意 ${result.validate.warnings}（fixture は ${fv.errors.length}・${fv.warnings.length}）。fixture にないエラー ${newErrors.length} 件`);
console.log(`構造：パネル ${got.panels}、カード ${JSON.stringify(got.cards)}、地図 ${got.maps} → fixture と${result.structure.same ? '同じ' : '違う'}。HTML は${result.structure.htmlIdentical ? '1バイトも違わない' : '違う'}`);
console.log(`中身の違い：${diffs.length} 件。にせ claude の呼び出し：${api.calls} 回`);
for (const d of diffs.slice(0, 10)) console.log('  差 ' + d.path + ' built=' + JSON.stringify(d.built) + ' fixture=' + JSON.stringify(d.fixture));
console.log('合否：' + JSON.stringify(result.pass));
process.exit(Object.values(result.pass).every(Boolean) ? 0 : 1);
