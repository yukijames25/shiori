// SHIORI Studio の入力の手助け（純関数）。ブラウザ（app.html）と Node（テスト・代役スクリプト）の両方で使う。
// 依存は ops.mjs だけ。通信はしない（地図のリンクは文字として読むだけで、開かない）。
//
//   parseLatLng / parseMapLink / resolvePlace … 座標の文字・地図アプリのリンクを [緯度, 経度] と場所の名前にする
//   collectPlaces / mergePlaces / placesByName   … 場所帳（この旅と、保存済みの旅で使った場所）
//   COLOR_PRESETS / colorChoices / colorName      … 色のプリセット（fixture にある色だけ）
//   collectSources                                … 出典帳（この旅で使った出典）
//   parseTimelineText / parseLines / parseRows    … まとめて入れる（平文の予定表・1行1項目・「欄＝値｜…」の行）
//   History                                       … 元に戻す／やり直す

import { SECTION_SPEC, SRC_LABEL, MAP_PINS, MAP_LINES, parseValue, parsePath, joinPath, getAt, isISODate } from './ops.mjs';

// ================================================================ 座標の文字
const tidy = (s) => String(s ?? '').normalize('NFKC')
  .replace(/[′’´]/g, "'").replace(/[”〃]/g, '"').replace(/[−‐–—]/g, '-')
  .replace(/北緯/g, 'N').replace(/南緯/g, 'S').replace(/東経/g, 'E').replace(/西経/g, 'W')
  .replace(/度/g, '°').replace(/分/g, "'").replace(/秒/g, '"').trim();
const NUM = '[+-]?\\d{1,3}(?:\\.\\d+)?';
const DEC_RE = new RegExp(`^(?:([NS])\\s*)?(${NUM})\\s*°?\\s*([NS])?\\s*(?:[,;/]|\\s)\\s*(?:([EW])\\s*)?(${NUM})\\s*°?\\s*([EW])?$`, 'i');
const DMS = `(\\d{1,3})\\s*°\\s*(?:(\\d{1,2}(?:\\.\\d+)?)\\s*'\\s*)?(?:(\\d{1,2}(?:\\.\\d+)?)\\s*(?:"|'')\\s*)?`;
const DMS_RE = new RegExp(`^(?:([NS])\\s*)?${DMS}([NS])?\\s*[,;/]?\\s*(?:([EW])\\s*)?${DMS}([EW])?$`, 'i');
const inRange = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
const round = (n, d = 7) => Number(n.toFixed(d));

/**
 * 「1.2834, 103.8607」「1°18'24.7"N 103°49'40.2"E」「北緯35度41分22秒 東経139度41分30秒」などを [緯度, 経度] にする。
 * 読めない・範囲の外なら null。緯度と経度の入れ替えは推測しない。
 */
export function parseLatLng(text) {
  let s = tidy(text).replace(/^[([{<「（]\s*/, '').replace(/\s*[)\]}>」）]$/, '').replace(/、/g, ',');
  if (!s) return null;
  let m = DEC_RE.exec(s);
  if (m) {
    let lat = Number(m[2]), lng = Number(m[5]);
    if (/s/i.test(m[1] || m[3] || '')) lat = -Math.abs(lat);
    if (/w/i.test(m[4] || m[6] || '')) lng = -Math.abs(lng);
    return inRange(lat, lng) ? [lat, lng] : null;
  }
  m = DMS_RE.exec(s);
  if (m && (m[3] !== undefined || m[4] !== undefined || m[8] !== undefined || m[9] !== undefined)) {
    const dms = (d, mi, se) => Number(d) + Number(mi || 0) / 60 + Number(se || 0) / 3600;
    if (Number(m[3] || 0) >= 60 || Number(m[4] || 0) >= 60 || Number(m[8] || 0) >= 60 || Number(m[9] || 0) >= 60) return null;
    let lat = dms(m[2], m[3], m[4]), lng = dms(m[7], m[8], m[9]);
    if (/s/i.test(m[1] || m[5] || '')) lat = -lat;
    if (/w/i.test(m[6] || m[10] || '')) lng = -lng;
    return inRange(lat, lng) ? [round(lat, 6), round(lng, 6)] : null;
  }
  return null;
}

// ================================================================ 地図アプリのリンク
const dec = (s) => { try { return decodeURIComponent(String(s).replace(/\+/g, ' ')); } catch { return String(s).replace(/\+/g, ' '); } };
const isGoogle = (h) => /^(www\.|maps\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h);
const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'g.co', 'g.page', 'maps.apple', 'apple.co']);

/** "lat,lng" / "loc:lat,lng" / "名前@lat,lng" / "lat,lng(名前)" / 名前だけ → { at, name } */
function splitValue(v) {
  let s = dec(v ?? '').trim();
  if (!s) return { at: null, name: '' };
  s = s.replace(/^loc:\s*/i, '');
  let name = '';
  let m = /^(.*?)\s*\((.+)\)\s*$/.exec(s);
  if (m && parseLatLng(m[1])) { s = m[1]; name = m[2].trim(); }
  m = /^(.+)@\s*([+-]?\d[\d.,\s+-]*)$/.exec(s);
  if (m && parseLatLng(m[2])) return { at: parseLatLng(m[2]), name: m[1].trim() };
  const at = parseLatLng(s);
  return at ? { at, name } : { at: null, name: s };
}

/**
 * Google マップ／Apple マップ／OpenStreetMap のリンク、geo: の URI、または座標の文字を読む。**リンクは開かない。**
 * 戻り値：{ ok:true, at:[緯度,経度], name, via:'coord'|'link', approx } または { ok:false, reason, name? }
 *   approx:true … 場所そのものではなく、地図の中心（@緯度,経度）から取った。
 *   reason      … 'empty' | 'short'（短縮リンク。通信しないと開けない）| 'no_coords'（名前だけ）| 'unknown'
 */
export function parseMapLink(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty' };
  const plain = parseLatLng(raw);
  if (plain) return { ok: true, at: plain, name: '', via: 'coord', approx: false };
  const hit = /(?:https?:\/\/|geo:|maps:)[^\s<>"'「」]+/i.exec(raw);
  if (!hit) return { ok: false, reason: 'unknown' };
  let link = hit[0].replace(/[、。.,]+$/, '');
  if (!link.includes('(')) link = link.replace(/\)+$/, '');
  const good = (at, name = '', approx = false) => ({ ok: true, at, name: parseLatLng(name) ? '' : name.trim(), via: 'link', approx });

  // geo:1.30,103.82?q=1.30,103.82(名前)
  if (/^geo:/i.test(link)) {
    const [head, query = ''] = link.slice(4).split('?');
    const q = splitValue(new URLSearchParams(query).get('q') || '');
    const at = parseLatLng(head.split(';')[0]);
    if (q.at) return good(q.at, q.name);
    if (at && !(at[0] === 0 && at[1] === 0)) return good(at, q.name);
    return q.name ? { ok: false, reason: 'no_coords', name: q.name } : { ok: false, reason: 'unknown' };
  }
  let u;
  try { u = new URL(link.replace(/^maps:/i, 'https://maps.apple.com/')); } catch { return { ok: false, reason: 'unknown' }; }
  const host = u.hostname.toLowerCase();
  const P = u.searchParams;
  if (SHORT_HOSTS.has(host) || (host === 'goo.gl' && u.pathname.startsWith('/maps'))) return { ok: false, reason: 'short' };

  // ---- Apple マップ
  if (host === 'maps.apple.com') {
    const q = splitValue(P.get('q') || ''), name = (P.get('name') ? dec(P.get('name')) : '') || q.name;
    for (const key of ['coordinate', 'daddr', 'll']) { const v = splitValue(P.get(key) || ''); if (v.at) return good(v.at, name || v.name); }
    if (q.at) return good(q.at, name);
    for (const key of ['sll', 'near', 'center']) { const v = splitValue(P.get(key) || ''); if (v.at) return good(v.at, name, true); }
    const n = name || splitValue(P.get('daddr') || '').name || dec(P.get('address') || '');
    return n ? { ok: false, reason: 'no_coords', name: n } : { ok: false, reason: 'unknown' };
  }
  // ---- OpenStreetMap
  if (/(^|\.)openstreetmap\.org$/.test(host)) {
    const at = parseLatLng(`${P.get('mlat')},${P.get('mlon')}`);
    if (at) return good(at);
    const m = /map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/.exec(u.hash);
    const c = m && parseLatLng(`${m[1]},${m[2]}`);
    return c ? good(c, '', true) : { ok: false, reason: 'unknown' };
  }
  // ---- Google マップ
  if (!isGoogle(host)) return { ok: false, reason: 'unknown' };
  const path = u.pathname;
  const segs = path.split('/').filter(Boolean).map(dec);
  const mi = segs.indexOf('maps');
  const kind = mi >= 0 ? segs[mi + 1] : '';
  const rest = (mi >= 0 ? segs.slice(mi + 2) : []).filter((s) => !s.startsWith('@') && !s.startsWith('data='));
  let name = '';
  if (kind === 'place' || kind === 'search') name = rest[0] || '';
  // 1) 場所のピン（data= の中の !3d緯度!4d経度）
  const pin = [...path.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)].pop();
  if (pin && kind !== 'dir') { const at = parseLatLng(`${pin[1]},${pin[2]}`); if (at) return good(at, name); }
  // 2) 経路：行き先（最後の地点）
  if (kind === 'dir') {
    const dest = splitValue(P.get('destination') || '');
    if (dest.at) return good(dest.at, dest.name);
    const last = rest[rest.length - 1];
    if (last) { const v = splitValue(last); if (v.at) return good(v.at, v.name); name = v.name; }
    const wp = [...path.matchAll(/!1d(-?\d+(?:\.\d+)?)!2d(-?\d+(?:\.\d+)?)/g)].pop();   // 経路の data は 経度→緯度 の順
    if (wp) { const at = parseLatLng(`${wp[2]},${wp[1]}`); if (at) return good(at, name); }
    if (dest.name) name = dest.name;
  }
  // 3) 名前の位置に座標が入っている（/maps/place/1.30,103.82/ など）
  if (name) { const at = parseLatLng(name); if (at) return good(at, ''); }
  // 4) クエリ
  for (const key of ['destination', 'daddr', 'q', 'query', 'll', 'center', 'viewpoint', 'cbll']) {
    if (!P.has(key)) continue;
    const v = splitValue(P.get(key));
    if (v.at) return good(v.at, v.name || name);
    if (!name && v.name) name = v.name;
  }
  // 5) 地図の中心（@緯度,経度,ズーム）
  const c = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(path);
  if (c) { const at = parseLatLng(`${c[1]},${c[2]}`); if (at) return good(at, name, !!name); }
  const sll = splitValue(P.get('sll') || '');
  if (sll.at) return good(sll.at, name, true);
  return name ? { ok: false, reason: 'no_coords', name } : { ok: false, reason: 'unknown' };
}
export const MAP_LINK_REASON = {
  short: '短縮リンクは、この PC の中だけでは読めません。ブラウザで開いてから、アドレス欄の長いリンクを貼ってください。',
  no_coords: 'このリンクには座標が入っていません。地図で場所を開いてから、アドレス欄のリンクを貼ってください。',
  unknown: '緯度, 経度／地図アプリのリンク／場所帳の名前 のどれかを入れてください。',
};

// ================================================================ 場所帳
export const fmtCoord = (at) => (Array.isArray(at) ? at.join(', ') : '');
const okAt = (at) => Array.isArray(at) && at.length === 2 && inRange(at[0], at[1]);
const cleanName = (s) => String(s ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

/** しおりの中で使われている「名前つきの場所」を集める。戻り値 [{ name, at, from }]（同じ名前・同じ座標は1つ）。 */
export function collectPlaces(trip, from = '') {
  const out = [], seen = new Set();
  const add = (name, at) => {
    const n = cleanName(name);
    if (!n || !okAt(at)) return;
    const key = n + '|' + at.join(',');
    if (seen.has(key)) return;
    seen.add(key); out.push({ name: n, at: [at[0], at[1]], from });
  };
  add(trip?.trip?.base?.name, trip?.trip?.base?.at);
  const sections = (secs) => {
    for (const s of secs || []) {
      if (s?.kind === 'meals') for (const c of s.cands || []) add(c?.place || c?.name, c?.at);
      if (s?.kind === 'legs') for (const l of s.legs || []) add(l?.toName, l?.to);
      if (s?.kind === 'promo') add(s.place || s.head, s.at);
    }
  };
  for (const d of trip?.days || []) {
    for (const p of d?.map?.pins || []) add(p?.label, p?.at);
    const rl = d?.routeLink;
    if (rl) {
      const parts = String(rl.label || '').split(/\s*(?:→|⇒|->|〜|～)\s*/).filter(Boolean);
      if (parts.length === 2) { add(parts[0], rl.from); add(parts[1], rl.to); }
    }
    sections(d?.sections);
  }
  sections(trip?.memo?.sections);
  return out;
}
/** いくつかの場所帳を1つにする（先に渡したものが優先）。 */
export function mergePlaces(...lists) {
  const out = [], seen = new Set();
  for (const list of lists) for (const p of list || []) {
    const key = p.name + '|' + p.at.join(',');
    if (seen.has(key)) continue;
    seen.add(key); out.push(p);
  }
  return out;
}
const fold = (s) => cleanName(s).normalize('NFKC').toLowerCase();
/** 名前が完全に同じ場所（全角・半角、大文字・小文字は無視）。座標が1通りに決まるときだけ、その場所を返す。 */
export function placeByName(book, name) {
  const n = fold(name);
  if (!n) return null;
  const hits = (book || []).filter((p) => fold(p.name) === n);
  const coords = new Set(hits.map((p) => p.at.join(',')));
  return coords.size === 1 ? hits[0] : null;
}
/** 名前の一部で探す（先頭一致を先に）。 */
export function searchPlaces(book, q, max = 8) {
  const n = fold(q);
  if (!n) return (book || []).slice(0, max);
  const a = [], b = [];
  for (const p of book || []) { const f = fold(p.name); if (f.startsWith(n)) a.push(p); else if (f.includes(n)) b.push(p); }
  return [...a, ...b].slice(0, max);
}
/** 場所帳の選択肢の文字（「名前｜緯度, 経度」）。resolvePlace がそのまま読める。 */
export const placeOption = (p) => `${p.name}｜${fmtCoord(p.at)}`;

/**
 * 座標の欄に入った文字を読む。座標・地図のリンク・場所帳の選択肢（「名前｜緯度, 経度」）・場所帳の名前（完全一致）。
 * 戻り値 { at, name, via:'coord'|'link'|'book', approx } または { error }（error は MAP_LINK_REASON のキー）
 */
export function resolvePlace(raw, book = []) {
  const s = String(raw ?? '').trim();
  if (!s) return { error: 'empty' };
  const opt = /^(.*)[｜|]\s*([^｜|]+)$/.exec(s);
  if (opt) { const at = parseLatLng(opt[2]); if (at && opt[1].trim()) return { at, name: opt[1].trim(), via: 'book', approx: false }; }
  const r = parseMapLink(s);
  if (r.ok) return { at: r.at, name: r.name, via: r.via, approx: r.approx };
  const byName = placeByName(book, r.name || s);
  if (byName) return { at: byName.at, name: byName.name, via: 'book', approx: false };
  return { error: r.reason === 'empty' ? 'unknown' : r.reason, name: r.name };
}

/** 座標の欄 → その場所の名前の欄（なければ null）。例：…pins[0].at → …pins[0].label */
export function nameSibling(coordPath) {
  const t = parsePath(coordPath);
  const key = t[t.length - 1], holder = t[t.length - 3], top = joinPath(t.slice(0, -1));
  if (coordPath === 'trip.base.at') return 'trip.base.name';
  if (key === 'at' && holder === 'pins') return top + '.label';
  if (key === 'at' && holder === 'cands') return top + '.place';
  if (key === 'to' && holder === 'legs') return top + '.toName';
  if (key === 'at' && holder === 'sections') return top + '.place';
  return null;
}
/** 名前の欄 → その場所の座標の欄（なければ null）。 */
export function coordSibling(namePath) {
  const t = parsePath(namePath);
  const key = t[t.length - 1], holder = t[t.length - 3], top = joinPath(t.slice(0, -1));
  if (namePath === 'trip.base.name') return 'trip.base.at';
  if (key === 'label' && holder === 'pins') return top + '.at';
  if (key === 'place' && holder === 'cands') return top + '.at';
  if (key === 'toName' && holder === 'legs') return top + '.to';
  if (key === 'place' && holder === 'sections') return top + '.at';
  return null;
}
/**
 * 名前を入れた直後：座標がまだ空で、場所帳にその名前（完全一致・座標が1通り）があれば、その座標を返す。
 * 戻り値 { path, at, place } または null。データは変えない。
 */
export function coordFromName(trip, namePath, book) {
  const cp = coordSibling(namePath);
  if (!cp || getAt(trip, cp) !== undefined) return null;
  const name = getAt(trip, namePath);
  const place = placeByName(book, name);
  return place ? { path: cp, at: [place.at[0], place.at[1]], place } : null;
}

// ================================================================ 色のプリセット（fixture に出てくる色だけ。外のデータは使っていない）
export const COLOR_PRESETS = [
  { group: 'シンガポール MRT', colors: [
    ['#00873C', '東西線・空港支線（緑）'], ['#D42E12', '南北線（赤）'], ['#8A5220', 'トムソン・イーストコースト線（茶）'], ['#0B57B8', '青（表紙の帯）'],
  ] },
  { group: '長崎', colors: [
    ['#1f5fbf', '路面電車（青）'], ['#a8701c', '観光タクシー（茶）'], ['#0f8b52', '歩いて回る観光地（緑）'], ['#1b4a6b', '起点・宿（紺）'], ['#b07a24', '金茶（表紙の帯）'],
  ] },
  { group: '共通', colors: [
    ['#4E6069', '徒歩（グレー）'], ['#E07B00', 'バス・シャトル（オレンジ）'], ['#C22E5C', '観光スポット（ピンク）'], ['#0E7C74', 'SHIORI の標準色（青緑）'],
  ] },
];
export const isHexColor = (s) => /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(s ?? ''));
/** プリセットの名前（なければ ''）。 */
export function colorName(hex) {
  const h = String(hex ?? '').toLowerCase();
  for (const g of COLOR_PRESETS) for (const [c, n] of g.colors) if (c.toLowerCase() === h) return n;
  return '';
}
/** 名前の一部や色コードからプリセットを探す。戻り値 [色コード, 名前] または null。 */
export function findColor(q) {
  const n = String(q ?? '').normalize('NFKC').trim().toLowerCase();
  if (!n) return null;
  const all = COLOR_PRESETS.flatMap((g) => g.colors.map(([c, name]) => [c, name, g.group]));
  return all.find(([c]) => c.toLowerCase() === n) || all.find(([, name]) => name.toLowerCase() === n) || all.find(([, name, g]) => (g + ' ' + name).toLowerCase().includes(n)) || null;
}
/** しおりの中で使われている色（多い順）。 */
export function usedColors(trip) {
  const cnt = new Map();
  const walk = (o) => {
    if (typeof o === 'string') { if (isHexColor(o)) cnt.set(o, (cnt.get(o) || 0) + 1); return; }
    if (o && typeof o === 'object') for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v);
  };
  walk(trip);
  return [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
}
/** 色の選択肢：この旅で使った色 → プリセット。戻り値 [{ group, colors: [[色コード, 名前]] }] */
export function colorChoices(trip) {
  const used = usedColors(trip).slice(0, 10).map((c) => [c, colorName(c) || c]);
  return [...(used.length ? [{ group: 'この旅で使った色', colors: used }] : []), ...COLOR_PRESETS];
}
/** その色が、選ぶだけで入れられるか（この旅で使った色か、プリセット）。 */
export function colorIsPickable(trip, hex) {
  const h = String(hex ?? '').toLowerCase();
  return colorChoices(trip).some((g) => g.colors.some(([c]) => c.toLowerCase() === h));
}

// ================================================================ 出典帳
/** この旅で使った出典（種類・確認先・確認日がそろったもの）。多い順。戻り値 [{ kind, ref, checked, count }] */
export function collectSources(trip, max = 12) {
  const cnt = new Map();
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (!Array.isArray(o) && typeof o.kind === 'string' && SRC_LABEL[o.kind] && typeof o.ref === 'string' && o.ref.trim() && isISODate(o.checked) && Object.keys(o).every((k) => ['kind', 'ref', 'checked'].includes(k))) {
      const key = JSON.stringify([o.kind, o.ref, o.checked]);
      cnt.set(key, (cnt.get(key) || 0) + 1);
      return;
    }
    for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v);
  };
  walk(trip);
  return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k, count]) => { const [kind, ref, checked] = JSON.parse(k); return { kind, ref, checked, count }; });
}
export const sourceLabel = (s) => `${SRC_LABEL[s.kind] || s.kind}・${s.ref}（${s.checked}）`;

// ================================================================ まとめて入れる
const NL = '（改行）';
const TIME_RE = /^([\d０-９]{1,2})\s*(?:[:：]\s*([\d０-９]{2})|時\s*(?:([\d０-９]{1,2})\s*分|(半))?(?=[\s　]|$))/;
const pad = (h, m) => `${String(Number(h)).padStart(2, '0')}:${m}`;

/**
 * 平文の予定表をタイムラインの項目にする（AI は使わない。決まった書き方だけを読む）。
 *   09:15 オーチャード NS22 発 / 赤3駅でシティ・ホールへ      … 時刻 内容 / 補足
 *   ★10:00 ガーデンズ 到着／先にドームから                    … 行頭の ★ か ! で「強調」
 *   9時5分 朝食                                                … 「時・分」も読む。1桁の時は 09:05 にそろえる
 *   昼食（時刻なし）                                            … 時刻のない行は、内容だけの項目
 *   　└ 字下げした行                                           … 前の項目の補足につなぐ
 * 補足の区切りは、最初の「 / 」「／」「タブ」。戻り値 { items, problems:[{ line, text, reason }] }
 */
export function parseTimelineText(text) {
  const items = [], problems = [];
  const lines = String(text ?? '').split(/\r?\n/);
  lines.forEach((orig, i) => {
    if (!orig.trim()) return;
    const cont = /^[\s　]+/.test(orig) || /^[\s　]*[└↳]/.test(orig);
    let s = orig.trim().replace(/^[└↳]\s*/, '');
    if (cont && items.length && !TIME_RE.test(s)) {
      const it = items[items.length - 1];
      it.note = it.note ? it.note + ' ' + s : s;
      return;
    }
    s = s.replace(/^[・•\-－]\s*(?=[★☆!！\d０-９])/, '');
    let hi = false;
    const star = /^[★☆!！]\s*/.exec(s);
    if (star) { hi = true; s = s.slice(star[0].length); }
    const item = {};
    const m = TIME_RE.exec(s);
    if (m) {
      const h = m[1].normalize('NFKC'), mi = (m[2] || m[3] || (m[4] ? '30' : '00')).normalize('NFKC').padStart(2, '0');
      if (Number(h) > 29 || Number(mi) > 59) { problems.push({ line: i + 1, text: orig, reason: `時刻「${m[0].trim()}」はありえない値です。` }); return; }
      item.time = pad(h, mi);
      s = s.slice(m[0].length).replace(/^[\s　]+/, '');
    }
    let title = s, note = '';
    const tab = s.indexOf('\t');
    const sep = tab >= 0 ? { index: tab, len: 1 } : (() => { const x = /\s+\/\s+|\s*／\s*/.exec(s); return x ? { index: x.index, len: x[0].length } : null; })();
    if (sep) { title = s.slice(0, sep.index); note = s.slice(sep.index + sep.len); }
    title = title.trim(); note = note.trim();
    if (!title) { problems.push({ line: i + 1, text: orig, reason: '内容がありません。' }); return; }
    item.title = title;
    if (note) item.note = note;
    if (hi) item.hi = true;
    items.push(item);
  });
  return { items, problems };
}

/** 1行に1項目（メモ・チェックリスト）。行頭の「・」「- 」「□」は取る。 */
export function parseLines(text) {
  const items = String(text ?? '').split(/\r?\n/).map((l) => l.trim().replace(/^(?:[・•□☐]|[-*]\s)\s*/, '').split(NL).join('\n')).filter(Boolean);
  return { items, problems: [] };
}

const SRC_KEY = Object.fromEntries(Object.entries(SRC_LABEL).map(([k, l]) => [l, k]));
const SRC_LABELS = ['出典', '出典の確認先', '確認日'];
/** その並びの欄の決まり。target は セクションの種類（'timeline' など）か 'map.pins' / 'map.lines'。 */
export function rowSpec(target) {
  if (target === 'map.pins') return { fields: MAP_PINS.fields, src: false };
  if (target === 'map.lines') return { fields: MAP_LINES.fields, src: false };
  const spec = SECTION_SPEC[target];
  if (!spec || !spec.list) return null;
  if (spec.strings) return { strings: true };
  return { fields: spec.fields, src: !!spec.src, variantKey: spec.variantKey, variantLabel: spec.variantLabel, variants: spec.variants, variantFields: spec.variantFields };
}
function cellValue(field, shown) {
  if (field.type === 'bool') return { ok: true, value: /^(はい|true|yes|○|1)$/i.test(shown.trim()) ? true : undefined };
  if (field.type === 'select') {
    const o = field.options.find(([k, l]) => l === shown.trim() || k === shown.trim());
    return o ? { ok: true, value: o[0] } : shown.trim() ? { ok: false } : { ok: true, value: undefined };
  }
  return parseValue(field.type, shown.split(NL).join('\n'));
}
/**
 * 「欄の名前＝値｜欄の名前＝値」の行（画面の欄の名前で書いた表）や、1行目が欄の名前のタブ区切りの表を、項目にする。
 * 区切りは ｜ | タブ、名前と値のあいだは ＝ = ：。知らない欄の名前や読めない値がある行は入れずに、problems に書く。
 * 戻り値 { items, problems:[{ line, text, reason }] }
 */
export function parseRows(target, text) {
  const spec = rowSpec(target);
  if (!spec) return { items: [], problems: [{ line: 0, text: '', reason: 'この種類は、まとめて入れられません。' }] };
  if (spec.strings) return parseLines(text);
  const items = [], problems = [];
  const lines = String(text ?? '').split(/\r?\n/).map((l, i) => ({ n: i + 1, text: l })).filter((l) => l.text.trim());
  if (!lines.length) return { items, problems };
  const allFields = spec.variantKey ? Object.values(spec.variantFields).flat() : spec.fields;
  const known = new Set([...allFields.map((f) => f.label), ...(spec.src ? SRC_LABELS : []), ...(spec.variantKey ? [spec.variantLabel] : [])]);
  // 1行目が欄の名前だけ（タブ区切り）なら、表として読む
  const headCells = lines[0].text.split('\t').map((c) => c.trim());
  const table = headCells.length > 1 && headCells.every((c) => known.has(c));
  const rows = table
    ? lines.slice(1).map((l) => ({ ...l, pairs: l.text.split('\t').map((c, i) => [headCells[i], c]).filter(([k, v]) => k !== undefined && v.trim() !== '') }))
    : lines.map((l) => {
      let s = l.text.trim();
      const eq = s.search(/[＝=]/), dot = s.indexOf('・');
      if (dot >= 0 && (eq < 0 || dot < eq)) s = s.slice(dot + 1);             // 「・」「地図のピン・」などの行頭
      const pairs = s.split(/[｜|\t]/).map((c) => c.trim()).filter(Boolean).map((c) => { const k = c.search(/[＝=]/); return k < 0 ? [null, c] : [c.slice(0, k).trim(), c.slice(k + 1)]; });
      return { ...l, pairs };
    });
  for (const row of rows) {
    const bad = (reason) => problems.push({ line: row.n, text: row.text, reason });
    const item = {};
    let fields = spec.fields, failed = false;
    const pairs = [...row.pairs];
    if (pairs.some(([k]) => k === null)) { bad('「欄の名前＝値」の形ではありません。'); continue; }
    if (spec.variantKey) {
      const vi = pairs.findIndex(([k]) => k === spec.variantLabel);
      const v = vi >= 0 ? spec.variants.find(([key, l]) => l === pairs[vi][1].trim() || key === pairs[vi][1].trim()) : spec.variants[0];
      if (!v) { bad(`「${spec.variantLabel}」は ${spec.variants.map(([, l]) => l).join('／')} のどれかにしてください。`); continue; }
      if (vi >= 0) pairs.splice(vi, 1);
      item[spec.variantKey] = v[0];
      fields = spec.variantFields[v[0]];
    }
    const src = {};
    for (const [label, shown] of pairs) {
      if (spec.src && SRC_LABELS.includes(label)) {
        if (label === '出典') { const k = SRC_KEY[shown.trim()] || (SRC_LABEL[shown.trim()] ? shown.trim() : null); if (!k) { bad(`出典の種類「${shown.trim()}」は選べません。`); failed = true; break; } src.kind = k; }
        else if (label === '出典の確認先') src.ref = shown;
        else { if (shown.trim() && !isISODate(shown.trim())) { bad(`確認日「${shown.trim()}」は YYYY-MM-DD で入れてください。`); failed = true; break; } src.checked = shown.trim(); }
        continue;
      }
      const f = fields.find((x) => x.label === label);
      if (!f) { bad(`「${label}」という欄はありません。`); failed = true; break; }
      const r = cellValue(f, shown);
      if (!r.ok) { bad(`「${label}」に「${shown.trim()}」は入りません（書式）。`); failed = true; break; }
      if (r.value !== undefined) item[f.key] = r.value;
    }
    if (failed) continue;
    if (src.kind) item.src = { kind: src.kind, ref: src.ref ?? '', checked: src.checked ?? '' };
    else if (src.ref !== undefined || src.checked) { bad('出典の種類がありません。'); continue; }
    if (Object.keys(item).length === (spec.variantKey ? 1 : 0)) { bad('値が1つもありません。'); continue; }
    items.push(item);
  }
  return { items, problems };
}
/**
 * まとめて入れる欄の文字を読む。タイムラインは、行に「＝」つきの欄の名前がなければ平文の予定表として読む。
 * 戻り値 { items, problems, format:'timeline-text'|'rows'|'lines' }
 */
export function parseBulk(target, text) {
  const spec = rowSpec(target);
  if (spec?.strings) return { ...parseLines(text), format: 'lines' };
  if (target === 'timeline') {
    const labelled = /(^|[｜|\t・])\s*(時刻|内容|補足|強調)\s*[＝=]/m.test(String(text ?? '')) || /^(時刻|内容|補足|強調)(\t|$)/m.test(String(text ?? '').trim());
    if (!labelled) return { ...parseTimelineText(text), format: 'timeline-text' };
  }
  return { ...parseRows(target, text), format: 'rows' };
}

// ================================================================ 元に戻す／やり直す
/** しおり全体の写し（文字列）を積む。同じ key の続けての変更（1つの欄に打ち続けるなど）は1歩にまとめる。 */
export class History {
  constructor(limit = 100) { this.limit = limit; this.undoStack = []; this.redoStack = []; this.current = null; this.lastKey = null; }
  reset(snapshot) { this.undoStack = []; this.redoStack = []; this.current = snapshot; this.lastKey = null; }
  /** 変更のあとに呼ぶ。変わっていなければ false。 */
  commit(snapshot, key = null) {
    if (snapshot === this.current) return false;
    if (!(key && key === this.lastKey && this.undoStack.length)) {
      this.undoStack.push(this.current);
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.current = snapshot; this.lastKey = key; this.redoStack = [];
    return true;
  }
  /** 次の変更を、前の変更とまとめない。 */
  seal() { this.lastKey = null; }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  undo() {
    if (!this.undoStack.length) return null;
    this.redoStack.push(this.current);
    this.current = this.undoStack.pop(); this.lastKey = null;
    return this.current;
  }
  redo() {
    if (!this.redoStack.length) return null;
    this.undoStack.push(this.current);
    this.current = this.redoStack.pop(); this.lastKey = null;
    return this.current;
  }
}
