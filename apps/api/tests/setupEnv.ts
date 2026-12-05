process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://syncroom:syncroom@localhost:5432/syncroom?schema=public';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET || 'test-access-secret-min-32-characters-long';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-min-32-characters-long';
process.env.INSTANCE_ID = 'api-test';
process.env.RATE_LIMIT_AUTH_MAX = '200';
process.env.RATE_LIMIT_API_MAX = '1000';
