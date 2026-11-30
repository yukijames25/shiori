// SHIORI Studio の編集操作（純関数）。ブラウザ（app.html）と Node（テスト・代役スクリプト）の両方で使う。
// 依存なし。データの形は agency/SCHEMA.md。
//
// ここにあるのは「画面の1操作」に当たるものだけ：欄に値を入れる、項目を足す・消す・並べ替える、
// 取り込みの候補を日程に入れる。画面の欄の名前（label）もここで決める。

export const SRC_KINDS = ['booking', 'official', 'timetable', 'user', 'ai'];
export const SRC_LABEL = { booking: '予約', official: '公式', timetable: '時刻表', user: 'お客様', ai: 'AI（未確認）' };
export const MODES = [['transit', '電車・バス'], ['walking', '徒歩'], ['driving', '車']];

const F = (key, label, type = 'text', extra = {}) => ({ key, label, type, ...extra });
const MODE = (key = 'mode') => F(key, '行き方', 'select', { options: MODES });

// 欄の型: text / short / area / date / color / num / bool / coord（緯度, 経度）/ coords（1行に1つ）/ lines（1行に1つ）/ select
export const AGENCY_FIELDS = [
  F('agency.name', '旅行会社の名前'),
  F('agency.tagline', '会社のひとこと'),
  F('agency.color', '会社の色', 'color'),
  F('agency.contact', '旅行中の連絡先'),
  F('agency.footer', 'フッターの注意書き', 'area'),
];
export const TRIP_FIELDS = [
  F('trip.eyebrow', '小見出し'),
  F('trip.title', '旅行名', 'area'),
  F('trip.subtitle', '副題'),
  F('trip.rev.version', '版'),
  F('trip.rev.note', '変更の理由'),
  F('trip.start', '出発日', 'date'),
  F('trip.end', '帰着日', 'date'),
  F('trip.timezone', 'タイムゾーン'),
  F('trip.currency.local', '現地の通貨', 'short'),
  F('trip.currency.home', '自国の通貨', 'short'),
  F('trip.currency.rate', '両替レート', 'num'),
  F('trip.base.name', '宿の名前'),
  F('trip.base.address', '宿の住所'),
  F('trip.base.tel', '宿の電話'),
  F('trip.base.at', '宿の座標', 'coord'),
  F('trip.brandBar', '表紙の帯の色', 'lines'),
];
export const DAY_FIELDS = [
  F('date', '日付', 'date'),
  F('label', 'ラベル', 'short'),
  F('title', '見出し'),
  F('chips', 'チップ', 'lines'),
  F('now', '今日のひと言', 'area'),
];
export const ROUTELINK_FIELDS = [
  F('routeLink.label', '経路リンクの名前'),
  F('routeLink.from', '経路リンクの出発座標', 'coord'),
  F('routeLink.to', '経路リンクの到着座標', 'coord'),
  MODE('routeLink.mode'),
  F('routeLink.via', '経由地の座標', 'coords'),
];
export const MAP_CAPTION = F('map.caption', '地図の説明');
export const MAP_PINS = { list: 'map.pins', itemLabel: '地図のピン', fields: [F('n', '番号', 'short'), F('label', '名前'), F('at', '座標', 'coord'), F('color', '色', 'color')] };
export const MAP_LINES = { list: 'map.lines', itemLabel: '地図の線', fields: [F('from', 'どのピンから', 'short'), F('to', 'どのピンまで', 'short'), F('color', '色', 'color'), F('dashed', '点線', 'bool')] };

const ITEM3 = [F('tag', '種類', 'short'), F('title', '内容'), F('note', '補足', 'area')];
export const SECTION_SPEC = {
  timeline: { label: 'タイムライン', list: 'items', itemLabel: '予定', src: true,
    fields: [F('time', '時刻', 'short'), F('title', '内容'), F('note', '補足', 'area'), F('hi', '強調', 'bool')] },
  route: { label: '経路', list: 'steps', itemLabel: '駅・区間', src: true,
    variantKey: 'type', variantLabel: '駅か区間か', variants: [['stop', '駅・場所'], ['leg', '区間']],
    variantFields: {
      stop: [F('n', '番号', 'short'), F('name', '名前'), F('code', '駅番号', 'short'), F('color', '色', 'color'), F('sub', '小書き'), F('tip', '乗換のコツ', 'area')],
      leg: [F('line', '路線'), F('color', '色', 'color'), F('dir', '行き先', 'area'), F('facts', '駅数・分・運賃'), F('dashed', '点線', 'bool')],
    } },
  flights: { label: 'フライト', list: 'items', itemLabel: '行', src: true, fields: ITEM3 },
  bookings: { label: '予約のまとめ', list: 'items', itemLabel: '行', src: true, fields: ITEM3 },
  meals: { label: '食事の候補', list: 'cands', itemLabel: '候補', src: true,
    own: [F('note', 'ひとこと', 'area')],
    fields: [F('rank', '順位', 'short'), F('name', '店名'), F('tag', '特徴'), F('desc', '説明', 'area'), F('hours', '営業時間'), F('at', '座標', 'coord'), F('place', '地図での名前'), MODE()] },
  legs: { label: '徒歩の経路', list: 'legs', itemLabel: '区間', src: true,
    own: [F('note', 'ひとこと', 'area')],
    fields: [F('title', '区間'), F('dist', '距離・時間'), F('note', '補足', 'area'), F('from', '出発の座標', 'coord'), F('to', '到着の座標', 'coord'), F('toName', '到着地の名前'), MODE()] },
  notes: { label: 'メモ', list: 'items', itemLabel: '文', strings: true, own: [F('tip', 'ヒント', 'area')] },
  checklist: { label: 'チェックリスト', list: 'items', itemLabel: '項目', strings: true },
  budget: { label: '予算', list: 'items', itemLabel: '費目', src: true,
    own: [F('total', '合計の目安'), F('tip', 'ヒント', 'area')],
    fields: [F('label', '項目'), F('amount', '金額', 'short'), F('note', '補足')] },
  promo: { label: 'ご提案（広告）', ownSrc: true,
    own: [F('head', '見出し'), F('body', '本文', 'area'), F('notes', '箇条書き', 'lines'), F('at', '座標', 'coord'), F('place', '地図での名前'), MODE(),
      F('offer.label', 'ボタンの文字'), F('offer.href', 'ボタンのリンク'), F('adLabel', '広告の表示')] },
};
export const SECTION_KINDS = Object.keys(SECTION_SPEC);
export const SECTION_FIELDS = [F('title', 'タイトル'), F('open', '最初から開く', 'bool')];
export const SRC_FIELDS = [
  F('src.kind', '出典', 'select', { options: SRC_KINDS.map(k => [k, SRC_LABEL[k]]) }),
  F('src.ref', '出典の確認先'),
  F('src.checked', '確認日', 'date'),
];

/** その項目で使う欄（route は type で変わる）。 */
export function itemFields(kind, item) {
  const spec = SECTION_SPEC[kind];
  if (!spec) return [];
  if (spec.variantKey) return spec.variantFields[item?.[spec.variantKey]] || [];
  return spec.fields || [];
}

// ---------------------------------------------------------------- 日付
export function isoToday(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function isISODate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!m) return false;
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return dt.getUTCFullYear() === +m[1] && dt.getUTCMonth() === +m[2] - 1 && dt.getUTCDate() === +m[3];
}
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- パス
/** "days[0].sections[1].items[2].time" → ['days', 0, 'sections', 1, 'items', 2, 'time'] */
export function parsePath(path) {
  const out = [];
  for (const m of String(path).matchAll(/([^.[\]]+)|\[(\d+)\]/g)) out.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  return out;
}
export function joinPath(tokens) {
  return tokens.map((t, i) => (typeof t === 'number' ? `[${t}]` : (i ? '.' : '') + t)).join('');
}
export function getAt(obj, path) {
  let cur = obj;
  for (const t of parsePath(path)) { if (cur === null || cur === undefined) return undefined; cur = cur[t]; }
  return cur;
}
const isEmpty = v => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const isPlain = x => x !== null && typeof x === 'object' && !Array.isArray(x);

/**
 * 値を入れる。空（''・undefined・空の配列）ならその欄を消す。途中の入れ物は作る。
 * 欄を消して空になった入れ物（src, offer, rev, map など）も消す。配列の要素と最上位（trip, agency）は消さない。
 */
export function setAt(obj, path, value) {
  const tokens = parsePath(path);
  if (!tokens.length) throw new Error('empty path');
  const chain = [obj];
  let cur = obj;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i];
    if (cur[t] === undefined || cur[t] === null) {
      if (isEmpty(value)) return obj;           // 消すだけなら入れ物は作らない
      cur[t] = typeof tokens[i + 1] === 'number' ? [] : {};
    }
    cur = cur[t];
    chain.push(cur);
  }
  const last = tokens[tokens.length - 1];
  if (Array.isArray(cur)) { cur[last] = value ?? ''; return obj; }
  if (!isEmpty(value)) { cur[last] = value; return obj; }
  delete cur[last];
  for (let i = chain.length - 1; i >= 2; i--) {    // i>=2: 最上位のキー（trip など）は残す
    const holder = chain[i - 1];
    if (!isPlain(chain[i]) || Object.keys(chain[i]).length || Array.isArray(holder)) break;
    delete holder[tokens[i - 1]];
  }
  return obj;
}
/** 配列の要素、またはオブジェクトのキーを消す。 */
export function removeAt(obj, path) {
  const tokens = parsePath(path);
  const last = tokens.pop();
  const holder = tokens.length ? getAt(obj, joinPath(tokens)) : obj;
  if (holder === undefined || holder === null) return obj;
  if (Array.isArray(holder)) holder.splice(last, 1); else delete holder[last];
  return obj;
}
/** 配列の要素を上下に動かす。動いたら新しい位置、動かなければ元の位置を返す。 */
export function moveAt(obj, path, delta) {
  const tokens = parsePath(path);
  const i = tokens.pop();
  const arr = getAt(obj, joinPath(tokens));
  const j = i + delta;
  if (!Array.isArray(arr) || j < 0 || j >= arr.length) return i;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  return j;
}

// ---------------------------------------------------------------- 欄の値
/** 画面の文字 → データの値。戻り値 { ok, value }。ok:false は「書式が違うので入れない」。 */
export function parseValue(type, raw) {
  if (type === 'bool') return { ok: true, value: raw === true || raw === 'true' || raw === 'はい' ? true : undefined };
  const s = String(raw ?? '');
  if (type === 'area' || type === 'text') return { ok: true, value: s === '' ? undefined : s };
  const t = s.trim();
  if (t === '') return { ok: true, value: undefined };
  if (type === 'num') { const n = Number(t.replace(/,/g, '')); return Number.isFinite(n) ? { ok: true, value: n } : { ok: false }; }
  if (type === 'coord') { const c = parseCoord(t); return c ? { ok: true, value: c } : { ok: false }; }
  if (type === 'coords') {
    const cs = t.split(/\r?\n/).map(x => x.trim()).filter(Boolean).map(parseCoord);
    return cs.every(Boolean) ? { ok: true, value: cs } : { ok: false };
  }
  if (type === 'lines') return { ok: true, value: s.split(/\r?\n/).map(x => x.trim()).filter(Boolean) };
  return { ok: true, value: t };
}
function parseCoord(t) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,、 ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(t).normalize('NFKC'));
  return m ? [Number(m[1]), Number(m[2])] : null;
}
/** データの値 → 画面の文字。 */
export function formatValue(type, v) {
  if (v === undefined || v === null) return type === 'bool' ? false : '';
  if (type === 'bool') return v === true;
  if (type === 'coord') return Array.isArray(v) ? v.join(', ') : String(v);
  if (type === 'coords') return Array.isArray(v) ? v.map(c => (Array.isArray(c) ? c.join(', ') : String(c))).join('\n') : String(v);
  if (type === 'lines') return Array.isArray(v) ? v.join('\n') : String(v);
  return String(v);
}
/** 欄に値を入れる（1操作）。書式が違えば false を返して何もしない。 */
export function setField(trip, path, type, raw) {
  const r = parseValue(type, raw);
  if (!r.ok) return false;
  setAt(trip, path, r.value);
  return true;
}

// ---------------------------------------------------------------- 作る・足す
export function newTrip() {
  return { version: 1, agency: { name: '', color: '#0E7C74' }, trip: { title: '', start: '', end: '', timezone: 'Asia/Tokyo' }, days: [] };
}
export function newSection(kind) {
  const spec = SECTION_SPEC[kind];
  if (!spec) throw new Error('unknown section kind: ' + kind);
  const sec = { kind, title: spec.label, open: true };
  if (spec.list) sec[spec.list] = [];
  return sec;
}
export function newItem(kind, variant) {
  const spec = SECTION_SPEC[kind];
  if (spec.strings) return '';
  if (spec.variantKey) return { [spec.variantKey]: variant || spec.variants[0][0] };
  return {};
}
/** 日を足す。日付がなければ、最後の日の翌日（なければ出発日）。足した位置を返す。 */
export function addDay(trip, date) {
  trip.days = Array.isArray(trip.days) ? trip.days : [];
  const last = trip.days[trip.days.length - 1];
  const d = date || (last && isISODate(last.date) ? addDays(last.date, 1) : (isISODate(trip.trip?.start) ? trip.trip.start : isoToday()));
  trip.days.push({ date: d, label: `DAY ${trip.days.length + 1}`, title: '', sections: [] });
  return trip.days.length - 1;
}
/** 出発日〜帰着日のうち、まだない日を足す（31日まで）。足した数を返す。 */
export function daysFromRange(trip) {
  const s = trip.trip?.start, e = trip.trip?.end;
  if (!isISODate(s) || !isISODate(e) || s > e) return 0;
  trip.days = Array.isArray(trip.days) ? trip.days : [];
  const have = new Set(trip.days.map(d => d.date));
  let added = 0;
  for (let d = s, n = 0; d <= e && n < 31; d = addDays(d, 1), n++) {
    if (have.has(d)) continue;
    trip.days.push({ date: d, label: '', title: '', sections: [] });
    added++;
  }
  if (added) {
    trip.days.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    trip.days.forEach((d, i) => { if (!d.label) d.label = `DAY ${i + 1}`; });
  }
  return added;
}
/** セクションを足す。container は "days[0]" か "memo"。足した位置を返す。 */
export function addSection(trip, container, kind) {
  if (container === 'memo' && !trip.memo) trip.memo = { title: 'メモ', sections: [] };
  const holder = getAt(trip, container);
  if (!holder) throw new Error('no such container: ' + container);
  holder.sections = Array.isArray(holder.sections) ? holder.sections : [];
  holder.sections.push(newSection(kind));
  return holder.sections.length - 1;
}
/** 項目を足す。listPath は "days[0].sections[1].items" や "days[0].map.pins"。足した位置を返す。 */
export function addItem(trip, listPath, item) {
  let arr = getAt(trip, listPath);
  if (!Array.isArray(arr)) { setAt(trip, listPath, [item]); return 0; }
  arr.push(item);
  return arr.length - 1;
}
/** 出典の種類を選ぶ。srcPath は "….src" や "trip.currency.rateSrc"。'' なら出典ごと消す。新しく付けるときは確認日を今日にする。 */
export function setSrcKind(trip, srcPath, kind, today = isoToday()) {
  if (!kind) { removeAt(trip, srcPath); return; }
  const cur = getAt(trip, srcPath);
  if (!isPlain(cur)) setAt(trip, srcPath, { kind, ref: '', checked: today });
  else cur.kind = kind;
}

// ---------------------------------------------------------------- 複製・賢い追加・まとめて入れる
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
/** 番号の並び（'1','2',…）の次。数字の番号が1つもなければ、空の並びのときだけ '1'。 */
function nextNumber(list) {
  const nums = (list || []).map((n) => (/^\d+$/.test(String(n ?? '')) ? Number(n) : null)).filter((n) => n !== null);
  if (!nums.length) return (list || []).length ? undefined : '1';
  return String(Math.max(...nums) + 1);
}
/**
 * 配列の要素（項目・セクション・日）を複製して、すぐ後ろに入れる。新しい位置を返す（できなければ -1）。
 * 日は日付を1日進め、「DAY n」の形のラベルは振り直す。ピンは番号を次の数にする。
 */
export function duplicateAt(trip, path) {
  const tokens = parsePath(path);
  const i = tokens.pop();
  const listPath = joinPath(tokens);
  const arr = getAt(trip, listPath);
  if (!Array.isArray(arr) || typeof i !== 'number' || arr[i] === undefined) return -1;
  const copy = withoutPlanned(clone(arr[i]));   // 「予定・見積もり」の確認は、複製には引き継がない（その行で確かめ直す）
  if (listPath === 'days') {
    if (isISODate(copy.date)) copy.date = addDays(copy.date, 1);
    arr.splice(i + 1, 0, copy);
    arr.forEach((d, k) => { if (k > i && /^DAY \d+$/.test(String(d.label ?? ''))) d.label = `DAY ${k + 1}`; });
    return i + 1;
  }
  if (tokens[tokens.length - 1] === 'pins' && copy && typeof copy === 'object') {
    const n = nextNumber(arr.map((p) => p?.n));
    if (n !== undefined) copy.n = n;
  }
  arr.splice(i + 1, 0, copy);
  return i + 1;
}
/**
 * 「＋追加」で足す項目。前の行から分かることは先に入れておく（番号の続き、同じ色、同じ行き方、前の到着地＝次の出発地）。
 * kind はセクションの種類。地図のピン・線は kind なしで、listPath（…map.pins / …map.lines）から判断する。
 */
export function smartItem(trip, listPath, kind, variant) {
  const arr = getAt(trip, listPath);
  const list = Array.isArray(arr) ? arr : [];
  const prev = list[list.length - 1];
  const tokens = parsePath(listPath);
  const tail = tokens[tokens.length - 1];
  if (!kind) {
    const item = {};
    if (tail === 'pins') {
      const n = nextNumber(list.map((p) => p?.n));
      if (n !== undefined) item.n = n;
      if (prev?.color) item.color = prev.color;
    } else if (tail === 'lines') {
      const pins = getAt(trip, joinPath([...tokens.slice(0, -1), 'pins'])) || [];
      const from = prev?.to !== undefined ? String(prev.to) : pins[0]?.n !== undefined ? String(pins[0].n) : undefined;
      const fi = pins.findIndex((p) => String(p?.n) === from);
      if (from !== undefined && fi >= 0) {
        item.from = from;
        if (pins[fi + 1]?.n !== undefined) item.to = String(pins[fi + 1].n);
        if (pins[fi].color) item.color = pins[fi].color;
      }
    }
    return item;
  }
  const item = newItem(kind, variant);
  if (typeof item !== 'object') return item;
  if (kind === 'route') {
    if (item.type === 'stop') {
      const n = nextNumber(list.filter((s) => s?.type === 'stop').map((s) => s?.n));
      if (n !== undefined) item.n = n;
    }
    if (prev?.color) item.color = prev.color;
  } else if (kind === 'meals') {
    item.rank = `第${list.length + 1}候補`;
    if (prev?.mode) item.mode = prev.mode;
  } else if (kind === 'legs') {
    if (Array.isArray(prev?.to)) item.from = clone(prev.to);
    if (prev?.mode) item.mode = prev.mode;
  }
  return item;
}
/**
 * ピンを並んでいる順に線でつなぐ（まだない組だけ足す）。線の色は出発側のピンの色。足した数を返す。
 * dayPath は "days[0]"。
 */
export function connectPins(trip, dayPath) {
  const pins = (getAt(trip, dayPath + '.map.pins') || []).filter((p) => p && p.n !== undefined && p.n !== '');
  if (pins.length < 2) return 0;
  const lines = getAt(trip, dayPath + '.map.lines') || [];
  const have = new Set(lines.map((l) => `${l?.from}>${l?.to}`));
  let added = 0;
  for (let i = 0; i < pins.length - 1; i++) {
    const from = String(pins[i].n), to = String(pins[i + 1].n);
    if (have.has(`${from}>${to}`) || have.has(`${to}>${from}`)) continue;
    const line = { from, to };
    if (pins[i].color) line.color = pins[i].color;
    addItem(trip, dayPath + '.map.lines', line);
    added++;
  }
  return added;
}
/** いくつかの項目を、並びの最後にまとめて足す。足した数を返す。 */
export function insertItems(trip, listPath, items) {
  let n = 0;
  for (const it of items || []) { addItem(trip, listPath, withoutPlanned(clone(it))); n++; }
  return n;
}
/** 出典をまるごと入れる（出典帳から選んだとき）。 */
export function setSource(trip, srcPath, src) {
  setAt(trip, srcPath, { kind: src.kind, ref: src.ref ?? '', checked: src.checked ?? '' });
}

// ---------------------------------------------------------------- 「予定・見積もり」の確認（planned）
// planned: true は「この行の時刻・金額は外の事実ではなく、自分たちで決めた予定・見積もり」という担当者の確認。
// validate.mjs はこの行に出典がなくてもエラーにしない。だから、画面の1行ごとの操作で、理由を書いたときだけ付ける。
// ほかの操作（複製・取り込み・まとめて入れる・＋追加）は、planned を付けない・引き継がない。
export const PLANNABLE_KINDS = ['timeline', 'budget'];
export const PLANNED_MIN_NOTE = 4;
/** 値の中の planned / plannedNote / plannedChecked を、入れ子まで取り除いた写しの中身（その場で書き換えて返す）。 */
export function withoutPlanned(x) {
  if (Array.isArray(x)) { x.forEach(withoutPlanned); return x; }
  if (isPlain(x)) {
    delete x.planned; delete x.plannedNote; delete x.plannedChecked;
    for (const v of Object.values(x)) withoutPlanned(v);
  }
  return x;
}
/** その項目に「予定・見積もり」の操作を出してよいか（kind はセクションの種類）。 */
export const canPlan = (kind, item) => PLANNABLE_KINDS.includes(kind) && isPlain(item);
/**
 * 「予定・見積もり」にすると危ない理由（外の事実に見える）。戻り値は画面に出す文の配列。止めはしない（担当者が判断する）。
 */
export function plannedRisks(item) {
  const out = [];
  if (!isPlain(item)) return out;
  const text = ['time', 'title', 'note', 'label', 'amount'].map((k) => (item[k] === undefined ? '' : String(item[k]))).join(' ').normalize('NFKC');
  if (/(?<![A-Za-z])[A-Z]{2,3}\d{2,4}(?!\d)|便|フライト|空港/.test(text)) out.push('便名・空港が入っています。便の時刻は、予約か時刻表の出典を付けてください。');
  if (/線|駅|バス|新幹線|特急|フェリー|シャトル/.test(text)) out.push('乗り物の時刻に見えます。時刻表か公式の出典を付けてください。');
  if (/予約|チケット|入場|入館|開館|閉館|営業|ツアー|チェックイン|チェックアウト/.test(text)) out.push('予約・入場・営業時間に見えます。予約か公式の出典を付けてください。');
  if (isPlain(item.src) && item.src.kind !== 'ai') out.push('すでに出典があります。予定・見積もりにする必要はありません。');
  return out;
}
/**
 * 担当者が理由を書いて確かめたときだけ、planned: true を付ける。
 * 戻り値 { ok, reason }。理由が短すぎる・項目でない・この種類では使えないときは何もしない。
 */
export function setPlanned(trip, itemPath, note, today = isoToday()) {
  const item = getAt(trip, itemPath);
  const tokens = parsePath(itemPath);
  const secPath = joinPath(tokens.slice(0, -2));
  const kind = getAt(trip, secPath)?.kind;
  if (!isPlain(item) || typeof tokens[tokens.length - 1] !== 'number' || !LIST_KEYS.has(tokens[tokens.length - 2])) return { ok: false, reason: 'not_item' };
  if (!canPlan(kind, item)) return { ok: false, reason: 'kind' };
  const n = String(note ?? '').trim();
  if (n.length < PLANNED_MIN_NOTE) return { ok: false, reason: 'note' };
  item.planned = true;
  item.plannedNote = n.slice(0, 200);
  item.plannedChecked = today;
  return { ok: true };
}
/** 「予定・見積もり」の確認を外す（出典が要る行に戻る）。 */
export function clearPlanned(trip, itemPath) {
  const item = getAt(trip, itemPath);
  if (!isPlain(item)) return false;
  delete item.planned; delete item.plannedNote; delete item.plannedChecked;
  return true;
}

/** 「予定・見積もり」として扱っている行の一覧（点検の画面で見直すため）。戻り値 [{ path, note, checked }] */
export function listPlanned(trip) {
  const out = [];
  const walk = (o, p) => {
    if (Array.isArray(o)) { o.forEach((v, i) => walk(v, `${p}[${i}]`)); return; }
    if (!isPlain(o)) return;
    if (o.planned === true) out.push({ path: p, note: o.plannedNote ?? '', checked: o.plannedChecked ?? '' });
    for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object') walk(v, p ? `${p}.${k}` : k);
  };
  walk(trip, '');
  return out;
}

// ---------------------------------------------------------------- 点検の結果を、画面の場所ごとにまとめる
const LIST_KEYS = new Set(['items', 'steps', 'cands', 'legs', 'pins', 'lines']);
/**
 * 点検の path（"days[0].sections[1].items[2].src.ref" など）を、その持ち主の項目の path にする。
 * 項目（並びの要素）がなければ、セクション → 日 → そのまま、の順に近いもの。
 */
export function issueOwner(path) {
  const t = parsePath(path);
  for (let i = t.length - 1; i > 0; i--) if (typeof t[i] === 'number' && LIST_KEYS.has(t[i - 1])) return joinPath(t.slice(0, i + 1));
  for (let i = t.length - 1; i > 0; i--) if (typeof t[i] === 'number' && t[i - 1] === 'sections') return joinPath(t.slice(0, i + 1));
  return path;
}
/** 点検の結果を持ち主ごとに集める。戻り値 Map<ownerPath, [{ path, message, level:'e'|'w' }]>（エラーが先）。 */
export function groupIssues(issues) {
  const m = new Map();
  const put = (x, level) => { const k = issueOwner(x.path); if (!m.has(k)) m.set(k, []); m.get(k).push({ ...x, level }); };
  (issues?.errors || []).forEach((x) => put(x, 'e'));
  (issues?.warnings || []).forEach((x) => put(x, 'w'));
  return m;
}
/** 日ごと（と共通メモ・それ以外）の件数。戻り値 { days: [{e, w}], memo: {e, w}, other: {e, w} } */
export function issueCounts(issues, nDays = 0) {
  const out = { days: Array.from({ length: nDays }, () => ({ e: 0, w: 0 })), memo: { e: 0, w: 0 }, other: { e: 0, w: 0 } };
  const add = (x, k) => {
    const t = parsePath(x.path);
    const box = t[0] === 'days' && typeof t[1] === 'number' ? (out.days[t[1]] ||= { e: 0, w: 0 }) : t[0] === 'memo' ? out.memo : out.other;
    box[k]++;
  };
  (issues?.errors || []).forEach((x) => add(x, 'e'));
  (issues?.warnings || []).forEach((x) => add(x, 'w'));
  return out;
}

// ---------------------------------------------------------------- 取り込みの候補
/**
 * 取り込みの断片（{days:[{date, sections:[{kind,title,items}]}]}）を、1件ずつ選べる候補の列にする。
 * 戻り値: [{ id, date, kind, sectionTitle, item, quotes }]
 */
export function proposalsFromFragment(fragment) {
  const out = [];
  (fragment?.days || []).forEach((d, di) => (d.sections || []).forEach((s, si) => (s.items || []).forEach((item, ii) => {
    out.push({ id: `p${di}_${si}_${ii}`, date: d.date, kind: s.kind, sectionTitle: s.title, item, quotes: item.quotes || [] });
  })));
  return out;
}
/**
 * 採用した候補を日程に入れる。日がなければ作る。同じ種類・同じタイトルのセクションがあればそこへ、なければ作る。
 * 戻り値 { added, newDays: [date], outside: [date] }（outside は旅行の期間の外の日付）
 */
export function mergeProposals(trip, proposals) {
  trip.days = Array.isArray(trip.days) ? trip.days : [];
  const res = { added: 0, newDays: [], outside: [] };
  for (const p of proposals) {
    if (!isISODate(p.date) || !SECTION_SPEC[p.kind]) continue;
    let day = trip.days.find(d => d.date === p.date);
    if (!day) {
      day = { date: p.date, label: '', title: '', sections: [] };
      trip.days.push(day);
      trip.days.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      day.label = `DAY ${trip.days.indexOf(day) + 1}`;
      res.newDays.push(p.date);
      const { start, end } = trip.trip || {};
      if ((isISODate(start) && p.date < start) || (isISODate(end) && p.date > end)) res.outside.push(p.date);
    }
    day.sections = Array.isArray(day.sections) ? day.sections : [];
    const title = p.sectionTitle || SECTION_SPEC[p.kind].label;
    let sec = day.sections.find(s => s.kind === p.kind && s.title === title);
    if (!sec) { sec = { kind: p.kind, title, open: true, [SECTION_SPEC[p.kind].list]: [] }; day.sections.push(sec); }
    const item = withoutPlanned(JSON.parse(JSON.stringify(p.item)));   // 取り込みの候補は「予定・見積もり」にしない
    delete item.quotes;
    sec[SECTION_SPEC[p.kind].list].push(item);
    res.added++;
  }
  return res;
}

// ---------------------------------------------------------------- 原文との照合（ローカル。外へは送らない）
const squash = s => String(s ?? '').normalize('NFKC').replace(/\s+/g, '');
/** quote が text にそのまま含まれるか（全角・半角と空白の違いは無視）。 */
export function quoteInText(quote, text) {
  const q = squash(quote);
  return q.length > 0 && squash(text).includes(q);
}
/**
 * 手で入れた値（時刻や予約番号）が書かれている行を、貼り付けた文書から探す。戻り値 [{ doc, line }]
 * 数字や英字で始まる・終わる値は、その外側に数字や英字が続く行を除く（「9:50」を「19:50」の行に当てない）。
 */
export function findLines(value, docs, max = 3) {
  const v = squash(value);
  const out = [];
  if (!v) return out;
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp((/^[0-9A-Za-z]/.test(v) ? '(?<![0-9A-Za-z])' : '') + esc + (/[0-9A-Za-z]$/.test(v) ? '(?![0-9A-Za-z])' : ''), 'i');
  for (const d of docs || []) for (const line of String(d.text || '').split(/\r?\n/)) {
    if (re.test(squash(line))) { out.push({ doc: d.id, line: line.trim() }); if (out.length >= max) return out; }
  }
  return out;
}
