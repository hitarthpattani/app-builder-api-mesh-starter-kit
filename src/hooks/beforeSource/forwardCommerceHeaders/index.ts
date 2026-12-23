/**
 * Mesh `beforeSource` hook that forwards allowlisted client headers to
 * `CommerceCloudService`, preserving shopper authorization and store context.
 *
 * Header matching is case-insensitive; forwarded names and values are unchanged.
 * This hook does not generate an IMS token or add `x-commerce-auth-token`.
 */

import { ALLOWED_NAMES, ALLOWED_PREFIXES } from './types';
import type { ForwardCommerceHeadersContext, ForwardCommerceHeadersResponse } from './types';

/**
 * Checks the Commerce header allowlist and supported prefixes.
 *
 * @param name Lowercase header name.
 * @returns Whether the header may be forwarded to the Commerce source.
 */
const isAllowed = (name: string): boolean =>
  ALLOWED_NAMES.includes(name) || ALLOWED_PREFIXES.some((prefix) => name.startsWith(prefix));

/**
 * Reads client headers from the mesh context, falling back to request headers
 * only when context headers are absent. Supports plain maps and Fetch Headers.
 *
 * @param context Mesh context containing client or raw request headers.
 * @returns Header entries, or an empty list when neither location has headers.
 */
const clientHeadersOf = (
  context: ForwardCommerceHeadersContext,
): [string, string | undefined][] => {
  const headers = context.headers ?? context.request?.headers;
  if (!headers) return [];
  return typeof headers.entries === 'function'
    ? Array.from(headers.entries())
    : Object.entries(headers);
};

/**
 * Mesh `beforeSource` composer entrypoint. Filters client headers and attaches
 * the allowed, non-empty values to the outgoing Commerce source request.
 *
 * Behaviour summary:
 *  - Context headers take precedence, including an explicitly empty map.
 *  - Exact allowlist names and `ac-` / `magento-` prefixes match without case.
 *  - Missing headers produce SUCCESS with an empty outgoing header map.
 *
 * @param args         Mesh hook arguments.
 * @param args.context Mesh request context containing client headers.
 * @returns SUCCESS hook response with forwarded headers in `data.request.headers`.
 */
export const forwardCommerceHeaders = ({
  context,
}: {
  context: ForwardCommerceHeadersContext;
}): ForwardCommerceHeadersResponse => {
  const headers: Record<string, string> = {};
  clientHeadersOf(context).forEach(([name, value]) => {
    if (value && isAllowed(name.toLowerCase())) headers[name] = value;
  });
  return {
    status: 'SUCCESS',
    message: 'Commerce headers forwarded',
    data: { request: { headers } },
  };
};
