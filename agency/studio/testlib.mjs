// テストと代役スクリプトで使う小道具：サーバーを子プロセスで起動する、HTTP を呼ぶ、にせ claude の記録を読む。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.resolve(here, '..', '..');
export const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));

/** にせ claude つきでサーバーを起動する。戻り値 { port, token, base, tmp, logFile, calls(), stop() } */
export function startServer({ token = 'a'.repeat(32), env = {}, adviseReply = '{"days":[]}' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shiori-studio-'));
  const logFile = path.join(tmp, 'fake_calls.log');
  const adviseFile = path.join(tmp, 'advise_reply.json');
  fs.writeFileSync(adviseFile, adviseReply, 'utf8');
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: {
      ...process.env, SHIORI_STUDIO_PORT: '0', SHIORI_STUDIO_TOKEN: token, SHIORI_STUDIO_DATA: path.join(tmp, 'data'),
      SHIORI_CLAUDE_CMD: JSON.stringify([process.execPath, path.join(here, 'fake_claude.mjs')]),
      STUDIO_FAKE_LOG: logFile, STUDIO_FAKE_IMPORT: path.join(repo, 'agency', 'tests', 'fake', 'response_all.json'), STUDIO_FAKE_ADVISE: adviseFile,
      ...env,
    },
  });
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('server did not start: ' + err)); }, 15000);
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited (${code}): ${err}`)); });
    child.stdout.on('data', (d) => {
      out += d;
      const m = /http:\/\/([\d.]+):(\d+)\/\?t=(\w+)/.exec(out);
      if (!m) return;
      clearTimeout(timer);
      child.removeAllListeners('exit');
      resolve({
        host: m[1], port: Number(m[2]), token: m[3], base: `http://${m[1]}:${m[2]}`, url: m[0], tmp, logFile, adviseFile, dataDir: path.join(tmp, 'data'),
        stdout: () => out,
        calls: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
        stop: () => new Promise((done) => { child.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 残っても害はない */ } done(); }); child.kill(); }),
      });
    });
  });
}

/** 生の HTTP 呼び出し（Host ヘッダーを自由に変えられるように fetch を使わない）。 */
export function request(srv, method, p, { body, headers = {}, token = srv.token, host = '127.0.0.1', raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body === undefined ? null : JSON.stringify(body);
    const h = { ...(data !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { 'X-Shiori-Token': token } : {}), ...headers };
    const req = http.request({ host, port: srv.port, method, path: p, headers: h, timeout: 30000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* HTML など */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data !== null) req.write(data);
    req.end();
  });
}
