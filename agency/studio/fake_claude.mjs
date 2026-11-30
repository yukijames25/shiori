#!/usr/bin/env node
// テスト用の「にせ claude」。claude -p --output-format json と同じ形で返し、呼ばれた回数を記録する。
// 取り込み（プロンプトに <document id="…"> がある）と AI メモ（それ以外）の両方に答える。
//
// 環境変数：
//   STUDIO_FAKE_LOG     呼ばれるたびに1行（JSON）を追記するファイル。「AI を呼んでいない」ことの確認に使う
//   STUDIO_FAKE_IMPORT  取り込みの返答（agency/tests/fake/response_all.json と同じ形）
//   STUDIO_FAKE_ADVISE  AI メモの返答（JSON の文章）
import fs from 'node:fs';

let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;

const ids = [...prompt.matchAll(/<document id="([^"]+)">/g)].map((m) => m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
const kind = ids.length ? 'import' : 'advise';
if (process.env.STUDIO_FAKE_LOG) fs.appendFileSync(process.env.STUDIO_FAKE_LOG, JSON.stringify({ kind, chars: prompt.length, docs: ids }) + '\n');

let text;
if (kind === 'import') {
  const canned = JSON.parse(fs.readFileSync(process.env.STUDIO_FAKE_IMPORT, 'utf8'));
  text = JSON.stringify({ documents: canned.documents.filter((d) => ids.includes(d.doc)) });
} else {
  text = fs.readFileSync(process.env.STUDIO_FAKE_ADVISE, 'utf8');
}
process.stdout.write(JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, result: text, duration_ms: 1, total_cost_usd: 0,
  usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: { 'fake-model': {} },
}));
