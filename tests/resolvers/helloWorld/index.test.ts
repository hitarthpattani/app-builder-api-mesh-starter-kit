import { resolvers } from '../../../src/resolvers/helloWorld';
import type { ResolverContext } from '../../../src/global-types';

const buildContext = (overrides: Partial<ResolverContext> = {}): ResolverContext => ({
  secrets: {},
  headers: {},
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
  ...overrides,
});

describe('helloWorld', () => {
  it('returns "Hello World"', () => {
    const context = buildContext();

    const result = resolvers.Query.helloWorld(undefined, {}, context, undefined);

    expect(result).toBe('Hello World');
  });

  it('logs that the query was invoked', () => {
    const context = buildContext();

    resolvers.Query.helloWorld(undefined, {}, context, undefined);

    expect(context.logger?.log).toHaveBeenCalledWith('[helloWorld] Query invoked');
  });

  it('works without a logger configured', () => {
    const context: ResolverContext = { secrets: {}, headers: {} };

    const result = resolvers.Query.helloWorld(undefined, {}, context, undefined);

    expect(result).toBe('Hello World');
  });
});
