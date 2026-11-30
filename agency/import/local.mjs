// AI を使わない予約確認の読み取り（決まった書き方だけを読む）。
//
//   import { importLocal } from './agency/import/local.mjs';
//   const fragment = importLocal([{ id: 'flight.txt', text }], { checked: '2030-03-05' });
//
// 予約確認メールによくある「ラベル：値」の行（予約番号：…、便名：…、チェックイン：…）と、
// 1行に便名・日付・発着の時刻が並ぶ表の行だけを読む。読んだ値は、AI の読み取りと同じ形
// （値ごとに {value, quote}、quote は原文の行そのもの）にして、同じ裏取り（ground.mjs）と
// 同じ組み立て（build.mjs）に通す。つまり、この読み取りが間違えても、原文の行から読み直せない値・
// 締切や開園や変更前の値と読める値は、AI のときと同じ理由で捨てられる。
//
// 読めなかった行（時刻があるのに使わなかった行）は report.local.docs[].skipped に理由つきで残す。
// 通信はしない。依存は import/ の中のファイルだけ（node:* は読み込まない）。

import { findTimes, findDates, findPrices, canonCurrency, isISODate } from './normalize.mjs';
import { groundExtraction } from './ground.mjs';
import { mergeBookings, buildFragment } from './build.mjs';

const low = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const has = (re, s) => re.test(low(s));
const pad = (n) => String(n).padStart(2, '0');

// ---------------------------------------------------------------- 行をラベルと値に分ける
const BULLET = /^[\s　]*(?:[■□●○◆◇▼▽▶・※*＊>]+|\d+[.)．）]\s)[\s　]*/;
/** 「ラベル：値」「ラベル␣␣値」「ラベル（全角空白）値」「ラベル<TAB>値」。ラベルがなければ label は ''。 */
export function splitLine(raw) {
  const s = String(raw ?? '').replace(BULLET, '');
  const c = /^([^:：]{1,24}?)[\s　]*[:：][\s　]*(.*)$/.exec(s);
  if (c && !/\d$/.test(c[1].trim()) && c[1].trim()) return { label: c[1].trim(), value: c[2] };
  const w = /^(\S[^\t　]*?)(?:\t+|　+|\s{2,})(\S.*)$/.exec(s);
  if (w && w[1].trim().length <= 24) return { label: w[1].trim(), value: w[2] };
  return { label: '', value: s };
}

// ---------------------------------------------------------------- 文書の種類
const HEADER = /^(件名|差出人|送信日|送信日時|宛先|日時|subject|from|date|to|sent|cc)\s*[:：]/i;
const CUES = {
  flight: /便名|搭乗|航空|フライト|\bflight\b|e-?ticket|boarding|airways|airlines?\b/g,
  rail: /新幹線|列車|乗車|号車|特急|\btrain\b|\brail/g,
  hotel: /チェックイン|チェックアウト|宿泊|泊数|客室|ホテル|旅館|\bcheck-?in\b|\bcheck-?out\b|\bnights?\b|\bproperty\b|\bhotel\b|\bstay\b/g,
  restaurant: /レストラン|ラストオーダー|コース|お席|\brestaurant\b|\btable\b|\bguests?\b|\bseating\b/g,
  ticket: /入場|入園|来園|入館|チケット|\bticket\b|\badmission\b|\bentry\b/g,
  tour: /ツアー|\btour\b|ガイド|\bguide\b/g,
  transfer: /送迎|\btransfers?\b|private car|ハイヤー|\bdriver\b/g,
};
const ORDER = ['transfer', 'rail', 'flight', 'tour', 'ticket', 'restaurant', 'hotel'];
const CHANGE_DOC = /変更のお知らせ|変更となりました|変更になりました|時刻が変わりました|時刻変更|変更後|schedule change|time change|has been changed|have changed|new (?:time|pickup time|departure)/;

function detectType(lines) {
  const subject = lines.find((l) => /^(件名|subject)\s*[:：]/i.test(l.raw))?.raw || '';
  const body = lines.filter((l) => !l.header).map((l) => l.raw).join('\n');
  const score = {};
  for (const k of ORDER) score[k] = (low(subject).match(CUES[k]) || []).length * 3 + (low(body).match(CUES[k]) || []).length;
  let best = 'other', top = 0;
  for (const k of ORDER) if (score[k] > top) { best = k; top = score[k]; }
  return { type: best, isChange: CHANGE_DOC.test(low(subject + '\n' + body)) };
}

// ---------------------------------------------------------------- 値の読み取り
const REF_LABEL = /予約番号|予約id|予約コード|確認番号|お問い合わせ番号|お問合せ番号|問い合わせ番号|管理番号|booking (?:reference|ref|id|number|no|code)|reservation (?:no|number|id|code)|confirmation (?:number|no|code)|^ref(?:erence)?\b|^pnr\b|^booking id/;
const NOT_REF = /e-?ticket|eチケット|航空券番号|pin|会員|カード|card|passport|旅券/;
function readRef(l) {
  if (!REF_LABEL.test(low(l.label)) || NOT_REF.test(low(l.label))) return null;
  const v = String(l.value).normalize('NFKC').replace(/^\s*(?:pnr|no\.?|#)\s*/i, '');
  const m = /[A-Za-z0-9][A-Za-z0-9\-‐－‑–./]*[A-Za-z0-9]/.exec(v);
  return m && m[0].length >= 3 ? { value: m[0], quote: l.raw } : null;
}
/** 名前：ラベルつきの行 → 件名 → 差出人。原文にそのまま書いてある部分だけを返す。 */
const NAME_LABEL = /^(施設|施設名|店名|店舗|ホテル名|宿泊施設|ホテル|レストラン|ツアー名|ツアー|商品名|プラン名|列車|列車名|restaurant|property|hotel|tour|venue|attraction|train)$/;
function cutName(v) {
  let s = String(v ?? '').split(/[,、，]/)[0].trim();
  s = s.replace(/\s*[(（](?![^)）]*(架空|fictional))[^)）]*[)）]\s*$/, '').trim();
  return s.length >= 2 ? s : null;
}
function readName(lines, type) {
  const fromLabel = () => { for (const l of lines) if (!l.header && NAME_LABEL.test(low(l.label))) { const n = cutName(l.value); if (n) return { value: n, quote: l.raw }; } return null; };
  const fromSender = () => {
    const l = lines.find((x) => /^(差出人|from)\s*[:：]/i.test(x.raw));
    if (!l) return null;
    let s = splitLine(l.raw).value.replace(/<[^>]*>/g, '').trim();
    s = s.replace(/[\s　]+(予約係|予約センター|予約デスク|日本語デスク|カスタマーサービス|航空券デスク|customer service|reservations?|bookings?)$/i, '').trim();
    const n = cutName(s);
    return n ? { value: n, quote: l.raw } : null;
  };
  const fromSubject = () => {
    const l = lines.find((x) => /^(件名|subject)\s*[:：]/i.test(x.raw));
    if (!l) return null;
    const parts = splitLine(l.raw).value.replace(/【[^】]*】/g, '　')
      .replace(/[(（][^)）]*(?:予約番号|番号|ref|booking|confirmation|no\.)[^)）]*[)）]/gi, '　').split(/\s[-–—]\s|[:：]|　/).map((x) => x.trim()).filter(Boolean);
    const n = cutName(parts[parts.length - 1]);
    return n && !/予約|確認|お知らせ|confirm|booking|reservation|voucher/i.test(n) && (n.match(/[(（]/g) || []).length === (n.match(/[)）]/g) || []).length && !/^[A-Z0-9\-./]+$/i.test(n) ? { value: n, quote: l.raw } : null;
  };
  const order = type === 'flight' || type === 'transfer' ? [fromSender, fromLabel, fromSubject] : [fromLabel, fromSubject, fromSender];
  for (const f of order) { const r = f(); if (r) return r; }
  return null;
}

/** 行の日付（年がなければ、同じ文書に書かれた年を使う。裏取りで「年は文書から」と警告が付く）。 */
function datesOf(raw, year) {
  return findDates(raw).map((d) => {
    const y = d.y ?? year;
    return y ? `${y}-${pad(d.m)}-${pad(d.d)}` : null;
  }).filter((x) => x && isISODate(x));
}
const timesOf = (raw) => findTimes(raw).map((t) => t.hhmm);

/** 場所：値の先頭から、時刻・日付・曜日・2つ以上の空白の手前まで。 */
function placeOf(text) {
  const s = String(text ?? '');
  const cut = /\s{2,}|　|\t|\d{1,2}\s*[:：時]\s*\d{0,2}|\d{4}\s*[/年.-]|\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|\d{1,2}\s*月\s*\d{1,2}\s*日/i.exec(s);
  const p = (cut ? s.slice(0, cut.index) : s).replace(/[\s　:：→\-–>~〜]+$/, '').replace(/^[\s　→\-–>~〜]+/, '').trim();
  return p.length >= 2 ? p : null;
}

const ARROW = /→|⇒|->|－>|〜|～|~|\bto\b|—|–/;
const CANCEL = /キャンセル|取消|取り消し|\bcancel|返金|\brefund|払い戻し|no-?show/;
const OLD = /変更前|旧時刻|旧時間|\bpreviously\b|\boriginal(?:ly)?\b|\bold (?:time|date)\b/;
const NEW = /変更後|\bnew\b|\brevised\b|\bupdated\b|changed to/;
const LIMIT = /締切|締め切り|までに|まで\s*に|\bby\b|\bclose[sd]?\b|\bdeadline\b|分前|\bbefore\b/;
const FLIGHT_LIMIT_CTX = /チェックイン|保安検査|搭乗口|搭乗手続|\bgate\b|check-?in|boarding|security/;
const OPENING = /開園|開場|開館|営業時間|\bopen(?:s|ing)?\b|ラストオーダー|\blast order\b/;

function priceKind(text) {
  const t = low(text);
  if (/返金|\brefund/.test(t)) return 'refund';
  if (/キャンセル|\bcancel|取消|手数料|\bfee\b|払い戻し|no-?show|charged/.test(t)) return 'fee';
  if (/参考|目安|(?<![予契節集])約|\bapprox|\breference\b|換算/.test(t)) return 'reference';
  if (/お?1人様|お一人様|1名様?あたり|per (?:person|guest|adult)|\beach\b|×\s*\d+\s*(?:名|人|枚)|x\s*\d+\s*(?:名|人|枚|pax|adults?)/.test(t)) return 'per_person';
  if (/合計|総額|代金|運賃|料金|金額|\btotal\b|\bprice\b|\bfare\b|\bamount\b|お支払|\bpaid\b/.test(t)) return 'total';
  return null;
}

// ---------------------------------------------------------------- 1通を読む
function readDoc(doc) {
  const raws = String(doc.text ?? '').split(/\r?\n/);
  const lines = [];
  let inHeader = true;
  raws.forEach((raw, n) => {
    const r = raw.replace(/\s+$/, '');
    if (!r.trim()) { if (lines.length) inHeader = false; return; }
    const header = inHeader && HEADER.test(r.trim());
    if (!header && lines.length) inHeader = false;
    lines.push({ n: n + 1, raw: r, header, ...splitLine(r) });
  });
  const { type, isChange } = detectType(lines);
  const outType = type === 'rail' ? 'transfer' : type;
  const body = lines.filter((l) => !l.header);
  const yearLine = body.find((l) => findDates(l.raw).some((d) => d.y)) || lines.find((l) => findDates(l.raw).some((d) => d.y));
  const year = yearLine ? findDates(yearLine.raw).find((d) => d.y).y : null;

  const used = new Set(), usedEv = new Set();
  const events = [], prices = [], skipped = [];
  const ev = (role, o) => { events.push({ role, status: o.status || 'active', label: o.label || null, flightNo: o.flightNo || null, place: o.place || null, date: o.date || null, time: o.time || null }); for (const l of o.lines || []) { used.add(l); usedEv.add(l); } };
  const qv = (value, l) => (value && l ? { value, quote: l.raw } : null);

  // 予約番号（本文のラベルつきの行を優先。なければ件名）
  let ref = null;
  for (const l of body) { const r = readRef(l); if (r) { ref = r; used.add(l); break; } }
  if (!ref) {
    const subj = lines.find((l) => /^(件名|subject)\s*[:：]/i.test(l.raw));
    const m = subj && /(?:予約番号|ref(?:erence)?|booking(?: reference| id)?|お問い合わせ番号)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-./]{2,}[A-Za-z0-9])/i.exec(subj.raw.normalize('NFKC'));
    if (m) ref = { value: m[1], quote: subj.raw };
  }
  const name = readName(lines, type);

  // 日付の行（ラベルつき、またはキャンセル以外で日付を含む本文の行）
  const DATE_LABEL = /^(日付|日程|搭乗日|乗車日|ご乗車日|ご来園日|来園日|入場日|利用日|ご利用日|宿泊日|ご宿泊日|日時|ご予約日|予約日|ツアー日|催行日|date|travel date|visit date|tour date)$/;
  const statusOf = (l) => (OLD.test(low(l.label)) || (OLD.test(low(l.raw)) && !NEW.test(low(l.raw))) ? 'superseded' : 'active');
  let cur = { date: null, dateLine: null, flight: null, flightLine: null };
  const segs = [];   // フライトの区間：{ flightNo, flightLine, date, dateLine }
  let stay = null;   // 宿泊日の行：{ line, dates }

  for (const l of body) {
    const lab = low(l.label), text = low(l.raw);
    const ds = datesOf(l.raw, year), ts = timesOf(l.raw);
    const cancelLine = CANCEL.test(text);

    // ---- 日付の行
    if (ds.length && !cancelLine && (DATE_LABEL.test(lab) || !ts.length || type === 'tour' || isChange)) {
      if (!(type === 'hotel' && /宿泊日|ご宿泊日|宿泊期間|stay|dates/.test(lab))) { cur.date = ds[0]; cur.dateLine = l; }
      if (/宿泊日|ご宿泊日|宿泊期間|stay|dates/.test(lab)) { stay = { line: l, dates: ds }; used.add(l); }
      if (type === 'flight' && segs.length && !segs[segs.length - 1].date) { segs[segs.length - 1].date = ds[0]; segs[segs.length - 1].dateLine = l; }
    }
    // ---- 便名の行
    if (type === 'flight') {
      const fm = /(?<![A-Za-z0-9])([A-Z][A-Z0-9]|[0-9][A-Z])\s?(\d{1,4})(?![\d:])/.exec(l.raw.normalize('NFKC').toUpperCase());
      if (fm && (/^(便名|便|flight|flight no\.?|flight number)$/.test(lab) || ts.length >= 2)) {
        const seg = { flightNo: fm[1] + fm[2], flightLine: l, date: ds[0] || null, dateLine: ds[0] ? l : null };
        if (!isChange || !segs.some((s) => s.flightNo === seg.flightNo)) segs.push(seg);
        cur.flight = seg; used.add(l);
      }
    }

    // ---- 値段
    if (findPrices(l.raw).length) {
      const kind = priceKind(l.raw) || (prices.some((p) => p.kind === 'total') ? null : priceKind(lab + ' total'));
      const p = findPrices(l.raw)[0];
      if (kind && p.currency !== '$') prices.push({ kind, label: l.label && !/\d/.test(l.label.normalize('NFKC')) ? l.label.replace(/^[■□●・]/, '') : null, currency: canonCurrency(p.currency), amount: { value: p.amount, quote: l.raw } });
      else if (kind) prices.push({ kind, label: null, currency: '$', amount: { value: p.amount, quote: l.raw } });
      used.add(l);
    }
    if (!ts.length) continue;
    if (OPENING.test(text) && !/入場枠|入場時間|time slot|entry/.test(text)) { skipped.push({ line: l.n, text: l.raw, reason: '開園・営業時間・ラストオーダーの行（予定の時刻ではない）' }); continue; }
    const status = isChange ? statusOf(l) : 'active';

    // ---- キャンセルの期限
    if (cancelLine) {
      if (ds.length && /まで|until|以降|after|before|期限|deadline/.test(text) && !/add-?on|オプション/.test(text)) ev('cancel_deadline', { date: qv(ds[0], l), time: qv(ts[0], l), lines: [l] });
      else skipped.push({ line: l.n, text: l.raw, reason: 'キャンセル・返金の行' });
      continue;
    }

    // ---- フライト
    if (type === 'flight') {
      const seg = cur.flight;
      const segDate = (s) => (ds.length ? qv(ds[0], l) : s?.date ? qv(s.date, s.dateLine) : null);
      if (ts.length >= 2 && ARROW.test(l.raw) && !LIMIT.test(text)) {             // 1行に発着が並ぶ行
        const v = String(l.value || l.raw);
        const parts = v.split(ARROW);
        const fl = seg ? qv(seg.flightNo, seg.flightLine) : null;
        ev('depart', { status, label: '出発', flightNo: fl, place: qv(placeOf(parts[0].replace(/^.*?\d{4}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*\d{1,2}\s*(?:[(（][^)）]*[)）])?\s*/, '').replace(/^\s*\d+\s+/, '')), l), date: segDate(seg), time: qv(ts[0], l), lines: [l] });
        ev('arrive', { status, label: '到着', flightNo: fl, place: qv(placeOf(parts.slice(1).join(' ')), l), date: segDate(seg), time: qv(ts[1], l), lines: [l] });
        continue;
      }
      if (/^(出発|発|depart|departure|dep\.?)/.test(lab) || (/出発/.test(lab) && !LIMIT.test(text))) {
        if (seg && !seg.date && ds.length) { seg.date = ds[0]; seg.dateLine = l; }   // 出発の行に書かれた日付が、その便の日付
        ev('depart', { status, label: '出発', flightNo: seg ? qv(seg.flightNo, seg.flightLine) : null, place: qv(placeOf(l.value), l), date: segDate(seg), time: qv(ts[0], l), lines: [l] });
        continue;
      }
      if (/^(到着|着|arrive|arrival|arr\.?)/.test(lab)) {
        const overnight = /\+1|翌日|next day/.test(text) && !ds.length;
        if (overnight) { skipped.push({ line: l.n, text: l.raw, reason: '到着が翌日で、日付が書かれていない（日付は計算しない）' }); continue; }
        ev('arrive', { status, label: '到着', flightNo: seg ? qv(seg.flightNo, seg.flightLine) : null, place: qv(placeOf(l.value), l), date: segDate(seg), time: qv(ts[0], l), lines: [l] });
        continue;
      }
      if (LIMIT.test(text) && FLIGHT_LIMIT_CTX.test(text) && ts.length === 1) {
        const target = /往路|行き|outbound/.test(text) ? segs[0] : /復路|帰り|return|inbound/.test(text) ? segs[segs.length - 1] : segs.length === 1 ? segs[0] : null;
        if (target?.date) { ev('deadline', { label: /保安/.test(text) ? '保安検査の締切' : /gate|搭乗口/.test(text) ? '搭乗口の締切' : 'チェックイン締切', flightNo: qv(target.flightNo, target.flightLine), date: qv(target.date, target.dateLine), time: qv(ts[0], l), lines: [l] }); continue; }
        skipped.push({ line: l.n, text: l.raw, reason: '締切の時刻が、どの便のものか決められない' });
        continue;
      }
    }

    // ---- 鉄道（1行に発着）
    if (type === 'rail' && ts.length >= 2 && ARROW.test(l.raw)) {
      const parts = String(l.value || l.raw).split(ARROW);
      const date = ds.length ? qv(ds[0], l) : cur.date ? qv(cur.date, cur.dateLine) : null;
      ev('depart', { label: '出発', place: qv(placeOf(parts[0]), l), date, time: qv(ts[0], l), lines: [l] });
      ev('arrive', { label: '到着', place: qv(placeOf(parts.slice(1).join(' ')), l), date, time: qv(ts[1], l), lines: [l] });
      continue;
    }

    // ---- 宿
    if (type === 'hotel' && /チェックイン|check-?in/.test(lab) && !LIMIT.test(lab) && !/online|オンライン/.test(text)) {
      const date = ds.length ? qv(ds[0], l) : stay ? qv(stay.dates[0], stay.line) : cur.date ? qv(cur.date, cur.dateLine) : null;
      ev('checkin', { label: 'チェックイン', date, time: qv(ts[0], l), lines: [l] });
      continue;
    }
    if (type === 'hotel' && /チェックアウト|check-?out/.test(lab)) {
      const date = ds.length ? qv(ds[0], l) : stay && stay.dates.length >= 2 ? qv(stay.dates[stay.dates.length - 1], stay.line) : null;
      if (!date) { skipped.push({ line: l.n, text: l.raw, reason: 'チェックアウトの日付が書かれていない（日付は計算しない）' }); continue; }
      ev('checkout', { label: 'チェックアウト', date, time: qv(ts[0], l), lines: [l] });
      continue;
    }

    // ---- お迎え・送迎・ツアー・食事・入場
    const dateFor = () => (ds.length ? qv(ds[0], l) : cur.date ? qv(cur.date, cur.dateLine) : null);
    const roleBy = [
      [/お迎え|pick-?up|送迎時刻|送迎時間|集合時刻|集合時間|集合/, 'pickup', 'お迎え'],
      [/^(入場枠|入場時間|入場時刻|ご入場|入館時間|time slot|entry time|entry slot|entry)/, 'start', '入場'],
      [/開始|tour starts?|^starts?\b|^start time|出発時刻/, 'start', '開始'],
      [/終了|解散|tour ends?|^ends?\b|^end time|drop-?off/, 'end', '終了'],
      [/^(時間|時刻|日時|ご予約時間|ご予約日時|予約時間|予約時刻|time|reservation time)$/, 'start', '予約'],
    ];
    const hit = roleBy.find(([re]) => re.test(lab) || (isChange && re.test(text)));
    if (hit && ['tour', 'transfer', 'restaurant', 'ticket', 'rail', 'other'].includes(type)) {
      if (hit[1] === 'pickup' && type === 'transfer' && /flight|便|arrival|到着/.test(text) && !/pick-?up|お迎え/.test(lab)) { skipped.push({ line: l.n, text: l.raw, reason: '便の到着時刻（お迎えの時刻ではない）' }); continue; }
      const t = hit[1] === 'start' && /^(入場枠|入場時間|time slot)/.test(lab) ? ts[0] : ts[0];
      ev(hit[1], { status, label: hit[2], date: dateFor(), time: qv(t, l), lines: [l] });
      continue;
    }
    if (!usedEv.has(l)) skipped.push({ line: l.n, text: l.raw, reason: 'この行の時刻は、決まった書き方に当てはまらないので読んでいない' });
  }

  const booking = {
    type: outType, status: /^(件名|subject)/i.test(lines[0]?.raw || '') && /予約(?:が|を)?(?:取り消|キャンセル)|booking (?:has been )?cancell?ed|reservation cancell?ed/.test(low(lines[0].raw)) ? 'cancelled' : 'confirmed',
    isChangeNotice: isChange, name, ref, events, prices, notes: [],
  };
  return { doc: { doc: doc.id, docType: isChange ? 'change' : outType, bookings: events.length || ref || prices.length ? [booking] : [] }, info: { id: doc.id, type, isChange, events: events.length, prices: prices.length, ref: ref?.value ?? null, skipped } };
}

/** 文書の列を、AI の読み取りと同じ形の抽出結果にする。 */
export function extractLocal(docs) {
  const documents = [], info = [];
  for (const d of docs || []) { const r = readDoc(d); documents.push(r.doc); info.push(r.info); }
  return { documents, info };
}

/**
 * AI を使わずに読み取り、裏取り・まとめ・組み立てをして、取り込みの断片を返す（import/index.mjs の importDocuments と同じ形）。
 * @param {{id:string,text:string}[]} docs
 * @param {{checked?:string, includeRaw?:boolean}} opts
 */
export function importLocal(docs, opts = {}) {
  const checked = opts.checked || new Date().toISOString().slice(0, 10);
  const { documents, info } = extractLocal(docs);
  const extraction = { documents };
  const g = groundExtraction(extraction, docs, {});
  const merged = mergeBookings(g.bookings, g.warnings, docs);
  const { bookings, days } = buildFragment(merged, { checked });
  const valueCount = bookings.reduce((n, b) => n + (b.ref ? 1 : 0) + b.prices.length +
    b.events.reduce((m, e) => m + 1 + (e.time ? 1 : 0) + (e.flightNo ? 1 : 0), 0), 0);
  const fragment = {
    version: 1, kind: 'fragment', bookings, days,
    report: {
      checked,
      engine: [{ engine: 'local-rules', docs: docs.map((d) => d.id), cost_usd: 0 }],
      documents: docs.map((d) => ({ id: d.id, chars: String(d.text ?? '').length })),
      stats: {
        verifiedValues: valueCount,
        ungrounded: g.issues.length,
        dropped: g.issues.filter((i) => i.action !== 'marked_ai').length,
        markedAi: 0,
        warnings: g.warnings.length,
        changes: bookings.reduce((n, b) => n + b.history.length, 0),
      },
      ungrounded: g.issues,
      warnings: g.warnings,
      local: { docs: info },
    },
  };
  if (opts.includeRaw) fragment.report.raw = extraction;
  return fragment;
}
