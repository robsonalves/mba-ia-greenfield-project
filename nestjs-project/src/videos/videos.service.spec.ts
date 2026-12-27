import { Repository } from 'typeorm';
import { Queue } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import { Channel } from '../channels/entities/channel.entity';
import { VideosService } from './videos.service';
import { Video, VideoStatus } from './entities/video.entity';
import {
  ChannelNotFoundException,
  UploadNotPendingException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './videos.exceptions';

type Mock<T> = { [K in keyof T]: jest.Mock };

function makeService() {
  const videoRepo = {
    create: jest.fn((v) => ({ ...v })),
    save: jest.fn((v) => Promise.resolve({ id: 'vid-1', ...v })),
    findOne: jest.fn(),
    find: jest.fn(),
    update: jest.fn(() => Promise.resolve({ affected: 1 })),
  } as unknown as Mock<Repository<Video>>;

  const channelRepo = {
    findOne: jest.fn(),
  } as unknown as Mock<Repository<Channel>>;

  const storage = {
    createMultipartUpload: jest.fn(() => Promise.resolve('upload-1')),
    presignUploadParts: jest.fn((key, uploadId, count: number) =>
      Promise.resolve(
        Array.from({ length: count }, (_, i) => ({
          partNumber: i + 1,
          url: `http://storage/${key}?part=${i + 1}`,
        })),
      ),
    ),
    completeMultipartUpload: jest.fn(() => Promise.resolve()),
  } as unknown as Mock<StorageService>;

  const queue = {
    add: jest.fn(() => Promise.resolve()),
  } as unknown as Mock<Queue>;

  const storageCfg = { uploadPartSizeBytes: 64 * 1024 * 1024 } as any;

  const service = new VideosService(
    videoRepo as unknown as Repository<Video>,
    channelRepo as unknown as Repository<Channel>,
    storage as unknown as StorageService,
    queue as unknown as Queue,
    storageCfg,
  );
  return { service, videoRepo, channelRepo, storage, queue };
}

describe('VideosService', () => {
  describe('initiateUpload', () => {
    it('pre-registers a draft and returns presigned parts', async () => {
      const { service, channelRepo, videoRepo, storage } = makeService();
      channelRepo.findOne.mockResolvedValue({ id: 'ch-1' });

      const result = await service.initiateUpload('user-1', {
        title: 'Clip',
        contentType: 'video/mp4',
        sizeBytes: 150 * 1024 * 1024, // 150MB over 64MB parts -> 3 parts
      });

      expect(result.parts).toHaveLength(3);
      expect(result.status).toBe(VideoStatus.Draft);
      expect(result.uploadId).toBe('upload-1');
      expect(storage.createMultipartUpload).toHaveBeenCalled();
      const savedDraft = videoRepo.create.mock.calls[0][0];
      expect(savedDraft.status).toBe(VideoStatus.Draft);
      expect(savedDraft.channel_id).toBe('ch-1');
    });

    it('rejects when the user has no channel', async () => {
      const { service, channelRepo } = makeService();
      channelRepo.findOne.mockResolvedValue(null);
      await expect(
        service.initiateUpload('user-1', {
          title: 'Clip',
          contentType: 'video/mp4',
          sizeBytes: 1024,
        }),
      ).rejects.toBeInstanceOf(ChannelNotFoundException);
    });

    it('always presigns at least one part for tiny files', async () => {
      const { service, channelRepo } = makeService();
      channelRepo.findOne.mockResolvedValue({ id: 'ch-1' });
      const result = await service.initiateUpload('user-1', {
        title: 'Tiny',
        contentType: 'video/mp4',
        sizeBytes: 10,
      });
      expect(result.parts).toHaveLength(1);
    });
  });

  describe('completeUpload', () => {
    it('completes the upload, moves to processing and enqueues a job', async () => {
      const { service, channelRepo, videoRepo, storage, queue } = makeService();
      channelRepo.findOne.mockResolvedValue({ id: 'ch-1' });
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        channel_id: 'ch-1',
        status: VideoStatus.Draft,
        upload_id: 'upload-1',
        storage_key: 'videos/x/source',
      });

      const video = await service.completeUpload('user-1', 'vid-1', {
        parts: [{ partNumber: 1, etag: 'etag-1' }],
      });

      expect(storage.completeMultipartUpload).toHaveBeenCalled();
      expect(video.status).toBe(VideoStatus.Processing);
      expect(video.upload_id).toBeNull();
      expect(queue.add).toHaveBeenCalledWith('process-video', {
        videoId: 'vid-1',
      });
    });

    it('rejects completing a video that is not awaiting upload', async () => {
      const { service, channelRepo, videoRepo } = makeService();
      channelRepo.findOne.mockResolvedValue({ id: 'ch-1' });
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        channel_id: 'ch-1',
        status: VideoStatus.Ready,
        upload_id: null,
      });
      await expect(
        service.completeUpload('user-1', 'vid-1', {
          parts: [{ partNumber: 1, etag: 'e' }],
        }),
      ).rejects.toBeInstanceOf(UploadNotPendingException);
    });

    it('rejects a video that does not belong to the user', async () => {
      const { service, channelRepo, videoRepo } = makeService();
      channelRepo.findOne.mockResolvedValue({ id: 'ch-1' });
      videoRepo.findOne.mockResolvedValue(null);
      await expect(
        service.completeUpload('user-1', 'vid-x', {
          parts: [{ partNumber: 1, etag: 'e' }],
        }),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('resolvePlayable', () => {
    it('returns a ready video', async () => {
      const { service, videoRepo } = makeService();
      videoRepo.findOne.mockResolvedValue({
        id: 'v',
        status: VideoStatus.Ready,
      });
      await expect(service.resolvePlayable('pub')).resolves.toBeTruthy();
    });

    it('rejects a video still processing', async () => {
      const { service, videoRepo } = makeService();
      videoRepo.findOne.mockResolvedValue({
        id: 'v',
        status: VideoStatus.Processing,
      });
      await expect(service.resolvePlayable('pub')).rejects.toBeInstanceOf(
        VideoNotReadyException,
      );
    });

    it('rejects an unknown public id', async () => {
      const { service, videoRepo } = makeService();
      videoRepo.findOne.mockResolvedValue(null);
      await expect(service.resolvePlayable('nope')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
    });
  });

  describe('worker transitions', () => {
    it('markReady persists duration, metadata and thumbnail', async () => {
      const { service, videoRepo } = makeService();
      const row: Partial<Video> = { id: 'v', status: VideoStatus.Processing };
      videoRepo.findOne.mockResolvedValue(row);

      await service.markReady('v', {
        durationSeconds: 12.5,
        metadata: { format: { duration: '12.5' } },
        thumbnailKey: 'videos/x/thumbnail.jpg',
      });

      expect(videoRepo.save).toHaveBeenCalled();
      expect(row.status).toBe(VideoStatus.Ready);
      expect(row.duration_seconds).toBe(12.5);
      expect(row.thumbnail_key).toBe('videos/x/thumbnail.jpg');
    });

    it('markFailed records the error reason', async () => {
      const { service, videoRepo } = makeService();
      await service.markFailed('v', 'ffprobe exploded');
      expect(videoRepo.update).toHaveBeenCalledWith(
        { id: 'v' },
        { status: VideoStatus.Error, error_reason: 'ffprobe exploded' },
      );
    });
  });
});
