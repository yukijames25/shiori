import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from '../harness.mjs';
import { validate, findBookingRefs } from '../../validate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENCY = path.resolve(HERE, '..', '..');
const FIXTURE = path.join(AGENCY, 'fixtures', 'sg_trip.json');
const VALIDATE = path.join(AGENCY, 'validate.mjs');

const SRC = { kind: 'booking', ref: 'test', checked: '2030-02-21' };
function minimal(extra = {}) {
  return {
    version: 1,
    agency: { name: 'テスト旅行社' },
    trip: { title: 'テスト', start: '2030-03-12', end: '2030-03-13', timezone: 'Asia/Singapore' },
    days: [{ date: '2030-03-12', label: 'DAY 1', title: 't', sections: [] }],
    ...extra,
  };
}
const withSection = (s, dayExtra = {}) => { const t = minimal(); t.days[0].sections.push(s); Object.assign(t.days[0], dayExtra); return t; };
const msgs = (list) => list.map((e) => `${e.path}: ${e.message}`).join('\n');

test('validate: minimal trip is clean', () => {
  const r = validate(minimal());
  assert.deepEqual(r.errors, []);
});

test('validate: missing required fields', () => {
  const r = validate({ trip: { start: '2030-03-12' } });
  const m = msgs(r.errors);
  for (const p of ['version', 'agency', 'trip.title', 'trip.end', 'days']) assert.ok(m.includes(p), `expected an error on ${p}\n${m}`);
});

test('validate: unknown section kind', () => {
  const r = validate(withSection({ kind: 'timetable', title: 'x', items: [] }));
  assert.match(msgs(r.errors), /unknown section kind "timetable"/);
});

test('validate: bad dates (format, calendar, order, outside trip)', () => {
  const t = minimal();
  t.trip.start = '2026-02-30';
  t.days.push({ date: '2030/03/13', sections: [] });
  assert.match(msgs(validate(t).errors), /trip\.start: bad date/);
  assert.match(msgs(validate(t).errors), /days\[1\]\.date: bad date/);
  const u = minimal(); u.days[0].date = '2030-03-25';
  assert.match(msgs(validate(u).errors), /outside the trip/);
  const w = minimal(); w.trip.end = '2030-03-05';
  assert.match(msgs(validate(w).errors), /after end/);
});

test('validate: bad coordinates, swapped coordinates, missing pin', () => {
  const t = withSection({ kind: 'meals', title: 'm', cands: [{ name: 'a', at: [103.83, 1.30] }, { name: 'b', at: ['1', 2] }] },
    { map: { pins: [{ n: '1', at: [1.3, 103.8] }], lines: [{ from: '1', to: '2' }] } });
  const m = msgs(validate(t).errors);
  assert.match(m, /cands\[0\]\.at: coordinates out of range .*looks like \[lng, lat\]/);
  assert.match(m, /cands\[1\]\.at: coordinates must be \[lat, lng\] numbers/);
  assert.match(m, /lines\[0\]\.to: line refers to pin "2"/);
});

test('validate: time or price without src is an error; with src it is fine', () => {
  const t = withSection({ kind: 'timeline', title: 'x', items: [{ time: '11:35', title: '博多駅発 のぞみ' }, { time: '11:00', title: 'b', src: SRC }] });
  const r = validate(t);
  assert.equal(r.errors.length, 1);
  assert.match(msgs(r.errors), /items\[0\]: has a time/);
  const b = withSection({ kind: 'budget', title: 'x', items: [{ label: '昼食', amount: 'S$70' }] });
  assert.match(msgs(validate(b).errors), /has a price/);
  const h = withSection({ kind: 'meals', title: 'x', cands: [{ name: '店', hours: '11:00〜22:30' }] });
  assert.match(msgs(validate(h).errors), /has a time \(hours/);
  const f = withSection({ kind: 'flights', title: 'x', items: [{ title: '**XS1** 11:35 → 17:50' }] });
  assert.match(msgs(validate(f).errors), /has a time/);
  const bad = withSection({ kind: 'timeline', title: 'x', items: [{ time: '25:10', title: 'x', src: SRC }] });
  assert.match(msgs(validate(bad).errors), /bad time/);
});

test('validate: src.kind "ai" is a warning, and an error with strict', () => {
  const t = withSection({ kind: 'timeline', title: 'x', items: [{ time: '11:35', title: '出発', src: { kind: 'ai', ref: '未確認', checked: '2030-02-26' } }] });
  assert.deepEqual(validate(t).errors, []);
  assert.match(msgs(validate(t).warnings), /unverified/);
  assert.match(msgs(validate(t, { strict: true }).errors), /unverified/);
  const k = withSection({ kind: 'timeline', title: 'x', items: [{ time: '11:35', title: 'x', src: { kind: 'guess', ref: 'x', checked: '2026-13-01' } }] });
  assert.match(msgs(validate(k).errors), /unknown src kind "guess"/);
  assert.match(msgs(validate(k).errors), /src\.checked: bad date/);
});

test('validate: booking numbers in text need a booking src', () => {
  assert.deepEqual(findBookingRefs('予約番号 **DEMO2B** と #DEMO-7305、Booking ref: K4TZPW'), ['DEMO2B', 'K4TZPW', 'DEMO-7305']);
  assert.deepEqual(findBookingRefs('予約済み。#1 の店'), []);
  const t = withSection({ kind: 'notes', title: 'x', items: ['ホテルの予約番号：HTG-58213 をフロントで伝える'] });
  assert.match(msgs(validate(t).errors), /booking number HTG-58213 appears in text without a booking src/);
  const official = withSection({ kind: 'timeline', title: 'x', items: [{ time: '12:30', title: '昼食', note: '#DEMO-7305', src: { kind: 'official', ref: 'x', checked: '2030-02-21' } }] });
  assert.match(msgs(validate(official).errors), /DEMO-7305/);
  const ok = withSection({ kind: 'timeline', title: 'x', items: [{ time: '12:30', title: '昼食', note: '#DEMO-7305', src: SRC }] });
  ok.days[0].sections.push({ kind: 'checklist', title: 'c', items: ['昼食の予約（#DEMO-7305）'] });
  const r = validate(ok);
  assert.deepEqual(r.errors, []);
  assert.match(msgs(r.warnings), /booking-sourced elsewhere/);
});

test('validate: promo offer href must be a safe scheme', () => {
  const t = withSection({ kind: 'promo', title: 'p', head: 'h', offer: { label: 'x', href: 'javascript:alert(1)' } });
  assert.match(msgs(validate(t).errors), /href must start with/);
});

test('validate: the example fixture — structure is clean, unsourced times are reported', () => {
  const r = validate(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
  const m = msgs(r.errors);
  assert.ok(!/unknown section kind|bad date|coordinates|missing required/.test(m), m);
  assert.ok(r.errors.every((e) => /no src/.test(e.message)), m);
  assert.ok(r.errors.length > 0);
  assert.match(msgs(r.warnings), /フォーク|cands\[2\]\.src: unverified/);
  assert.match(msgs(r.warnings), /DEMO-7305 is mentioned without a src/);
});

test('validate: "bookings" section kind (alias of flights in SCHEMA.md) and the Nagasaki fixture', () => {
  const t = withSection({ kind: 'bookings', title: '予約', items: [{ tag: '宿', title: 'ホテル 予約番号 **HTG-1234**', src: SRC }, { title: '15:00 チェックイン' }] });
  const r = validate(t);
  assert.equal(r.errors.length, 1, msgs(r.errors));
  assert.match(msgs(r.errors), /items\[1\]: has a time/);
  const nag = path.join(AGENCY, 'fixtures', 'nagasaki_trip.json');
  if (fs.existsSync(nag)) {
    const n = validate(JSON.parse(fs.readFileSync(nag, 'utf8')));
    assert.ok(n.errors.every((e) => /no src/.test(e.message)), msgs(n.errors));
  }
});

test('validate CLI: exit codes 0 / 1 / 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiori-validate-'));
  const good = path.join(dir, 'good.json'); fs.writeFileSync(good, JSON.stringify(minimal()));
  const broken = path.join(dir, 'broken.json'); fs.writeFileSync(broken, '{ not json');
  const run = (f, ...a) => spawnSync(process.execPath, [VALIDATE, f, ...a], { encoding: 'utf8' });
  assert.equal(run(good).status, 0);
  const fx = run(FIXTURE);
  assert.equal(fx.status, 1);
  assert.match(fx.stdout, /ERROR days\[0\]\.sections\[1\]\.items\[1\]/);
  assert.equal(run(broken).status, 2);
  const j = JSON.parse(run(FIXTURE, '--json').stdout);
  assert.ok(Array.isArray(j.errors) && Array.isArray(j.warnings));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('validate: same-currency rate 1 needs no rateSrc; other rates still do', () => {
  const t = minimal(); t.trip.currency = { local: 'JPY', home: 'JPY', rate: 1 };
  assert.equal(validate(t).errors.length, 0, msgs(validate(t).errors));
  t.trip.currency.rate = 1.2;
  assert.match(msgs(validate(t).errors), /trip\.currency\.rate: local and home are both JPY/);
  const s = minimal(); s.trip.currency = { local: 'SGD', home: 'JPY', rate: 113 };
  assert.match(msgs(validate(s).errors), /trip\.currency\.rateSrc/);
});

test('validate: isPlanned lets personal plan items through but keeps transit strict', () => {
  const plan = withSection({ kind: 'timeline', items: [{ time: '07:00', title: '起床' }] });
  assert.equal(validate(plan).errors.length, 0, msgs(validate(plan).errors));
  const train = withSection({ kind: 'timeline', items: [{ time: '07:40', title: '出発 長崎駅発 かもめ' }] });
  assert.ok(validate(train).errors.length > 0, 'transit time without src must stay an error');
});
