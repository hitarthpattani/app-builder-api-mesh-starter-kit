/**
 * Request-level tracing for Adobe-hosted API Mesh without an OpenTelemetry SDK.
 * Continues W3C trace context, validates page baggage and creates one server span
 * shared across separately bundled lifecycle hooks.
 *
 * Exports OTLP/HTTP JSON with a bounded timeout. Export failures are logged, and
 * delivery is best-effort because afterAll is non-blocking. This module does not
 * create source spans. It builds validated propagation headers for beforeAll
 * and exposes the prepared headers for beforeSource to forward.
 */

import type {
  AttributeValue,
  RequestTrace,
  RequestTracingState,
  SpanRecord,
  TraceableRequest,
  TraceContext,
  TracePropagationHeaders,
} from './types';
import type { MeshLogger } from '../../global-types';
import {
  BAGGAGE_ATTRIBUTE_KEYS,
  BAGGAGE_VALUE_PATTERN,
  EXPORT_TIMEOUT_SECONDS,
  MAX_BAGGAGE_HEADER_LENGTH,
  MAX_TRACESTATE_HEADER_LENGTH,
  MAX_TRACESTATE_MEMBERS,
  OTEL_ENDPOINT_SECRET,
  OTEL_HEADERS_SECRET,
  SERVICE_NAME,
  SPAN_KIND_SERVER,
  STATUS_ERROR,
  STATUS_OK,
} from './types';

const TRACE_REGISTRY_KEY = Symbol.for('ams.api-mesh.tracing');
const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);
const GRAPHQL_OPERATION_PATTERN =
  /^\s*(query|mutation|subscription)\b\s*([_A-Za-z][_0-9A-Za-z]*)?/i;
const ALLOWED_BAGGAGE_KEYS = new Set<string>(BAGGAGE_ATTRIBUTE_KEYS);
const TRACESTATE_KEY_PATTERN =
  /^(?:[a-z][a-z0-9_*/-]{0,255}|[a-z0-9][a-z0-9_*/-]{0,240}@[a-z][a-z0-9_*/-]{0,13})$/;
const TRACESTATE_VALUE_PATTERN = /^[\x20-\x7e]{0,255}[\x21-\x7e]$/;

/**
 * Shares request-local state across separately bundled lifecycle hooks.
 * Weak keys avoid retaining requests if execution never reaches afterAll.
 */
const getTraceRegistry = (): WeakMap<object, RequestTracingState> => {
  const runtimeState = globalThis as typeof globalThis & {
    [TRACE_REGISTRY_KEY]?: WeakMap<object, RequestTracingState>;
  };
  return (runtimeState[TRACE_REGISTRY_KEY] ??= new WeakMap<object, RequestTracingState>());
};

/**
 * Generates a lowercase hexadecimal ID using the runtime's secure random source.
 */
const randomHex = (byteCount: number): string => {
  const buffer = new Uint8Array(byteCount);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

/**
 * Parses version-00 W3C trace context, rejecting malformed and all-zero IDs.
 * Only the sampled bit is retained; invalid context starts a new trace.
 *
 * @param value Incoming traceparent header.
 * @returns Valid trace context, or null when it cannot be continued.
 */
export const parseTraceparent = (value: string | null | undefined): TraceContext | null => {
  const match = TRACEPARENT_PATTERN.exec((value ?? '').trim());
  if (!match || match[1] === ZERO_TRACE_ID || match[2] === ZERO_SPAN_ID) return null;
  return {
    traceId: match[1],
    spanId: match[2],
    sampled: (parseInt(match[3], 16) & 1) === 1,
  };
};

/**
 * Reads only allowlisted page attributes from untrusted W3C baggage.
 * Oversized headers, malformed values and entry properties are ignored.
 * Values are URL-decoded and validated; the first accepted value per key wins.
 *
 * @param value Incoming baggage header.
 * @returns Valid page attributes, never shopper identifiers or unknown keys.
 */
export const parseBaggage = (value: string | null | undefined): Record<string, string> => {
  if (!value || value.length > MAX_BAGGAGE_HEADER_LENGTH) return {};
  const result: Record<string, string> = {};
  for (const member of value.split(',')) {
    const [pair] = member.split(';');
    const separator = pair.indexOf('=');
    if (separator < 1) continue;
    const key = pair.slice(0, separator).trim();
    if (!ALLOWED_BAGGAGE_KEYS.has(key) || key in result) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(pair.slice(separator + 1).trim());
    } catch {
      // Malformed client baggage must not affect the Commerce request.
      continue;
    }
    if (BAGGAGE_VALUE_PATTERN.test(decoded)) result[key] = decoded;
  }
  return result;
};

/**
 * Validates vendor tracestate without interpreting or changing member order.
 * Rejects invalid keys/values, duplicate keys and headers above W3C limits.
 *
 * @param value Incoming tracestate header.
 * @returns Normalized valid state, or an empty string when absent or invalid.
 */
export const parseTracestate = (value: string | null | undefined): string => {
  if (!value || value.length > MAX_TRACESTATE_HEADER_LENGTH) return '';
  const members = value.split(',').map((member) => member.trim());
  if (members.length > MAX_TRACESTATE_MEMBERS) return '';
  const keys = new Set<string>();
  for (const member of members) {
    const separator = member.indexOf('=');
    if (separator < 1) return '';
    const key = member.slice(0, separator);
    const stateValue = member.slice(separator + 1);
    if (
      !TRACESTATE_KEY_PATTERN.test(key) ||
      !TRACESTATE_VALUE_PATTERN.test(stateValue) ||
      stateValue.includes('=') ||
      keys.has(key)
    )
      return '';
    keys.add(key);
  }
  return members.join(',');
};

/**
 * Builds downstream context using the mesh server span as the parent.
 * Preserves sampling and valid incoming vendor state only for continued traces.
 * Reconstructs baggage from validated page keys rather than forwarding raw input.
 *
 * @param request Incoming request containing optional state and baggage.
 * @param requestTrace Optional mesh trace; without one, preserves validated incoming context.
 * @returns Headers to merge into the beforeAll SUCCESS response.
 */
export const buildTracePropagationHeaders = (
  request: TraceableRequest,
  requestTrace?: RequestTrace,
): TracePropagationHeaders => {
  const incomingTraceparent = (request.headers.get('traceparent') ?? '').trim();
  const validIncomingContext = parseTraceparent(incomingTraceparent);
  return {
    traceparent: requestTrace
      ? `00-${requestTrace.traceId}-${requestTrace.request.spanId}-${requestTrace.sampled ? '01' : '00'}`
      : validIncomingContext
        ? incomingTraceparent
        : '',
    tracestate: (requestTrace ? requestTrace.request.parentSpanId : validIncomingContext)
      ? parseTracestate(request.headers.get('tracestate'))
      : '',
    baggage: Object.entries(parseBaggage(request.headers.get('baggage')))
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join(','),
  };
};

/** Saves validated headers for source hooks without requiring a mesh span. */
export const setTracePropagationHeaders = (
  request: TraceableRequest,
  headers: TracePropagationHeaders,
): void => {
  const registry = getTraceRegistry();
  const state = registry.get(request) ?? {};
  state.propagationHeaders = headers;
  registry.set(request, state);
};

/**
 * Reads the headers prepared by beforeAll from the shared request registry.
 * Does not start tracing or fall back to unvalidated incoming headers.
 *
 * @param request The same request object used by beforeAll.
 * @returns Prepared propagation headers, or undefined when unavailable.
 */
export const getTracePropagationHeaders = (
  request: TraceableRequest,
): TracePropagationHeaders | undefined => getTraceRegistry().get(request)?.propagationHeaders;

/**
 * Creates one mesh server span per Request object; repeated calls reuse it.
 * Continues valid incoming context or creates a sampled root trace, and copies
 * validated page baggage. Does not mutate or forward incoming headers.
 *
 * @param request Incoming mesh request, also used as the shared registry key.
 * @param graphqlParams GraphQL parameters; an explicit operation name takes precedence
 * over the leading named operation recovered from query text.
 * @returns In-flight request tracing state.
 */
export const startRequestSpan = (
  request: TraceableRequest,
  graphqlParams?: { operationName?: string; query?: string },
): RequestTrace => {
  const traceRegistry = getTraceRegistry();
  const existingTrace = traceRegistry.get(request)?.trace;
  if (existingTrace) return existingTrace;

  const incomingTraceContext = parseTraceparent(request.headers.get('traceparent'));
  const operationMatch = GRAPHQL_OPERATION_PATTERN.exec(graphqlParams?.query ?? '');
  const operationName = graphqlParams?.operationName || operationMatch?.[2];
  const attributes: Record<string, AttributeValue> = {
    ...parseBaggage(request.headers.get('baggage')),
    'mesh.trace.continued': incomingTraceContext !== null,
  };
  if (operationName) attributes['graphql.operation.name'] = operationName;
  if (operationMatch) attributes['graphql.operation.type'] = operationMatch[1].toLowerCase();
  const origin = request.headers.get('origin');
  if (origin) attributes['http.request.header.origin'] = origin;

  const requestTrace: RequestTrace = {
    traceId: incomingTraceContext?.traceId ?? randomHex(16),
    sampled: incomingTraceContext?.sampled ?? true,
    request: {
      spanId: randomHex(8),
      parentSpanId: incomingTraceContext?.spanId,
      name: `api-mesh.graphql${operationName ? `.${operationName}` : ''}`,
      kind: SPAN_KIND_SERVER,
      startMs: Date.now(),
      attributes,
    },
  };
  traceRegistry.set(request, { ...traceRegistry.get(request), trace: requestTrace });
  return requestTrace;
};

/**
 * Encodes scalar attributes using OTLP JSON's typed value fields.
 */
const toOtlpAttribute = (key: string, value: AttributeValue) => ({
  key,
  value:
    typeof value === 'string'
      ? { stringValue: value }
      : typeof value === 'boolean'
        ? { boolValue: value }
        : Number.isInteger(value)
          ? { intValue: String(value) }
          : { doubleValue: value },
});

/**
 * Converts millisecond timestamps to OTLP's decimal Unix-nanosecond strings.
 */
const toOtlpSpan = (traceId: string, span: SpanRecord, nowMs: number) => ({
  traceId,
  spanId: span.spanId,
  ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
  name: span.name,
  kind: span.kind,
  startTimeUnixNano: `${span.startMs}000000`,
  endTimeUnixNano: `${span.endMs ?? nowMs}000000`,
  attributes: Object.entries(span.attributes).map(([key, value]) => toOtlpAttribute(key, value)),
  status: span.error ? { code: STATUS_ERROR, message: span.error } : { code: STATUS_OK },
});

/**
 * Builds an OTLP/HTTP JSON payload containing exactly one api-mesh server span.
 *
 * @param trace Request tracing state.
 * @param nowMs End-time fallback for a span that has not yet been closed.
 * @returns Collector request body with one resource and instrumentation scope.
 */
export const buildOtlpPayload = (trace: RequestTrace, nowMs: number = Date.now()) => ({
  resourceSpans: [
    {
      resource: {
        attributes: [
          toOtlpAttribute('service.name', SERVICE_NAME),
          toOtlpAttribute('deployment.environment', 'adobe-hosted'),
        ],
      },
      scopeSpans: [
        {
          scope: { name: 'ams-api-mesh-tracing' },
          spans: [toOtlpSpan(trace.traceId, trace.request, nowMs)],
        },
      ],
    },
  ],
});

/**
 * Parses comma-separated export headers, splitting each entry at its first '='.
 * Empty or incomplete entries are ignored; later duplicate names win.
 * Values may contain equals signs, but not commas.
 *
 * @param headerList Optional OTEL_TRACES_HEADERS secret.
 * @returns Header map normalized for whitespace, not letter case.
 */
export const parseHeaderList = (headerList?: string): Record<string, string> => {
  const headerEntries: [string, string][] = [];
  for (const entry of (headerList ?? '').split(',')) {
    const separator = entry.indexOf('=');
    if (separator < 1) continue;
    const headerName = entry.slice(0, separator).trim();
    const headerValue = entry.slice(separator + 1).trim();
    if (headerName && headerValue) headerEntries.push([headerName, headerValue]);
  }
  return Object.fromEntries(headerEntries);
};

/**
 * Closes and removes request state before attempting at most one OTLP export.
 * Records GraphQL errors, skips disabled or unsampled export, and logs transport
 * failures without throwing them. The export is bounded to two seconds.
 * The non-blocking afterAll runtime does not guarantee background completion.
 *
 * @param request Registry key used when the request span started.
 * @param outcome GraphQL execution errors, if present.
 * @param secrets Export endpoint and optional authentication headers.
 * @param logger Optional mesh logger for span closure and export outcomes.
 */
export const endRequestSpan = async (
  request: TraceableRequest,
  outcome: { errors?: ReadonlyArray<{ message?: string }> },
  secrets: Record<string, string>,
  logger?: MeshLogger,
): Promise<void> => {
  const traceRegistry = getTraceRegistry();
  const requestTrace = traceRegistry.get(request)?.trace;
  traceRegistry.delete(request);
  if (!requestTrace) {
    if (!secrets[OTEL_ENDPOINT_SECRET]?.trim()) {
      logger?.log('[endRequestSpan] Mesh tracing disabled; propagation state cleared');
    } else {
      logger?.warn('[endRequestSpan] Skipped: no request span available');
    }
    return;
  }
  requestTrace.request.endMs = Date.now();
  if (outcome.errors?.length) {
    requestTrace.request.error = outcome.errors[0]?.message || 'GraphQL error';
    requestTrace.request.attributes['graphql.error.count'] = outcome.errors.length;
  }
  logger?.log(
    `[endRequestSpan] Request span closed (GraphQL errors=${outcome.errors?.length ?? 0})`,
  );
  const exportEndpoint = secrets[OTEL_ENDPOINT_SECRET]?.trim();
  if (!exportEndpoint) {
    logger?.log('[endRequestSpan] OTLP export skipped: no endpoint configured');
    return;
  }
  if (!requestTrace.sampled) {
    logger?.log('[endRequestSpan] OTLP export skipped: trace is not sampled');
    return;
  }
  try {
    const exportHeaders = new Headers(parseHeaderList(secrets[OTEL_HEADERS_SECRET]));
    exportHeaders.set('Content-Type', 'application/json');
    logger?.log('[endRequestSpan] Exporting request span via OTLP');
    const exportResponse = await fetch(exportEndpoint, {
      method: 'POST',
      headers: exportHeaders,
      body: JSON.stringify(buildOtlpPayload(requestTrace)),
      signal: AbortSignal.timeout(EXPORT_TIMEOUT_SECONDS * 1000),
    });
    if (!exportResponse.ok) {
      logger?.warn(
        `[endRequestSpan] OTLP export failed: ${exportResponse.status} ${exportResponse.statusText}`,
      );
    } else {
      logger?.log('[endRequestSpan] OTLP export completed');
    }
  } catch (err) {
    logger?.warn(
      `[endRequestSpan] OTLP export error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};
