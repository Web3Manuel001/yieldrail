import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveDatabasePath } from './db-path';

// Derived independently from THIS file (packages/persistence/src/): three
// levels up is the repo root — the same target every opener must reach.
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const originalCwd = process.cwd();

afterEach(() => {
  process.chdir(originalCwd);
});

describe('resolveDatabasePath', () => {
  it('resolves the identical absolute path from the API cwd and the scripts cwd', () => {
    process.chdir(join(REPO_ROOT, 'apps', 'api'));
    const fromApi = resolveDatabasePath({});

    process.chdir(join(REPO_ROOT, 'scripts'));
    const fromScripts = resolveDatabasePath({});

    expect(fromApi).toBe(fromScripts);
    expect(fromApi).toBe(resolve(REPO_ROOT, 'yieldrail.sqlite'));
  });

  it('ignores the cwd for the default and for relative paths', () => {
    process.chdir(REPO_ROOT);
    const fromRoot = resolveDatabasePath({
      DATABASE_PATH: './data/custom.sqlite',
    });

    process.chdir(join(REPO_ROOT, 'apps', 'api'));
    const fromApi = resolveDatabasePath({
      DATABASE_PATH: './data/custom.sqlite',
    });

    expect(fromRoot).toBe(fromApi);
    expect(fromApi).toBe(join(REPO_ROOT, 'data', 'custom.sqlite'));

    // Blank means default; a nested cwd changes nothing.
    process.chdir(join(REPO_ROOT, 'packages', 'persistence', 'src'));
    expect(resolveDatabasePath({ DATABASE_PATH: '' })).toBe(
      resolve(REPO_ROOT, 'yieldrail.sqlite'),
    );
    expect(resolveDatabasePath({})).toBe(
      resolve(REPO_ROOT, 'yieldrail.sqlite'),
    );
  });

  it('passes absolute paths and the :memory: sentinel through', () => {
    expect(resolveDatabasePath({ DATABASE_PATH: '/tmp/absolute.sqlite' })).toBe(
      '/tmp/absolute.sqlite',
    );
    expect(resolveDatabasePath({ DATABASE_PATH: ':memory:' })).toBe(':memory:');
  });
});
