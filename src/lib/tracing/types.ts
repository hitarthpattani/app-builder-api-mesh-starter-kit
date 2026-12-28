/**
 * Constants and in-memory contracts for request-level API Mesh tracing.
 * Defines export secret names, baggage limits, OTLP codes and the single
 * server-span state used by the lightweight tracing implementation.
 *
 * Span timestamps are stored as Unix milliseconds and converted during export.
 * These contracts do not define persistent storage or source-span tracking.
 */

/**
 * Mesh secret containing the full OTLP/HTTP traces URL.
 * An empty value disables trace export.
 */
export const OTEL_ENDPOINT_SECRET = 'OTEL_TRACES_ENDPOINT';

/**
 * Optional mesh secret containing comma-separated export headers.
 * Entries use name=value format, typically for proxy authentication.
 */
export const OTEL_HEADERS_SECRET = 'OTEL_TRACES_HEADERS';

/**
 * Service identity attached to the OTLP resource.
 * All request spans created by this library belong to api-mesh.
 */
export const SERVICE_NAME = 'api-mesh';

/**
 * Maximum lifetime of a single export request, in seconds.
 * This bounds background export, not the GraphQL response.
 */
export const EXPORT_TIMEOUT_SECONDS = 2;

/**
 * Page-context keys copied from incoming baggage onto the mesh span.
 * Other keys, including shopper identifiers, are not accepted.
 */
export const BAGGAGE_ATTRIBUTE_KEYS = ['page.type', 'page.view_id'] as const;

/**
 * Validation pattern applied after URL-decoding baggage values.
 * Accepts 1-64 word characters, dots or hyphens; rejects free-form input.
 */
export const BAGGAGE_VALUE_PATTERN = /^[\w.-]{1,64}$/;

/**
 * Maximum accepted incoming baggage header length, in characters.
 * Longer headers are ignored entirely before parsing individual entries.
 */
export const MAX_BAGGAGE_HEADER_LENGTH = 8192;

/**
 * W3C tracestate limits applied before forwarding vendor state downstream.
 * Oversized headers or lists with too many members are discarded entirely.
 */
export const MAX_TRACESTATE_HEADER_LENGTH = 512;
export const MAX_TRACESTATE_MEMBERS = 32;

/**
 * Trace context injected into mesh headers for source operation-header mappings.
 * Empty state or baggage values explicitly replace unvalidated incoming values.
 */
export type TracePropagationHeaders = Record<'traceparent' | 'tracestate' | 'baggage', string>;

/**
 * OTLP SpanKind value for a server span.
 * This library models mesh requests, not upstream client spans.
 */
export const SPAN_KIND_SERVER = 2;

/**
 * OTLP status for a completed span without a recorded GraphQL error.
 * Collector HTTP response status is independent of this span status.
 */
export const STATUS_OK = 1;

/**
 * OTLP status for a span with a recorded GraphQL error.
 * Export transport failures are logged rather than added to the request span.
 */
export const STATUS_ERROR = 2;

/**
 * Valid version-00 incoming W3C trace context.
 * The incoming span ID becomes the mesh span's parent, and the sampled flag
 * determines whether the completed request span is exported.
 */
export interface TraceContext {
  traceId: string;
  spanId: string;
  sampled: boolean;
}

/**
 * Scalar values supported by the lightweight OTLP attribute encoder.
 * Strings, booleans and numbers map to their corresponding OTLP value fields.
 */
export type AttributeValue = string | number | boolean;

/**
 * In-memory mesh server span, including attributes and optional error details.
 * Timestamps use Unix milliseconds and are converted to nanoseconds for OTLP.
 * The end time is assigned when afterAll closes the request span.
 */
export interface SpanRecord {
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: typeof SPAN_KIND_SERVER;
  startMs: number;
  endMs?: number;
  attributes: Record<string, AttributeValue>;
  error?: string;
}

/**
 * One request's trace identity, sampling decision and server span.
 * Stored in a request-keyed WeakMap shared by lifecycle hook bundles.
 * No source spans or persistent trace storage are represented here.
 */
export interface RequestTrace {
  traceId: string;
  sampled: boolean;
  request: SpanRecord;
}

/** Request-local propagation snapshot with a span only when mesh tracing is enabled. */
export interface RequestTracingState {
  trace?: RequestTrace;
  propagationHeaders?: TracePropagationHeaders;
}

/**
 * Minimal Fetch-compatible request surface consumed by tracing.
 * Headers provide incoming trace and page context; the request object itself
 * is the weak registry key and must be shared between lifecycle hooks.
 */
export interface TraceableRequest {
  headers: { get: (name: string) => string | null };
}
