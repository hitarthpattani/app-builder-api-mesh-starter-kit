import { MeshLogger } from '../../global-types';

/** Configuration for a single {@link httpPost} call. */
export interface HttpPostOptions {
  /** Fully qualified endpoint URL. */
  url: string;
  /** Request body — serialised to JSON before sending. */
  body: unknown;
  /** Hard timeout in seconds enforced via AbortController. */
  timeoutSeconds: number;
  /** Label included in every log line emitted by this call (e.g. `'createUser'`). */
  requestIdentifier?: string;
  /** Additional headers merged on top of the default `Content-Type: application/json`. */
  headers?: Record<string, string>;
  /** Mesh logger for request lifecycle events. */
  logger?: MeshLogger;
}

/**
 * Structured response returned by {@link httpPost} for every HTTP response,
 * regardless of status code. Only network-level failures (timeout, no
 * connection) cause a thrown error instead.
 */
export interface HttpPostResponse {
  /** HTTP status code returned by the server (e.g. 200, 422, 500). */
  statusCode: number;
  /** HTTP reason phrase (e.g. `'OK'`, `'Unprocessable Entity'`). */
  statusText: string;
  /**
   * Parsed response body. If the server returns valid JSON it is already
   * deserialised; otherwise the raw response text is returned as a string.
   */
  body: unknown;
}
