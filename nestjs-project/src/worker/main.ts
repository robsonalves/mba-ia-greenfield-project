import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

// Entrypoint for the video-worker container. Boots the Nest DI context (no HTTP
// server); the BullMQ processor starts consuming jobs as soon as the module is
// initialized and keeps the process alive via its Redis connection.
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('Video worker started and listening for jobs', 'Worker');
}

void bootstrap();
