import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { TESTNET_HORIZON_URL, createTestnetClient } from '@yieldrail/stellar';

import { parseEnv, readText, requireEnv } from './env-file';
import { createSeedApi } from './seed-api';
import { createSeedChain } from './seed-chain';
import { runSeed } from './seed-steps';

const envPath = fileURLToPath(new URL('../.env', import.meta.url));

async function main(): Promise<void> {
  const correlationId = randomUUID();
  const log = (event: Record<string, unknown>): void => {
    console.log(JSON.stringify({ correlationId, ...event }));
  };

  try {
    const fileEnv = parseEnv(readText(envPath));
    const env: Record<string, string | undefined> = { ...fileEnv, ...process.env };

    requireEnv(env, 'ISSUER_PUBLIC_KEY');
    requireEnv(env, 'ISSUER_SECRET');
    requireEnv(env, 'INVESTOR_PUBLIC_KEY');
    requireEnv(env, 'INVESTOR_SECRET');

    const client = createTestnetClient(env.HORIZON_URL ?? TESTNET_HORIZON_URL);
    if (!client.ok) throw client.error;

    const port = env.PORT ?? '3000';
    const api = createSeedApi(env.SEED_API_URL ?? `http://127.0.0.1:${port}`);
    const chain = createSeedChain({ env, client: client.value });

    await runSeed({ env, chain, api, log });
  } catch (error) {
    console.error(
      JSON.stringify({
        correlationId,
        level: 'error',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    process.exitCode = 1;
  }
}

// Run only when invoked as a script (`pnpm seed:demo`), not on import.
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  await main();
}
