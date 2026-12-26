import {
  buildOtlpPayload,
  endRequestSpan,
  parseBaggage,
  parseHeaderList,
  parseTraceparent,
  randomHex,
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

  it('creates random hexadecimal IDs', () => {
    expect(randomHex(8)).toMatch(/^[0-9a-f]{16}$/);
    expect(randomHex(16)).toMatch(/^[0-9a-f]{32}$/);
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
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'abc' },
        signal: expect.any(AbortSignal),
      }),
    ]);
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
    expect(trace.sampled).toBe(true);
    expect(trace.request.parentSpanId).toBeUndefined();
    expect(trace.request.attributes['mesh.trace.continued']).toBe(false);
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
    for (const logger of [{ warn: jest.fn() }, undefined]) {
      fetchSpy.mockRejectedValueOnce(failure);
      const request = requestOf();
      startRequestSpan(request);
      await endRequestSpan(request, {}, secrets, logger);
      if (logger) expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('down'));
    }
  });

  it('logs non-success export responses without failing requests', async () => {
    const logger = { warn: jest.fn() };
    fetchSpy.mockResolvedValue(new Response(null, { status: 502, statusText: 'Bad Gateway' }));
    for (const currentLogger of [logger, undefined]) {
      const request = requestOf();
      startRequestSpan(request);
      await endRequestSpan(request, {}, secrets, currentLogger);
    }
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('502 Bad Gateway'));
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
