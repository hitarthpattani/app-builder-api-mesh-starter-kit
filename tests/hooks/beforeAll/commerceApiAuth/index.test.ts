import { commerceApiAuth } from '../../../../src/hooks/beforeAll/commerceApiAuth';
import {
  IMS_TOKEN_URL,
  STATE_TOKEN_KEY,
  TOKEN_EXPIRY_SAFETY_SECONDS,
} from '../../../../src/hooks/beforeAll/commerceApiAuth/types';
import type { HookContext, MeshState } from '../../../../src/global-types';

const buildState = (overrides: Partial<MeshState> = {}): MeshState => ({
  get: jest.fn().mockResolvedValue(null),
  put: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const buildContext = (overrides: Partial<HookContext> = {}): HookContext => ({
  secrets: {
    COMMERCE_API_IMS_CLIENT_ID: 'client-id',
    COMMERCE_API_IMS_CLIENT_SECRET: 'client-secret',
  },
  state: buildState(),
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
  ...overrides,
});

const mockImsResponse = (body: { access_token: string; expires_in: number }, ok = true) => ({
  ok,
  status: ok ? 200 : 401,
  statusText: ok ? 'OK' : 'Unauthorized',
  json: jest.fn().mockResolvedValue(body),
});

describe('commerceApiAuth', () => {
  let fetchSpy: jest.SpyInstance;
  let dateNowSpy: jest.SpyInstance;
  const FIXED_NOW_MS = 1_700_000_000_000; // 2023-11-14T22:13:20Z
  const FIXED_NOW_S = Math.floor(FIXED_NOW_MS / 1000);

  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW_MS);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('credential gating', () => {
    it('returns SUCCESS with empty token when client id is missing', async () => {
      const context = buildContext({
        secrets: { COMMERCE_API_IMS_CLIENT_SECRET: 'secret' },
      });

      const result = await commerceApiAuth({ context });

      expect(result.status).toBe('SUCCESS');
      expect(result.data?.headers['x-commerce-auth-token']).toBe('');
      expect(context.logger?.warn).toHaveBeenCalledWith(
        expect.stringContaining('IMS credentials missing'),
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns SUCCESS with empty token when client secret is missing', async () => {
      const context = buildContext({
        secrets: { COMMERCE_API_IMS_CLIENT_ID: 'id' },
      });

      const result = await commerceApiAuth({ context });

      expect(result.status).toBe('SUCCESS');
      expect(result.data?.headers['x-commerce-auth-token']).toBe('');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('treats whitespace-only credentials as missing', async () => {
      const context = buildContext({
        secrets: {
          COMMERCE_API_IMS_CLIENT_ID: '  ',
          COMMERCE_API_IMS_CLIENT_SECRET: 'real',
        },
      });

      const result = await commerceApiAuth({ context });
      expect(result.data?.headers['x-commerce-auth-token']).toBe('');
    });

    it('works without a logger configured', async () => {
      const context: HookContext = {
        secrets: {},
        state: buildState(),
      };

      const result = await commerceApiAuth({ context });
      expect(result.status).toBe('SUCCESS');
    });
  });

  describe('cache hit path', () => {
    it('returns the cached token when expiresAt is comfortably in the future', async () => {
      const envelope = {
        token: { access_token: 'cached-tok', expires_in: 3600 },
        expiresAt: FIXED_NOW_S + 1000,
      };
      const state = buildState({ get: jest.fn().mockResolvedValue(JSON.stringify(envelope)) });
      const context = buildContext({ state });

      const result = await commerceApiAuth({ context });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.data?.headers['x-commerce-auth-token']).toBe('cached-tok');
      expect(context.logger?.log).toHaveBeenCalledWith(
        expect.stringContaining('Using cached IMS token'),
      );
    });
  });

  describe('cache miss / refresh path', () => {
    it('refreshes when state.get throws', async () => {
      const state = buildState({
        get: jest.fn().mockRejectedValue(new Error('state down')),
      });
      const context = buildContext({ state });
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));

      const result = await commerceApiAuth({ context });

      expect(result.data?.headers['x-commerce-auth-token']).toBe('fresh');
      expect(context.logger?.warn).toHaveBeenCalledWith(
        expect.stringContaining('Cache read failed'),
      );
    });

    it('refreshes when cache is empty (null)', async () => {
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));
      const result = await commerceApiAuth({ context: buildContext() });
      expect(result.data?.headers['x-commerce-auth-token']).toBe('fresh');
    });

    it('refreshes when cached JSON is malformed', async () => {
      const state = buildState({ get: jest.fn().mockResolvedValue('{not-json') });
      const context = buildContext({ state });
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));

      const result = await commerceApiAuth({ context });

      expect(result.data?.headers['x-commerce-auth-token']).toBe('fresh');
      expect(context.logger?.warn).toHaveBeenCalledWith(
        expect.stringContaining('Cache parse failed'),
      );
    });

    it('refreshes when cached envelope is missing access_token', async () => {
      const state = buildState({
        get: jest
          .fn()
          .mockResolvedValue(JSON.stringify({ token: {}, expiresAt: FIXED_NOW_S + 9999 })),
      });
      const context = buildContext({ state });
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));

      const result = await commerceApiAuth({ context });

      expect(result.data?.headers['x-commerce-auth-token']).toBe('fresh');
      expect(context.logger?.log).toHaveBeenCalledWith(
        expect.stringContaining('Cached IMS token expired or near expiry'),
      );
    });

    it('refreshes when cached token expires within the safety margin', async () => {
      const envelope = {
        token: { access_token: 'cached', expires_in: 3600 },
        expiresAt: FIXED_NOW_S + TOKEN_EXPIRY_SAFETY_SECONDS, // exactly at margin -> miss
      };
      const state = buildState({ get: jest.fn().mockResolvedValue(JSON.stringify(envelope)) });
      const context = buildContext({ state });
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));

      const result = await commerceApiAuth({ context });
      expect(result.data?.headers['x-commerce-auth-token']).toBe('fresh');
    });

    it('writes the refreshed token back to state with bounded TTL', async () => {
      const state = buildState();
      const context = buildContext({ state });
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));

      await commerceApiAuth({ context });

      expect(state.put).toHaveBeenCalledWith(STATE_TOKEN_KEY, expect.any(String), { ttl: 3600 });
      const [, value] = (state.put as jest.Mock).mock.calls[0] as [string, string];
      const written = JSON.parse(value) as { token: { access_token: string }; expiresAt: number };
      expect(written.token.access_token).toBe('fresh');
      expect(written.expiresAt).toBe(FIXED_NOW_S + 3600);
    });

    it('falls back to default TTL when expires_in is absent', async () => {
      const state = buildState();
      const context = buildContext({ state });
      // missing expires_in
      fetchSpy.mockResolvedValue(
        mockImsResponse({ access_token: 'fresh' } as unknown as {
          access_token: string;
          expires_in: number;
        }),
      );

      await commerceApiAuth({ context });

      expect(state.put).toHaveBeenCalledWith(STATE_TOKEN_KEY, expect.any(String), { ttl: 86400 });
    });

    it('caps the persisted TTL at TOKEN_TTL_SECONDS even when IMS reports a longer lifetime', async () => {
      const state = buildState();
      const context = buildContext({ state });
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 999_999 }));

      await commerceApiAuth({ context });

      expect(state.put).toHaveBeenCalledWith(STATE_TOKEN_KEY, expect.any(String), { ttl: 86400 });
    });

    it('still returns the fresh token if state.put fails', async () => {
      const state = buildState({
        put: jest.fn().mockRejectedValue(new Error('state write down')),
      });
      const context = buildContext({ state });
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));

      const result = await commerceApiAuth({ context });

      expect(result.data?.headers['x-commerce-auth-token']).toBe('fresh');
      expect(context.logger?.warn).toHaveBeenCalledWith(
        expect.stringContaining('Cache write failed'),
      );
    });

    it('posts to the IMS token endpoint with client-credentials body', async () => {
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: 'fresh', expires_in: 3600 }));
      await commerceApiAuth({ context: buildContext() });

      expect(fetchSpy).toHaveBeenCalledWith(
        IMS_TOKEN_URL,
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: expect.stringContaining('grant_type=client_credentials'),
        }),
      );
    });
  });

  describe('error path', () => {
    it('returns ERROR when IMS returns a non-2xx', async () => {
      fetchSpy.mockResolvedValue(mockImsResponse({ access_token: '', expires_in: 0 }, false));
      const context = buildContext();

      const result = await commerceApiAuth({ context });

      expect(result.status).toBe('ERROR');
      expect(result.message).toContain('IMS token generation failed');
      expect(context.logger?.error).toHaveBeenCalled();
    });

    it('returns ERROR when fetch throws an Error', async () => {
      fetchSpy.mockRejectedValue(new Error('network down'));
      const result = await commerceApiAuth({ context: buildContext() });

      expect(result.status).toBe('ERROR');
      expect(result.message).toBe('Commerce API auth failed: network down');
    });

    it('returns ERROR when fetch throws a string', async () => {
      fetchSpy.mockRejectedValue('boom');
      const result = await commerceApiAuth({ context: buildContext() });
      expect(result.message).toBe('Commerce API auth failed: boom');
    });

    it('returns ERROR with JSON-stringified payload for arbitrary objects', async () => {
      fetchSpy.mockRejectedValue({ code: 42 });
      const result = await commerceApiAuth({ context: buildContext() });
      expect(result.message).toBe('Commerce API auth failed: {"code":42}');
    });

    it('returns ERROR with "Unknown error" when JSON.stringify fails (cyclic)', async () => {
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      fetchSpy.mockRejectedValue(cyclic);

      const result = await commerceApiAuth({ context: buildContext() });
      expect(result.message).toBe('Commerce API auth failed: Unknown error');
    });
  });

  it('uses the mocked clock for expiresAt', () => {
    expect(dateNowSpy).toBeDefined();
  });
});
