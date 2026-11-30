// テスト用の「にせ Claude」。claude -p --output-format json と同じ形で返す。
// 標準入力のプロンプトを読み、FAKE_CLAUDE_REPLY（最初の呼び出し）か
// FAKE_CLAUDE_REPLY2（書き直しの呼び出し）のファイルの中身を result に入れる。
// FAKE_CLAUDE_LOG があれば、受け取ったプロンプトをそこへ追記する。
import fs from 'node:fs';

let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;

if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, prompt + '\n=====\n');
const isReprompt = prompt.includes('unsupported') && prompt.includes('"id"');
const file = isReprompt ? process.env.FAKE_CLAUDE_REPLY2 : process.env.FAKE_CLAUDE_REPLY;
if (!file) { console.error('fake_claude: no reply file'); process.exit(3); }

process.stdout.write(JSON.stringify({
  type: 'result', subtype: 'success', is_error: false,
  result: fs.readFileSync(file, 'utf8'),
  duration_ms: 1, total_cost_usd: 0.0123,
  usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 },
  modelUsage: { 'fake-model': {} },
}));
