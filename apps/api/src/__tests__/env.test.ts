import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { loadRootEnv, ROOT_ENV_PATH } from '../env';

// Derived independently from THIS file (apps/api/src/__tests__/): four levels
// up is the repo root — the same target the loader must pick regardless of cwd.
const REPO_ROOT_ENV = fileURLToPath(
  new URL('../../../../.env', import.meta.url),
);

const originalCwd = process.cwd();
const scratch: string[] = [];

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yieldrail-env-'));
  scratch.push(dir);
  return dir;
}

afterEach(() => {
  process.chdir(originalCwd);
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.YIELDRAIL_CWD_DECOY;
  delete process.env.YIELDRAIL_TEST_PRESET;
  delete process.env.YIELDRAIL_TEST_ADDED;
});

describe('loadRootEnv', () => {
  it('resolves the root .env from the module location, not the cwd', () => {
    const nested = scratchDir();
    writeFileSync(join(nested, '.env'), 'YIELDRAIL_CWD_DECOY=decoy\n');
    process.chdir(nested);

    expect(ROOT_ENV_PATH).toBe(REPO_ROOT_ENV);
    expect(ROOT_ENV_PATH).not.toBe(join(nested, '.env'));

    // The cwd's decoy is never read: with a root .env present the load
    // succeeds without the decoy; without one the error names the root path.
    const result = loadRootEnv();
    if (result.ok) {
      expect(process.env.YIELDRAIL_CWD_DECOY).toBeUndefined();
    } else {
      expect(result.error.message).toContain(ROOT_ENV_PATH);
    }
  });

  it('does not override env vars already set in the process', () => {
    const file = join(scratchDir(), 'preset.env');
    writeFileSync(
      file,
      'YIELDRAIL_TEST_PRESET=from-file\nYIELDRAIL_TEST_ADDED=from-file\n',
    );
    process.env.YIELDRAIL_TEST_PRESET = 'from-shell';

    const result = loadRootEnv({ path: file });
    expect(result.ok).toBe(true);
    // Shell-exported values win over the file...
    expect(process.env.YIELDRAIL_TEST_PRESET).toBe('from-shell');
    // ...while keys not already set are loaded from the file.
    expect(process.env.YIELDRAIL_TEST_ADDED).toBe('from-file');
  });

  it('fails clearly when the .env file is missing', () => {
    const missing = join(scratchDir(), 'nope.env');

    const result = loadRootEnv({ path: missing });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('VALIDATION');
      expect(result.error.message).toContain(missing);
    }
  });
});
