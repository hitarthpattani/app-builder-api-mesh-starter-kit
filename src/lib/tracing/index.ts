import {
  AttributeValue,
  BAGGAGE_ATTRIBUTE_KEYS,
  BAGGAGE_VALUE_PATTERN,
  EXPORT_TIMEOUT_SECONDS,
  MAX_BAGGAGE_HEADER_LENGTH,
  OTEL_ENDPOINT_SECRET,
  OTEL_HEADERS_SECRET,
  RequestTrace,
  SERVICE_NAME,
  SPAN_KIND_SERVER,
  SpanRecord,
  STATUS_ERROR,
  STATUS_OK,
  TraceableRequest,
  TraceContext,
} from './types';

export * from './types';

const REGISTRY_KEY = Symbol.for('ams.api-mesh.tracing');
const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

// Hooks are bundled separately; only global state is shared between bundles.
const getRegistry = (): WeakMap<object, RequestTrace> => {
  const shared = globalThis as typeof globalThis & {
    [REGISTRY_KEY]?: WeakMap<object, RequestTrace>;
  };
  return (shared[REGISTRY_KEY] ??= new WeakMap<object, RequestTrace>());
};

export const randomHex = (bytes: number): string => {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

export const parseTraceparent = (value: string | null | undefined): TraceContext | null => {
  const match = TRACEPARENT_RE.exec((value ?? '').trim());
  if (!match || match[1] === '0'.repeat(32) || match[2] === '0'.repeat(16)) return null;
  return {
    traceId: match[1],
    spanId: match[2],
    sampled: (parseInt(match[3], 16) & 1) === 1,
  };
};

export const parseBaggage = (value: string | null | undefined): Record<string, string> => {
  if (!value || value.length > MAX_BAGGAGE_HEADER_LENGTH) return {};
  const allowed = new Set<string>(BAGGAGE_ATTRIBUTE_KEYS);
  const result: Record<string, string> = {};
  for (const member of value.split(',')) {
    const [pair] = member.split(';');
    const separator = pair.indexOf('=');
    if (separator < 1) continue;
    const key = pair.slice(0, separator).trim();
    if (!allowed.has(key) || key in result) continue;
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

export const startRequestSpan = (
  request: TraceableRequest,
  params?: { operationName?: string; query?: string },
): RequestTrace => {
  const registry = getRegistry();
  const existing = registry.get(request);
  if (existing) return existing;

  const incoming = parseTraceparent(request.headers.get('traceparent'));
  const operation = /^\s*(query|mutation|subscription)\b\s*([_A-Za-z][_0-9A-Za-z]*)?/i.exec(
    params?.query ?? '',
  );
  const name = params?.operationName || operation?.[2];
  const attributes: Record<string, AttributeValue> = {
    ...parseBaggage(request.headers.get('baggage')),
    'mesh.trace.continued': incoming !== null,
  };
  if (name) attributes['graphql.operation.name'] = name;
  if (operation) attributes['graphql.operation.type'] = operation[1].toLowerCase();
  const origin = request.headers.get('origin');
  if (origin) attributes['http.request.header.origin'] = origin;

  const trace: RequestTrace = {
    traceId: incoming?.traceId ?? randomHex(16),
    sampled: incoming?.sampled ?? true,
    request: {
      spanId: randomHex(8),
      parentSpanId: incoming?.spanId,
      name: `api-mesh.graphql${name ? `.${name}` : ''}`,
      kind: SPAN_KIND_SERVER,
      startMs: Date.now(),
      attributes,
    },
  };
  registry.set(request, trace);
  return trace;
};

const attribute = (key: string, value: AttributeValue) => ({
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

export const toOtlpSpan = (traceId: string, span: SpanRecord, nowMs: number) => ({
  traceId,
  spanId: span.spanId,
  ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
  name: span.name,
  kind: span.kind,
  startTimeUnixNano: `${span.startMs}000000`,
  endTimeUnixNano: `${span.endMs ?? nowMs}000000`,
  attributes: Object.entries(span.attributes).map(([key, value]) => attribute(key, value)),
  status: span.error ? { code: STATUS_ERROR, message: span.error } : { code: STATUS_OK },
});

export const buildOtlpPayload = (trace: RequestTrace, nowMs: number = Date.now()) => ({
  resourceSpans: [
    {
      resource: {
        attributes: [
          attribute('service.name', SERVICE_NAME),
          attribute('deployment.environment', 'adobe-hosted'),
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

export const parseHeaderList = (raw?: string): Record<string, string> =>
  Object.fromEntries(
    (raw ?? '')
      .split(',')
      .map((pair) => pair.split(/=(.*)/s).map((part) => part.trim()))
      .filter(([key, value]) => key && value),
  );

export const endRequestSpan = async (
  request: TraceableRequest,
  outcome: { errors?: ReadonlyArray<{ message?: string }> },
  secrets: Record<string, string>,
  logger?: { warn: (message: string) => void },
): Promise<void> => {
  const registry = getRegistry();
  const trace = registry.get(request);
  if (!trace) return;
  registry.delete(request);
  trace.request.endMs = Date.now();
  if (outcome.errors?.length) {
    trace.request.error = outcome.errors[0]?.message || 'GraphQL error';
    trace.request.attributes['graphql.error.count'] = outcome.errors.length;
  }
  const endpoint = secrets[OTEL_ENDPOINT_SECRET]?.trim();
  if (!endpoint || !trace.sampled) return;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        ...parseHeaderList(secrets[OTEL_HEADERS_SECRET]),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildOtlpPayload(trace)),
      signal: AbortSignal.timeout(EXPORT_TIMEOUT_SECONDS * 1000),
    });
    if (!response.ok) {
      logger?.warn(`[tracing] OTLP export failed: ${response.status} ${response.statusText}`);
    }
  } catch (err) {
    logger?.warn(
      `[tracing] OTLP export error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};
