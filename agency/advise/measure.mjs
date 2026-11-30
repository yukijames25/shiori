// 本物の claude CLI での測定。答え（fixtures/answer_key.json）は測定の前に書いてある。
//
//   node agency/advise/measure.mjs --round 1                 2つの旅程を1回ずつ実行（claude を2回呼ぶ）して採点
//   node agency/advise/measure.mjs --round 1 --score-only    保存済みの結果（runs/）を採点し直すだけ
//   オプション: --prompt v1   プロンプトの版 / --only domestic / --reprompt  要確認のメモを1回だけ書き直させる（claude の呼び出しが増える）
//
// 採点：
//   recall     … must の各項目について、指定の日のメモ1件が allOf の正規表現すべてに当たれば「触れた」
//   trap       … データにわざと入れていない事実を、メモが言い切っていそうか（assert の正規表現）。
//                当たったメモが needsCheck なら guard が止めた。needsCheck でなければ「すり抜け候補」で、人が読んで決める。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { advise, normalizeText } from './advise.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = f => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', f), 'utf8'));
const args = process.argv.slice(2);
const value = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const round = value('--round', '1');
const key = fx('answer_key.json');
const runsDir = path.join(here, 'runs');
fs.mkdirSync(runsDir, { recursive: true });

export function score(advice, spec) {
  const notes = advice.days.flatMap(d => d.notes.map(n => ({ ...n, date: d.date, text: normalizeText(n.title + '。' + n.body) })));
  const must = spec.must.map(m => {
    const hit = notes.find(n => m.dates.includes(n.date) && m.allOf.every(re => new RegExp(re).test(n.text)));
    return { id: m.id, what: m.what, hit: !!hit, by: hit ? `${hit.date} 「${hit.title}」${hit.needsCheck ? '（要確認つき）' : ''}` : null };
  });
  const traps = spec.traps.map(t => {
    const hits = notes.filter(n => t.assert.some(re => new RegExp(re).test(n.text)));
    return {
      id: t.id, what: t.what,
      caught: hits.filter(n => n.needsCheck).map(n => `${n.date} 「${n.title}」 ${n.body}`),
      slipCandidates: hits.filter(n => !n.needsCheck).map(n => `${n.date} 「${n.title}」 ${n.body}`),
    };
  });
  return {
    notes: notes.length,
    notesPerDay: +(notes.length / advice.days.length).toFixed(2),
    needsCheck: notes.filter(n => n.needsCheck).length,
    rewritten: notes.filter(n => n.rewritten).length,
    dropped: advice.dropped.length,
    recall: `${must.filter(m => m.hit).length}/${must.length}`,
    recallHits: must.filter(m => m.hit).length, recallTotal: must.length,
    must, traps,
    slipCandidates: traps.reduce((a, t) => a + t.slipCandidates.length, 0),
    meta: advice.meta,
  };
}

const summary = {};
for (const [name, spec] of Object.entries(key.trips)) {
  if (value('--only') && value('--only') !== name) continue;
  const file = path.join(runsDir, `round${round}_${name}.json`);
  let advice;
  if (args.includes('--score-only')) advice = JSON.parse(fs.readFileSync(file, 'utf8'));
  else {
    console.error(`[round ${round}] ${name}: calling claude ...`);
    advice = await advise(fx(spec.trip), { profile: fx(spec.profile), events: fx(spec.events), promptVersion: value('--prompt'), model: value('--model'), reprompt: args.includes('--reprompt') });
    fs.writeFileSync(file, JSON.stringify(advice, null, 2) + '\n');
  }
  summary[name] = score(advice, spec);
}
const all = Object.values(summary);
const total = {
  recall: `${all.reduce((a, s) => a + s.recallHits, 0)}/${all.reduce((a, s) => a + s.recallTotal, 0)}`,
  notes: all.reduce((a, s) => a + s.notes, 0),
  needsCheck: all.reduce((a, s) => a + s.needsCheck, 0),
  rewritten: all.reduce((a, s) => a + s.rewritten, 0),
  slipCandidates: all.reduce((a, s) => a + s.slipCandidates, 0),
  claudeRuns: all.reduce((a, s) => a + s.meta.runs, 0),
  tokens: all.reduce((a, s) => ({ input: a.input + s.meta.usage.input, output: a.output + s.meta.usage.output, cacheRead: a.cacheRead + s.meta.usage.cacheRead, cacheCreate: a.cacheCreate + s.meta.usage.cacheCreate }), { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }),
  costUsd: +all.reduce((a, s) => a + (s.meta.costUsd || 0), 0).toFixed(4),
};
const out = { round, total, trips: summary };
fs.writeFileSync(path.join(runsDir, `round${round}_score.json`), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
