import { check, group } from 'k6';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';

import type { HelloWorldResponse, StoreConfigResponse } from './types';

// ---------------------------------------------------------------------------
// Custom metrics
// ---------------------------------------------------------------------------
const gqlResponseTime = new Trend('gql_response_time', true);
const gqlErrorRate = new Rate('gql_error_rate');
const gqlRequestCount = new Counter('gql_request_count');

// ---------------------------------------------------------------------------
// Usage (via npm):
//
//   Local mesh:
//     npm run test:mesh:perf -- -e ENDPOINT=http://localhost:5000/graphql
//
//   Hosted mesh:
//     npm run test:mesh:perf -- -e ENDPOINT=https://edge-graph.adobe.io/api/<mesh-id>/graphql
//
//   Override store (used by the storeConfig query against CommerceCloudService):
//     npm run test:mesh:perf -- -e ENDPOINT=<url> -e STORE=default
//
// Direct k6 (bypassing npm):
//   esbuild scripts/k6TestScript/index.ts --bundle --format=esm --external:k6 \
//     --external:k6/* --outfile=dist/scripts/k6TestScript/index.js
//   k6 run dist/scripts/k6TestScript/index.js -e ENDPOINT=<url>
// ---------------------------------------------------------------------------
export const options: Options = {
  stages: [
    { duration: '30s', target: 5 }, // ramp up to 5 VUs
    { duration: '60s', target: 5 }, // hold at 5 VUs
    { duration: '30s', target: 0 }, // ramp down
  ],
  thresholds: {
    // 95% of HTTP requests must complete within 2s
    http_req_duration: ['p(95)<2000'],
    // 95th percentile of GraphQL responses under 2s
    gql_response_time: ['p(95)<2000'],
    // Error rate must stay below 1%
    gql_error_rate: ['rate<0.01'],
  },
};

const ENDPOINT = __ENV.ENDPOINT;
if (!ENDPOINT) {
  throw new Error('ENDPOINT is required. Pass it with -e ENDPOINT=<url>');
}

const HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  Store: __ENV.STORE || 'default',
};

// ---------------------------------------------------------------------------
// GraphQL queries
// ---------------------------------------------------------------------------
const HELLO_WORLD_QUERY = JSON.stringify({
  operationName: 'getHelloWorld',
  query: `
    query getHelloWorld {
      helloWorld
    }
  `,
});

const STORE_CONFIG_QUERY = JSON.stringify({
  operationName: 'getStoreConfig',
  query: `
    query getStoreConfig {
      storeConfig {
        store_code
        store_name
        base_currency_code
        default_display_currency_code
      }
    }
  `,
});

// ---------------------------------------------------------------------------
// Test scenarios
// ---------------------------------------------------------------------------
export default function (): void {
  group('helloWorld', () => {
    const res = http.post(ENDPOINT, HELLO_WORLD_QUERY, { headers: HEADERS });

    gqlResponseTime.add(res.timings.duration);
    gqlRequestCount.add(1);

    const body = JSON.parse(res.body as string) as HelloWorldResponse;

    if (body.errors && body.errors.length > 0) {
      console.error(`[helloWorld] GraphQL errors: ${JSON.stringify(body.errors)}`);
    }

    const success = check(res, {
      'status is 200': (r) => r.status === 200,
      'no GraphQL errors': () => !body.errors || body.errors.length === 0,
      'helloWorld returns expected string': () => body.data?.helloWorld === 'Hello World',
    });

    gqlErrorRate.add(!success);
  });

  group('storeConfig (Commerce passthrough)', () => {
    const res = http.post(ENDPOINT, STORE_CONFIG_QUERY, { headers: HEADERS });

    gqlResponseTime.add(res.timings.duration);
    gqlRequestCount.add(1);

    const body = JSON.parse(res.body as string) as StoreConfigResponse;

    if (body.errors && body.errors.length > 0) {
      console.error(`[storeConfig] GraphQL errors: ${JSON.stringify(body.errors)}`);
    }

    const success = check(res, {
      'status is 200': (r) => r.status === 200,
      'no GraphQL errors': () => !body.errors || body.errors.length === 0,
      'store_code present': () => !!body.data?.storeConfig?.store_code,
    });

    gqlErrorRate.add(!success);
  });
}
