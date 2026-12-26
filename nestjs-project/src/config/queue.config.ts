import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  host: process.env.REDIS_HOST || 'redis',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  password: process.env.REDIS_PASSWORD || undefined,
  prefix: process.env.BULLMQ_PREFIX || 'streamtube',
  workerConcurrency: parseInt(process.env.WORKER_CONCURRENCY || '2', 10),
}));
