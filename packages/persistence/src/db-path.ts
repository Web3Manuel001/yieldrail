import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Repo-root directory, resolved from THIS module's location — never from
 * `process.cwd()`. The API runs with cwd `apps/api/` and scripts with cwd
 * `scripts/`, so a cwd-relative `DATABASE_PATH` would hand every opener a
 * different file (the API would read the seed's data as zeros).
 */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Default filename inside the repo root. */
export const DEFAULT_DATABASE_FILENAME = 'yieldrail.sqlite';

/**
 * Resolve the configured SQLite location to an absolute path:
 *
 * - `:memory:` passes through (SQLite sentinel, not a path);
 * - an absolute `DATABASE_PATH` passes through;
 * - a relative `DATABASE_PATH` resolves against the repo root;
 * - unset or blank defaults to `<repo-root>/yieldrail.sqlite`.
 */
export function resolveDatabasePath(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const raw = env.DATABASE_PATH;
  if (raw === undefined || raw === '') {
    return resolve(REPO_ROOT, DEFAULT_DATABASE_FILENAME);
  }
  if (raw === ':memory:') {
    return raw;
  }
  return resolve(REPO_ROOT, raw);
}
