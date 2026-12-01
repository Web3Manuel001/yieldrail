import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AppError, err, ok, type Result } from '@yieldrail/core';

/**
 * Repo-root `.env`, resolved from THIS module's location — never from
 * `process.cwd()`. The API runs via `pnpm --filter @yieldrail/api dev`, so the
 * cwd is `apps/api/`; a cwd-relative path would miss the file the documented
 * run order creates at the repo root.
 *
 * Loading uses Node's built-in `process.loadEnvFile` (Node >= 20.12, the
 * pinned runtime): it never overwrites keys already present in `process.env`,
 * so shell-exported values win over the file (asserted by test). A missing
 * file is a boot error, not a silent skip.
 */
export const ROOT_ENV_PATH = fileURLToPath(
  new URL('../../../.env', import.meta.url),
);

export interface LoadRootEnvOptions {
  /** File to load; defaults to the repo-root `.env`. Tests inject temp files. */
  readonly path?: string;
}

export function loadRootEnv(
  options: LoadRootEnvOptions = {},
): Result<void, AppError> {
  const path = options.path ?? ROOT_ENV_PATH;

  if (typeof process.loadEnvFile !== 'function') {
    return err(
      new AppError(
        'VALIDATION',
        'process.loadEnvFile is unavailable — run the API on Node >= 20.12',
      ),
    );
  }

  if (!existsSync(path)) {
    return err(
      new AppError(
        'VALIDATION',
        `Missing .env file at ${path} — run: cp .env.example .env`,
      ),
    );
  }

  try {
    process.loadEnvFile(path);
  } catch (error) {
    return err(
      new AppError('VALIDATION', `Failed to load .env file at ${path}`, error),
    );
  }

  return ok(undefined);
}
