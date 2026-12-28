import {
  buildOtlpPayload,
  buildTracePropagationHeaders,
  getTracePropagationHeaders,
  setTracePropagationHeaders,
  endRequestSpan,
  parseBaggage,
  parseHeaderList,
  parseTraceparent,
  parseTracestate,
  startRequestSpan,
} from '../../../src/lib/tracing';

const TRACE_ID = 'abcdef0123456789abcdef0123456789';
const PARENT_ID = '1111111111111111';
const requestOf = (headers: Record<string, string> = {}) =>
  new Request('https://mesh.test/graphql', { headers });
const secrets = { OTEL_TRACES_ENDPOINT: 'https://collector.test/v1/traces' };

describe('request-only mesh tracing', () => {
  let fetchSpy: jest.SpyInstance<ReturnType<typeof fetch>, Parameters<typeof fetch>>;
  const payloadAt = (index = 0): ReturnType<typeof buildOtlpPayload> => {
    const body = fetchSpy.mock.calls[index][1]?.body;
    if (typeof body !== 'string') throw new Error('Expected an OTLP JSON string body');
    return JSON.parse(body);
  };
  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
  });

  it.each(['00', '01', '03', 'ff'])(
    'preserves validated incoming IDs and flags without a mesh span: %s',
    (flags) => {
      const traceparent = `00-${TRACE_ID}-${PARENT_ID}-${flags}`;
      const request = requestOf({
        traceparent: ` ${traceparent} `,
        tracestate: ' vendor=value ',
        baggage: 'page.type=cart,page.view_id=ab%2D12,user.id=private',
      });
      const headersBefore = Array.from(request.headers.entries());
      expect(buildTracePropagationHeaders(request)).toEqual({
        traceparent,
        tracestate: 'vendor=value',
        baggage: 'page.type=cart,page.view_id=ab-12',
      });
      expect(Array.from(request.headers.entries())).toEqual(headersBefore);
    },
  );

  it.each([undefined, '', 'invalid', `00-${'0'.repeat(32)}-${PARENT_ID}-01`])(
    'does not create a root for invalid or absent incoming context: %p',
    (traceparent) => {
      const request = requestOf({
        ...(traceparent === undefined ? {} : { traceparent }),
        tracestate: 'vendor=value',
        baggage: 'page.type=cart,user.id=private',
      });
      expect(buildTracePropagationHeaders(request)).toEqual({
        traceparent: '',
        tracestate: '',
        baggage: 'page.type=cart',
      });
    },
  );

  it('discards invalid vendor state during passthrough', () => {
    expect(
      buildTracePropagationHeaders(
        requestOf({
          traceparent: `00-${TRACE_ID}-${PARENT_ID}-01`,
          tracestate: 'invalid',
        }),
      ).tracestate,
    ).toBe('');
  });

  it('updates propagation snapshots without requiring a mesh span and cleans them up', async () => {
    const request = requestOf();
    const headers = buildTracePropagationHeaders(request);
    setTracePropagationHeaders(request, headers);
    expect(getTracePropagationHeaders(request)).toEqual(headers);
    const updated = { ...headers, baggage: 'page.type=cart' };
    setTracePropagationHeaders(request, updated);
    expect(getTracePropagationHeaders(request)).toEqual(updated);
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    await endRequestSpan(request, {}, {}, logger);
    expect(getTracePropagationHeaders(request)).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.log).toHaveBeenCalledWith(
      '[endRequestSpan] Mesh tracing disabled; propagation state cleared',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('cleans passthrough state without a logger, even if tracing configuration changes', async () => {
    const request = requestOf();
    setTracePropagationHeaders(request, buildTracePropagationHeaders(request));
    await endRequestSpan(request, {}, {});
    expect(getTracePropagationHeaders(request)).toBeUndefined();
    setTracePropagationHeaders(request, buildTracePropagationHeaders(request));
    const trace = startRequestSpan(request);
    expect(getTracePropagationHeaders(request)).toBeDefined();
    expect(startRequestSpan(request)).toBe(trace);
    await endRequestSpan(request, {}, secrets);
    expect(getTracePropagationHeaders(request)).toBeUndefined();
  });

  it('normalizes valid tracestate while preserving vendor order', () => {
    expect(parseTracestate(' vendor=value , tenant@system=another value ')).toBe(
      'vendor=value,tenant@system=another value',
    );
  });

  it.each([
    null,
    undefined,
    '',
    'vendor=' + 'x'.repeat(512),
    Array.from({ length: 33 }, (_, index) => `v${index}=value`).join(','),
    'missing-value',
    '=value',
    'BadKey=value',
    'vendor=',
    'vendor=value=other',
    'vendor=value,vendor=other',
    'vendor=bad\u007fvalue',
    'vendor=' + 'x'.repeat(257),
    'vendor=value,',
  ])('discards invalid tracestate %p', (value) => {
    expect(parseTracestate(value)).toBe('');
  });

  it('accepts tracestate at its exact header and member limits', () => {
    const header = `a=${'x'.repeat(256)},b=${'x'.repeat(251)}`;
    expect(header).toHaveLength(512);
    expect(parseTracestate(header)).toBe(header);
    expect(parseTracestate(header + 'x')).toBe('');
    const members = Array.from({ length: 32 }, (_, index) => `v${index}=x`).join(',');
    expect(parseTracestate(members)).toBe(members);
  });

  it.each([true, false])('builds downstream context from the mesh span, sampled %p', (sampled) => {
    const request = requestOf({
      traceparent: `00-${TRACE_ID}-${PARENT_ID}-${sampled ? '01' : '00'}`,
      tracestate: 'vendor=value',
      baggage: 'page.type=cart,page.view_id=ab%2D12,user.email=private',
    });
    const headersBefore = Array.from(request.headers.entries());
    const trace = startRequestSpan(request);
    const headers = buildTracePropagationHeaders(request, trace);
    expect(headers).toEqual({
      traceparent: `00-${TRACE_ID}-${trace.request.spanId}-${sampled ? '01' : '00'}`,
      tracestate: 'vendor=value',
      baggage: 'page.type=cart,page.view_id=ab-12',
    });
    expect(parseTraceparent(headers.traceparent)?.spanId).not.toBe(PARENT_ID);
    expect(Array.from(request.headers.entries())).toEqual(headersBefore);
  });

  it.each([undefined, 'invalid'])('drops unrelated vendor state for a new trace %p', (incoming) => {
    const request = requestOf({
      ...(incoming ? { traceparent: incoming } : {}),
      tracestate: 'vendor=value',
    });
    const trace = startRequestSpan(request);
    const headers = buildTracePropagationHeaders(request, trace);
    expect(headers.tracestate).toBe('');
    expect(headers.baggage).toBe('');
    expect(parseTraceparent(headers.traceparent)).toEqual({
      traceId: trace.traceId,
      spanId: trace.request.spanId,
      sampled: true,
    });
  });

  it.each([
    null,
    undefined,
    '',
    'bad',
    `00-${'0'.repeat(32)}-${PARENT_ID}-01`,
    `00-${TRACE_ID}-${'0'.repeat(16)}-01`,
    `00-${TRACE_ID.toUpperCase()}-${PARENT_ID}-01`,
    `01-${TRACE_ID}-${PARENT_ID}-01`,
  ])('rejects invalid traceparent %p', (value) => {
    expect(parseTraceparent(value)).toBeNull();
  });

  it.each([true, false])('retains incoming sampling %p', (sampled) => {
    expect(parseTraceparent(`00-${TRACE_ID}-${PARENT_ID}-${sampled ? '01' : '00'}`)).toEqual({
      traceId: TRACE_ID,
      spanId: PARENT_ID,
      sampled,
    });
  });

  it('accepts only valid baggage and keeps the first accepted value', () => {
    expect(
      parseBaggage(
        'page.type=%ZZ,page.type=cart,page.type=checkout,page.view_id=ab%2D12;prop=1,' +
          'user.email=a%40b.c,=x,novalue,page.view_id=other',
      ),
    ).toEqual({ 'page.type': 'cart', 'page.view_id': 'ab-12' });
  });

  it.each([
    undefined,
    null,
    '',
    'page.type=',
    'page.type=%3Cscript%3E',
    `page.type=${'a'.repeat(65)}`,
    `page.type=cart,${'x'.repeat(8192)}`,
  ])('ignores invalid baggage %p', (value) => {
    expect(parseBaggage(value)).toEqual({});
  });

  it('enforces exact baggage size and value limits', () => {
    expect(parseBaggage(`page.type=${'a'.repeat(64)}`)['page.type']).toHaveLength(64);
    const header = 'page.type=cart,' + 'x'.repeat(8192 - 'page.type=cart,'.length);
    expect(header).toHaveLength(8192);
    expect(parseBaggage(header)).toEqual({ 'page.type': 'cart' });
    expect(parseBaggage(header + 'x')).toEqual({});
  });

  it('parses export headers preserving equals signs in values', () => {
    expect(parseHeaderList('a=1, b = x=y ,bad,=nokey,empty=')).toEqual({ a: '1', b: 'x=y' });
    expect(parseHeaderList()).toEqual({});
  });

  it('exports exactly one connected mesh span without changing request headers', async () => {
    const request = requestOf({
      traceparent: `00-${TRACE_ID}-${PARENT_ID}-01`,
      baggage: 'page.type=cart,page.view_id=abc123,user.email=private',
      origin: 'https://store.test',
    });
    const headersBefore = Array.from(request.headers.entries());
    const trace = startRequestSpan(request, {
      operationName: 'SelectedOperation',
      query: 'query OtherOperation { a }',
    });
    expect(startRequestSpan(request)).toBe(trace);
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    await endRequestSpan(
      request,
      {},
      {
        ...secrets,
        OTEL_TRACES_HEADERS: 'x-api-key=abc,Content-Type=text/plain',
      },
    );
    expect(timeout).toHaveBeenCalledWith(2000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]).toEqual([
      secrets.OTEL_TRACES_ENDPOINT,
      expect.objectContaining({
        method: 'POST',
        headers: expect.any(Headers),
        signal: expect.any(AbortSignal),
      }),
    ]);
    const exportHeaders = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(exportHeaders.get('Content-Type')).toBe('application/json');
    expect(exportHeaders.get('x-api-key')).toBe('abc');
    const resource = payloadAt().resourceSpans[0];
    expect(resource.resource.attributes).toContainEqual({
      key: 'service.name',
      value: { stringValue: 'api-mesh' },
    });
    expect(resource.scopeSpans[0].spans).toHaveLength(1);
    const [mesh] = resource.scopeSpans[0].spans;
    expect(mesh).toMatchObject({
      traceId: TRACE_ID,
      parentSpanId: PARENT_ID,
      name: 'api-mesh.graphql.SelectedOperation',
      kind: 2,
      status: { code: 1 },
    });
    expect(mesh.attributes).toEqual(
      expect.arrayContaining([
        { key: 'page.type', value: { stringValue: 'cart' } },
        { key: 'page.view_id', value: { stringValue: 'abc123' } },
        { key: 'graphql.operation.name', value: { stringValue: 'SelectedOperation' } },
      ]),
    );
    expect(JSON.stringify(resource)).not.toContain('user.email');
    expect(JSON.stringify(resource)).not.toContain('peer.service');
    expect(Array.from(request.headers.entries())).toEqual(headersBefore);
    await endRequestSpan(request, {}, secrets);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['query GET_PRODUCT($sku: String) { a }', 'GET_PRODUCT', 'query'],
    ['mutation { a }', undefined, 'mutation'],
    ['subscription Updated { a }', 'Updated', 'subscription'],
    ['{ a }', undefined, undefined],
  ])('recovers operations from %s', (query, name, type) => {
    const trace = startRequestSpan(requestOf(), { query });
    expect(trace.request.name).toBe(`api-mesh.graphql${name ? `.${name}` : ''}`);
    expect(trace.request.attributes['graphql.operation.type']).toBe(type);
  });

  it('creates a sampled root trace', () => {
    const trace = startRequestSpan(requestOf());
    expect(trace.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(trace.request.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(trace.sampled).toBe(true);
    expect(trace.request.parentSpanId).toBeUndefined();
    expect(trace.request.attributes['mesh.trace.continued']).toBe(false);
  });

  it('normalizes export header names and prevents JSON content-type collisions', async () => {
    const request = requestOf();
    startRequestSpan(request);
    await endRequestSpan(
      request,
      {},
      {
        ...secrets,
        OTEL_TRACES_HEADERS: 'content-type=text/plain,CONTENT-TYPE=text/html,x-key=one,x-key=two',
      },
    );
    const headers = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-key')).toBe('two');
  });

  it('isolates concurrent requests', async () => {
    const first = requestOf();
    const second = requestOf();
    const firstTrace = startRequestSpan(first);
    const secondTrace = startRequestSpan(second);
    expect(firstTrace.traceId).not.toBe(secondTrace.traceId);
    await endRequestSpan(first, {}, secrets);
    expect(secondTrace.request.endMs).toBeUndefined();
    await endRequestSpan(second, {}, secrets);
    expect(payloadAt().resourceSpans[0].scopeSpans[0].spans[0].traceId).toBe(firstTrace.traceId);
    expect(payloadAt(1).resourceSpans[0].scopeSpans[0].spans[0].traceId).toBe(secondTrace.traceId);
  });

  it.each([
    [[{ message: 'bad' }, {}], 'bad', 2],
    [[{}], 'GraphQL error', 1],
  ] as const)('records GraphQL errors %p', async (errors, message, count) => {
    const request = requestOf();
    startRequestSpan(request);
    await endRequestSpan(request, { errors }, secrets);
    const [span] = payloadAt().resourceSpans[0].scopeSpans[0].spans;
    expect(span.status).toEqual({ code: 2, message });
    expect(span.attributes).toContainEqual({
      key: 'graphql.error.count',
      value: { intValue: String(count) },
    });
  });

  it('ignores unmatched completions', async () => {
    await endRequestSpan(requestOf(), {}, secrets);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([{}, { OTEL_TRACES_ENDPOINT: ' ' }])('skips disabled export %p', async (config) => {
    const request = requestOf();
    const trace = startRequestSpan(request);
    await endRequestSpan(request, {}, config);
    expect(trace.request.endMs).toEqual(expect.any(Number));
    await endRequestSpan(request, {}, secrets);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not export unsampled traces', async () => {
    const request = requestOf({ traceparent: `00-${TRACE_ID}-${PARENT_ID}-00` });
    startRequestSpan(request);
    await endRequestSpan(request, {}, secrets);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([new Error('down'), 'down'])('logs export exceptions %p', async (failure) => {
    for (const logger of [{ log: jest.fn(), warn: jest.fn(), error: jest.fn() }, undefined]) {
      fetchSpy.mockRejectedValueOnce(failure);
      const request = requestOf();
      startRequestSpan(request);
      await endRequestSpan(request, {}, secrets, logger);
      if (logger) expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('down'));
    }
  });

  it('logs non-success export responses without failing requests', async () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    fetchSpy.mockResolvedValue(new Response(null, { status: 502, statusText: 'Bad Gateway' }));
    for (const currentLogger of [logger, undefined]) {
      const request = requestOf();
      startRequestSpan(request);
      await endRequestSpan(request, {}, secrets, currentLogger);
    }
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('502 Bad Gateway'));
  });

  it('logs unmatched completions without reporting export success', async () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    await endRequestSpan(requestOf(), {}, secrets, logger);
    expect(logger.warn).toHaveBeenCalledWith('[endRequestSpan] Skipped: no request span available');
    expect(logger.log).not.toHaveBeenCalled();
  });

  it.each([
    [{}, '01', '[endRequestSpan] OTLP export skipped: no endpoint configured'],
    [secrets, '00', '[endRequestSpan] OTLP export skipped: trace is not sampled'],
  ])('logs expected export skips for %p, sampled %s', async (config, flags, message) => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const request = requestOf({ traceparent: `00-${TRACE_ID}-${PARENT_ID}-${flags}` });
    startRequestSpan(request);
    await endRequestSpan(request, {}, config, logger);
    expect(logger.log).toHaveBeenCalledWith(
      '[endRequestSpan] Request span closed (GraphQL errors=0)',
    );
    expect(logger.log).toHaveBeenCalledWith(message);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('logs successful export and error count without dumping payload or configuration', async () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const request = requestOf({
      traceparent: `00-${TRACE_ID}-${PARENT_ID}-01`,
      baggage: 'page.type=cart',
    });
    startRequestSpan(request);
    await endRequestSpan(
      request,
      { errors: [{ message: 'private-error' }] },
      {
        OTEL_TRACES_ENDPOINT: 'https://collector.test/v1/traces',
        OTEL_TRACES_HEADERS: 'authorization=private-token',
      },
      logger,
    );
    expect(logger.log.mock.calls).toEqual([
      ['[endRequestSpan] Request span closed (GraphQL errors=1)'],
      ['[endRequestSpan] Exporting request span via OTLP'],
      ['[endRequestSpan] OTLP export completed'],
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('serializes OTLP attribute types and nanosecond timestamps', () => {
    const trace = startRequestSpan(requestOf());
    trace.request.startMs = 4;
    trace.request.attributes = { s: 'a', b: true, i: 3, d: 1.5 };
    const span = buildOtlpPayload(trace, 5).resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.startTimeUnixNano).toBe('4000000');
    expect(span.endTimeUnixNano).toBe('5000000');
    expect(span.attributes).toEqual([
      { key: 's', value: { stringValue: 'a' } },
      { key: 'b', value: { boolValue: true } },
      { key: 'i', value: { intValue: '3' } },
      { key: 'd', value: { doubleValue: 1.5 } },
    ]);
  });
});
