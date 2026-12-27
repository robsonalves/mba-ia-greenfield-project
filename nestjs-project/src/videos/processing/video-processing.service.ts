import { Injectable, Logger } from '@nestjs/common';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { StorageService } from '../../storage/storage.service';
import { VideosService } from '../videos.service';
import { FfmpegService } from './ffmpeg.service';

const MAX_THUMBNAIL_OFFSET_SECONDS = 3;

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storage: StorageService,
    private readonly ffmpeg: FfmpegService,
  ) {}

  // Full pipeline for one video: fetch source → probe → thumbnail → persist.
  // Throws on failure; the caller decides retry/mark-failed semantics.
  async process(videoId: string): Promise<void> {
    const video = await this.videosService.getByIdOrThrow(videoId);
    const workDir = await mkdtemp(join(tmpdir(), 'video-'));
    const sourcePath = join(workDir, 'source');
    const thumbnailPath = join(workDir, 'thumbnail.jpg');

    try {
      await this.storage.downloadToFile(video.storage_key, sourcePath);

      const probe = await this.ffmpeg.probe(sourcePath);
      const offset =
        probe.durationSeconds && probe.durationSeconds > 0
          ? Math.min(probe.durationSeconds / 2, MAX_THUMBNAIL_OFFSET_SECONDS)
          : 0;
      await this.ffmpeg.generateThumbnail(sourcePath, thumbnailPath, offset);

      const thumbnailBuffer = await readFile(thumbnailPath);
      const thumbnailKey = `videos/${video.public_id}/thumbnail.jpg`;
      await this.storage.putObject(thumbnailKey, thumbnailBuffer, 'image/jpeg');

      await this.videosService.markReady(videoId, {
        durationSeconds: probe.durationSeconds,
        metadata: probe.metadata,
        thumbnailKey,
      });
      this.logger.log(`Processed video ${videoId} (${video.public_id})`);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}
