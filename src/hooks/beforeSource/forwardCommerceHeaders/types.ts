/**
 * Allowlist constants and header-specific types used by the
 * `forwardCommerceHeaders` beforeSource hook. The shared hook response
 * envelope lives in `src/global-types.ts`.
 */

import type { HookResponse } from '../../../global-types';

/** Commerce header namespaces allowed in addition to exact header names. */
export const ALLOWED_PREFIXES = ['ac-', 'magento-'];
/** Lowercase client header names forwarded to the Commerce source. */
export const ALLOWED_NAMES = [
  'store',
  'authorization',
  'x-api-key',
  'content-currency',
  'preview-version',
  'x-adobe-company',
  'x-magento-cache-id',
  'x-captcha',
  'x-recaptcha',
];

/** Plain header map or Fetch-compatible collection exposing header entries. */
export type HeaderCollection =
  | Record<string, string | undefined>
  | { entries: () => Iterable<[string, string]> };

/** Subset of the mesh request context consumed by the header-forwarding hook. */
export interface ForwardCommerceHeadersContext {
  /** Preferred client headers; an empty map still takes precedence. */
  headers?: HeaderCollection;
  /** Raw request headers used only when context headers are absent. */
  request?: { headers?: HeaderCollection };
}

/** Hook response carrying headers for the outgoing source request. */
export type ForwardCommerceHeadersResponse = HookResponse<{
  request: { headers: Record<string, string> };
}>;
