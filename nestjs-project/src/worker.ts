import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { VIDEO_PROCESSING_QUEUE } from './videos/videos.constants';
import { WorkerModule } from './worker/worker.module';

async function bootstrap(): Promise<void> {
  const logger = new Logger('VideoWorker');
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();

  logger.log(
    `Video worker listening on queue "${VIDEO_PROCESSING_QUEUE}" (prefix="${process.env.BULLMQ_PREFIX || 'streamtube'}")`,
  );
}

void bootstrap();
