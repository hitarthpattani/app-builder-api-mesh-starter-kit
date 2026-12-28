import type { AfterAllHookPayload, HookResponse } from '../../global-types';
import { endRequestSpan } from '../../lib/tracing';

/**
 * Closes the mesh request span, records GraphQL errors and awaits OTLP export.
 * Missing requests and tracing failures are logged without failing execution.
 *
 * @param args Mesh request context and GraphQL execution result.
 * @returns Hook response describing trace processing or why it was skipped.
 */
export const traceRequestEnd = async ({
  context,
  result,
}: AfterAllHookPayload): Promise<HookResponse> => {
  const { request, secrets, logger } = context;
  if (!request) {
    logger?.warn('[traceRequestEnd] Skipped: no request available');
    return { status: 'SUCCESS', message: 'Request tracing skipped: no request' };
  }
  try {
    logger?.log('[traceRequestEnd] Closing request span and processing trace export');
    await endRequestSpan(request, { errors: result?.errors }, secrets, logger);
    logger?.log('[traceRequestEnd] Trace processing completed');
    return { status: 'SUCCESS', message: 'Trace processing completed' };
  } catch (err) {
    logger?.warn(`[traceRequestEnd] Failed: ${err instanceof Error ? err.message : String(err)}`);
    return { status: 'SUCCESS', message: 'Request tracing skipped after failure' };
  }
};

/**
 * Mesh afterAll composer. Awaits trace completion and returns its hook response
 * without modifying the GraphQL result. Registered as non-blocking, so the
 * runtime does not wait for this promise before continuing.
 *
 * @param args Mesh request context and GraphQL execution result.
 * @returns Trace completion hook response.
 */
export const afterAll = async (args: AfterAllHookPayload): Promise<HookResponse> => {
  const { logger } = args.context;
  logger?.log('[afterAll] Running request trace completion');
  const response = await traceRequestEnd(args);
  logger?.log(`[afterAll] ${response.message}`);
  return response;
};
