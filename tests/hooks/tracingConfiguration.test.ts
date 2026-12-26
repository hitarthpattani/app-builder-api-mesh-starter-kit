import mesh from '../../mesh.json';
import { createYoga } from 'graphql-yoga';

describe('tracing configuration', () => {
  const hooks = mesh.meshConfig.plugins[0].hooks;

  it('keeps authentication and header forwarding and wires every tracing hook', () => {
    expect(hooks.beforeAll).toEqual({
      composer: './dist/hooks/beforeAll/index.js#beforeAll',
      blocking: true,
    });
    expect(hooks.beforeSource.CommerceCloudService).toEqual([
      {
        composer: './dist/hooks/beforeSource/index.js#forwardCommerceHeaders',
        blocking: true,
      },
      {
        composer: './dist/hooks/beforeSource/index.js#forwardTraceHeaders',
        blocking: true,
      },
    ]);
    expect(hooks).not.toHaveProperty('afterSource');
    expect(JSON.stringify(hooks)).not.toContain('traceSource');
    expect(hooks.afterAll).toEqual({
      composer: './dist/hooks/afterAll/index.js#afterAll',
      blocking: false,
    });
  });

  it('allows propagation without restricting previously accepted client headers', () => {
    expect(mesh.meshConfig.responseConfig.CORS.allowedHeaders).toEqual(
      expect.arrayContaining(['*', 'authorization', 'traceparent', 'tracestate', 'baggage']),
    );
    expect(mesh.meshConfig.responseConfig.CORS.origin).toBe('*');
    expect(mesh.meshConfig.responseConfig.CORS.credentials).toBe(false);
    expect(mesh.meshConfig.sources[0].name).toBe('CommerceCloudService');
  });

  it('registers shared trace forwarding for every source without header mappings', () => {
    for (const source of mesh.meshConfig.sources) {
      expect(hooks.beforeSource[source.name]).toContainEqual({
        composer: './dist/hooks/beforeSource/index.js#forwardTraceHeaders',
        blocking: true,
      });
      for (const name of ['traceparent', 'tracestate', 'baggage']) {
        expect(source.handler.graphql.operationHeaders).not.toHaveProperty(name);
      }
    }
  });

  it('serves a non-credentialed tracing preflight with the installed runtime', async () => {
    const yoga = createYoga({
      cors: mesh.meshConfig.responseConfig.CORS,
      logging: false,
    });
    const response = await yoga.fetch('http://localhost/graphql', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://store.test',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,traceparent,tracestate,baggage,ac-custom',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(['*', 'https://store.test']).toContain(
      response.headers.get('access-control-allow-origin'),
    );
    const allowedHeaders = response.headers
      .get('access-control-allow-headers')
      ?.split(',')
      .map((name) => name.trim());
    expect(allowedHeaders).toEqual(
      expect.arrayContaining(['*', 'authorization', 'traceparent', 'tracestate', 'baggage']),
    );
  });
});
