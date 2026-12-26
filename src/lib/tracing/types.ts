export const OTEL_ENDPOINT_SECRET = 'OTEL_TRACES_ENDPOINT';
export const OTEL_HEADERS_SECRET = 'OTEL_TRACES_HEADERS';
export const SERVICE_NAME = 'api-mesh';
export const EXPORT_TIMEOUT_SECONDS = 2;
export const BAGGAGE_ATTRIBUTE_KEYS = ['page.type', 'page.view_id'] as const;
export const BAGGAGE_VALUE_PATTERN = /^[\w.-]{1,64}$/;
export const MAX_BAGGAGE_HEADER_LENGTH = 8192;
export const SPAN_KIND_SERVER = 2;
export const STATUS_OK = 1;
export const STATUS_ERROR = 2;

export interface TraceContext {
  traceId: string;
  spanId: string;
  sampled: boolean;
}

export type AttributeValue = string | number | boolean;

export interface SpanRecord {
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startMs: number;
  endMs?: number;
  attributes: Record<string, AttributeValue>;
  error?: string;
}

export interface RequestTrace {
  traceId: string;
  sampled: boolean;
  request: SpanRecord;
}

export interface TraceableRequest {
  headers: { get: (name: string) => string | null };
}
