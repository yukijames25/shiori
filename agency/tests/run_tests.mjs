#!/usr/bin/env node
// node agency/tests/run_tests.mjs
// Unit tests only: they use the fake engine (tests/fake/fake_claude.mjs), never the real claude CLI.
// For the real-Claude measurement see tests/measure.mjs.

import { runAll } from './harness.mjs';
import './unit/normalize.test.mjs';
import './unit/import.test.mjs';
import './unit/validate.test.mjs';
import './unit/studio_ops.test.mjs';
import './unit/local.test.mjs';
import './unit/studio_v3.test.mjs';

const ok = await runAll();
process.exit(ok ? 0 : 1);
