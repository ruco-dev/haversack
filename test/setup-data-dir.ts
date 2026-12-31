import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll } from 'vitest';

// Conversations are kept in a folder of their own ($HAVERSACK_DATA_DIR). Tests must never open the
// real one: each test file gets a temporary folder, removed when the file is done.
const folder = mkdtempSync(join(tmpdir(), 'haversack-test-data-'));
process.env['HAVERSACK_DATA_DIR'] = folder;

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});
