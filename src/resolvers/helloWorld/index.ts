/**
 * Resolvers for the `helloWorld` query.
 */

import { ResolverContext } from '../../global-types';

export const resolvers = {
  Query: {
    helloWorld: (
      _root: unknown,
      _args: Record<string, never>,
      context: ResolverContext,
      _info: unknown,
    ): string => {
      context.logger?.log('[helloWorld] Query invoked');

      return 'Hello World';
    },
  },
};
