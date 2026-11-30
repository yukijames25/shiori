// Studio v2 の編集操作（agency/studio/ops.mjs, assist.mjs の出典帳）。純関数だけを確かめる。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from '../harness.mjs';
import { validate } from '../../validate.mjs';
import * as ops from '../../studio/ops.mjs';
import { collectSources } from '../../studio/assist.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '..', '..', 'fixtures', 'sg_trip.json');
const fixture = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const SRC = { kind: 'booking', ref: '航空券の予約確認', checked: '2030-02-21' };

function smallTrip() {
  return {
    version: 1, agency: { name: 'テスト旅行' }, trip: { title: 't', start: '2030-03-12', end: '2030-03-13', timezone: 'Asia/Tokyo' },
    days: [{ date: '2030-03-12', label: 'DAY 1', title: 'a', sections: [
      { kind: 'timeline', title: '予定', items: [{ time: '07:15', title: 'ホテルのロビーに集合' }, { time: '09:25', title: 'ZZ301 発', src: SRC }] },
      { kind: 'budget', title: '予算', items: [{ label: '夕食', amount: 'S$40' }] },
      { kind: 'meals', title: '食事', cands: [{ name: '店', hours: '11:00〜22:00' }] },
    ] }],
  };
}
const P0 = 'days[0].sections[0].items[0]';

test('studio ops: setPlanned needs a written reason; nothing else sets planned', () => {
  const t = smallTrip();
  const before = validate(t).errors.filter((e) => e.path === P0).length;
  assert.equal(before, 1, 'an unsourced time is an error before the staffer confirms');
  assert.deepEqual(ops.setPlanned(t, P0, ''), { ok: false, reason: 'note' });
  assert.deepEqual(ops.setPlanned(t, P0, '予定'), { ok: false, reason: 'note' }, 'too short');
  assert.equal(ops.getAt(t, P0).planned, undefined, 'a refused confirmation leaves the item untouched');
  assert.deepEqual(ops.setPlanned(t, P0, 'お客様と決めた集合時刻', '2026-11-30'), { ok: true });
  assert.deepEqual(ops.getAt(t, P0), { time: '07:15', title: 'ホテルのロビーに集合', planned: true, plannedNote: 'お客様と決めた集合時刻', plannedChecked: '2026-11-30' });
  assert.equal(validate(t).errors.filter((e) => e.path === P0).length, 0);
  assert.equal(ops.clearPlanned(t, P0), true);
  assert.deepEqual(ops.getAt(t, P0), { time: '07:15', title: 'ホテルのロビーに集合' });
  assert.equal(validate(t).errors.filter((e) => e.path === P0).length, 1, 'clearing brings the error back');
});

test('studio ops: planned only on timeline/budget items (not meals hours, not strings, not sections)', () => {
  const t = smallTrip();
  assert.equal(ops.setPlanned(t, 'days[0].sections[2].cands[0]', '営業時間は自分で決めた').ok, false);
  assert.equal(ops.setPlanned(t, 'days[0].sections[0]', '理由を書いた').reason, 'not_item');
  assert.equal(ops.setPlanned(t, 'days[0].sections[1].items[0]', '見積もりの金額').ok, true);
  assert.equal(ops.canPlan('notes', 'x'), false);
  assert.equal(ops.canPlan('timeline', {}), true);
});

test('studio ops: plannedRisks flags flights, transit, admissions and already-sourced items', () => {
  assert.deepEqual(ops.plannedRisks({ time: '07:15', title: 'ロビーに集合' }), []);
  assert.ok(ops.plannedRisks({ time: '09:25', title: 'ZZ301 発' }).some((r) => /便名/.test(r)));
  assert.ok(ops.plannedRisks({ time: '10:00', title: 'MRT 東西線' }).some((r) => /乗り物/.test(r)));
  assert.ok(ops.plannedRisks({ time: '10:00', title: '美術館 入館' }).some((r) => /入場/.test(r)));
  assert.ok(ops.plannedRisks({ time: '10:00', title: '散策', src: SRC }).some((r) => /すでに出典/.test(r)));
  assert.equal(ops.plannedRisks({ time: '10:00', title: '散策', src: { kind: 'ai', ref: 'x', checked: '2026-01-01' } }).length, 0);
});

test('studio ops: duplicate, insertItems and import merge never carry planned over', () => {
  const t = smallTrip();
  ops.setPlanned(t, P0, 'お客様と決めた集合時刻');
  const j = ops.duplicateAt(t, P0);
  assert.equal(j, 1);
  assert.equal(ops.getAt(t, 'days[0].sections[0].items[1]').planned, undefined);
  assert.equal(ops.getAt(t, 'days[0].sections[0].items[1]').plannedNote, undefined);
  assert.equal(ops.getAt(t, P0).planned, true, 'the original keeps its confirmation');
  const d = ops.duplicateAt(t, 'days[0]');
  assert.equal(d, 1);
  assert.equal(t.days[1].date, '2030-03-13');
  assert.equal(t.days[1].label, 'DAY 2');
  assert.deepEqual(ops.listPlanned(t).map((x) => x.path), [P0], 'a duplicated day has no planned items');
  ops.insertItems(t, 'days[0].sections[1].items', [{ label: 'x', amount: '10', planned: true, plannedNote: 'n' }]);
  assert.equal(t.days[0].sections[1].items.at(-1).planned, undefined);
  ops.mergeProposals(t, [{ date: '2030-03-12', kind: 'timeline', sectionTitle: '取り込み', item: { time: '12:00', title: 'x', planned: true, quotes: [] } }]);
  const sec = t.days[0].sections.find((s) => s.title === '取り込み');
  assert.deepEqual(sec.items, [{ time: '12:00', title: 'x' }]);
});

test('studio ops: smartItem never adds planned and continues numbers / colours', () => {
  const t = { days: [{ date: '2030-03-12', sections: [], map: { pins: [{ n: '1', at: [1, 2], color: '#E35D2F' }, { n: '2', at: [1, 3] }] } }] };
  assert.deepEqual(ops.smartItem(t, 'days[0].map.pins'), { n: '3' });
  assert.deepEqual(ops.smartItem(t, 'days[0].map.lines'), { from: '1', to: '2', color: '#E35D2F' });
  const tl = smallTrip();
  assert.deepEqual(ops.smartItem(tl, 'days[0].sections[0].items', 'timeline'), {});
  assert.equal(ops.connectPins(t, 'days[0]'), 1);
  assert.equal(ops.connectPins(t, 'days[0]'), 0, 'existing lines are not added twice');
  assert.deepEqual(t.days[0].map.lines, [{ from: '1', to: '2', color: '#E35D2F' }]);
});

test('studio ops: issueOwner / groupIssues put every validate path on its item', () => {
  assert.equal(ops.issueOwner('days[0].sections[1].items[2].src.ref'), 'days[0].sections[1].items[2]');
  assert.equal(ops.issueOwner('days[0].sections[1].items[2]'), 'days[0].sections[1].items[2]');
  assert.equal(ops.issueOwner('days[3].map.lines[0].from'), 'days[3].map.lines[0]');
  assert.equal(ops.issueOwner('days[0].sections[3].offer.href'), 'days[0].sections[3]');
  assert.equal(ops.issueOwner('days[0].label'), 'days[0].label');
  assert.equal(ops.issueOwner('trip.currency.rateSrc'), 'trip.currency.rateSrc');
  const res = validate(fixture());
  const g = ops.groupIssues(res);
  const total = [...g.values()].reduce((n, l) => n + l.length, 0);
  assert.equal(total, res.errors.length + res.warnings.length, 'nothing is lost');
  const it = g.get('days[0].sections[4].cands[2]');
  assert.ok(it && it.every((x) => x.level === 'w'));
  for (const [owner, list] of g) for (const x of list) assert.ok(x.path === owner || x.path.startsWith(owner + '.') || x.path.startsWith(owner + '['), `${x.path} under ${owner}`);
});

test('studio ops: issueCounts per day matches validate on the fixture', () => {
  const t = fixture();
  const res = validate(t);
  const c = ops.issueCounts(res, t.days.length);
  const sum = c.days.reduce((n, d) => n + d.e, 0) + c.memo.e + c.other.e;
  assert.equal(sum, res.errors.length);
  assert.equal(c.days[4].e, res.errors.filter((e) => e.path.startsWith('days[4]')).length);
  assert.equal(c.memo.w, res.warnings.filter((w) => w.path.startsWith('memo')).length);
});

test('studio ops: attach a source from the source book (kind/ref/checked, nothing else)', () => {
  const t = smallTrip();
  const book = collectSources(t);
  assert.deepEqual(book, [{ ...SRC, count: 1 }]);
  ops.setSource(t, `${P0}.src`, book[0]);
  assert.deepEqual(ops.getAt(t, `${P0}.src`), SRC, 'count is not copied into the trip');
  assert.equal(validate(t).errors.filter((e) => e.path.startsWith(P0)).length, 0);
  // an AI value stays an unverified warning until the staffer changes the kind
  ops.setSource(t, `${P0}.src`, { kind: 'ai', ref: 'AIの推定', checked: '2026-11-30' });
  assert.ok(validate(t).warnings.some((w) => w.path === `${P0}.src` && /unverified/.test(w.message)));
  assert.ok(validate(t, { strict: true }).errors.some((e) => e.path === `${P0}.src`));
  ops.setSrcKind(t, `${P0}.src`, 'official');
  assert.deepEqual(ops.getAt(t, `${P0}.src`), { kind: 'official', ref: 'AIの推定', checked: '2026-11-30' });
});

test('studio ops: the fixture has no planned items, and listPlanned finds confirmed ones', () => {
  const t = fixture();
  assert.deepEqual(ops.listPlanned(t), []);
  ops.setPlanned(t, 'days[4].sections[0].items[0]', 'テスト用の理由', '2026-11-30');
  assert.deepEqual(ops.listPlanned(t), [{ path: 'days[4].sections[0].items[0]', note: 'テスト用の理由', checked: '2026-11-30' }]);
});
