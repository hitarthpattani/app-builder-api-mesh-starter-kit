/**
 * Allowlist constants and header-specific types used by the
 * beforeSource hooks. The shared hook response
 * envelope lives in `src/global-types.ts`.
 */

import type { HookContext, HookResponse } from '../../global-types';

/**
 * Commerce header namespaces allowed in addition to exact header names.
 * Prefix matching is case-insensitive and requires the trailing hyphen.
 */
export const ALLOWED_PREFIXES = ['ac-', 'magento-'];

/**
 * Exact client header names eligible for forwarding to Commerce.
 * Names are lowercase for matching; outgoing names and values are preserved.
 * Shopper authorization is forwarded without replacement by the IMS token.
 */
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

/**
 * Supported client header representations.
 * Plain maps may contain undefined values; Fetch-compatible collections expose
 * iterable name/value pairs through entries().
 */
export type HeaderCollection =
  | Record<string, string | undefined>
  | { entries: () => Iterable<[string, string]> };

/**
 * Request context fields consumed by forwardCommerceHeaders.
 * Context headers take precedence over raw request headers, even when empty.
 * No tracing state or authentication secrets are required.
 */
export interface ForwardCommerceHeadersContext {
  /** Optional request logger for forwarding outcomes, never header values. */
  logger?: HookContext['logger'];

  /**
   * Preferred client headers supplied by the mesh context.
   * An explicitly empty map prevents fallback to raw request headers.
   */
  headers?: HeaderCollection;

  /**
   * Raw request headers used only when context headers are absent.
   * Supports the same plain-map and Fetch-compatible representations.
   */
  request?: { headers?: HeaderCollection };
}

/**
 * Standard hook response containing outgoing source headers.
 * The blocking beforeSource registration allows the runtime to apply these
 * headers before sending the Commerce request.
 */
export type ForwardCommerceHeadersResponse = HookResponse<{
  request: { headers: Record<string, string> };
}>;

/**
 * Context needed to retrieve the trace headers prepared by beforeAll.
 * The original request is the shared registry key; the logger reports missing state.
 */
export type ForwardTraceHeadersContext = Pick<HookContext, 'request' | 'logger'>;
