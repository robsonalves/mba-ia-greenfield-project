import { execFile } from 'child_process';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import storageConfig from '../../config/storage.config';
import { createTestDataSource } from '../../test/create-test-data-source';
import { StorageService } from '../../storage/storage.service';
import { User } from '../../users/entities/user.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideosService } from '../videos.service';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';

const execFileAsync = promisify(execFile);
const ENTITIES = [User, Channel, Video];

describe('VideoProcessingService (integration, real ffmpeg)', () => {
  let dataSource: DataSource;
  let storage: StorageService;
  let processing: VideoProcessingService;
  let videosService: VideosService;
  let channelId: string;
  let workDir: string;
  let samplePath: string;

  beforeAll(async () => {
    dataSource = createTestDataSource(ENTITIES);
    await dataSource.initialize();
    storage = new StorageService(storageConfig());
    await storage.ensureBucket();

    videosService = new VideosService(
      dataSource.getRepository(Video),
      dataSource.getRepository(Channel),
      storage,
      { add: () => Promise.resolve() } as unknown as Queue,
      storageConfig(),
    );
    processing = new VideoProcessingService(
      videosService,
      storage,
      new FfmpegService(),
    );

    const user = await dataSource
      .getRepository(User)
      .save(
        dataSource
          .getRepository(User)
          .create({ email: 'proc@example.com', password: 'x' }),
      );
    const channel = await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'proc',
        nickname: 'proc',
        user_id: user.id,
      }),
    );
    channelId = channel.id;

    // Generate a real 1-second test video with ffmpeg.
    workDir = await mkdtemp(join(tmpdir(), 'proc-test-'));
    samplePath = join(workDir, 'sample.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=320x240:rate=10',
      '-pix_fmt',
      'yuv420p',
      samplePath,
    ]);
  }, 60000);

  afterAll(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await rm(workDir, { recursive: true, force: true });
    await dataSource.destroy();
  });

  it('extracts duration + metadata, generates a thumbnail and marks ready', async () => {
    const publicId = 'procTest001';
    const storageKey = `videos/${publicId}/source`;
    const bytes = await readFile(samplePath);
    await storage.putObject(storageKey, bytes, 'video/mp4');

    const video = await dataSource.getRepository(Video).save(
      dataSource.getRepository(Video).create({
        public_id: publicId,
        channel_id: channelId,
        title: 'Sample',
        status: VideoStatus.Processing,
        storage_key: storageKey,
        content_type: 'video/mp4',
        size_bytes: bytes.length,
      }),
    );

    await processing.process(video.id);

    const reloaded = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(reloaded.status).toBe(VideoStatus.Ready);
    expect(reloaded.duration_seconds).toBeGreaterThan(0.5);
    expect(reloaded.duration_seconds).toBeLessThan(2);
    expect(reloaded.metadata).toBeTruthy();
    expect(reloaded.thumbnail_key).toBe(`videos/${publicId}/thumbnail.jpg`);

    // The thumbnail really exists in storage and is a JPEG.
    const thumb = await storage.downloadToBuffer(reloaded.thumbnail_key!);
    expect(thumb.length).toBeGreaterThan(0);
    expect(thumb[0]).toBe(0xff);
    expect(thumb[1]).toBe(0xd8);
  }, 60000);
});
