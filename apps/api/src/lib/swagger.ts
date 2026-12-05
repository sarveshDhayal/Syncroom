export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Syncroom API',
    version: '1.0.0',
    description:
      'Syncroom: Real-time collaboration platform for engineering teams. REST + Socket.IO + Yjs WebSocket API.',
  },
  servers: [
    { url: 'http://localhost:8080', description: 'Local Nginx Load Balancer (3 API instances)' },
    { url: 'http://localhost:4000', description: 'Single API Instance' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
  paths: {
    '/healthz': {
      get: {
        tags: ['System'],
        summary: 'Liveness probe',
        responses: { '200': { description: 'Instance is alive' } },
      },
    },
    '/readyz': {
      get: {
        tags: ['System'],
        summary: 'Readiness probe (PostgreSQL + Redis)',
        responses: {
          '200': { description: 'Ready to accept traffic' },
          '503': { description: 'Dependency degraded' },
        },
      },
    },
    '/metrics': {
      get: {
        tags: ['Operations'],
        summary: 'Prometheus metrics endpoint',
        responses: { '200': { description: 'Prometheus text exposition format' } },
      },
    },
  },
};
