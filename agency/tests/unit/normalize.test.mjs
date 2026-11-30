import assert from 'node:assert/strict';
import { test } from '../harness.mjs';
import { compact, quoteInSource, findTimes, canonTime, findDates, findPrices, canonRef, refInText } from '../../import/normalize.mjs';

const times = (s) => findTimes(s).map((t) => t.hhmm);

test('normalize: full-width and spacing', () => {
  assert.equal(compact('ＲＳ－２２４５'), 'rs-2245');
  assert.equal(compact('１９：３０〜'), '19:30~');
  assert.ok(quoteInSource('出発 ： 羽田空港\n11:35 発', '出発　：　羽田空港 11:35 発'));
  assert.ok(!quoteInSource('10:15 発', '出発 11:35 発'));
  assert.ok(!quoteInSource('   ', 'anything'));
});

test('times: formats and non-times', () => {
  assert.deepEqual(times('出発　　：羽田空港 第3ターミナル　11:35 発'), ['11:35']);
  assert.deepEqual(times('日時：２０３０年３月１３日（水）　１９：３０〜'), ['19:30']);
  assert.deepEqual(times('Time: 1:15 PM'), ['13:15']);
  assert.deepEqual(times('1:15 PM - 2:00 PM'), ['13:15', '14:00']);
  assert.deepEqual(times('午後2時集合'), ['14:00']);
  assert.deepEqual(times('8時15分に集合'), ['08:15']);
  assert.deepEqual(times('Tue 12 Mar 2030   23:55'), ['23:55']);
  assert.deepEqual(times('出発の48時間前から'), []);
  assert.deepEqual(times('2030年3月12日'), []);
  assert.equal(canonTime('8:55'), '08:55');
});

test('dates: Japanese, English, no-year, and things that are not dates', () => {
  const ymd = (s) => findDates(s).map((d) => `${d.y}-${d.m}-${d.d}`);
  assert.deepEqual(ymd('日付　　：2030年3月12日（火）'), ['2030-3-12']);
  assert.deepEqual(ymd('Tue 12 Mar 2030'), ['2030-3-12']);
  assert.deepEqual(ymd('Friday, 15 March 2030'), ['2030-3-15']);
  assert.deepEqual(ymd('Mar 12, 2030'), ['2030-3-12']);
  assert.deepEqual(ymd('2030/3/12'), ['2030-3-12']);
  assert.deepEqual(ymd('２０３０年３月１３日'), ['2030-3-13']);
  assert.deepEqual(ymd('3月13日（水）の'), ['null-3-13']);
  assert.deepEqual(ymd('Booking ID: TRV-2026-0915'), []);
  assert.deepEqual(ymd('2026年2月30日'), []);
});

test('prices: currencies, separators, two currencies in one line', () => {
  assert.deepEqual(findPrices('合計：¥168,400（税込）'), [{ amount: 168400, currency: 'JPY' }]);
  assert.deepEqual(findPrices('SGD 1,280.00（ご参考：約 144,640円）'), [{ amount: 1280, currency: 'SGD' }, { amount: 144640, currency: 'JPY' }]);
  assert.deepEqual(findPrices('charged S$50 per guest'), [{ amount: 50, currency: 'SGD' }]);
  assert.deepEqual(findPrices('お１人様 ＳＧＤ ４５'), [{ amount: 45, currency: 'SGD' }]);
  assert.deepEqual(findPrices('USD 98.00 per person'), [{ amount: 98, currency: 'USD' }]);
  assert.deepEqual(findPrices('23kg まで無料'), []);
});

test('booking refs: canonical form and whole-token match', () => {
  assert.equal(canonRef('ＲＳ－２２４５'), 'RS-2245');
  assert.ok(refInText('XQ7RMD', '予約番号：XQ7RMD'));
  assert.ok(!refInText('XQ7RM', '予約番号：XQ7RMD'));
  assert.ok(refInText('RS-2245', '予約番号：ＲＳ－２２４５'));
  assert.ok(!refInText('TRV-2026-0951', 'Booking ID: TRV-2026-0915'));
});
