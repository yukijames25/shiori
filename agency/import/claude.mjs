// Run headless Claude Code as the extraction engine.
// Default: claude -p --output-format json (prompt on stdin, no tools, short system prompt).
// Override with SHIORI_CLAUDE_CMD='["node","fake.mjs"]' (a JSON array) — used by the tests.

import { spawn } from 'node:child_process';
import os from 'node:os';
import { SYSTEM_PROMPT } from './prompt.mjs';

export function defaultCommand() {
  return ['claude', '-p', '--output-format', 'json', '--tools', '', '--no-session-persistence', '--system-prompt', SYSTEM_PROMPT];
}

export function resolveCommand(env = process.env) {
  const raw = env.SHIORI_CLAUDE_CMD;
  if (!raw) return defaultCommand();
  let cmd;
  try { cmd = JSON.parse(raw); } catch { throw new Error('SHIORI_CLAUDE_CMD must be a JSON array of strings, e.g. ["claude","-p","--output-format","json"]'); }
  if (!Array.isArray(cmd) || !cmd.length || !cmd.every((x) => typeof x === 'string')) {
    throw new Error('SHIORI_CLAUDE_CMD must be a non-empty JSON array of strings');
  }
  return cmd;
}

/** Spawn the command, write `prompt` to stdin, resolve with stdout. */
export function runCommand(cmd, prompt, { timeoutMs = 300000, cwd = os.tmpdir() } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      // cwd defaults to the temp dir so the engine does not pick up this repo's CLAUDE.md or files.
      child = spawn(cmd[0], cmd.slice(1), { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) { reject(e); return; }
    const out = []; const err = [];
    const timer = setTimeout(() => { child.kill(); reject(new Error(`extraction engine timed out after ${timeoutMs} ms`)); }, timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`could not start ${cmd[0]}: ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (code !== 0) reject(new Error(`${cmd[0]} exited with code ${code}: ${(stderr || stdout).slice(0, 500)}`));
      else resolve({ stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}

/** Pull the first JSON object out of a model reply (tolerates ```json fences and stray prose). */
export function extractJson(text) {
  const s = String(text ?? '').trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  if (fenced) { try { return JSON.parse(fenced[1]); } catch { /* fall through */ } }
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('model reply contains no JSON object');
}

/**
 * Parse `claude -p --output-format json` stdout. The envelope is {type:"result", result:"<text>", is_error, total_cost_usd, ...}.
 * Anything that is not such an envelope is treated as the model text itself.
 */
export function parseEngineOutput(stdout) {
  let env;
  try { env = JSON.parse(stdout); } catch { env = null; }
  if (env && typeof env === 'object' && env.type === 'result') {
    if (env.is_error) throw new Error(`extraction engine reported an error: ${String(env.result ?? env.subtype).slice(0, 300)}`);
    return { data: extractJson(env.result), meta: { cost_usd: env.total_cost_usd ?? null, duration_ms: env.duration_ms ?? null, model: env.modelUsage ? Object.keys(env.modelUsage).join(',') : null } };
  }
  return { data: env && env.documents ? env : extractJson(stdout), meta: {} };
}

export async function callEngine(prompt, opts = {}) {
  const env = opts.env || process.env;
  const custom = !!(opts.cmd || env.SHIORI_CLAUDE_CMD);
  const cmd = opts.cmd || resolveCommand(env);
  // A custom command runs in the caller's cwd (so relative paths work); the real claude runs in the temp dir.
  const cwd = opts.cwd || (custom ? process.cwd() : os.tmpdir());
  const { stdout } = await runCommand(cmd, prompt, { ...opts, cwd });
  return { ...parseEngineOutput(stdout), cmd };
}
