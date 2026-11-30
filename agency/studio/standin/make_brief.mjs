#!/usr/bin/env node
// しおり JSON を「担当者に渡す指示書」（ただの文章）に書き直す。代役テストの準備用。
//   node agency/studio/standin/make_brief.mjs agency/fixtures/sg_trip.json > agency/studio/standin/brief.txt
//
// 指示書に書くのは、画面の欄の名前（ops.mjs の label）と値だけ。JSON のキー名や構造は書かない。
// 画面の欄で表せないキーが元データにあれば、ここで止まる（＝編集画面に欄が足りない）。

import fs from 'node:fs';
import {
  AGENCY_FIELDS, TRIP_FIELDS, DAY_FIELDS, ROUTELINK_FIELDS, MAP_CAPTION, MAP_PINS, MAP_LINES,
  SECTION_SPEC, SECTION_FIELDS, SRC_FIELDS, SRC_LABEL, itemFields, getAt, formatValue,
} from '../ops.mjs';

const NL = '（改行）';
const trip = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^﻿/, ''));
const out = [];

function show(field, v) {
  if (field.type === 'bool') return v === true ? 'はい' : '';
  if (field.type === 'select') { const o = field.options.find(([k]) => k === v); if (!o) throw new Error(`no option ${v} for ${field.label}`); return o[1]; }
  const s = String(formatValue(field.type, v));
  for (const bad of ['｜', '＝', NL]) if (s.includes(bad)) throw new Error(`value contains the separator ${bad}: ${s}`);
  return s.replace(/\r?\n/g, NL);
}
function srcParts(src) {
  if (src === undefined) return [];
  const known = ['kind', 'ref', 'checked'];
  for (const k of Object.keys(src)) if (!known.includes(k)) throw new Error('src has an unknown key: ' + k);
  return [`出典＝${SRC_LABEL[src.kind]}`, `出典の確認先＝${src.ref ?? ''}`, `確認日＝${src.checked ?? ''}`];
}
/** obj のキーが fields（と extra）で言い尽くせているか確かめる。 */
function covered(obj, fields, extra, where) {
  const tops = new Set([...fields.map(f => f.key.split('.')[0]), ...extra]);
  for (const k of Object.keys(obj)) if (!tops.has(k)) throw new Error(`${where}: the editor has no field for "${k}"`);
}
function lines(obj, fields) {
  for (const f of fields) { const v = getAt(obj, f.key); if (v !== undefined) out.push(`${f.label}：${show(f, v)}`); }
}
function row(prefix, obj, fields, withSrc) {
  const parts = fields.filter(f => obj[f.key] !== undefined).map(f => `${f.label}＝${show(f, obj[f.key])}`);
  if (withSrc) parts.push(...srcParts(obj.src));
  out.push(prefix + parts.join('｜'));
}
function section(sec, where) {
  const spec = SECTION_SPEC[sec.kind];
  if (!spec) throw new Error(`${where}: unknown kind ${sec.kind}`);
  covered(sec, [...SECTION_FIELDS, ...(spec.own || [])], ['kind', spec.list, spec.ownSrc ? 'src' : ''].filter(Boolean), where);
  out.push(`■ ${spec.label}｜タイトル＝${show(SECTION_FIELDS[0], sec.title ?? '')}｜最初から開く＝${sec.open === true ? 'はい' : 'いいえ'}`);
  lines(sec, spec.own || []);
  if (spec.ownSrc && sec.src) out.push('セクションの出典：' + srcParts(sec.src).join('｜'));
  for (const [i, it] of (sec[spec.list] || []).entries()) {
    if (spec.strings) { out.push('・' + show({ type: 'text' }, it)); continue; }
    const fields = itemFields(sec.kind, it);
    covered(it, fields, [spec.variantKey, spec.src ? 'src' : ''].filter(Boolean), `${where} item ${i}`);
    const head = spec.variantKey ? `${spec.variantLabel}＝${spec.variants.find(([k]) => k === it[spec.variantKey])[1]}｜` : '';
    row('・' + head, it, fields, spec.src);
  }
}

out.push('# SHIORI Studio 代役テストの指示書');
out.push('# この文章だけを見て、編集画面（ローカルのみ・AIなし）でしおりを作る。欄の名前は画面の表示と同じ。');
out.push('# 予約番号・店名・連絡先はすべて架空（agency/fixtures/sg_trip.json を文章にしたもの）。');
out.push('# 「（改行）」は、その欄の中で改行する（または1行に1つずつ入れる）という意味。');
out.push('');

covered(trip, [], ['version', 'agency', 'trip', 'days', 'memo'], 'top level');
covered(trip.agency, AGENCY_FIELDS.map(f => ({ key: f.key.replace('agency.', '') })), [], 'agency');
covered(trip.trip, TRIP_FIELDS.map(f => ({ key: f.key.replace('trip.', '') })), [], 'trip');
out.push('【基本】');
lines(trip, AGENCY_FIELDS);
lines(trip, TRIP_FIELDS);
if (trip.trip.currency?.rateSrc) out.push('両替レートの出典：' + srcParts(trip.trip.currency.rateSrc).join('｜'));

for (const [di, day] of trip.days.entries()) {
  covered(day, [...DAY_FIELDS, ...ROUTELINK_FIELDS, MAP_CAPTION], ['map', 'sections'], `day ${di + 1}`);
  out.push('', `【日】${day.date}`);
  lines(day, DAY_FIELDS.slice(1));
  lines(day, ROUTELINK_FIELDS);
  if (day.map) {
    covered(day.map, [], ['caption', 'pins', 'lines'], `day ${di + 1} map`);
    lines(day, [MAP_CAPTION]);
    for (const p of day.map.pins || []) { covered(p, MAP_PINS.fields, [], 'pin'); row('地図のピン・', p, MAP_PINS.fields, false); }
    for (const l of day.map.lines || []) { covered(l, MAP_LINES.fields, [], 'line'); row('地図の線・', l, MAP_LINES.fields, false); }
  }
  day.sections.forEach((s, si) => section(s, `day ${di + 1} section ${si + 1}`));
}
if (trip.memo) {
  covered(trip.memo, [], ['title', 'sections'], 'memo');
  out.push('', `【共通メモ】${trip.memo.title ?? ''}`);
  trip.memo.sections.forEach((s, si) => section(s, `memo section ${si + 1}`));
}
process.stdout.write(out.join('\n') + '\n');
