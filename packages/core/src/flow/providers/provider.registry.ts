import { AppError } from '../../shared/errors';
import { err, ok, type Result } from '../../shared/result';
import type { YieldProviderPort } from './provider.port';

/**
 * Id-keyed registry of enabled yield providers. Registration happens once,
 * at composition time, from config; resolution is exact-id lookup with a
 * Result — an unknown id is a NOT_FOUND, never a thrown error.
 */
export interface ProviderRegistry {
  /** Register a provider under its `id`. Duplicate ids are rejected. */
  register(provider: YieldProviderPort): Result<void, AppError>;
  /** Resolve one provider by exact id. */
  resolve(id: string): Result<YieldProviderPort, AppError>;
  /** Registered ids, in registration order. */
  ids(): readonly string[];
}

export function createProviderRegistry(): ProviderRegistry {
  const providers = new Map<string, YieldProviderPort>();

  return {
    register(provider) {
      if (providers.has(provider.id)) {
        return err(
          new AppError('VALIDATION', `Provider already registered: ${provider.id}`),
        );
      }
      providers.set(provider.id, provider);
      return ok(undefined);
    },

    resolve(id) {
      const provider = providers.get(id);
      if (provider === undefined) {
        return err(new AppError('NOT_FOUND', `Unknown provider: ${id}`));
      }
      return ok(provider);
    },

    ids() {
      return [...providers.keys()];
    },
  };
}
