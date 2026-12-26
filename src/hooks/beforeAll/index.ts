/**
 * Mesh `beforeAll` hook that authenticates the upstream Adobe Commerce API
 * via Adobe IMS (Server-to-Server) and forwards the resulting access token
 * downstream as the `x-commerce-auth-token` request header.
 *
 * Tokens are cached in mesh state until shortly before their IMS-reported
 * expiry so subsequent requests reuse the same token without re-authenticating.
 */

import { HookContext, HookResponse, MeshLogger, MeshState } from '../../global-types';
import { startRequestSpan } from '../../lib/tracing';
import {
  AUTH_HEADER,
  CachedTokenEnvelope,
  ImsTokenResponse,
  IMS_SCOPES,
  IMS_TOKEN_URL,
  STATE_TOKEN_KEY,
  TOKEN_EXPIRY_SAFETY_SECONDS,
  TOKEN_TTL_SECONDS,
} from './types';

/**
 * Pulls the IMS client id/secret pair out of mesh secrets.
 *
 * @param secrets Mesh secrets map.
 * @returns The credential pair, or `null` if either value is missing/empty.
 */
const getImsCredentials = (
  secrets: Record<string, string>,
): { clientId: string; clientSecret: string } | null => {
  const clientId = secrets.COMMERCE_API_IMS_CLIENT_ID?.trim();
  const clientSecret = secrets.COMMERCE_API_IMS_CLIENT_SECRET?.trim();

  if (!clientId || !clientSecret) {
    return null;
  }

  return { clientId, clientSecret };
};

/**
 * Builds the standard SUCCESS response shape expected by mesh hooks, attaching
 * the auth token as a downstream request header.
 *
 * @param accessToken IMS access token to forward (may be empty when auth is
 *                    intentionally bypassed because credentials were missing).
 * @returns Hook response payload.
 */
const successWithAuthHeader = (accessToken: string): HookResponse => ({
  status: 'SUCCESS',
  message: 'Authorized',
  data: {
    headers: {
      [AUTH_HEADER]: accessToken,
    },
  },
});

/**
 * Normalises an unknown thrown value into a printable error message.
 */
const errorMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return 'Unknown error';
  }
};

/**
 * Performs an IMS S2S token request using the client-credentials grant.
 *
 * @param clientId     IMS client id.
 * @param clientSecret IMS client secret.
 * @returns Parsed JSON response from the IMS token endpoint.
 * @throws If the IMS endpoint returns a non-2xx status.
 */
const generateToken = async (clientId: string, clientSecret: string): Promise<ImsTokenResponse> => {
  const response = await fetch(IMS_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      scope: IMS_SCOPES,
    }).toString(),
  });

  if (!response.ok) {
    throw new Error(`IMS token generation failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as ImsTokenResponse;
};

/**
 * Reads a previously cached token from mesh state and returns its
 * `access_token` if and only if the cache entry is still valid (i.e. expiry
 * is far enough in the future to safely cover an upcoming downstream call).
 *
 * Any read or parse failure is treated as a cache miss.
 *
 * @param state  Mesh state store.
 * @param logger Optional mesh logger.
 * @returns Cached access token, or `null` when there is no usable cache entry.
 */
const readCachedToken = async (state: MeshState, logger?: MeshLogger): Promise<string | null> => {
  let raw: string | null | undefined;
  try {
    raw = await state.get(STATE_TOKEN_KEY);
  } catch (err) {
    logger?.warn(`[commerceApiAuth] Cache read failed: ${errorMessage(err)}`);
    return null;
  }

  if (!raw) {
    return null;
  }

  let envelope: CachedTokenEnvelope;
  try {
    envelope = JSON.parse(raw) as CachedTokenEnvelope;
  } catch (err) {
    logger?.warn(`[commerceApiAuth] Cache parse failed: ${errorMessage(err)}`);
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !envelope?.token?.access_token ||
    envelope.expiresAt - nowSeconds <= TOKEN_EXPIRY_SAFETY_SECONDS
  ) {
    logger?.log('[commerceApiAuth] Cached IMS token expired or near expiry; refreshing');
    return null;
  }

  logger?.log('[commerceApiAuth] Using cached IMS token');
  return envelope.token.access_token;
};

/**
 * Fetches a fresh IMS token and persists it to mesh state along with an
 * absolute expiry timestamp derived from `expires_in`. The state TTL is
 * bounded by the IMS-reported lifetime so the entry self-evicts.
 *
 * @param clientId     IMS client id.
 * @param clientSecret IMS client secret.
 * @param state        Mesh state store.
 * @param logger       Optional mesh logger.
 * @returns The freshly minted access token.
 * @throws If the IMS request fails.
 */
const fetchAndCacheToken = async (
  clientId: string,
  clientSecret: string,
  state: MeshState,
  logger?: MeshLogger,
): Promise<string> => {
  logger?.log('[commerceApiAuth] Fetching new IMS S2S token');
  const token = await generateToken(clientId, clientSecret);

  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresAt = nowSeconds + (token.expires_in ?? TOKEN_TTL_SECONDS);

  const envelope: CachedTokenEnvelope = { token, expiresAt };
  const ttl = Math.min(token.expires_in ?? TOKEN_TTL_SECONDS, TOKEN_TTL_SECONDS);

  try {
    await state.put(STATE_TOKEN_KEY, JSON.stringify(envelope), { ttl });
    logger?.log(`[commerceApiAuth] IMS token cached (ttl=${ttl}s)`);
  } catch (err) {
    logger?.warn(`[commerceApiAuth] Cache write failed: ${errorMessage(err)}`);
  }

  return token.access_token;
};

/**
 * Mesh `beforeAll` composer entrypoint. Resolves an IMS access token (from
 * cache when possible, otherwise freshly minted) and surfaces it on the
 * downstream request as `x-commerce-auth-token`.
 *
 * Behaviour summary:
 *  - Missing IMS credentials: logs a warning and returns SUCCESS with an
 *    empty token so downstream resolvers can decide how to handle it.
 *  - IMS request fails: returns an ERROR response with the failure message.
 *  - Otherwise: returns SUCCESS with the token attached.
 *
 * @param args         Mesh hook arguments.
 * @param args.context Mesh request context (`secrets`, `state`, `logger`).
 * @returns Mesh hook response describing success/failure plus headers.
 */
export const commerceApiAuth = async ({
  context,
}: {
  context: HookContext;
}): Promise<HookResponse> => {
  const { secrets, state, logger } = context;

  const credentials = getImsCredentials(secrets);
  if (!credentials) {
    logger?.warn('[commerceApiAuth] IMS credentials missing or empty; skipping token generation');
    return successWithAuthHeader('');
  }

  const cached = await readCachedToken(state, logger);
  if (cached) {
    return successWithAuthHeader(cached);
  }

  try {
    const fresh = await fetchAndCacheToken(
      credentials.clientId,
      credentials.clientSecret,
      state,
      logger,
    );
    return successWithAuthHeader(fresh);
  } catch (err) {
    const message = errorMessage(err);
    logger?.error(`[commerceApiAuth] ${message}`);
    return {
      status: 'ERROR',
      message: `Commerce API auth failed: ${message}`,
    };
  }
};

/**
 * Starts the mesh request span synchronously, continuing incoming trace context
 * when valid. Missing requests and tracing failures are logged without blocking
 * authentication or GraphQL execution.
 *
 * @param args.context Mesh request context containing request, params and logger.
 */
export const traceRequestStart = ({ context }: { context: HookContext }): void => {
  if (!context.request) {
    context.logger?.warn('[tracing] beforeAll skipped: no request available');
  } else {
    try {
      startRequestSpan(context.request, context.params);
    } catch (err) {
      context.logger?.warn(
        `[tracing] beforeAll failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
};

/**
 * Mesh beforeAll composer. Starts tracing before authentication so the span
 * includes authentication time, then returns the authentication response unchanged
 * to preserve downstream headers and blocking-hook errors.
 *
 * @param args.context Mesh request context shared by tracing and authentication.
 * @returns Authentication hook response, including token headers or an error.
 */
export const beforeAll = async ({ context }: { context: HookContext }): Promise<HookResponse> => {
  traceRequestStart({ context });
  return commerceApiAuth({ context });
};
