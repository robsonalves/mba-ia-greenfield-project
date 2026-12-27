import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QueryFailedError, Repository } from 'typeorm';
import storageConfig from '../config/storage.config';
import { Channel } from '../channels/entities/channel.entity';
import {
  CompletedPart,
  ObjectRange,
  RangeRequest,
  StorageService,
} from '../storage/storage.service';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  ProcessVideoJobData,
  VIDEO_PROCESS_JOB,
  VIDEO_QUEUE,
} from './videos.constants';
import {
  ChannelNotFoundException,
  UploadNotPendingException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './videos.exceptions';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_PUBLIC_ID_RETRIES = 5;

export interface InitiateUploadResult {
  videoId: string;
  publicId: string;
  uploadId: string;
  storageKey: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
  status: VideoStatus;
}

export interface ProcessingResult {
  durationSeconds: number | null;
  metadata: Record<string, unknown>;
  thumbnailKey: string;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof QueryFailedError && (err as any).code === PG_UNIQUE_VIOLATION
  );
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video) private readonly videoRepo: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channelRepo: Repository<Channel>,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
    @Inject(storageConfig.KEY)
    private readonly storageCfg: ConfigType<typeof storageConfig>,
  ) {}

  // --- Upload (producer side) ------------------------------------------------

  async initiateUpload(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<InitiateUploadResult> {
    const channel = await this.channelForUser(userId);
    const partSize = this.storageCfg.uploadPartSizeBytes;
    const partCount = Math.max(1, Math.ceil(dto.sizeBytes / partSize));

    const video = await this.createDraft(channel.id, dto);
    const uploadId = await this.storage.createMultipartUpload(
      video.storage_key,
      dto.contentType,
    );
    video.upload_id = uploadId;
    await this.videoRepo.save(video);

    const parts = await this.storage.presignUploadParts(
      video.storage_key,
      uploadId,
      partCount,
    );

    return {
      videoId: video.id,
      publicId: video.public_id,
      uploadId,
      storageKey: video.storage_key,
      partSize,
      parts,
      status: video.status,
    };
  }

  async completeUpload(
    userId: string,
    videoId: string,
    dto: CompleteUploadDto,
  ): Promise<Video> {
    const video = await this.ownedVideo(userId, videoId);
    if (video.status !== VideoStatus.Draft || !video.upload_id) {
      throw new UploadNotPendingException();
    }

    const parts: CompletedPart[] = dto.parts.map((p) => ({
      partNumber: p.partNumber,
      etag: p.etag,
    }));
    await this.storage.completeMultipartUpload(
      video.storage_key,
      video.upload_id,
      parts,
    );

    video.status = VideoStatus.Processing;
    video.upload_id = null;
    await this.videoRepo.save(video);

    await this.queue.add(VIDEO_PROCESS_JOB, { videoId: video.id });
    return video;
  }

  // Claims a unique public_id by inserting the draft row; retries on the rare
  // collision. The multipart upload is created only after the id is secured.
  private async createDraft(
    channelId: string,
    dto: CreateVideoDto,
  ): Promise<Video> {
    for (let attempt = 0; attempt <= MAX_PUBLIC_ID_RETRIES; attempt++) {
      const publicId = generatePublicId();
      const video = this.videoRepo.create({
        public_id: publicId,
        channel_id: channelId,
        title: dto.title,
        status: VideoStatus.Draft,
        storage_key: `videos/${publicId}/source`,
        content_type: dto.contentType,
        size_bytes: dto.sizeBytes,
      });
      try {
        return await this.videoRepo.save(video);
      } catch (err) {
        if (isUniqueViolation(err) && attempt < MAX_PUBLIC_ID_RETRIES) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Could not allocate a unique public id for the video');
  }

  // --- Reads -----------------------------------------------------------------

  async listChannelVideos(userId: string): Promise<Video[]> {
    const channel = await this.channelForUser(userId);
    return this.videoRepo.find({
      where: { channel_id: channel.id },
      order: { created_at: 'DESC' },
    });
  }

  async findByPublicId(publicId: string): Promise<Video> {
    const video = await this.videoRepo.findOne({
      where: { public_id: publicId },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async getByIdOrThrow(videoId: string): Promise<Video> {
    const video = await this.videoRepo.findOne({ where: { id: videoId } });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  // --- Playback (streaming + download) --------------------------------------

  // A video can only be streamed/downloaded once processing has finished.
  async resolvePlayable(publicId: string): Promise<Video> {
    const video = await this.findByPublicId(publicId);
    if (video.status !== VideoStatus.Ready) {
      throw new VideoNotReadyException();
    }
    return video;
  }

  async sourceSize(video: Video): Promise<number> {
    const head = await this.storage.headObject(video.storage_key);
    return head.contentLength;
  }

  async openSourceRange(
    video: Video,
    range?: RangeRequest,
  ): Promise<ObjectRange> {
    return this.storage.getObjectRange(video.storage_key, range);
  }

  async downloadUrl(video: Video): Promise<string> {
    const ext = (video.content_type ?? 'video/mp4').split('/')[1] ?? 'mp4';
    return this.storage.presignDownloadUrl(
      video.storage_key,
      `${video.public_id}.${ext}`,
    );
  }

  async openThumbnail(publicId: string): Promise<ObjectRange> {
    const video = await this.findByPublicId(publicId);
    if (!video.thumbnail_key) {
      throw new VideoNotFoundException();
    }
    return this.storage.getObjectRange(video.thumbnail_key);
  }

  // --- Worker side -----------------------------------------------------------

  async markReady(videoId: string, result: ProcessingResult): Promise<void> {
    const video = await this.getByIdOrThrow(videoId);
    video.status = VideoStatus.Ready;
    video.duration_seconds = result.durationSeconds;
    video.metadata = result.metadata;
    video.thumbnail_key = result.thumbnailKey;
    video.error_reason = null;
    await this.videoRepo.save(video);
  }

  async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videoRepo.update(
      { id: videoId },
      { status: VideoStatus.Error, error_reason: reason.slice(0, 1000) },
    );
  }

  // --- Helpers ---------------------------------------------------------------

  private async channelForUser(userId: string): Promise<Channel> {
    const channel = await this.channelRepo.findOne({
      where: { user_id: userId },
    });
    if (!channel) {
      throw new ChannelNotFoundException();
    }
    return channel;
  }

  private async ownedVideo(userId: string, videoId: string): Promise<Video> {
    const channel = await this.channelForUser(userId);
    const video = await this.videoRepo.findOne({
      where: { id: videoId, channel_id: channel.id },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }
}
