// Minimal test harness (no dependencies).
export const tests = [];
export function test(name, fn) { tests.push({ name, fn }); }

export async function runAll() {
  let pass = 0; const fails = [];
  for (const t of tests) {
    try { await t.fn(); pass++; process.stdout.write(`  ok   ${t.name}\n`); }
    catch (e) { fails.push({ t, e }); process.stdout.write(`  FAIL ${t.name}\n       ${String(e && e.stack || e).split('\n').slice(0, 4).join('\n       ')}\n`); }
  }
  process.stdout.write(`\n${pass} passed, ${fails.length} failed, ${tests.length} total\n`);
  return fails.length === 0;
}
