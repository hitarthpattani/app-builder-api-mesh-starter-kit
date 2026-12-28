/**
 * Mesh `beforeSource` hooks for shared trace propagation and Commerce headers.
 * Trace headers come only from beforeAll; allowlisted client headers preserve
 * shopper authorization and store context for `CommerceCloudService`.
 *
 * Header matching is case-insensitive; forwarded names and values are unchanged.
 * This hook does not generate an IMS token or add `x-commerce-auth-token`.
 */

import { ALLOWED_NAMES, ALLOWED_PREFIXES } from './types';
import { getTracePropagationHeaders } from '../../lib/tracing';
import type {
  ForwardCommerceHeadersContext,
  ForwardCommerceHeadersResponse,
  ForwardTraceHeadersContext,
} from './types';
import type { HookResponse } from '../../global-types';

/**
 * Forwards the trace headers prepared by beforeAll to any registered source.
 * Reuses the request-keyed snapshot because the source hook runtime does not
 * expose augmented context headers. Missing state is logged and raw trace
 * headers are suppressed without blocking the source request.
 *
 * @param args.context Original mesh request and optional mesh logger.
 * @returns SUCCESS response containing outgoing trace headers.
 */
export const forwardTraceHeaders = ({
  context,
}: {
  context: ForwardTraceHeadersContext;
}): HookResponse<{ request: { headers: Record<string, string> } }> => {
  const { request, logger } = context;
  const propagationHeaders = request ? getTracePropagationHeaders(request) : undefined;
  if (!propagationHeaders) {
    logger?.warn('[forwardTraceHeaders] Skipped: no prepared trace headers available');
  } else {
    logger?.log('[forwardTraceHeaders] Prepared trace headers forwarded');
  }
  return {
    status: 'SUCCESS',
    message: 'Trace headers forwarded',
    data: {
      request: {
        headers: propagationHeaders
          ? { ...propagationHeaders }
          : { traceparent: '', tracestate: '', baggage: '' },
      },
    },
  };
};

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
  const { logger } = context;
  if (!context.headers && !context.request?.headers) {
    logger?.warn('[forwardCommerceHeaders] No client headers available; forwarding empty map');
  }
  const headers: Record<string, string> = {};
  clientHeadersOf(context).forEach(([name, value]) => {
    if (value && isAllowed(name.toLowerCase())) headers[name] = value;
  });
  logger?.log(`[forwardCommerceHeaders] Forwarded ${Object.keys(headers).length} Commerce headers`);
  return {
    status: 'SUCCESS',
    message: 'Commerce headers forwarded',
    data: { request: { headers } },
  };
};
