import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { ProcessVideoJobData, VIDEO_QUEUE } from '../videos.constants';
import { VideosService } from '../videos.service';
import { VideoProcessingService } from './video-processing.service';

const CONCURRENCY = parseInt(process.env.WORKER_CONCURRENCY || '2', 10);

@Processor(VIDEO_QUEUE, { concurrency: CONCURRENCY })
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly processing: VideoProcessingService,
    private readonly videosService: VideosService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    try {
      await this.processing.process(videoId);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to process video ${videoId}: ${reason}`);
      await this.videosService.markFailed(videoId, reason);
      throw err;
    }
  }
}
