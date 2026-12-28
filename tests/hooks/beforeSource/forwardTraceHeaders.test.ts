import { traceRequestStart } from '../../../src/hooks/beforeAll';
import { forwardCommerceHeaders, forwardTraceHeaders } from '../../../src/hooks/beforeSource';
import {
  endRequestSpan,
  getTracePropagationHeaders,
  parseTraceparent,
  startRequestSpan,
} from '../../../src/lib/tracing';

const TRACE_ID = 'abcdef0123456789abcdef0123456789';
const PARENT_ID = '1111111111111111';
const emptyHeaders = { traceparent: '', tracestate: '', baggage: '' };
const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
const state = { get: jest.fn(), put: jest.fn() };
const secrets = { OTEL_TRACES_ENDPOINT: 'https://collector.test/v1/traces' };

describe('forwardTraceHeaders', () => {
  it.each(['01', '00'])('reuses beforeAll headers across source requests, sampled %s', (flags) => {
    const request = new Request('https://mesh.test/graphql', {
      headers: {
        traceparent: `00-${TRACE_ID}-${PARENT_ID}-${flags}`,
        tracestate: 'vendor=value',
        baggage: 'page.type=cart,page.view_id=ab%2D12,user.email=private',
        authorization: 'Bearer shopper',
        store: 'default',
        'ac-custom': 'value',
      },
    });
    const prepared = traceRequestStart({ context: { request, secrets, state, logger } });
    expect(prepared).toEqual({
      traceparent: expect.stringMatching(new RegExp(`^00-${TRACE_ID}-[0-9a-f]{16}-${flags}$`)),
      tracestate: 'vendor=value',
      baggage: 'page.type=cart,page.view_id=ab-12',
    });
    expect(parseTraceparent(prepared.traceparent)?.spanId).not.toBe(PARENT_ID);
    request.headers.set('tracestate', 'attacker=changed');
    request.headers.set('baggage', 'page.type=changed');

    for (let index = 0; index < 2; index++) {
      const response = forwardTraceHeaders({ context: { request, logger } });
      expect(response.status).toBe('SUCCESS');
      expect(response.data?.request.headers).toEqual(prepared);
      expect(response.data?.request.headers).not.toBe(prepared);
    }
    expect(logger.log).toHaveBeenCalledWith(
      '[forwardTraceHeaders] Prepared trace headers forwarded',
    );
    expect(JSON.stringify(logger.log.mock.calls)).not.toContain(TRACE_ID);
    expect(JSON.stringify(logger.log.mock.calls)).not.toContain('page.type');
    expect(forwardCommerceHeaders({ context: { request } }).data?.request.headers).toEqual({
      authorization: 'Bearer shopper',
      store: 'default',
      'ac-custom': 'value',
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('forwards a new root without invalid state or private baggage', () => {
    const request = new Request('https://mesh.test/graphql', {
      headers: { traceparent: 'invalid', tracestate: 'vendor=value', baggage: 'user.id=private' },
    });
    const prepared = traceRequestStart({ context: { request, secrets, state } });
    expect(forwardTraceHeaders({ context: { request } }).data?.request.headers).toEqual(prepared);
    expect(prepared.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(prepared.tracestate).toBe('');
    expect(prepared.baggage).toBe('');
  });

  it('logs missing requests without blocking source execution', () => {
    expect(forwardTraceHeaders({ context: { logger } }).data?.request.headers).toEqual(
      emptyHeaders,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      '[forwardTraceHeaders] Skipped: no prepared trace headers available',
    );
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('does not start tracing or forward raw input when beforeAll has not prepared headers', () => {
    const request = new Request('https://mesh.test/graphql', {
      headers: { traceparent: `00-${TRACE_ID}-${PARENT_ID}-01` },
    });
    expect(getTracePropagationHeaders(request)).toBeUndefined();
    expect(forwardTraceHeaders({ context: { request, logger } }).data?.request.headers).toEqual(
      emptyHeaders,
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(getTracePropagationHeaders(request)).toBeUndefined();
    startRequestSpan(request);
    expect(forwardTraceHeaders({ context: { request } }).data?.request.headers).toEqual(
      emptyHeaders,
    );
  });

  it('isolates requests and removes prepared headers when the mesh span ends', async () => {
    const request = new Request('https://mesh.test/graphql');
    traceRequestStart({ context: { request, secrets, state } });
    const other = new Request(request);
    expect(
      forwardTraceHeaders({ context: { request } }).data?.request.headers.traceparent,
    ).not.toBe('');
    expect(forwardTraceHeaders({ context: { request: other } }).data?.request.headers).toEqual(
      emptyHeaders,
    );
    await endRequestSpan(request, {}, {});
    expect(getTracePropagationHeaders(request)).toBeUndefined();
    expect(forwardTraceHeaders({ context: { request } }).data?.request.headers).toEqual(
      emptyHeaders,
    );
  });
});
