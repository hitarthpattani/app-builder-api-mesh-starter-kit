import { beforeAll, traceRequestStart } from '../../../src/hooks/beforeAll';
import * as tracing from '../../../src/lib/tracing';
import { forwardTraceHeaders } from '../../../src/hooks/beforeSource';
import { afterAll } from '../../../src/hooks/afterAll';
import type { HookContext } from '../../../src/global-types';

const contextOf = (): HookContext => ({
  request: new Request('https://mesh.test/graphql'),
  params: { query: 'query StoreConfig { storeConfig { store_code } }' },
  secrets: { OTEL_TRACES_ENDPOINT: 'https://collector.test/v1/traces' },
  state: { get: jest.fn().mockResolvedValue(null), put: jest.fn().mockResolvedValue(undefined) },
  logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
});

describe('beforeAll', () => {
  it.each([
    [new Error('network down'), 'network down'],
    ['boom', 'boom'],
    [{ code: 42 }, '{"code":42}'],
  ])('formats authentication failure %p in the composer', async (failure, message) => {
    const context = contextOf();
    context.secrets = {
      COMMERCE_API_IMS_CLIENT_ID: 'client-id',
      COMMERCE_API_IMS_CLIENT_SECRET: 'client-secret',
    };
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(failure);
    expect(await beforeAll({ context })).toEqual({
      status: 'ERROR',
      message: `Commerce API auth failed: ${message}`,
    });
    expect(context.logger?.error).toHaveBeenCalledWith(
      `[beforeAll] Commerce API auth failed: ${message}`,
    );
    expect(context.logger?.log).not.toHaveBeenCalledWith(
      '[beforeAll] Tracing and authentication headers composed',
    );
    delete context.logger;
    expect(await beforeAll({ context })).toEqual({
      status: 'ERROR',
      message: `Commerce API auth failed: ${message}`,
    });
  });

  it('formats cyclic authentication failures without throwing', async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const context = contextOf();
    context.secrets = {
      COMMERCE_API_IMS_CLIENT_ID: 'client-id',
      COMMERCE_API_IMS_CLIENT_SECRET: 'client-secret',
    };
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(cyclic);
    expect(await beforeAll({ context })).toEqual({
      status: 'ERROR',
      message: 'Commerce API auth failed: Unknown error',
    });
  });

  it('injects mesh-parented context and sanitized baggage alongside authentication', async () => {
    const traceId = 'abcdef0123456789abcdef0123456789';
    const browserSpanId = '1111111111111111';
    const context = contextOf();
    context.request = new Request('https://mesh.test/graphql', {
      headers: {
        traceparent: `00-${traceId}-${browserSpanId}-01`,
        tracestate: 'vendor=value',
        baggage: 'page.type=cart,page.view_id=abc123,user.email=private',
      },
    });
    const response = await beforeAll({ context });
    const trace = tracing.startRequestSpan(context.request);
    expect(response.data?.headers).toEqual({
      'x-commerce-auth-token': '',
      traceparent: `00-${traceId}-${trace.request.spanId}-01`,
      tracestate: 'vendor=value',
      baggage: 'page.type=cart,page.view_id=abc123',
    });
    expect(context.logger?.log).toHaveBeenCalledWith(
      '[beforeAll] Composing tracing and authentication headers',
    );
    expect(context.logger?.log).toHaveBeenCalledWith(
      '[beforeAll] Tracing and authentication headers composed',
    );
    expect(context.logger?.log).toHaveBeenCalledWith(
      '[traceRequestStart] Request span and propagation headers prepared',
    );
    expect(JSON.stringify((context.logger?.log as jest.Mock).mock.calls)).not.toContain(traceId);
    expect(JSON.stringify((context.logger?.log as jest.Mock).mock.calls)).not.toContain('private');
  });

  it('keeps traceRequestStart independent of authentication', () => {
    const context = contextOf();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    traceRequestStart({ context });
    expect(tracing.startRequestSpan(context.request).request.name).toBe(
      'api-mesh.graphql.StoreConfig',
    );
    expect(context.state.get).not.toHaveBeenCalled();
    expect(context.state.put).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('starts tracing before authentication and preserves auth headers', async () => {
    const context = contextOf();
    const start = jest.spyOn(tracing, 'startRequestSpan');
    context.secrets = {
      ...context.secrets,
      COMMERCE_API_IMS_CLIENT_ID: 'client-id',
      COMMERCE_API_IMS_CLIENT_SECRET: 'client-secret',
    };
    const get = jest.fn().mockImplementation(() => {
      expect(start).toHaveBeenCalledWith(context.request, context.params);
      return Promise.resolve(
        JSON.stringify({
          token: { access_token: 'token' },
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
        }),
      );
    });
    context.state.get = get;
    expect((await beforeAll({ context })).data?.headers['x-commerce-auth-token']).toBe('token');
    expect(get).toHaveBeenCalled();
    expect(tracing.startRequestSpan(context.request).request.name).toBe(
      'api-mesh.graphql.StoreConfig',
    );
  });
  it.each([undefined, '', '   '])(
    'preserves caller context without a mesh span when endpoint is %p',
    async (endpoint) => {
      const context = contextOf();
      context.secrets = endpoint === undefined ? {} : { OTEL_TRACES_ENDPOINT: endpoint };
      const traceparent = '00-abcdef0123456789abcdef0123456789-1111111111111111-03';
      const request = new Request('https://mesh.test/graphql', {
        headers: {
          traceparent,
          tracestate: 'vendor=value',
          baggage: 'page.type=cart,page.view_id=ab%2D12,user.email=private',
        },
      });
      context.request = request;
      const headersBefore = Array.from(request.headers.entries());
      const start = jest.spyOn(tracing, 'startRequestSpan');
      const now = jest.spyOn(Date, 'now');
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      const expected = {
        traceparent,
        tracestate: 'vendor=value',
        baggage: 'page.type=cart,page.view_id=ab-12',
      };
      expect((await beforeAll({ context })).data?.headers).toEqual({
        'x-commerce-auth-token': '',
        ...expected,
      });
      expect(Array.from(request.headers.entries())).toEqual(headersBefore);
      request.headers.set('traceparent', 'invalid');
      request.headers.set('baggage', 'page.type=changed');
      for (let index = 0; index < 2; index++) {
        expect(forwardTraceHeaders({ context }).data?.request.headers).toEqual(expected);
      }
      expect(await afterAll({ context })).toEqual({
        status: 'SUCCESS',
        message: 'Mesh tracing disabled',
      });
      expect(tracing.getTracePropagationHeaders(context.request)).toBeUndefined();
      expect(start).not.toHaveBeenCalled();
      expect(now).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(context.logger?.warn).not.toHaveBeenCalled();
      expect(context.logger?.log).toHaveBeenCalledWith(
        expect.stringContaining('IMS credentials missing'),
      );
      expect(context.logger?.log).not.toHaveBeenCalledWith(
        '[traceRequestStart] Preparing request span and propagation headers',
      );
    },
  );

  it.each([true, false])(
    'supports disabled tracing without a request, logger %p',
    async (withLogger) => {
      const context = contextOf();
      context.secrets = {};
      delete context.request;
      if (!withLogger) delete context.logger;
      expect((await beforeAll({ context })).data?.headers).toEqual({
        'x-commerce-auth-token': '',
        traceparent: '',
        tracestate: '',
        baggage: '',
      });
      expect((await afterAll({ context })).message).toBe('Mesh tracing disabled');
      if (withLogger) {
        expect(context.logger?.warn).not.toHaveBeenCalled();
        expect(context.logger?.log).toHaveBeenCalledWith(
          expect.stringContaining('IMS credentials missing'),
        );
      }
    },
  );

  it('preserves cached authentication with disabled tracing and no logger', async () => {
    const context = contextOf();
    context.secrets = {
      COMMERCE_API_IMS_CLIENT_ID: 'client-id',
      COMMERCE_API_IMS_CLIENT_SECRET: 'client-secret',
    };
    delete context.logger;
    context.state.get = jest.fn().mockResolvedValue(
      JSON.stringify({
        token: { access_token: 'cached-token' },
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      }),
    );
    const start = jest.spyOn(tracing, 'startRequestSpan');
    expect((await beforeAll({ context })).data?.headers).toEqual({
      'x-commerce-auth-token': 'cached-token',
      traceparent: '',
      tracestate: '',
      baggage: '',
    });
    expect((await afterAll({ context })).status).toBe('SUCCESS');
    expect(start).not.toHaveBeenCalled();
  });

  it('isolates disabled propagation snapshots across requests', () => {
    const first = contextOf();
    first.secrets = {};
    first.request = new Request('https://mesh.test/graphql', {
      headers: { traceparent: '00-abcdef0123456789abcdef0123456789-1111111111111111-00' },
    });
    const second = contextOf();
    second.secrets = {};
    const firstHeaders = traceRequestStart({ context: first });
    const secondHeaders = traceRequestStart({ context: second });
    expect(firstHeaders.traceparent).not.toBe('');
    expect(secondHeaders.traceparent).toBe('');
    expect(tracing.getTracePropagationHeaders(first.request)).toEqual(firstHeaders);
    expect(tracing.getTracePropagationHeaders(second.request)).toEqual(secondHeaders);
  });

  it('logs disabled propagation failures without failing authentication', async () => {
    const context = contextOf();
    context.secrets = {};
    jest.spyOn(tracing, 'buildTracePropagationHeaders').mockImplementation(() => {
      throw new Error('header failure');
    });
    expect((await beforeAll({ context })).status).toBe('SUCCESS');
    expect(context.logger?.warn).toHaveBeenCalledWith('[traceRequestStart] Failed: header failure');
  });
  it('preserves authentication errors', async () => {
    const context = contextOf();
    context.secrets = {
      COMMERCE_API_IMS_CLIENT_ID: 'client-id',
      COMMERCE_API_IMS_CLIENT_SECRET: 'client-secret',
    };
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 401, statusText: 'Unauthorized' }));
    expect(await beforeAll({ context })).toEqual({
      status: 'ERROR',
      message: 'Commerce API auth failed: IMS token generation failed: 401 Unauthorized',
    });
  });

  it('uses existing authentication when no credentials are configured', async () => {
    const result = await beforeAll({ context: contextOf() });
    expect(result.status).toBe('SUCCESS');
    expect(result.data?.headers['x-commerce-auth-token']).toBe('');
  });

  it.each([true, false])(
    'continues authentication without a request, logger %p',
    async (withLogger) => {
      const context = contextOf();
      delete context.request;
      if (!withLogger) delete context.logger;
      const start = jest.spyOn(tracing, 'startRequestSpan');
      const result = await beforeAll({ context });
      expect(result.status).toBe('SUCCESS');
      expect(result.data?.headers).toMatchObject({
        traceparent: '',
        tracestate: '',
        baggage: '',
      });
      expect(start).not.toHaveBeenCalled();
      if (withLogger)
        expect(context.logger?.warn).toHaveBeenCalledWith(
          '[traceRequestStart] Skipped: no request available',
        );
    },
  );

  it.each([new Error('tracing failure'), 'tracing failure'])(
    'does not fail authentication when tracing throws %p',
    async (failure) => {
      jest.spyOn(tracing, 'startRequestSpan').mockImplementation(() => {
        // Exercise non-Error exceptions from the hosted runtime.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw failure;
      });
      const context = contextOf();
      expect((await beforeAll({ context })).status).toBe('SUCCESS');
      expect(context.logger?.warn).toHaveBeenCalledWith(
        '[traceRequestStart] Failed: tracing failure',
      );
      delete context.logger;
      expect((await beforeAll({ context })).status).toBe('SUCCESS');
    },
  );
});
