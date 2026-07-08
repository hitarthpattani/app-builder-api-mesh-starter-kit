import { HttpPostOptions, HttpPostResponse } from './types';

export type { HttpPostResponse };

/**
 * Attempts to parse `text` as JSON; falls back to returning the raw string.
 * Mirrors the PHP `isJson()` + `unserialize()` pattern.
 */
const parseBody = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/**
 * Issues an HTTP POST request, serialises the body as JSON, and enforces a
 * hard timeout via AbortSignal.timeout().
 *
 * Unlike a typical HTTP client, **this function does not throw on non-2xx
 * status codes** — it always returns an {@link HttpPostResponse} so callers
 * can apply their own error-extraction logic (e.g. reading `status_message`
 * from the response body). A thrown error signals only a network-level
 * failure: timeout, DNS failure, or connection refused.
 *
 * @param options - Request configuration; see {@link HttpPostOptions}.
 * @returns Parsed response with `statusCode`, `statusText`, and `body`.
 * @throws If the network call fails or the request is aborted by the timeout.
 *         The original error is always attached as `cause`.
 */
export async function httpPost(options: HttpPostOptions): Promise<HttpPostResponse> {
  const { url, body, timeoutSeconds, requestIdentifier, headers, logger } = options;
  const tag = requestIdentifier ? `[httpClient:${requestIdentifier}]` : '[httpClient]';

  const signal = AbortSignal.timeout(timeoutSeconds * 1000);

  logger?.log(`${tag} POST ${url}`);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger?.error(`${tag} Network error: ${message}`);
    throw new Error(`POST ${url} failed: ${message}`, { cause: err });
  }

  const text = await response.text();
  const parsedBody = parseBody(text);

  if (!response.ok) {
    logger?.error(`${tag} ${response.status} ${response.statusText} — ${text}`);
  } else {
    logger?.log(`${tag} ${response.status} OK`);
  }

  return { statusCode: response.status, statusText: response.statusText, body: parsedBody };
}
