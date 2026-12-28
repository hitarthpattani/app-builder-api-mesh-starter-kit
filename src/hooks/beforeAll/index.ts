/**
 * Mesh beforeAll composer combining request tracing and Adobe IMS authentication.
 * Individual methods produce header maps; the composer owns mesh SUCCESS/ERROR
 * responses and forwards the resulting token and validated trace context.
 *
 * Tokens are cached in mesh state until shortly before their IMS-reported
 * expiry so subsequent requests reuse the same token without re-authenticating.
 */

import { HookContext, HookResponse, MeshLogger, MeshState } from '../../global-types';
import {
  buildTracePropagationHeaders,
  setTracePropagationHeaders,
  startRequestSpan,
} from '../../lib/tracing';
import { OTEL_ENDPOINT_SECRET } from '../../lib/tracing/types';
import type { TracePropagationHeaders } from '../../lib/tracing/types';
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
 * Builds the standard mesh SUCCESS response from the composed header map.
 *
 * @param headers Authentication and trace propagation headers.
 * @returns Hook response payload.
 */
const successWithHeaders = (headers: Record<string, string>): HookResponse => ({
  status: 'SUCCESS',
  message: 'Authorized',
  data: { headers },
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
 * Resolves an IMS token from cache or a fresh request and returns auth headers.
 * Does not format mesh responses; authentication failures propagate to beforeAll.
 *
 * Behaviour summary:
 *  - Missing IMS credentials: logs an informational message and returns an empty token header.
 *  - IMS request fails: throws so beforeAll can return the mesh ERROR response.
 *  - Otherwise: returns a header map containing the access token.
 *
 * @param args         Mesh hook arguments.
 * @param args.context Mesh request context (`secrets`, `state`, `logger`).
 * @returns Authentication headers, without a mesh status/message envelope.
 * @throws When acquiring a fresh IMS token fails.
 */
export const commerceApiAuth = async ({
  context,
}: {
  context: HookContext;
}): Promise<Record<string, string>> => {
  const { secrets, state, logger } = context;

  const credentials = getImsCredentials(secrets);
  if (!credentials) {
    logger?.log('[commerceApiAuth] IMS credentials missing or empty; skipping token generation');
    return { [AUTH_HEADER]: '' };
  }

  const cached = await readCachedToken(state, logger);
  if (cached) {
    return { [AUTH_HEADER]: cached };
  }

  const accessToken = await fetchAndCacheToken(
    credentials.clientId,
    credentials.clientSecret,
    state,
    logger,
  );
  return { [AUTH_HEADER]: accessToken };
};

/**
 * Starts a mesh span only with a configured endpoint. Otherwise forwards
 * validated incoming context without inserting an unexported mesh span.
 * Missing requests and tracing failures are logged without blocking authentication.
 *
 * @param args.context Mesh request context containing request, params and logger.
 * @returns Propagation headers; empty values suppress raw input if tracing fails.
 */
export const traceRequestStart = ({
  context,
}: {
  context: HookContext;
}): TracePropagationHeaders => {
  const { request, params, secrets, logger } = context;
  const enabled = Boolean(secrets[OTEL_ENDPOINT_SECRET]?.trim());
  if (!enabled) {
    logger?.log('[traceRequestStart] Mesh tracing disabled; preserving validated incoming context');
  }
  if (!request) {
    if (enabled) logger?.warn('[traceRequestStart] Skipped: no request available');
  } else {
    try {
      if (enabled)
        logger?.log('[traceRequestStart] Preparing request span and propagation headers');
      const requestTrace = enabled ? startRequestSpan(request, params) : undefined;
      const propagationHeaders = buildTracePropagationHeaders(request, requestTrace);
      setTracePropagationHeaders(request, propagationHeaders);
      if (enabled) logger?.log('[traceRequestStart] Request span and propagation headers prepared');
      return propagationHeaders;
    } catch (err) {
      logger?.warn(
        `[traceRequestStart] Failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return { traceparent: '', tracestate: '', baggage: '' };
};

/**
 * Mesh beforeAll composer. Starts tracing before authentication so the span
 * includes authentication time. Merges both header maps into one SUCCESS
 * response, or logs authentication failures and returns the mesh ERROR response.
 *
 * @param args.context Mesh request context shared by tracing and authentication.
 * @returns Token and trace context headers on success, or the authentication error.
 */
export const beforeAll = async ({ context }: { context: HookContext }): Promise<HookResponse> => {
  const { logger } = context;
  logger?.log('[beforeAll] Composing tracing and authentication headers');
  const propagationHeaders = traceRequestStart({ context });
  try {
    const authenticationHeaders = await commerceApiAuth({ context });
    logger?.log('[beforeAll] Tracing and authentication headers composed');
    return successWithHeaders({ ...authenticationHeaders, ...propagationHeaders });
  } catch (err) {
    const message = errorMessage(err);
    logger?.error(`[beforeAll] Commerce API auth failed: ${message}`);
    return {
      status: 'ERROR',
      message: `Commerce API auth failed: ${message}`,
    };
  }
};
