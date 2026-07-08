/**
 * Shared constants and IMS-specific type definitions used by the
 * `commerceApiAuth` beforeAll hook. Mesh runtime types (HookContext,
 * HookResponse, MeshLogger, MeshState) live in `src/global-types.ts`.
 */

/** Adobe IMS token endpoint (S2S, v3). */
export const IMS_TOKEN_URL = 'https://ims-na1.adobelogin.com/ims/token/v3';

/** IMS scopes requested for the Commerce S2S token. */
export const IMS_SCOPES =
  'AdobeID,openid,read_organizations,additional_info.projectedProductContext,additional_info.roles';

/** Mesh state key under which the cached IMS token payload is stored. */
export const STATE_TOKEN_KEY = 'commerce_api_ims_token';

/** Cache TTL for the IMS token, in seconds (24 hours). */
export const TOKEN_TTL_SECONDS = 86400;

/** Header name used to forward the IMS access token to downstream resolvers. */
export const AUTH_HEADER = 'x-commerce-auth-token';

/**
 * Safety margin (seconds) subtracted from the IMS-reported `expires_in` when
 * deciding whether a cached token is still safe to reuse. Prevents handing
 * downstream a token that might expire mid-request.
 */
export const TOKEN_EXPIRY_SAFETY_SECONDS = 60;

/**
 * Subset of the IMS token endpoint response that we rely on. IMS may include
 * additional fields; we keep this narrow on purpose.
 */
export interface ImsTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in: number;
}

/**
 * Internal envelope persisted to mesh state alongside the raw IMS payload.
 * `expiresAt` is an absolute epoch timestamp (seconds) computed at write time
 * so cache reads can validate freshness without a separate clock source.
 */
export interface CachedTokenEnvelope {
  token: ImsTokenResponse;
  expiresAt: number;
}
