import { traceRequestEnd, afterAll as afterAllHook } from '../../../src/hooks/afterAll';
import * as tracing from '../../../src/lib/tracing';
import type { AfterAllHookPayload } from '../../../src/global-types';

const payloadOf = (): AfterAllHookPayload => ({
  context: {
    request: new Request('https://mesh.test/graphql'),
    secrets: { OTEL_TRACES_ENDPOINT: 'https://collector.test/v1/traces' },
    logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
  },
  result: { errors: [{ message: 'GraphQL failure' }] },
});

describe('traceRequestEnd', () => {
  it('composes trace completion without modifying the GraphQL result', async () => {
    const payload = payloadOf();
    const resultBefore = JSON.stringify(payload.result);
    const end = jest.spyOn(tracing, 'endRequestSpan').mockResolvedValue(undefined);
    expect(await afterAllHook(payload)).toEqual({
      status: 'SUCCESS',
      message: 'Trace processing completed',
    });
    expect(end).toHaveBeenCalledWith(
      payload.context.request,
      { errors: payload.result.errors },
      payload.context.secrets,
      payload.context.logger,
    );
    expect(JSON.stringify(payload.result)).toBe(resultBefore);
    expect(payload.context.logger?.log).toHaveBeenCalledWith(
      '[afterAll] Running request trace completion',
    );
    expect(payload.context.logger?.log).toHaveBeenCalledWith(
      '[traceRequestEnd] Closing request span and processing trace export',
    );
    expect(payload.context.logger?.log).toHaveBeenCalledWith(
      '[traceRequestEnd] Trace processing completed',
    );
    expect(payload.context.logger?.log).toHaveBeenCalledWith(
      '[afterAll] Trace processing completed',
    );
    expect(JSON.stringify((payload.context.logger?.log as jest.Mock).mock.calls)).not.toContain(
      'GraphQL failure',
    );
  });

  it('waits for export completion', async () => {
    let finish: () => void;
    const exportPromise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    jest.spyOn(tracing, 'endRequestSpan').mockReturnValue(exportPromise);
    let completed = false;
    const result = afterAllHook(payloadOf()).then((response) => {
      completed = true;
      return response;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    finish();
    expect((await result).status).toBe('SUCCESS');
    expect(completed).toBe(true);
  });

  it.each([true, false])('awaits trace closure with result %p', async (withResult) => {
    const payload = payloadOf();
    if (!withResult) delete payload.result;
    const end = jest.spyOn(tracing, 'endRequestSpan').mockResolvedValue(undefined);
    expect((await traceRequestEnd(payload)).message).toBe('Trace processing completed');
    expect(end).toHaveBeenCalledWith(
      payload.context.request,
      { errors: payload.result?.errors },
      payload.context.secrets,
      payload.context.logger,
    );
  });

  it.each([true, false])('skips absent request with logger %p', async (withLogger) => {
    const payload = payloadOf();
    delete payload.context.request;
    if (!withLogger) delete payload.context.logger;
    expect((await afterAllHook(payload)).message).toContain('no request');
    if (withLogger) {
      expect(payload.context.logger?.warn).toHaveBeenCalledWith(
        '[traceRequestEnd] Skipped: no request available',
      );
      expect(payload.context.logger?.log).toHaveBeenCalledWith(
        '[afterAll] Request tracing skipped: no request',
      );
    }
  });

  it.each([new Error('failure'), 'failure'])('isolates tracing failure %p', async (failure) => {
    jest.spyOn(tracing, 'endRequestSpan').mockRejectedValue(failure);
    const payload = payloadOf();
    expect((await afterAllHook(payload)).message).toContain('failure');
    expect(payload.context.logger?.warn).toHaveBeenCalledWith('[traceRequestEnd] Failed: failure');
    expect(payload.context.logger?.log).not.toHaveBeenCalledWith(
      '[traceRequestEnd] Trace processing completed',
    );
    expect(payload.context.logger?.log).toHaveBeenCalledWith(
      '[afterAll] Request tracing skipped after failure',
    );
    delete payload.context.logger;
    expect((await traceRequestEnd(payload)).status).toBe('SUCCESS');
  });
});
