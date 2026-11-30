#!/usr/bin/env node
// SHIORI Studio — 旅行会社の担当者がしおりを作るための、この PC の中だけで動く編集画面。
//
//   node agency/studio/server.mjs [--open]
//   → http://127.0.0.1:<port>/?t=<合言葉> を表示する。そのアドレスをブラウザで開く。
//
// 安全のための決まり：
//   - 127.0.0.1 にだけ待ち受ける（ほかの PC からはつながらない）。
//   - 起動のたびに合言葉（token）を作る。合言葉のない呼び出しは 403。
//   - Host ヘッダーが 127.0.0.1 / localhost でなければ 403（DNS の付け替え対策）。
//   - AI を使う API（/api/import の mode:"ai"、/api/advise）は、呼び出しごとに consent:true がなければ 403。
//     既定はローカルのみで、そのときは claude を起動しない。
//   - SHIORI_STUDIO_NO_AI=1 で起動すると、AI の API は常に 403（「外へ送らない」と約束して試してもらうとき用）。
//   - 自動保存の下書きは、保存先のフォルダの .autosave.json に1つだけ置く（お客様の予約番号が入る。Git には入らない）。
//     SHIORI_STUDIO_NO_AUTOSAVE=1 で起動すると、下書きをどこにも置かない（ブラウザの保存領域にも）。
//
//   - 保存先のフォルダの中に、上書き前の版（.history/）、消した保存（.trash/）、1日1回の自動バックアップ（.backup/）を置く。
//     どれもこの PC の中だけ。外へは送らない。
//   - 取り込みの mode:"local" に read:true を付けると、決まった書き方だけをこの PC の中で読む（import/local.mjs。AI なし）。
//
// 環境変数： SHIORI_STUDIO_PORT（既定 0 = 空いている番号）, SHIORI_STUDIO_TOKEN（テスト用）, SHIORI_STUDIO_NO_OPEN=1（--open でもブラウザを開かない）,
//            SHIORI_STUDIO_DATA（保存先。既定 agency/studio/data）, SHIORI_CLAUDE_CMD（import / advise と同じ）,
//            SHIORI_STUDIO_NO_AUTOSAVE=1（自動保存をしない）
// 依存なし（Node 18+）。

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { render } from '../render.mjs';
import { validate } from '../validate.mjs';
import { importDocuments } from '../import/index.mjs';
import { importLocal } from '../import/local.mjs';
import { advise, mergeAdvice } from '../advise/advise.mjs';
import { quoteInText, isoToday, isISODate } from './ops.mjs';
import { collectPlaces, mergePlaces } from './assist.mjs';
import { readTripText } from './recover.mjs';

// ブラウザに渡す純関数のモジュール（同じファイルを Node のテストでも使う）
const MODULES = ['ops.mjs', 'assist.mjs', 'sheet.mjs', 'template.mjs', 'recover.mjs', 'qr.mjs'];
const HISTORY_KEEP = 20;     // 保存ごとの前の版を、しおり1つにつき何個残すか
const BACKUP_KEEP = 14;      // 起動したときの自動バックアップ（1日1個）を何日分残すか
const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..*$/, '') + '-' + String(d.getMilliseconds()).padStart(3, '0');
const HIST_RE = /^\d{8}-\d{6}-\d{3}(?:-\d+)?$/;
const TRASH_RE = /^\d{8}-\d{6}-\d{3}(?:-\d+)?__[\p{L}\p{N}_-]{1,60}$/u;

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 4 * 1024 * 1024;
const MAX_DOCS = 20;
const MAX_DOC_CHARS = 400000;
const NAME_RE = /^[\p{L}\p{N}_-]{1,60}$/u;

const CSP = [
  "default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'unsafe-inline'",
  "connect-src 'self'", "img-src data: blob:", "frame-src 'self' about: blob: data:", "base-uri 'none'", "form-action 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// ---------------------------------------------------------------- 取り込みの引用
const minutes = (s) => { const m = /^(\d{1,2})[:：](\d{2})$/.exec(String(s ?? '').trim()); return m ? +m[1] * 60 + +m[2] : null; };

/**
 * 取り込みの断片の各行に、モデルが根拠として挙げた原文の引用を付ける（担当者が見比べるため）。
 * 値そのものは import/ground.mjs がすでに裏取りしている。ここでは、引用が貼り付けた原文に
 * 本当にあるかをもう一度だけ確かめて inSource に入れる。
 */
export function attachQuotes(fragment, docs) {
  const raw = fragment?.report?.raw;
  const textOf = new Map(docs.map((d) => [d.id, d.text]));
  const byDoc = new Map();
  const push = (doc, field, qv) => {
    if (!qv || typeof qv !== 'object' || typeof qv.quote !== 'string' || !qv.quote.trim()) return;
    if (!byDoc.has(doc)) byDoc.set(doc, []);
    byDoc.get(doc).push({ field, value: String(qv.value ?? ''), quote: qv.quote });
  };
  for (const d of raw?.documents || []) for (const b of d?.bookings || []) {
    push(d.doc, 'ref', b.ref);
    for (const e of b.events || []) { push(d.doc, 'time', e.time); push(d.doc, 'date', e.date); push(d.doc, 'flightNo', e.flightNo); }
  }
  for (const day of fragment?.days || []) for (const sec of day.sections || []) for (const it of sec.items || []) {
    const text = [it.time, it.title, it.note].filter(Boolean).join(' ');
    const times = new Set([...text.matchAll(/(\d{1,2})[:：](\d{2})/g)].map((m) => +m[1] * 60 + +m[2]));
    const refDocs = String(it.src?.ref ?? '').split(/,\s*/).map((s) => s.replace(/（.*$/, '').trim()).filter(Boolean);
    const quotes = [];
    for (const doc of refDocs) for (const q of byDoc.get(doc) || []) {
      const hit = q.field === 'time' ? times.has(minutes(q.value))
        : q.field === 'date' ? false
        : q.value.length >= 3 && text.toUpperCase().includes(q.value.toUpperCase());
      if (!hit || quotes.some((x) => x.quote === q.quote)) continue;
      quotes.push({ doc, field: q.field, value: q.value, quote: q.quote, inSource: quoteInText(q.quote, textOf.get(doc) ?? '') });
    }
    it.quotes = quotes;
  }
  if (fragment?.report) delete fragment.report.raw;
  return fragment;
}

// ---------------------------------------------------------------- 入力の点検
function cleanDocs(docs) {
  if (!Array.isArray(docs) || !docs.length) throw new HttpError(400, 'bad_request', '文書がありません。');
  if (docs.length > MAX_DOCS) throw new HttpError(400, 'bad_request', `文書は ${MAX_DOCS} 通までです。`);
  const ids = new Set();
  let total = 0;
  return docs.map((d, i) => {
    if (!d || typeof d.text !== 'string' || !d.text.trim()) throw new HttpError(400, 'bad_request', `${i + 1} 通目の文書が空です。`);
    let id = typeof d.id === 'string' && d.id.trim() ? d.id.trim().slice(0, 80) : `文書${i + 1}`;
    for (let n = 2; ids.has(id); n++) id = `${id}#${n}`;
    ids.add(id);
    total += d.text.length;
    if (total > MAX_DOC_CHARS) throw new HttpError(400, 'bad_request', '文書が長すぎます。');
    return { id, text: d.text };
  });
}
function needTrip(body) {
  if (!body || body.trip === null || typeof body.trip !== 'object' || Array.isArray(body.trip)) throw new HttpError(400, 'bad_request', 'trip がありません。');
  return body.trip;
}

// ---------------------------------------------------------------- サーバー
/**
 * @param {{token?:string, dataDir?:string, env?:object, log?:(s:string)=>void}} opts
 * @returns {{server: http.Server, token: string, dataDir: string}}
 */
export function createApp(opts = {}) {
  const env = opts.env || process.env;
  const token = opts.token || env.SHIORI_STUDIO_TOKEN || crypto.randomBytes(16).toString('hex');
  const dataDir = path.resolve(opts.dataDir || env.SHIORI_STUDIO_DATA || path.join(here, 'data'));
  const aiEnabled = env.SHIORI_STUDIO_NO_AI !== '1';
  const autosave = env.SHIORI_STUDIO_NO_AUTOSAVE !== '1';
  const draftFile = path.join(dataDir, '.autosave.json');   // 名前に「.」があるので、保存の一覧には出ない
  const log = opts.log || ((s) => process.stdout.write(s + '\n'));

  function authorized(req, url) {
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false;
    const t = req.headers['x-shiori-token'] || url.searchParams.get('t');
    return typeof t === 'string' && t.length === token.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(token));
  }
  function send(res, status, type, body, extra = {}) {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra });
    res.end(body);
  }
  const json = (res, status, obj) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(obj));
  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new HttpError(413, 'too_large', 'データが大きすぎます。')); req.destroy(); } else chunks.push(c); });
      req.on('error', reject);
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
        catch { reject(new HttpError(400, 'bad_json', 'JSON として読めません。')); }
      });
    });
  }
  function tripFile(name) {
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw new HttpError(400, 'bad_name', '名前に使えるのは、文字・数字・「-」「_」だけです（60字まで）。');
    return path.join(dataDir, name + '.json');
  }
  // ---- 保存の前の版（.history/<名前>/）・ごみ箱（.trash/）・バックアップ（.backup/）。どれも保存先フォルダの中だけ
  const histDir = (name) => path.join(dataDir, '.history', name);
  const trashDir = path.join(dataDir, '.trash');
  const backupDir = path.join(dataDir, '.backup');
  const uniqueStamp = (dir, suffix = '') => { let s = stamp(); for (let n = 2; fs.existsSync(path.join(dir, s + suffix + '.json')); n++) s = stamp() + '-' + n; return s; };
  function readSaved(file) {
    const text = fs.readFileSync(file, 'utf8');
    return readTripText(text);
  }
  function tripMeta(name, file) {
    const st = fs.statSync(file);
    const meta = { name, savedAt: st.mtime.toISOString(), bytes: st.size };
    try {
      const r = readSaved(file);
      if (!r.ok) return { ...meta, broken: true };
      const t = r.trip;
      return { ...meta, title: String(t.trip?.title ?? '').replace(/\*\*/g, '').replace(/\n/g, ' ').slice(0, 80), start: t.trip?.start ?? '', end: t.trip?.end ?? '', days: (t.days || []).length, agency: String(t.agency?.name ?? '').slice(0, 40), repaired: r.repairs.length > 0 };
    } catch { return { ...meta, broken: true }; }
  }
  function listTrips() {
    let files = [];
    try { files = fs.readdirSync(dataDir).filter((f) => f.endsWith('.json')); } catch { /* まだ保存がない */ }
    return files.map((f) => f.slice(0, -5)).filter((n) => NAME_RE.test(n)).map((n) => tripMeta(n, path.join(dataDir, n + '.json'))).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }
  /** 上書きする前の版を .history に置く。古いものから消して HISTORY_KEEP 個まで。 */
  function snapshot(name, file) {
    if (!fs.existsSync(file)) return;
    const dir = histDir(name);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(file, path.join(dir, uniqueStamp(dir) + '.json'));
    const all = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    for (const f of all.slice(0, Math.max(0, all.length - HISTORY_KEEP))) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* 消せなくても害はない */ } }
  }
  function listHistory(name) {
    try { return fs.readdirSync(histDir(name)).filter((f) => f.endsWith('.json') && HIST_RE.test(f.slice(0, -5))).sort().reverse().map((f) => ({ id: f.slice(0, -5), savedAt: fs.statSync(path.join(histDir(name), f)).mtime.toISOString() })); } catch { return []; }
  }
  /** 全部のしおりを1つの JSON にまとめる（バックアップ）。壊れたファイルは中身の文字のまま入れる。 */
  function bundle() {
    const trips = [];
    for (const t of listTrips()) {
      const file = path.join(dataDir, t.name + '.json');
      const r = readSaved(file);
      trips.push(r.ok ? { name: t.name, savedAt: t.savedAt, trip: r.trip } : { name: t.name, savedAt: t.savedAt, brokenText: fs.readFileSync(file, 'utf8') });
    }
    return { kind: 'shiori-studio-backup', version: 1, createdAt: new Date().toISOString(), count: trips.length, trips };
  }
  /** 1日1回、起動したときに .backup/backup-YYYY-MM-DD.json を作る。BACKUP_KEEP 日分を残す。 */
  function dailyBackup() {
    try {
      if (!listTrips().length) return null;
      fs.mkdirSync(backupDir, { recursive: true });
      const file = path.join(backupDir, `backup-${isoToday()}.json`);
      if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(bundle()), 'utf8');
      const all = fs.readdirSync(backupDir).filter((f) => /^backup-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
      for (const f of all.slice(0, Math.max(0, all.length - BACKUP_KEEP))) { try { fs.unlinkSync(path.join(backupDir, f)); } catch { /* 害はない */ } }
      return file;
    } catch { return null; }
  }
  const freeName = (base) => { let n = base, i = 2; while (fs.existsSync(path.join(dataDir, n + '.json'))) n = `${base.slice(0, 55)}-${i++}`; return n; };

  function requireConsent(body) {
    if (!aiEnabled) throw new HttpError(403, 'ai_disabled', 'このサーバーは AI を使わない設定（SHIORI_STUDIO_NO_AI=1）で起動しています。');
    if (body?.consent !== true) throw new HttpError(403, 'consent_required', '外部への送信に同意していません。内容は送っていません。');
  }

  async function api(req, res, url) {
    const p = url.pathname;
    const m = req.method;
    if (p === '/api/config' && m === 'GET') return json(res, 200, { aiEnabled, autosave, today: isoToday(), dataDir: path.relative(process.cwd(), dataDir) || '.', dataDirAbs: dataDir });

    // ---- 自動保存の下書き（1つだけ。この PC の保存先フォルダの中）
    if (p === '/api/draft') {
      if (m === 'GET') {
        if (!autosave || !fs.existsSync(draftFile)) return json(res, 200, { draft: null });
        try { return json(res, 200, { draft: JSON.parse(fs.readFileSync(draftFile, 'utf8')) }); } catch { return json(res, 200, { draft: null }); }
      }
      if (m === 'PUT') {
        if (!autosave) throw new HttpError(403, 'autosave_disabled', 'このサーバーは自動保存をしない設定（SHIORI_STUDIO_NO_AUTOSAVE=1）で起動しています。');
        const body = await readJson(req);
        const trip = needTrip(body);
        const draft = { trip, name: typeof body.name === 'string' ? body.name.slice(0, 60) : '', savedAt: new Date().toISOString() };
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(draftFile + '.tmp', JSON.stringify(draft), 'utf8');
        fs.renameSync(draftFile + '.tmp', draftFile);
        return json(res, 200, { ok: true, savedAt: draft.savedAt });
      }
      if (m === 'DELETE') { try { fs.unlinkSync(draftFile); } catch { /* もうない */ } return json(res, 200, { ok: true }); }
    }
    // ---- 場所帳：保存済みのしおりで使った「名前つきの場所」（この PC の中のファイルを読むだけ）
    if (p === '/api/places' && m === 'GET') {
      let files = [];
      try { files = fs.readdirSync(dataDir).filter((f) => f.endsWith('.json') && NAME_RE.test(f.slice(0, -5))); } catch { /* まだ保存がない */ }
      const lists = [];
      for (const f of files.slice(0, 200)) {
        try { lists.push(collectPlaces(JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')), f.slice(0, -5))); } catch { /* 壊れたファイルは飛ばす */ }
      }
      return json(res, 200, { places: mergePlaces(...lists).slice(0, 2000) });
    }

    if (p === '/api/validate' && m === 'POST') {
      const body = await readJson(req);
      return json(res, 200, validate(needTrip(body), { strict: body.strict === true }));
    }
    if (p === '/api/render' && m === 'POST') {
      const trip = needTrip(await readJson(req));
      let html;
      try { html = render(trip); } catch (e) { throw new HttpError(422, 'render_failed', 'しおりを描けません：' + e.message); }
      return json(res, 200, { html });
    }

    if (p === '/api/trips' && m === 'GET') return json(res, 200, { trips: listTrips() });

    // ---- バックアップ（全部を1つの JSON に）と、そこから戻す
    if (p === '/api/backup' && m === 'GET') return json(res, 200, bundle());
    if (p === '/api/restore' && m === 'POST') {
      const body = await readJson(req);
      const b = body?.bundle;
      if (!b || b.kind !== 'shiori-studio-backup' || !Array.isArray(b.trips)) throw new HttpError(400, 'bad_backup', 'SHIORI Studio のバックアップのファイルではありません。');
      fs.mkdirSync(dataDir, { recursive: true });
      const restored = [], skipped = [];
      for (const t of b.trips.slice(0, 2000)) {
        const name = typeof t?.name === 'string' && NAME_RE.test(t.name) ? t.name : null;
        const r = t?.trip ? readTripText(JSON.stringify(t.trip)) : t?.brokenText ? readTripText(t.brokenText) : { ok: false };
        if (!name || !r.ok) { skipped.push({ name: t?.name ?? null, reason: !name ? '名前が使えない' : '中身がしおりとして読めない' }); continue; }
        const to = body.overwrite === true ? name : freeName(name);
        const file = path.join(dataDir, to + '.json');
        snapshot(to, file);
        fs.writeFileSync(file + '.tmp', JSON.stringify(r.trip, null, 2) + '\n', 'utf8');
        fs.renameSync(file + '.tmp', file);
        restored.push({ from: name, to, repairs: r.repairs });
      }
      return json(res, 200, { restored, skipped });
    }
    // ---- ごみ箱（消した保存はここに移る。戻せる）
    if (p === '/api/trash' && m === 'GET') {
      let files = [];
      try { files = fs.readdirSync(trashDir).filter((f) => f.endsWith('.json') && TRASH_RE.test(f.slice(0, -5))); } catch { /* 空 */ }
      return json(res, 200, { trash: files.sort().reverse().map((f) => ({ id: f.slice(0, -5), name: f.slice(0, -5).split('__').slice(1).join('__'), deletedAt: fs.statSync(path.join(trashDir, f)).mtime.toISOString() })) });
    }
    if (p.startsWith('/api/trash/') && p.endsWith('/restore') && m === 'POST') {
      const id = decodeURIComponent(p.slice('/api/trash/'.length, -'/restore'.length));
      if (!TRASH_RE.test(id)) throw new HttpError(400, 'bad_name', 'ごみ箱の名前が違います。');
      const from = path.join(trashDir, id + '.json');
      if (!fs.existsSync(from)) throw new HttpError(404, 'not_found', 'ごみ箱にありません。');
      const to = freeName(id.split('__').slice(1).join('__'));
      fs.renameSync(from, path.join(dataDir, to + '.json'));
      return json(res, 200, { ok: true, name: to });
    }

    if (p.startsWith('/api/trips/')) {
      const rest = p.slice('/api/trips/'.length).split('/');
      const name = decodeURIComponent(rest[0]);
      const file = tripFile(name);
      // ---- 前の版
      if (rest[1] === 'history' && m === 'GET') {
        if (rest.length === 2) return json(res, 200, { name, history: listHistory(name) });
        const id = decodeURIComponent(rest[2] || '');
        if (!HIST_RE.test(id)) throw new HttpError(400, 'bad_name', '版の名前が違います。');
        const hf = path.join(histDir(name), id + '.json');
        if (!fs.existsSync(hf)) throw new HttpError(404, 'not_found', 'その版はありません。');
        const r = readSaved(hf);
        if (!r.ok) throw new HttpError(422, 'broken_file', `この版のファイルは読めません（${r.error.line ? r.error.line + ' 行目' : ''}）。`);
        return json(res, 200, { name, id, trip: r.trip, repairs: r.repairs });
      }
      if (rest.length > 1) throw new HttpError(404, 'not_found', 'そのアドレスはありません。');
      if (m === 'GET') {
        if (!fs.existsSync(file)) throw new HttpError(404, 'not_found', 'その名前の保存はありません。');
        const r = readSaved(file);
        if (!r.ok) {
          return json(res, 422, { error: 'broken_file', message: `保存「${name}」のファイルが壊れていて開けません${r.error.line ? `（${r.error.line} 行目 ${r.error.col} 文字目のあたり）` : ''}。前の版かバックアップから戻せます。`, line: r.error.line, col: r.error.col, snippet: r.error.snippet, history: listHistory(name) });
        }
        return json(res, 200, { name: path.basename(file, '.json'), trip: r.trip, repairs: r.repairs });
      }
      if (m === 'PUT') {
        const trip = needTrip(await readJson(req));
        fs.mkdirSync(dataDir, { recursive: true });
        snapshot(name, file);
        const tmp = file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(trip, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, file);
        return json(res, 200, { ok: true, name: path.basename(file, '.json'), savedAt: fs.statSync(file).mtime.toISOString() });
      }
      if (m === 'DELETE') {
        if (!fs.existsSync(file)) throw new HttpError(404, 'not_found', 'その名前の保存はありません。');
        fs.mkdirSync(trashDir, { recursive: true });
        const id = `${uniqueStamp(trashDir, '__' + name)}__${name}`;
        fs.renameSync(file, path.join(trashDir, id + '.json'));
        return json(res, 200, { ok: true, trash: id });
      }
    }

    if (p === '/api/import' && m === 'POST') {
      const body = await readJson(req);
      const mode = body.mode === undefined ? 'local' : body.mode;
      if (mode === 'local') {
        // ローカルのみ：AI を呼ばない。文書はどこにも送らず、保存もしない。
        // read:true なら、決まった書き方（ラベル：値、便の表）だけをこの PC の中で読む（import/local.mjs）。
        if (body.read !== true) return json(res, 200, { mode: 'local', engineCalled: false, fragment: { version: 1, kind: 'fragment', bookings: [], days: [] } });
        const docs = cleanDocs(body.docs);
        const checked = isISODate(body.checked) ? body.checked : isoToday();
        const fragment = importLocal(docs, { checked, includeRaw: true });
        return json(res, 200, { mode: 'local', engineCalled: false, fragment: attachQuotes(fragment, docs) });
      }
      if (mode !== 'ai') throw new HttpError(400, 'bad_request', 'mode は "local" か "ai" です。');
      requireConsent(body);
      const docs = cleanDocs(body.docs);
      const checked = isISODate(body.checked) ? body.checked : isoToday();
      log(`[外部送信] 予約の取り込み：${docs.length} 通・${docs.reduce((n, d) => n + d.text.length, 0)} 文字を AI に送ります`);
      let fragment;
      try { fragment = await importDocuments(docs, { checked, keepUnverified: body.keepUnverified === true, includeRaw: true }); }
      catch (e) { throw new HttpError(502, 'engine_failed', 'AI の読み取りに失敗しました：' + e.message); }
      return json(res, 200, { mode: 'ai', engineCalled: true, fragment: attachQuotes(fragment, docs) });
    }

    if (p === '/api/advise' && m === 'POST') {
      const body = await readJson(req);
      requireConsent(body);
      const trip = needTrip(body);
      const profile = body.profile && typeof body.profile === 'object' ? body.profile : {};
      const events = Array.isArray(body.events) ? body.events : [];
      log(`[外部送信] AI メモ：しおり ${(trip.days || []).length} 日分の内容を AI に送ります`);
      let advice;
      try { advice = await advise(trip, { profile, events, reprompt: body.reprompt === true }); }
      catch (e) { throw new HttpError(502, 'engine_failed', 'AI メモの作成に失敗しました：' + e.message); }
      return json(res, 200, { engineCalled: true, advice });
    }
    if (p === '/api/advise/merge' && m === 'POST') {
      // 採用したメモを日程に入れるだけ。AI は呼ばない。
      const body = await readJson(req);
      const days = Array.isArray(body.advice?.days) ? body.advice.days : [];
      return json(res, 200, { trip: mergeAdvice(needTrip(body), { days }) });
    }
    throw new HttpError(404, 'not_found', 'そのアドレスはありません。');
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return send(res, 400, 'text/plain; charset=utf-8', 'bad request'); }
    if (!authorized(req, url)) return send(res, 403, 'text/plain; charset=utf-8', '403 合言葉がありません。サーバーを起動したときに表示されたアドレスを開いてください。');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        const html = fs.readFileSync(path.join(here, 'app.html'), 'utf8').replaceAll('__SHIORI_TOKEN__', token);
        return send(res, 200, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': CSP });
      }
      // レンダラーと編集操作は、同じファイルをそのままブラウザに渡す（どれも純関数の ES モジュール）
      if (req.method === 'GET' && url.pathname === '/render.mjs') return send(res, 200, 'text/javascript; charset=utf-8', fs.readFileSync(path.join(here, '..', 'render.mjs')));
      // モジュールどうしの読み込み（from './ops.mjs'）は、ブラウザでは合言葉つきのアドレス（画面と同じもの）に書き換えて渡す
      if (req.method === 'GET' && MODULES.includes(url.pathname.slice(1))) {
        const src = fs.readFileSync(path.join(here, url.pathname.slice(1)), 'utf8').replace(/from '\.\/([a-z]+\.mjs)'/g, (all, f) => (MODULES.includes(f) ? `from '/${f}?t=${token}'` : all));
        return send(res, 200, 'text/javascript; charset=utf-8', src);
      }
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      throw new HttpError(404, 'not_found', 'そのアドレスはありません。');
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e instanceof HttpError) return json(res, e.status, { error: e.code, message: e.message });
      return json(res, 500, { error: 'internal', message: String(e && e.message || e) });
    }
  });
  return { server, token, dataDir, dailyBackup };
}

// ---------------------------------------------------------------- 起動
function isMain() {
  if (!process.argv[1]) return false;
  const a = path.resolve(fileURLToPath(import.meta.url));
  const b = path.resolve(process.argv[1]);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (isMain()) {
  const { server, token, dataDir, dailyBackup } = createApp();
  const port = Number(process.env.SHIORI_STUDIO_PORT) || 0;
  server.on('error', (e) => { process.stderr.write(`起動できません：${e.message}\n`); process.exit(1); });
  server.listen(port, '127.0.0.1', () => {
    const u = `http://127.0.0.1:${server.address().port}/?t=${token}`;
    process.stdout.write(`SHIORI Studio: ${u}\n`);
    process.stdout.write(`保存先: ${dataDir}\n`);
    const bk = dailyBackup();
    if (bk) process.stdout.write(`今日の自動バックアップ: ${bk}\n`);
    process.stdout.write(process.env.SHIORI_STUDIO_NO_AI === '1' ? 'AI は使いません（SHIORI_STUDIO_NO_AI=1）。\n' : 'AI は、画面で同意したときだけ使います。既定はローカルのみです。\n');
    process.stdout.write('止めるときは Ctrl+C。\n');
    if (process.argv.includes('--open') && process.env.SHIORI_STUDIO_NO_OPEN !== '1') {
      const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', u]] : process.platform === 'darwin' ? ['open', [u]] : ['xdg-open', [u]];
      try { spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref(); } catch { /* 開けなくても動く */ }
    }
  });
}
