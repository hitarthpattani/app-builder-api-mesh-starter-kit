import { forwardCommerceHeaders } from '../../../src/hooks/beforeSource';

describe('forwardCommerceHeaders', () => {
  it('logs only the forwarded count, never sensitive header names or values', () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const headers = {
      authorization: 'private-shopper-token',
      'x-api-key': 'private-api-key',
      cookie: 'private-cookie',
      store: 'private-store',
    };
    expect(forwardCommerceHeaders({ context: { headers, logger } }).data?.request.headers).toEqual({
      authorization: headers.authorization,
      'x-api-key': headers['x-api-key'],
      store: headers.store,
    });
    expect(logger.log.mock.calls).toEqual([
      ['[forwardCommerceHeaders] Forwarded 3 Commerce headers'],
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([{}, { request: {} }])('warns when no client headers are available: %p', (context) => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    expect(
      forwardCommerceHeaders({ context: { ...context, logger } }).data?.request.headers,
    ).toEqual({});
    expect(logger.warn).toHaveBeenCalledWith(
      '[forwardCommerceHeaders] No client headers available; forwarding empty map',
    );
    expect(logger.log).toHaveBeenCalledWith(
      '[forwardCommerceHeaders] Forwarded 0 Commerce headers',
    );
  });

  it('logs an explicit empty header map as a normal outcome', () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    forwardCommerceHeaders({ context: { headers: {}, logger } });
    expect(logger.log).toHaveBeenCalledWith(
      '[forwardCommerceHeaders] Forwarded 0 Commerce headers',
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('forwards headers without trace propagation', () => {
    const context = {
      headers: {
        authorization: 'Bearer shopper-token',
        store: 'default',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        tracestate: 'vendor=value',
        baggage: 'page.type=cart',
      },
    };
    const response = forwardCommerceHeaders({ context });
    expect(response.data?.request.headers).toEqual({
      authorization: 'Bearer shopper-token',
      store: 'default',
    });
  });

  it.each([
    'store',
    'authorization',
    'x-api-key',
    'content-currency',
    'preview-version',
    'x-adobe-company',
    'x-magento-cache-id',
    'x-captcha',
    'x-recaptcha',
    'ac-environment-id',
    'magento-store-code',
  ])('forwards allowed header %s', (name) => {
    expect(forwardCommerceHeaders({ context: { headers: { [name]: 'value' } } })).toEqual({
      status: 'SUCCESS',
      message: 'Commerce headers forwarded',
      data: { request: { headers: { [name]: 'value' } } },
    });
  });

  it('matches headers case-insensitively while preserving their names and values', () => {
    const headers = { Store: 'default', Authorization: 'Bearer test', 'AC-Test': 'yes' };
    expect(forwardCommerceHeaders({ context: { headers } }).data?.request.headers).toEqual(headers);
  });

  it('excludes unrelated headers, partial prefix matches, and empty values', () => {
    const headers = {
      cookie: 'session',
      'x-other': 'blocked',
      'x-commerce-auth-token': 'ims-token',
      'content-type': 'application/json',
      ac: 'blocked',
      magento: 'blocked',
      store: '',
      authorization: undefined,
    };
    expect(forwardCommerceHeaders({ context: { headers } }).data?.request.headers).toEqual({});
  });

  it('prefers context headers over request headers', () => {
    expect(
      forwardCommerceHeaders({
        context: {
          headers: { store: 'context' },
          request: { headers: { store: 'request', authorization: 'Bearer test' } },
        },
      }).data?.request.headers,
    ).toEqual({ store: 'context' });
  });

  it('does not fall back to request headers when context headers are empty', () => {
    expect(
      forwardCommerceHeaders({
        context: { headers: {}, request: { headers: { store: 'request' } } },
      }).data?.request.headers,
    ).toEqual({});
  });

  it('falls back to plain request headers', () => {
    expect(
      forwardCommerceHeaders({
        context: { request: { headers: { Store: 'default', cookie: 'blocked' } } },
      }).data?.request.headers,
    ).toEqual({ Store: 'default' });
  });

  it.each(['context', 'request'])('supports Fetch Headers on %s', (location) => {
    const headers = new Headers({
      store: 'default',
      authorization: 'Bearer test',
      cookie: 'blocked',
    });
    const context = location === 'context' ? { headers } : { request: { headers } };
    expect(forwardCommerceHeaders({ context }).data?.request.headers).toEqual({
      store: 'default',
      authorization: 'Bearer test',
    });
  });

  it.each([{}, { request: {} }])(
    'returns an empty header map when headers are absent',
    (context) => {
      expect(forwardCommerceHeaders({ context }).data?.request.headers).toEqual({});
    },
  );
});
