/**
 * Shared constants and IMS-specific type definitions used by the
 * consolidated beforeAll hooks. Mesh runtime types (HookContext,
 * HookResponse, MeshLogger, MeshState) live in `src/global-types.ts`.
 */

/**
 * Adobe IMS v3 endpoint used for server-to-server token requests.
 * Authentication uses the OAuth client-credentials grant.
 */
export const IMS_TOKEN_URL = 'https://ims-na1.adobelogin.com/ims/token/v3';

/**
 * Comma-separated IMS scopes requested for Commerce server-to-server access.
 * Sent as the scope field in the token request.
 */
export const IMS_SCOPES =
  'AdobeID,openid,read_organizations,additional_info.projectedProductContext,additional_info.roles';

/**
 * Mesh state key for the serialized CachedTokenEnvelope.
 * Subsequent requests reuse its token while the recorded expiry remains safe.
 */
export const STATE_TOKEN_KEY = 'commerce_api_ims_token';

/**
 * Maximum cache lifetime for an IMS token, in seconds (24 hours).
 * The actual state TTL is capped by the IMS-reported token lifetime.
 * Also used as the fallback when a response omits expires_in.
 */
export const TOKEN_TTL_SECONDS = 86400;

/**
 * Header carrying the IMS access token in the beforeAll hook response.
 * Available to downstream resolvers; does not replace shopper authorization.
 */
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
  /**
   * Access token returned by IMS and attached to the authentication header.
   * Stored in mesh state for reuse by later requests.
   */
  access_token: string;

  /**
   * Optional token type supplied by IMS.
   * Retained in the cached response but not used to construct the auth header.
   */
  token_type?: string;

  /**
   * Token lifetime in seconds, used to compute absolute expiry and state TTL.
   * Runtime authentication applies TOKEN_TTL_SECONDS if this field is absent.
   */
  expires_in: number;
}

/**
 * Internal envelope persisted to mesh state alongside the raw IMS payload.
 * `expiresAt` is an absolute epoch timestamp (seconds) computed at write time
 * so cache reads can validate freshness without a separate clock source.
 */
export interface CachedTokenEnvelope {
  /**
   * IMS response containing the access token and its reported lifetime.
   * Serialized with the absolute expiry into mesh state.
   */
  token: ImsTokenResponse;

  /**
   * Absolute token expiry expressed as Unix seconds.
   * Cache reads require more than TOKEN_EXPIRY_SAFETY_SECONDS to remain.
   */
  expiresAt: number;
}
