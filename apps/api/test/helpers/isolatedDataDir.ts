// Runs before every API test file (vitest setupFiles), before engine modules are imported.
// store.ts reads DATA_DIR once at load time, so tests never touch the real ./data folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-test-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.WT_TEST_TMP = dir;
