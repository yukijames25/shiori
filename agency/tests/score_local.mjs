#!/usr/bin/env node
// node agency/tests/score_local.mjs [--json] [--verbose]
// AI を使わない読み取り（import/local.mjs）を、2組の架空の予約確認（docs/ と docs2/）で採点する。
// 答えはどちらも読み取りを作る前に書いたもの（answer_key.json は 3d262d3、answer_key2.json は 1fad58e）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importLocal } from '../import/local.mjs';
import { score } from './score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const load = (dir) => fs.readdirSync(path.join(HERE, dir)).filter((f) => f.endsWith('.txt')).sort().map((f) => ({ id: f, text: fs.readFileSync(path.join(HERE, dir, f), 'utf8') }));
export function scoreSet(dir, keyFile) {
  const docs = load(dir);
  const key = JSON.parse(fs.readFileSync(path.join(HERE, keyFile), 'utf8'));
  const t0 = process.hrtime.bigint();
  const frag = importLocal(docs, { checked: '2030-03-05' });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { dir, docs: docs.length, ms: +ms.toFixed(1), frag, res: score(frag, key) };
}
const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const out = [];
  for (const [dir, key] of [['docs', 'answer_key.json'], ['docs2', 'answer_key2.json']]) {
    const r = scoreSet(dir, key);
    out.push({ dir, docs: r.docs, ms: r.ms, correct: r.res.correct, total: r.res.total, wrongVerified: r.res.wrongVerified, missing: r.res.missing, wrong: r.res.wrong, mustNotHits: r.res.mustNotHits, extras: r.res.extras, dropped: r.frag.report.ungrounded.map((u) => `${u.doc} ${u.field}=${JSON.stringify(u.value)} ${u.reason}`) });
    console.log(`${dir}: ${r.res.correct}/${r.res.total}（${(r.res.accuracy * 100).toFixed(1)}%）、検証済みのまま出た誤り ${r.res.wrongVerified}、捨てた値 ${r.frag.report.ungrounded.length}、${r.ms} ms`);
    if (process.argv.includes('--verbose')) console.log(JSON.stringify(out[out.length - 1], null, 1));
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
}
