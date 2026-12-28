# Adobe API Mesh

API Mesh enables developers to integrate third-party APIs with other Adobe products, like App Builder, Adobe IO Gateway, or other serverless technologies.

Use this repo to bootstrap Adobe API Mesh development with ease — to build, test, and maintain meshes locally and in GitHub Codespaces.

## Getting started

1. Clone the repo and install dependencies (this also runs `prepare`/`husky`, wiring up the git hooks below):
   ```
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in the values (Commerce endpoint, storefront origin, IMS S2S client id/secret):
   ```
   cp .env.example .env
   ```
3. Leave `secrets.yaml` as-is — its `$VAR` placeholders resolve from the `.env` values you just filled in; you don't edit this file for local dev.
4. Start the local mesh dev server (builds `src/` to `dist/` first):
   ```
   npm start
   ```
5. Open `http://localhost:5000/graphql` and try the sample query:
   ```graphql
   query {
     helloWorld
   }
   ```

From here, add a resolver/schema (see "Key directories" below), register it in `mesh.json`, and re-run `npm start`.

## Commerce Cloud source

`mesh.json` uses `CommerceCloudService` as its only upstream source, with its endpoint
set by `COMMERCE_ENDPOINT` in `.env`. `.env.example` provides the Commerce Cloud URL.
The source retains JSON content-type headers, the store operation header, and
`public, max-age=600` source caching.
Its blocking `beforeSource` hook directly registers `forwardCommerceHeaders`,
which lives in `src/hooks/beforeSource/index.ts`, built to
`dist/hooks/beforeSource/index.js`, registered as
`./dist/hooks/beforeSource/index.js#forwardCommerceHeaders` in `mesh.json`.
Source hooks support an array of composers per source, so no shared `beforeSource`
wrapper is needed; additional source-specific methods can be registered separately.
The same array also registers the shared `forwardTraceHeaders` method to attach
the tracing headers prepared by `beforeAll`.
Header types and allowlist constants live alongside it in
`src/hooks/beforeSource/types.ts`. It forwards the listed Commerce headers
and headers beginning with `ac-` or `magento-` only to `CommerceCloudService`.
The existing authentication hook, state, and custom resolvers remain enabled.

The `commerceApiAuth` method reads IMS S2S credentials from mesh secrets,
reuses a valid token from mesh state or fetches and caches a fresh one, and returns
a header map with `x-commerce-auth-token`. Missing credentials log an informational message and
return an empty token header; IMS failures throw to the `beforeAll` composer.
The composer owns response formatting: it merges authentication and tracing header
maps into `data.headers` on success, or logs the failure and returns `ERROR`.
The `forwardCommerceHeaders`
hook runs before `CommerceCloudService`, preferring context headers over request
headers, and returns the allowlisted headers in `data.request.headers`. It does
not add `x-commerce-auth-token` to its allowlist or replace shopper authorization
with the IMS token. Both hooks use named TypeScript exports and the existing build.

### Hook logging

Hooks use the optional `context.logger` supplied by API Mesh, following the
`commerceApiAuth` pattern. Each message is prefixed with its owning method name.
`log` reports normal progress and outcomes, `warn` reports recoverable failures
or unavailable request state, and `error` reports authentication failures at the
`beforeAll` composer boundary. Helpers receive the same logger; `endRequestSpan`
reports span closure, disabled or unsampled exports, and collector outcomes.
`forwardCommerceHeaders` logs only the forwarded header count, not header values.
Logs do not dump credentials, tokens, request headers, baggage, GraphQL results,
or collector configuration. No logger is required, and logging does not change
hook responses, header selection, or best-effort trace export behavior.

Mesh responses allow any CORS origin (without credentialed CORS) and include
`Cache-Control: max-age=604800`. Review this seven-day cache policy before serving
personalized responses. The supplied `mode: no-cors` response header is also included;
it does not set a browser request's Fetch mode.

## Mesh distributed tracing

With `OTEL_TRACES_ENDPOINT` configured, the mesh continues a browser W3C `traceparent` with an
`api-mesh.graphql.<OPERATION>` server span. The blocking `beforeAll` hook,
`beforeAll`, calls `traceRequestStart` to start it, then calls `commerceApiAuth`
for authentication headers. It passes the merged header maps to `successWithHeaders`
to produce the mesh SUCCESS response; authentication failures are caught and
converted to the existing ERROR response. Trace startup and
authentication each have their own method, composed by the single entry point.
All three methods, `beforeAll`, `traceRequestStart` and `commerceApiAuth`, are exported from
`src/hooks/beforeAll/index.ts`, built to `dist/hooks/beforeAll/index.js`.
The plugin registers `./dist/hooks/beforeAll/index.js#beforeAll`; this
method runs tracing and authentication in order
without an unsupported array of `beforeAll` composers. IMS types and constants
are kept alongside it in `src/hooks/beforeAll/types.ts`. The non-blocking `afterAll`
composer calls `traceRequestEnd`, which closes the span, records GraphQL errors and exports one
OTLP/HTTP JSON payload containing exactly one server span under service `api-mesh`.
Both `afterAll` and `traceRequestEnd` are exported from
`src/hooks/afterAll/index.ts`, built to `dist/hooks/afterAll/index.js`.
The plugin registers `./dist/hooks/afterAll/index.js#afterAll`; this composer
awaits trace completion internally and returns its hook response without modifying the
GraphQL execution result. The runtime does not await the composer promise.
When enabled, without a valid incoming `traceparent`, the mesh starts a new sampled root trace.
Request state is shared between the separately bundled hooks using a request-keyed
`WeakMap` on `globalThis`, then removed by `afterAll`.
The tracing library keeps serialization and random-ID helpers private. Export
headers are normalized case-insensitively and JSON content type is enforced,
regardless of any content-type supplied in `OTEL_TRACES_HEADERS`.

There are no source tracing hooks, Commerce child spans or source HTTP-status
attributes. `beforeAll` injects `traceparent`, validated `tracestate` and sanitized
page `baggage` into mesh context and saves the same headers in request-local state.
The shared blocking `forwardTraceHeaders` beforeSource hook forwards that snapshot
on each upstream request, without source `operationHeaders` trace mappings.
The outgoing trace ID and sampling flag are
preserved; when enabled, its parent ID is the mesh span ID, not the incoming browser span ID.
Vendor state is discarded for new traces or if invalid, over 512 characters, or
over 32 members. Only validated `page.type` and `page.view_id` baggage is forwarded.
The source-specific
`forwardCommerceHeaders` hook is solely for shopper authorization and store context.
The mesh span measures total GraphQL execution including authentication and
upstream work, but does not separate Commerce time from other mesh processing.

Only `page.type` and `page.view_id` baggage values are accepted, URL-decoded and
validated against `^[\w.-]{1,64}$`. Headers over 8,192 characters are ignored,
entry properties are discarded, and the first valid value per key wins.
Raw baggage is never forwarded to Commerce. CORS explicitly allows `traceparent`,
`tracestate` and `baggage`. The `*` allowed-header entry preserves other client
headers for the explicitly non-credentialed CORS policy; `authorization` is explicit
because CORS does not treat it as a wildcard-covered header.
`credentials: false` is intentional: shopper authentication uses headers, not
cross-origin cookies. Storefront calls must not use `credentials: 'include'`.
This overrides the installed GraphQL Yoga runtime's implicit credentialed default.

Set `OTEL_TRACES_ENDPOINT` in `.env` to the full `/v1/traces` URL and optionally
set `OTEL_TRACES_HEADERS` to comma-separated `name=value` authentication headers.
`secrets.yaml` maps both into mesh secrets. A missing, empty, or whitespace-only
endpoint disables mesh span creation and export, not propagation. In that mode,
`beforeAll` preserves the validated incoming `traceparent` (including its parent ID
and flags), validated `tracestate`, and sanitized page baggage. Invalid or absent
trace context is suppressed without creating a new root. Only a header snapshot
is stored for source hooks; `afterAll` clears it without missing-span warnings.
Authentication and Commerce header forwarding remain unchanged. This avoids
inserting a mesh parent span that will never be exported. With an endpoint configured,
an unsampled incoming trace still skips export. The export request has a two-second timeout; failures
are logged without changing authentication, source results, or shopper responses.
`afterAll` is registered with `blocking: false` because it runs after GraphQL
execution. The installed hooks plugin invokes the async local hook without waiting
for export, so a slow collector does not hold up the response. Export is best-effort:
completion is not guaranteed if the hosted runtime stops background work after the
response. Validate this behavior in the Adobe-hosted environment before relying on
trace delivery; this repository does not provide durable export or a background
lifetime guarantee.

For CI/CD, configure the same names as GitHub Environment secrets in `stage`
and `prod`. The deployment step passes them as process environment variables,
alongside the IMS credentials; the CLI resolves their references in `secrets.yaml`.
No telemetry values are written into the workflow or printed in logs. PR checks
do not require either secret and do not send traces to a live collector.

Use a collector proxy for Dev/QA and AWS API Gateway for production. Expose only
the intended OTLP route, protect it with appropriate access controls, and keep
Grafana private. No proxy infrastructure is provisioned by this repository.
GraphQL error messages can contain shopper input; apply collector-side scrubbing
and restricted retention before enabling production export.

Deploy the mesh CORS configuration before enabling storefront propagation.
After configuring export, run `npm run build`, `npm run lint`,
`npm run typecheck`, and `npm run test:coverage`. For live validation, send a
named GraphQL operation with a sampled `traceparent` and page baggage, then check
Tempo for one mesh server span with the supplied browser parent and trace ID,
operation/page attributes, and GraphQL error status when applicable. There should
be no Commerce client span. Inspect the Commerce request to confirm that its
`traceparent` uses the mesh span ID and that only validated state/page baggage is sent.
Register `./dist/hooks/beforeSource/index.js#forwardTraceHeaders` with
`blocking: true` in the `beforeSource` array for every new source. This is shared
forwarding logic, not automatic global injection: beforeAll context injection
alone does not modify source HTTP requests. The hook uses the original request
object to retrieve prepared headers, never the raw browser trace context; missing
state logs a warning and forwards empty trace headers. The Commerce
header-forwarding hook remains unchanged and does not overwrite prepared trace context.
CORS `exposedHeaders` controls browser access to response headers, not downstream
request propagation; this change does not emit trace response headers.
Live collector and Adobe-hosted validation require your environment endpoints
and credentials; unit tests alone do not establish production readiness.

## Directory structure

`tests/` mirrors `src/` 1:1 (Jest + ts-jest). `scripts/build/index.ts` is the build (see "How the build works" below); `scripts/k6TestScript/` is the performance test (see "Performance testing"). `.github/workflows/` holds CI/CD (see "GitHub workflows"). Everything else of note is covered in the tables below — intentionally not duplicated as a file tree here, since that goes stale the moment a file is added or removed.

### Key directories

| Directory             | Purpose                                                                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/schemas/`        | Additional GraphQL SDL merged into the mesh via `additionalTypeDefs` — new types/fields that don't come from an upstream source.                                                                                                                       |
| `src/resolvers/`      | Resolver implementations for the queries/mutations declared in `src/schemas/` (or fields added to an upstream source's types), merged via `additionalResolvers`. One subdirectory per resolver, each with its own `index.ts` (+ `types.ts` as needed). |
| `src/hooks/`          | Mesh lifecycle hooks (e.g. `beforeAll`) — cross-cutting logic that runs around every request, such as authenticating against an upstream API and forwarding a token as a header.                                                                       |
| `src/helpers/`        | Shared, resolver/hook-agnostic utilities (e.g. an HTTP client) that multiple resolvers or hooks can import. Not compiled as standalone entry points — see below.                                                                                       |
| `src/global-types.ts` | The shared type surface for the mesh runtime (`MeshLogger`, `MeshState`, `HookContext`, `ResolverContext`, `HookResponse`). Import from here rather than redefining these shapes per resolver/hook.                                                    |

### Key files

| File           | Purpose                                                                                                                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mesh.json`    | The mesh config. Declares upstream sources, lifecycle hooks, `additionalTypeDefs`/`additionalResolvers` (pointing at compiled `dist/` output), CORS, and response caching.                                           |
| `.env`         | Your local values for the variables referenced in `mesh.json`/`secrets.yaml` (endpoints, IMS credentials, etc.). Copy `.env.example` to get started. Git-ignored.                                                    |
| `secrets.yaml` | Maps mesh secret names to `$VAR` references resolved from `.env` at runtime via `context.secrets`. Holds no real values itself, so it's safe to commit — don't replace the `$VAR` placeholders with literal secrets. |

## How the build works

`npm run build` (`scripts/build/index.ts`) auto-discovers entry points — you don't need to register new resolvers/hooks/schemas anywhere except `mesh.json`:

- Every `.ts` file directly under `src/resolvers/` or `src/hooks/` is an entry point.
- Every `index.ts` nested inside those directories (e.g. `src/hooks/beforeAll/index.ts`) is also an entry point.
- Any other `.ts` file (e.g. a sibling `types.ts`) is treated as a helper and gets bundled in when imported — it is not compiled standalone.
- Each entry point is bundled with esbuild (CJS, Node 18 target) into a mirrored path under `dist/`.
- `.graphql` files under `src/schemas/` are copied as-is into `dist/schemas/`.

After adding a new resolver/hook/schema file, reference its compiled `dist/...` path in `mesh.json`'s `additionalResolvers` / `additionalTypeDefs`.

## npm scripts

| Script                                                      | Command                                                                            | Notes                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run build`                                             | `tsx scripts/build/index.ts`                                                       | Compiles `src/` to `dist/` once. Must run (or run implicitly via one of the scripts below) before anything that reads `mesh.json`, since it references `./dist/...` paths.                                                                                              |
| `npm run watch`                                             | `tsx scripts/build/index.ts --watch`                                               | Same as `build`, but rebuilds on file change.                                                                                                                                                                                                                           |
| `npm run typecheck`                                         | `tsc -p tsconfig.src.json`                                                         | Type-checks `src/`. Does not require a build.                                                                                                                                                                                                                           |
| `npm run typecheck:scripts`                                 | `tsc -p scripts/tsconfig.json`                                                     | Type-checks `scripts/` (build script, k6 test script).                                                                                                                                                                                                                  |
| `npm run lint` / `npm run lint:fix`                         | `eslint .`                                                                         | Lints the whole repo; `:fix` auto-fixes.                                                                                                                                                                                                                                |
| `npm run format` / `npm run format:check`                   | `prettier --write .` / `prettier --check .`                                        | Formats or checks formatting for the whole repo.                                                                                                                                                                                                                        |
| `npm test` / `npm run test:watch` / `npm run test:coverage` | `jest`                                                                             | Runs the Jest suite under `tests/`, in watch mode, or with coverage. Does not require a build.                                                                                                                                                                          |
| `npm start`                                                 | `npm run build && aio api-mesh run mesh.json --secrets secrets.yaml`               | Builds, then starts the local mesh dev server (watch mode).                                                                                                                                                                                                             |
| `npm run debug`                                             | `npm run build && aio api-mesh run mesh.json --secrets secrets.yaml --debug`       | Same as `start`, with the Node debugger attached (see `.vscode/launch.json`).                                                                                                                                                                                           |
| `npm run create`                                            | `npm run build && aio api-mesh:create mesh.json --env .env --secrets secrets.yaml` | Builds, then creates a new hosted mesh from `mesh.json`. Run once per environment.                                                                                                                                                                                      |
| `npm run update`                                            | `npm run build && aio api-mesh:update mesh.json --env .env --secrets secrets.yaml` | Builds, then pushes `mesh.json` changes to an existing hosted mesh.                                                                                                                                                                                                     |
| `npm run status`                                            | `aio api-mesh:status`                                                              | Checks the hosted mesh's provisioning status. No build needed.                                                                                                                                                                                                          |
| `npm run delete`                                            | `aio api-mesh:delete`                                                              | Deletes the hosted mesh. No build needed.                                                                                                                                                                                                                               |
| `npm run test:mesh:perf`                                    | `esbuild scripts/k6TestScript/index.ts ... && k6 run ...`                          | Bundles and runs the k6 performance test (see below). Requires `k6` installed locally.                                                                                                                                                                                  |
| `npm run coverage:comment`                                  | `tsx scripts/coverageReportComment/index.ts`                                       | Posts the Jest coverage summary (and any uncovered lines) as a PR comment via `gh`. Requires `coverage/coverage-summary.json`/`coverage-final.json` (run `test:coverage` first) plus `GH_TOKEN`/`GITHUB_TOKEN` and `PR_NUMBER` env vars — a no-op locally without them. |
| `npm run setupTelemetry`                                    | writes `~/.config/aio`                                                             | Opts out of `aio` CLI telemetry. Used by `devcontainer:setup`.                                                                                                                                                                                                          |
| `npm run devcontainer:setup`                                | `npm run setupTelemetry & aio plugins:install ...`                                 | Post-create step for Codespaces/dev containers — installs the API Mesh CLI plugin. Not meant to be run manually.                                                                                                                                                        |
| `npm run prepare`                                           | `husky`                                                                            | Installs the git hooks below. Runs automatically on `npm install`.                                                                                                                                                                                                      |

`build`, `create`, `update`, `start`, and `debug` already run `npm run build` internally, so they work standalone. If you instead call the underlying `aio api-mesh ...` command directly (e.g. `npx aio api-mesh run mesh.json` for non-watch mode, or with `--debug` for non-watch debug mode), make sure to run `npm run build` first — otherwise the `./dist/...` paths `mesh.json` points at won't exist yet.

### Git hooks

Installed by `npm run prepare` (runs automatically on `npm install`):

| Hook                | What it runs                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `.husky/pre-commit` | `npx lint-staged` — lints/formats staged files.                                                                     |
| `.husky/pre-push`   | Runs `typecheck`, `typecheck:scripts`, `lint`, `format:check`, `test:coverage`, and `build` before allowing a push. |

Commit messages do not require a client-specific issue key or prefix.

## Performance testing

`scripts/k6TestScript/index.ts` is a k6 load-test script exercising:

- `helloWorld` — the sample query defined in this repo
- `storeConfig` — a Commerce field available for free through the `CommerceCloudService` passthrough source (works once `COMMERCE_ENDPOINT` points at a real, reachable Commerce instance)

Run it with:

```
npm run test:mesh:perf -- -e ENDPOINT=http://localhost:5000/graphql
npm run test:mesh:perf -- -e ENDPOINT=https://edge-graph.adobe.io/api/<mesh-id>/graphql -e STORE=default
```

Add real load-testing scenarios here as you add resolvers/schemas that extend the mesh.

## GitHub workflows

| Workflow                          | Trigger                   | What it does                                                                                                                                                                                                         |
| --------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/pr-checks.yml` | Every pull request        | Installs deps, then runs `typecheck`, `build`, `lint`, `format:check`, and `test:coverage`, then posts a coverage report comment on the PR (`coverage:comment`, runs even if a prior step failed). Gatekeeps merges. |
| `.github/workflows/deploy.yml`    | Push to `stage` or `main` | Lint/format/test, then authenticates via Adobe IMS S2S, selects the org/project/workspace, and runs `aio api-mesh:update`. Targets the `stage` GitHub Environment on push to `stage`, and `prod` on push to `main`.  |

`deploy.yml` resolves its target via `environment: ${{ github.ref_name == 'main' && 'prod' || 'stage' }}`, so both branches share one workflow file while still reading environment-scoped secrets under the same names. Create two [GitHub Environments](https://docs.github.com/en/actions/deployment/targeting-different-environments/using-environments-for-deployment) — `stage` and `prod` — in the repo settings, and add the secrets below to **each** environment (same names in both; the values differ):

1. `CLIENTID`
2. `CLIENTSECRET`
3. `IMSORGID`
4. `ORGID`
5. `PROJECTID`
6. `TECHNICALACCEMAIL`
7. `TECHNICALACCID`
8. `WORKSPACEID`
9. `SCOPES`
10. `COMMERCE_ENDPOINT`
11. `COMMERCE_STOREFRONT_ORIGIN`
12. `COMMERCE_API_IMS_CLIENT_ID`
13. `COMMERCE_API_IMS_CLIENT_SECRET`
14. `OTEL_TRACES_ENDPOINT` (optional; full OTLP/HTTP URL ending in `/v1/traces`)
15. `OTEL_TRACES_HEADERS` (optional; comma-separated `name=value` export headers)

Set `OTEL_TRACES_ENDPOINT` to the appropriate collector proxy URL for each
environment (production uses AWS API Gateway). Set `OTEL_TRACES_HEADERS` only if
the proxy requires authentication, for example `Authorization=Bearer <token>`.
Keep these values in environment secrets, not repository files. Missing secrets
resolve to empty strings: an empty endpoint disables export, and empty headers
send only `Content-Type: application/json`. Header values containing commas are
not supported by this format. Configure proxy access controls before enabling
export, and do not expose Grafana.

Follow the [CICD guide](https://developer.adobe.com/graphql-mesh-gateway/gateway/cicd/) to learn more about acquiring these values.

Since one workflow now deploys both environments, add a protection rule (e.g. required reviewers) to the `prod` environment in repo settings — that's the only thing left distinguishing a safe prod deploy from an accidental one.

## Documentation

Check out the [documentation](https://developer.adobe.com/graphql-mesh-gateway/mesh/basic/create-mesh/) for further details on how to create and maintain meshes.
