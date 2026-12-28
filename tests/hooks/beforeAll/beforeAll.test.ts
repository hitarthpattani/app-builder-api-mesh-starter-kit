import { beforeAll, traceRequestStart } from '../../../src/hooks/beforeAll';
import * as tracing from '../../../src/lib/tracing';
import type { HookContext } from '../../../src/global-types';

const contextOf = (): HookContext => ({
  request: new Request('https://mesh.test/graphql'),
  params: { query: 'query StoreConfig { storeConfig { store_code } }' },
  secrets: {},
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
