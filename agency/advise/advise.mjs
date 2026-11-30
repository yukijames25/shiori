// しおり JSON（agency/SCHEMA.md）に「この日のメモ」を足す。
//
// 役割の分け方：
//   - 時刻・料金・予約番号は、確定した手配と公式データから来る（このファイルは作らない）。
//   - AI は「状況に合わせた注意と代わりの案」だけを書く。
//   - AI が書いた文に、手配データにない時刻・料金・日付・電話番号・予約番号・数量が
//     混ざっていないかを、コードで確かめる（fact guard）。混ざっていたら needsCheck を立てる。
//
// 依存なし（Node 18+）。AI の呼び出しは headless の Claude Code（claude -p --output-format json）。
// 環境変数 SHIORI_CLAUDE_CMD（JSON 配列）でコマンドを差し替えられる（テスト用）。

import { spawn } from 'node:child_process';
import os from 'node:os';

export const KINDS = ['crowd', 'deadline', 'access', 'weather', 'alternative', 'local', 'prohibited'];
export const KIND_LABEL = {
  crowd: '混雑', deadline: '締切', access: '足腰・移動', weather: '天候',
  alternative: '代わりの案', local: '現地の知識', prohibited: '持ち込み禁止',
};
export const NOTES_TITLE = 'この日のメモ';

// ====================================================================
// 1. 文から「確かめが必要な値」を取り出す
// ====================================================================

const NUM = '\\d[\\d,]*(?:\\.\\d+)?';
const RANGE = '(?:\\s?(?:〜|~|-|–|—|から)\\s?(' + NUM + '))?';
const num = s => String(Number(String(s).replace(/,/g, '')));
const pad2 = n => String(n).padStart(2, '0');
const MASK = '\u0001';

const CUR = {
  '円': 'JPY', '¥': 'JPY', 'JPY': 'JPY',
  'S$': 'SGD', 'SGD': 'SGD', 'シンガポールドル': 'SGD',
  'NT$': 'TWD', 'TWD': 'TWD', 'NTD': 'TWD', '元': 'TWD', '台湾ドル': 'TWD',
  'US$': 'USD', 'USD': 'USD', '米ドル': 'USD',
  'HK$': 'HKD', 'HKD': 'HKD', '香港ドル': 'HKD',
  'A$': 'AUD', 'AUD': 'AUD',
  '$': '$', 'ドル': '$',
  '€': 'EUR', 'EUR': 'EUR', 'ユーロ': 'EUR', '£': 'GBP', 'GBP': 'GBP',
  'ウォン': 'KRW', 'KRW': 'KRW', 'バーツ': 'THB', 'THB': 'THB', 'リンギット': 'MYR', 'MYR': 'MYR',
};
const DOLLARS = ['SGD', 'TWD', 'USD', 'HKD', 'AUD'];
const ISO_CODES = 'SGD|TWD|NTD|USD|JPY|EUR|GBP|HKD|THB|KRW|MYR|AUD';

const RE = {
  dateIso: /(?<!\d)(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?!\d)/g,
  dateJa: /(?:\d{4}年\s?)?(?<!\d)(\d{1,2})月\s?(\d{1,2})日/g,
  dateSlash: /(?<![\d\/.:])(\d{1,2})\/(\d{1,2})(?![\d\/])/g,
  phone: /\+?\d[\d\- ()]{7,}\d/g,
  timeColon: /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/g,
  timeJa: /(午前|午後|夕方|夜)?\s?(?<!\d)(\d{1,2})時(?!間|点|代|期|刻|々)(?:(\d{1,2})分|(半))?/g,
  pricePre: new RegExp('(S\\$|NT\\$|US\\$|HK\\$|A\\$|\\$|¥|€|£|\\b(?:' + ISO_CODES + '))\\s?(' + NUM + ')' + RANGE, 'g'),
  priceSuf: new RegExp('(?<![\\d.,])(' + NUM + ')' + RANGE + '\\s?(円|元|シンガポールドル|台湾ドル|米ドル|香港ドル|ドル|ユーロ|ウォン|バーツ|リンギット|' + ISO_CODES + ')', 'g'),
  code: /#?[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g,
  qty: new RegExp('(?<![\\d.,])(' + NUM + ')' + RANGE + '\\s?(分間|分|時間|キロメートル|km|キロ|メートル|m(?![a-zA-Z])|%|段|階|人|名|歳|才|代|°C|kg|便)', 'g'),
  longDigits: /(?<![\d.,])\d{6,}(?![\d.,])/g,
};
const UNIT = { '分間': '分', 'キロメートル': 'km', 'キロ': 'km', 'メートル': 'm', '名': '人', '才': '歳' };

/** 全角→半角、「1万8千」→「18000」。値の比較はこの形で行う。 */
export function normalizeText(s) {
  let t = String(s ?? '').normalize('NFKC');
  t = t.replace(/(\d+(?:\.\d+)?)万(?:(\d)千)?/g, (_, a, b) => String(Math.round(Number(a) * 10000 + (b ? Number(b) * 1000 : 0))));
  t = t.replace(/(\d)千(?=\s?(?:円|人|名|元|ドル))/g, (_, a) => String(Number(a) * 1000));
  return t;
}

function scan(st, re, fn) {
  let out = '', last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(st.s))) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    const toks = fn(m);
    if (toks && toks.length) {
      st.tokens.push(...toks);
      out += st.s.slice(last, m.index) + MASK.repeat(m[0].length);
      last = m.index + m[0].length;
    }
  }
  st.s = out + st.s.slice(last);
}

function priceKeys(cur, n) {
  if (cur === '$') return ['price:$:' + n, ...DOLLARS.map(c => 'price:' + c + ':' + n)];
  if (DOLLARS.includes(cur)) return ['price:' + cur + ':' + n, 'price:$:' + n];
  return ['price:' + cur + ':' + n];
}

/**
 * 文から値を取り出す。
 * 戻り値: [{ type, raw, keys, unit?, n?, after? }]
 *   type: date | phone | time | price | code | number
 *   keys: 比較用の正規形。keys[0] が代表（手配データ側はこれだけを登録する）。
 */
export function extractTokens(text) {
  const st = { s: normalizeText(text), tokens: [] };
  const date = (mo, d, raw) => (mo >= 1 && mo <= 12 && d >= 1 && d <= 31)
    ? [{ type: 'date', raw, keys: ['date:' + pad2(mo) + '-' + pad2(d)] }] : null;

  scan(st, RE.dateIso, m => date(+m[2], +m[3], m[0]));
  scan(st, RE.dateJa, m => date(+m[1], +m[2], m[0]));
  scan(st, RE.dateSlash, m => date(+m[1], +m[2], m[0]));

  scan(st, RE.phone, m => {
    const digits = m[0].replace(/\D/g, '');
    return digits.length >= 9 ? [{ type: 'phone', raw: m[0].trim(), keys: ['phone:' + digits] }] : null;
  });

  scan(st, RE.timeColon, m => (+m[1] < 30 && +m[2] < 60)
    ? [{ type: 'time', raw: m[0], keys: ['time:' + pad2(+m[1]) + ':' + m[2]] }] : null);
  scan(st, RE.timeJa, m => {
    const h = +m[2]; if (h > 24) return null;
    const mm = m[4] ? '30' : pad2(+(m[3] || 0));
    if (+mm >= 60) return null;
    const pm = (m[1] === '午後' || m[1] === '夕方' || (m[1] === '夜' && h >= 5)) && h < 12;
    let hs;
    if (pm) hs = [h + 12];
    else if (!m[1] && h >= 1 && h <= 11) hs = [h, h + 12];   // 「8時」は 8:00 と 20:00 のどちらもありうる
    else hs = [h];
    return [{ type: 'time', raw: m[0].trim(), keys: hs.map(x => 'time:' + pad2(x) + ':' + mm) }];
  });

  scan(st, RE.pricePre, m => {
    const cur = CUR[m[1]]; if (!cur) return null;
    const out = [{ type: 'price', raw: m[0], keys: priceKeys(cur, num(m[2])) }];
    if (m[3]) out.push({ type: 'price', raw: m[0], keys: priceKeys(cur, num(m[3])) });
    return out;
  });
  scan(st, RE.priceSuf, m => {
    const cur = CUR[m[3]]; if (!cur) return null;
    const out = [{ type: 'price', raw: m[0], keys: priceKeys(cur, num(m[1])) }];
    if (m[2]) out.push({ type: 'price', raw: m[0], keys: priceKeys(cur, num(m[2])) });
    return out;
  });

  scan(st, RE.code, m => {
    const hash = m[0].startsWith('#');
    const core = m[0].replace(/[#-]/g, '');
    const upperMixed = /^[A-Z0-9]+$/.test(core) && /[A-Z]/.test(core) && /\d/.test(core);
    const ok = (hash && /\d/.test(core)) || (upperMixed && core.length >= 5) || /^[A-Z]{2}\d{2,4}$/.test(core);
    return ok ? [{ type: 'code', raw: m[0], keys: ['code:' + core.toUpperCase()] }] : null;
  });

  scan(st, RE.qty, m => {
    const unit = UNIT[m[3]] || m[3];
    const after = st.s.slice(m.index + m[0].length, m.index + m[0].length + 12);
    const out = [{ type: 'number', raw: m[0], unit, n: Number(num(m[1])), after, keys: ['q:' + unit + ':' + num(m[1])] }];
    if (m[2]) out.push({ type: 'number', raw: m[0], unit, n: Number(num(m[2])), after, keys: ['q:' + unit + ':' + num(m[2])] });
    return out;
  });

  scan(st, RE.longDigits, m => [{ type: 'code', raw: m[0], keys: ['code:' + m[0]] }]);
  return st.tokens;
}

// ====================================================================
// 2. 旅程を「ID つきの行」に分ける（AI に渡す材料と、guard の照合先を兼ねる）
// ====================================================================

const SKIP = new Set(['src', 'at', 'from', 'to', 'via', 'color', 'href', 'mode', 'kind', 'type', 'offer', 'open', 'hi',
  'dashed', 'pins', 'lines', 'map', 'routeLink', 'brandBar', 'rateSrc', 'sections', 'n', 'rev', 'timezone']);
const ITEM_KEYS = ['items', 'cands', 'steps', 'legs', 'notes'];
const DOW = ['日', '月', '火', '水', '木', '金', '土'];

function strs(v, skip = SKIP) {
  if (v == null) return [];
  if (typeof v === 'string') return v.trim() ? [v.trim().replace(/\s*\n\s*/g, ' ')] : [];
  if (typeof v === 'number' || typeof v === 'boolean') return [];
  if (Array.isArray(v)) return v.flatMap(x => strs(x, skip));
  return Object.entries(v).flatMap(([k, x]) => skip.has(k) ? [] : strs(x, skip));
}
const weekday = iso => { const [y, m, d] = iso.split('-').map(Number); return DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; };

/**
 * 戻り値: { entries: Map<id, {id, day, text, label, unverified, keys:Set}>, dayDates: [iso], partySize }
 * ID: trip / dN / dN.sM / dN.sM.iK / memo.sM / memo.sM.iK / profile.party / profile.needs.K / event.K（すべて1始まり）
 */
export function buildIndex(trip, profile = {}, events = []) {
  const entries = new Map();
  const add = (id, day, parts, extra = {}) => {
    const text = parts.filter(Boolean).join(' / ');
    if (!text) return;
    entries.set(id, { id, day, text, label: text.replace(/\*\*/g, '').slice(0, 40), unverified: false, ...extra });
  };
  const withoutItems = sec => Object.fromEntries(Object.entries(sec).filter(([k]) => !ITEM_KEYS.includes(k)));
  const addSections = (prefix, day, sections) => (sections || []).forEach((sec, si) => {
    const sid = prefix + '.s' + (si + 1);
    add(sid, day, strs(withoutItems(sec)), { secKind: sec.kind, header: true });
    let k = 0;
    for (const key of ITEM_KEYS) for (const it of (Array.isArray(sec[key]) ? sec[key] : [])) {
      k++;
      add(sid + '.i' + k, day, strs(it), { secKind: sec.kind, unverified: it?.src?.kind === 'ai', srcKind: it?.src?.kind });
    }
  });

  const t = trip.trip || {};
  const cur = t.currency;
  add('trip', null, [...strs({ ...t, currency: undefined }), ...strs(trip.agency?.contact),
    cur && cur.rate ? `両替の目安: 1 ${cur.local} = ${cur.rate} ${cur.home}` : '']);
  (trip.days || []).forEach((day, di) => {
    const id = 'd' + (di + 1);
    add(id, day.date, strs({ label: day.label, title: day.title, now: day.now, chips: day.chips }), { header: true });
    addSections(id, day.date, day.sections);
  });
  addSections('memo', null, trip.memo?.sections);

  if (profile?.party?.length) add('profile.party', null, ['同行者: ' + profile.party.join('、')]);
  (profile?.needs || []).forEach((n, i) => add('profile.needs.' + (i + 1), null, [n]));
  (events || []).forEach((e, i) => add('event.' + (i + 1), e.date || null, [e.date, e.what], { event: true }));

  for (const e of entries.values()) e.keys = new Set(extractTokens(e.text).map(tk => tk.keys[0]));
  const dayDates = (trip.days || []).map(d => d.date);
  return { entries, dayDates, partySize: profile?.party?.length || 0 };
}

/** AI に渡す材料（ID つきの行）。座標・色などは渡さない。 */
export function digest(index) {
  const lines = [];
  let lastDay;
  for (const e of index.entries.values()) {
    const m = /^d(\d+)$/.exec(e.id);
    if (m) lines.push('', `## ${e.day}（${weekday(e.day)}）`);
    else if (e.id === 'trip') lines.push('## 旅行全体');
    else if (e.id.startsWith('memo.') && lastDay !== 'memo') { lines.push('', '## 全日共通のメモ'); lastDay = 'memo'; }
    else if (e.id === 'profile.party' || (e.id === 'profile.needs.1' && !index.entries.has('profile.party'))) lines.push('', '## 旅行者のプロフィール');
    else if (e.id === 'event.1') lines.push('', '## 旅行会社が確認した出来事');
    const tag = e.unverified ? ' 〔出典が未確認〕' : e.srcKind ? ` 〔出典:${e.srcKind}〕` : '';
    const kind = e.header && e.secKind ? `(${e.secKind}) ` : '';
    lines.push(`[${e.id}] ${kind}${e.text.replace(/\*\*/g, '')}${tag}`);
  }
  return lines.join('\n').trim();
}

// ====================================================================
// 3. fact guard
// ====================================================================

const MARGIN = /^\s?(?:ほど|くらい|ぐらい|程度|以上|は)?(?:早|前倒|余裕|前に|前には|前まで|前を|多め|ゆとり|遅|繰り上|手前)/;

/**
 * メモ1件を確かめる。
 * 値が「支えられている」とは：その日の行、basis に挙げた行、旅行全体・共通メモ・プロフィールの
 * いずれかに同じ値があること（出典が ai の行は数えない）。日付だけは旅程全体のどこかにあればよい。
 * 戻り値: [{ token, type, reason }]  reason: not_in_data | not_in_cited_scope | source_unverified
 */
export function guardNote(note, index, dayDate) {
  const scope = new Set(), all = new Set(), unverified = new Set(), dates = new Set();
  const basisIds = new Set((note.basis || []).map(b => typeof b === 'string' ? b : b?.ref));
  for (const iso of index.dayDates) dates.add('date:' + iso.slice(5));
  for (const e of index.entries.values()) {
    if (e.unverified) { for (const k of e.keys) unverified.add(k); continue; }
    const inScope = e.day === null ? true : (e.day === dayDate || basisIds.has(e.id));
    for (const k of e.keys) { all.add(k); if (inScope) scope.add(k); if (k.startsWith('date:')) dates.add(k); }
  }
  const out = [], seen = new Set();
  for (const tk of extractTokens([note.title, note.body].filter(Boolean).join('\n'))) {
    if (tk.type === 'date') { if (tk.keys.some(k => dates.has(k))) continue; }
    else if (tk.keys.some(k => scope.has(k))) continue;
    if (tk.type === 'number') {
      if (tk.unit === '人' && tk.n <= (index.partySize || 10)) continue;        // 「2人で」「5人分」
      if ((tk.unit === '分' || tk.unit === '時間') && MARGIN.test(tk.after)) continue; // 「10分早めに」は提案
    }
    if (seen.has(tk.keys[0])) continue;
    seen.add(tk.keys[0]);
    const reason = tk.keys.some(k => all.has(k)) ? 'not_in_cited_scope'
      : tk.keys.some(k => unverified.has(k)) ? 'source_unverified' : 'not_in_data';
    out.push({ token: tk.raw, type: tk.type, reason });
  }
  return out;
}

/** AI の出力（{days:[{date,notes:[...]}]}）を検査して、返す形に整える。 */
export function checkAdvice(raw, index) {
  const byDate = new Map(index.dayDates.map(d => [d, []]));
  const dropped = [];
  for (const day of (Array.isArray(raw?.days) ? raw.days : [])) {
    for (const n of (Array.isArray(day?.notes) ? day.notes : [])) {
      const title = typeof n?.title === 'string' ? n.title.trim() : '';
      const body = typeof n?.body === 'string' ? n.body.trim() : '';
      if (!byDate.has(day.date)) { dropped.push({ date: day.date, title, reason: 'unknown_date' }); continue; }
      if (!title && !body) { dropped.push({ date: day.date, title, reason: 'empty' }); continue; }
      const refs = (Array.isArray(n.basis) ? n.basis : [n.basis]).filter(b => typeof b === 'string').map(b => b.trim().replace(/^\[|\]$/g, ''));
      const good = [...new Set(refs.filter(r => index.entries.has(r)))];
      if (!good.length) { dropped.push({ date: day.date, title, reason: 'no_valid_basis', basis: refs }); continue; }
      const note = {
        title, body,
        kind: KINDS.includes(n.kind) ? n.kind : 'local',
        basis: good.map(ref => ({ ref, label: index.entries.get(ref).label })),
      };
      const unsupported = guardNote(note, index, day.date);
      note.needsCheck = unsupported.length > 0;
      note.unsupported = unsupported;
      const bad = refs.filter(r => !index.entries.has(r));
      if (bad.length) note.unknownBasis = bad;
      byDate.get(day.date).push(note);
    }
  }
  return { days: index.dayDates.map(date => ({ date, notes: byDate.get(date) })), dropped };
}

// ====================================================================
// 4. プロンプト
// ====================================================================

export const PROMPT_VERSION = 'v1';
const SYSTEM_PROMPT = 'You write short, situation-aware travel notes in Japanese and reply with strict JSON only. Do not use tools. Do not add any text outside the JSON.';

const PROMPTS = {
  v1: `あなたは旅行会社のしおり編集者です。下の「材料」（確定済みの旅程、旅行者のプロフィール、旅行会社が確認した出来事）だけをもとに、各日の「この日のメモ」を書きます。

# 書くもの
状況に合わせた注意と、代わりの案だけ。たとえば次のようなもの。
- 近くの催しによる混雑と、その避け方
- 締切・最終受付・予約枠に間に合うか
- 足腰に負担のある場所と、下で待つなどの案
- 天候で中止・運休になったとき、何が変わり何が変わらないか
- 運行日が限られる交通（土日祝のみ、平日のみ）
- 疲れたら削ってよい予定と、削っても間に合うもの
- 日本へ持ち込めない物
- 支払い方法のくせ、食事の制限

# 絶対に守ること（事実を作らない）
- 時刻、料金、日付、電話番号、予約番号、便名、所要時間、距離、人数などの数値は、材料に書いてあるものだけを、書いてあるとおりに使う。
- 材料にない数値や固有の事実（最終入場の時刻、終了時刻、運賃、罰金額、営業時間など）は、一般知識として知っていても書かない。必要なときは「◯◯は手配データにないので事前に確認を」と書く。
- 例外は、あなた自身の提案としての余裕時間だけ（「10分早めに出る」など）。
- 材料にない店・施設・交通手段を持ち込まない。

# 根拠（basis）
各メモに basis を1つ以上付ける。basis は材料の行頭にある ID（例 "d1.s2.i3", "profile.needs.1", "event.1"）。そのメモが実際に頼っている行だけを挙げる。メモに書く数値は、basis に挙げた行か、同じ日の行にあるものに限る。

# 分量と書き方
1日あたり2〜5件、その日に本当に効く順。書くことがない日は0件でよい。title は20字以内、body は120字以内。簡潔な常体で書く。

# kind（どれか1つ）
crowd（混雑） / deadline（締切） / access（足腰・移動） / weather（天候） / alternative（代わりの案） / local（現地の知識・支払い・食事） / prohibited（持ち込み禁止）

# 出力
次の形の JSON だけを返す。前置き、説明、コードフェンスは付けない。
{"days":[{"date":"YYYY-MM-DD","notes":[{"title":"","body":"","kind":"","basis":["d1.s2.i3"]}]}]}

# 材料
`,
};

export function buildPrompt(index, opts = {}) {
  const head = PROMPTS[opts.promptVersion || PROMPT_VERSION];
  if (!head) throw new Error('unknown promptVersion: ' + opts.promptVersion);
  return head + digest(index) + '\n';
}

function buildReprompt(flagged) {
  return `次のメモには、手配データで確かめられない値（unsupported）が入っています。それぞれを、その値を使わずに書き直してください。
- 意味と根拠は変えない。新しい数値や固有の事実を足さない。
- その値がないと成り立たないなら「◯◯は事前に確認を」と書く。
- title は20字以内、body は120字以内。
出力は次の形の JSON だけ: {"notes":[{"id":"n1","title":"","body":""}]}

${JSON.stringify(flagged, null, 1)}
`;
}

// ====================================================================
// 5. Claude Code（headless）を呼ぶ
// ====================================================================

function claudeCommand(opts = {}) {
  if (opts.cmd) return opts.cmd;
  if (process.env.SHIORI_CLAUDE_CMD) {
    const c = JSON.parse(process.env.SHIORI_CLAUDE_CMD);
    if (!Array.isArray(c) || !c.length) throw new Error('SHIORI_CLAUDE_CMD must be a non-empty JSON array');
    return c;
  }
  const c = ['claude', '-p', '--output-format', 'json', '--no-session-persistence', '--tools', '', '--system-prompt', SYSTEM_PROMPT];
  if (opts.model) c.push('--model', opts.model);
  return c;
}

/** プロンプトを標準入力で渡し、{ text, usage, costUsd, model, durationMs } を返す。 */
export function runClaude(prompt, opts = {}) {
  const cmd = claudeCommand(opts);
  return new Promise((resolve, reject) => {
    // 作業フォルダを一時フォルダにして、プロジェクトの CLAUDE.md などを読み込ませない
    const child = spawn(cmd[0], cmd.slice(1), { cwd: opts.cwd || os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out = [], err = [];
    const timer = setTimeout(() => { child.kill(); reject(new Error('claude timed out')); }, opts.timeoutMs || 300000);
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', e => { clearTimeout(timer); reject(new Error('could not start ' + cmd[0] + ': ' + e.message)); });
    child.on('close', code => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8').trim();
      let j;
      try { j = JSON.parse(stdout); } catch {
        return reject(new Error(`claude exited ${code} without JSON. stderr: ${Buffer.concat(err).toString('utf8').slice(0, 500)} stdout: ${stdout.slice(0, 300)}`));
      }
      if (Array.isArray(j)) j = j.find(x => x?.type === 'result') || j[j.length - 1];
      if (j?.is_error || typeof j?.result !== 'string') return reject(new Error('claude returned an error: ' + JSON.stringify(j).slice(0, 500)));
      const u = j.usage || {};
      resolve({
        text: j.result,
        usage: {
          input: u.input_tokens || 0, output: u.output_tokens || 0,
          cacheRead: u.cache_read_input_tokens || 0, cacheCreate: u.cache_creation_input_tokens || 0,
        },
        costUsd: typeof j.total_cost_usd === 'number' ? j.total_cost_usd : null,
        model: j.modelUsage ? Object.keys(j.modelUsage).join(',') : (j.model || null),
        durationMs: j.duration_ms ?? null,
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}

/** AI の返事から JSON を取り出す（コードフェンスや前置きが付いていても拾う）。 */
export function parseModelJson(text) {
  const s = String(text).replace(/```(?:json)?/g, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('model did not return JSON: ' + String(text).slice(0, 200));
  return JSON.parse(s.slice(a, b + 1));
}

// ====================================================================
// 6. advise / mergeAdvice
// ====================================================================

/**
 * advise(trip, opts) -> { days: [{ date, notes: [{ title, body, kind, basis, needsCheck, unsupported }] }], dropped, meta }
 * opts:
 *   profile  { party: [...], needs: [...] }
 *   events   [{ date, what, src }]            旅行会社が確かめた出来事
 *   reprompt true なら、needsCheck のメモだけ1回書き直させる（通らなければ元のまま要確認）
 *   model, promptVersion, timeoutMs, run      run は runClaude の差し替え（テスト用）
 */
export async function advise(trip, opts = {}) {
  const index = buildIndex(trip, opts.profile, opts.events);
  const run = opts.run || runClaude;
  const meta = { promptVersion: opts.promptVersion || PROMPT_VERSION, runs: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }, costUsd: 0, model: null, rewritten: 0 };
  const call = async prompt => {
    const r = await run(prompt, opts);
    meta.runs++;
    for (const k of Object.keys(meta.usage)) meta.usage[k] += r.usage?.[k] || 0;
    if (typeof r.costUsd === 'number') meta.costUsd += r.costUsd; else meta.costUsd = meta.costUsd || null;
    meta.model = r.model || meta.model;
    return parseModelJson(r.text);
  };

  const result = checkAdvice(await call(buildPrompt(index, opts)), index);

  if (opts.reprompt) {
    const flagged = [];
    result.days.forEach(d => d.notes.forEach(n => {
      if (n.needsCheck) flagged.push({ id: 'n' + (flagged.length + 1), date: d.date, note: n });
    }));
    if (flagged.length) {
      let fixed = [];
      try {
        const r = await call(buildReprompt(flagged.map(f => ({ id: f.id, title: f.note.title, body: f.note.body, unsupported: f.note.unsupported.map(u => u.token) }))));
        fixed = Array.isArray(r?.notes) ? r.notes : [];
      } catch (e) { meta.repromptError = e.message; }
      for (const f of flagged) {
        const w = fixed.find(x => x?.id === f.id);
        if (!w || typeof w.title !== 'string' || typeof w.body !== 'string' || !w.body.trim()) continue;
        const cand = { ...f.note, title: w.title.trim(), body: w.body.trim() };
        if (guardNote(cand, index, f.date).length) continue;      // 書き直しても通らないなら、元のまま要確認
        Object.assign(f.note, { original: { title: f.note.title, body: f.note.body, unsupported: f.note.unsupported }, title: cand.title, body: cand.body, needsCheck: false, unsupported: [], rewritten: true });
        meta.rewritten++;
      }
    }
  }
  return { days: result.days, dropped: result.dropped, meta };
}

/** メモ1件を、しおりの notes セクションの1行にする。 */
export function noteToText(n) {
  const head = `**${n.needsCheck ? '【要確認】' : ''}【${KIND_LABEL[n.kind] || KIND_LABEL.local}】${n.title}**`;
  const tail = n.needsCheck && n.unsupported?.length
    ? `（要確認：${[...new Set(n.unsupported.map(u => u.token))].join('、')} は手配データで確かめられていません）` : '';
  return [head, n.body, tail].filter(Boolean).join(' ');
}

/**
 * mergeAdvice(trip, advice) -> 各日に notes セクション「この日のメモ」を足した新しい trip（元の trip は変えない）。
 * すでに「この日のメモ」がある日は置き換える。
 */
export function mergeAdvice(trip, advice) {
  const out = JSON.parse(JSON.stringify(trip));
  const byDate = new Map((advice?.days || []).map(d => [d.date, d.notes || []]));
  for (const day of out.days || []) {
    const notes = byDate.get(day.date);
    if (!notes) continue;
    day.sections = (day.sections || []).filter(s => !(s.kind === 'notes' && s.title === NOTES_TITLE));
    if (!notes.length) continue;
    const sec = { kind: 'notes', title: NOTES_TITLE, open: true, items: notes.map(noteToText) };
    sec.tip = notes.some(n => n.needsCheck)
      ? 'このメモは、手配内容をもとに AI が書いた注意書きです。**「要確認」の行**には手配データで確かめられない値が入っています。出発前に担当者へご確認ください。'
      : 'このメモは、手配内容をもとに AI が書いた注意書きです。時刻と料金は手配データにある値だけを使っています。';
    day.sections.push(sec);
  }
  return out;
}
