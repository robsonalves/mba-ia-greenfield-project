import { Module } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import appConfig from '../config/app.config';
import databaseConfig from '../config/database.config';
import storageConfig from '../config/storage.config';
import queueConfig from '../config/queue.config';
import { envValidationSchema } from '../config/env.validation';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { StorageModule } from '../storage/storage.module';
import { QueueModule } from '../queue/queue.module';
import { Video } from '../videos/entities/video.entity';
import { VideosService } from '../videos/videos.service';
import { VIDEO_QUEUE } from '../videos/videos.constants';
import { FfmpegService } from '../videos/processing/ffmpeg.service';
import { VideoProcessingService } from '../videos/processing/video-processing.service';
import { VideoProcessor } from '../videos/processing/video.processor';

// Worker process: boots the BullMQ consumer that turns uploaded sources into
// ready videos (metadata + thumbnail). No HTTP server, no controllers.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig, databaseConfig, storageConfig, queueConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: (dbConfig: ConfigType<typeof databaseConfig>) => ({
        type: 'postgres',
        host: dbConfig.host,
        port: dbConfig.port,
        username: dbConfig.username,
        password: dbConfig.password,
        database: dbConfig.name,
        autoLoadEntities: true,
        synchronize: false,
      }),
    }),
    TypeOrmModule.forFeature([Video, Channel, User]),
    StorageModule,
    QueueModule,
    BullModule.registerQueue({ name: VIDEO_QUEUE }),
  ],
  providers: [
    VideosService,
    FfmpegService,
    VideoProcessingService,
    VideoProcessor,
  ],
})
export class WorkerModule {}
