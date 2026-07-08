import { httpPost } from '../../../src/helpers/httpClient';
import type { HttpPostOptions } from '../../../src/helpers/httpClient/types';

const BASE_URL = 'https://api.example.com/users';

const baseOptions = (overrides: Partial<HttpPostOptions> = {}): HttpPostOptions => ({
  url: BASE_URL,
  body: { email: 'a@b.com' },
  timeoutSeconds: 30,
  ...overrides,
});

const mockFetch = (status: number, statusText: string, body: string) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText,
  text: jest.fn().mockResolvedValue(body),
});

describe('httpPost', () => {
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('request setup', () => {
    it('makes a POST with JSON body and Content-Type header', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{}'));

      await httpPost(baseOptions());

      expect(fetchSpy).toHaveBeenCalledWith(
        BASE_URL,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ email: 'a@b.com' }),
          headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
        }),
      );
    });

    it('merges custom headers on top of Content-Type', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{}'));

      await httpPost(baseOptions({ headers: { 'X-Custom': 'value' } }));

      const headers = (fetchSpy.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/json');
      expect(headers['X-Custom']).toBe('value');
    });

    it('passes an AbortSignal to fetch', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{}'));

      await httpPost(baseOptions());

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });
  });

  describe('successful (2xx) response', () => {
    it('returns statusCode, statusText and parsed JSON body', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{"guid":"abc"}'));

      const result = await httpPost(baseOptions());

      expect(result).toEqual({ statusCode: 200, statusText: 'OK', body: { guid: 'abc' } });
    });

    it('returns raw string body when response is not JSON', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', 'plain text'));

      const result = await httpPost(baseOptions());

      expect(result).toEqual({ statusCode: 200, statusText: 'OK', body: 'plain text' });
    });

    it('logs with requestIdentifier tag on success', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{}'));
      const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

      await httpPost(baseOptions({ requestIdentifier: 'createUser', logger }));

      expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('[httpClient:createUser]'));
      expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('200 OK'));
    });

    it('uses generic [httpClient] tag when no requestIdentifier', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{}'));
      const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

      await httpPost(baseOptions({ logger }));

      expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('[httpClient]'));
      expect(logger.log).not.toHaveBeenCalledWith(expect.stringContaining('[httpClient:'));
    });

    it('works without a logger', async () => {
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{"ok":true}'));

      await expect(httpPost(baseOptions())).resolves.toMatchObject({ statusCode: 200 });
    });

    it('passes a timeout-scoped AbortSignal to fetch', async () => {
      const controller = new AbortController();
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
      fetchSpy.mockResolvedValue(mockFetch(200, 'OK', '{}'));

      await httpPost(baseOptions({ timeoutSeconds: 10 }));

      expect(timeoutSpy).toHaveBeenCalledWith(10_000);
    });
  });

  describe('non-2xx response', () => {
    it('returns statusCode and parsed body without throwing', async () => {
      fetchSpy.mockResolvedValue(mockFetch(422, 'Unprocessable Entity', '{"error":"bad input"}'));

      const result = await httpPost(baseOptions());

      expect(result).toEqual({
        statusCode: 422,
        statusText: 'Unprocessable Entity',
        body: { error: 'bad input' },
      });
    });

    it('returns raw string body for non-2xx when not JSON', async () => {
      fetchSpy.mockResolvedValue(mockFetch(500, 'Internal Server Error', 'server fault'));

      const result = await httpPost(baseOptions());

      expect(result).toEqual({
        statusCode: 500,
        statusText: 'Internal Server Error',
        body: 'server fault',
      });
    });

    it('logs an error for non-2xx responses', async () => {
      fetchSpy.mockResolvedValue(mockFetch(500, 'Internal Server Error', 'oops'));
      const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

      await httpPost(baseOptions({ logger }));

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('500 Internal Server Error'),
      );
    });
  });

  describe('network errors', () => {
    it('throws with a descriptive message when fetch rejects with an Error', async () => {
      fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(httpPost(baseOptions())).rejects.toThrow(
        `POST ${BASE_URL} failed: ECONNREFUSED`,
      );
    });

    it('preserves the original error as cause', async () => {
      const networkError = new Error('ECONNREFUSED');
      fetchSpy.mockRejectedValue(networkError);

      const thrown = await httpPost(baseOptions()).catch((e: unknown) => e);
      expect((thrown as Error).cause).toBe(networkError);
    });

    it('coerces non-Error rejections to a string message', async () => {
      fetchSpy.mockRejectedValue('timeout string');

      await expect(httpPost(baseOptions())).rejects.toThrow(
        `POST ${BASE_URL} failed: timeout string`,
      );
    });

    it('logs the network error', async () => {
      fetchSpy.mockRejectedValue(new Error('fail'));
      const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

      await expect(httpPost(baseOptions({ logger }))).rejects.toThrow();

      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Network error: fail'));
    });

    it('aborts the request when the timeout signal fires', async () => {
      const controller = new AbortController();
      jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
      fetchSpy.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          }),
      );

      const promise = httpPost(baseOptions({ timeoutSeconds: 5 }));
      controller.abort();

      await expect(promise).rejects.toThrow(/aborted|failed/i);
    });
  });
});
