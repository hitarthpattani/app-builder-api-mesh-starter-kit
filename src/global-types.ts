/**
 * Project-wide type definitions describing the mesh runtime surface. These
 * shapes are not specific to any one resolver/hook and may be imported from
 * anywhere under `src/`.
 */

/** Logger surface that the mesh runtime exposes on the request context. */
export interface MeshLogger {
  log: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

/** Minimal shape of the mesh state store consumed by hooks/resolvers. */
export interface MeshState {
  get: (key: string) => Promise<string | null | undefined>;
  put: (key: string, value: string, options?: { ttl?: number }) => Promise<void>;
}

/** Mesh request context fields consumed by hooks. */
export interface HookContext {
  secrets: Record<string, string>;
  state: MeshState;
  logger?: MeshLogger;
  request?: { headers: { get: (name: string) => string | null } };
  params?: { operationName?: string; query?: string };
}

/**
 * Mesh request context fields consumed by additional resolvers. Resolvers see
 * the request `headers` (populated by upstream `beforeAll` hooks among other
 * sources) instead of the mesh state store.
 */
export interface ResolverContext {
  secrets: Record<string, string>;
  headers: Record<string, string>;
  logger?: MeshLogger;
}

/** Standard mesh hook response shape. */
export interface HookResponse<Data = { headers: Record<string, string> }> {
  status: 'SUCCESS' | 'ERROR';
  message: string;
  data?: Data;
}

export interface AfterAllHookPayload {
  context: Pick<HookContext, 'secrets' | 'logger' | 'request'>;
  result?: { errors?: ReadonlyArray<{ message?: string }> };
}
