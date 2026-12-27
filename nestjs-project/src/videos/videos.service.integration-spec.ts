import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import storageConfig from '../config/storage.config';
import queueConfig from '../config/queue.config';
import { createTestDataSource } from '../test/create-test-data-source';
import { StorageService } from '../storage/storage.service';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';
import { VIDEO_QUEUE } from './videos.constants';

const ENTITIES = [User, Channel, Video];

describe('VideosService (integration)', () => {
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let service: VideosService;
  let userId: string;

  beforeAll(async () => {
    dataSource = createTestDataSource(ENTITIES);
    await dataSource.initialize();

    storage = new StorageService(storageConfig());
    await storage.ensureBucket();

    const qc = queueConfig();
    // A dedicated queue name so the running worker (which consumes the real
    // "video-processing" queue) never picks up this test's jobs and contends
    // with the schema setup — keeps the suite deterministic.
    queue = new Queue(`${VIDEO_QUEUE}-itest`, {
      connection: { host: qc.redisHost, port: qc.redisPort },
    });

    service = new VideosService(
      dataSource.getRepository(Video),
      dataSource.getRepository(Channel),
      storage,
      queue,
      storageConfig(),
    );

    const user = await dataSource
      .getRepository(User)
      .save(
        dataSource
          .getRepository(User)
          .create({ email: 'creator@example.com', password: 'x' }),
      );
    userId = user.id;
    await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'creator',
        nickname: 'creator',
        user_id: userId,
      }),
    );
  });

  afterAll(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    await dataSource.destroy();
  });

  afterEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
  });

  it('pre-registers a draft and returns presigned parts on initiate', async () => {
    const result = await service.initiateUpload(userId, {
      title: 'Holiday',
      contentType: 'video/mp4',
      sizeBytes: 2048,
    });

    expect(result.parts.length).toBeGreaterThanOrEqual(1);
    expect(result.uploadId).toBeTruthy();

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: result.videoId });
    expect(row.status).toBe(VideoStatus.Draft);
    expect(row.upload_id).toBe(result.uploadId);
    expect(row.storage_key).toContain(result.publicId);
    expect(row.size_bytes).toBe(2048);
  });

  it('assembles the file in storage and moves to processing on complete', async () => {
    const body = randomBytes(4096);
    const init = await service.initiateUpload(userId, {
      title: 'Full flow',
      contentType: 'video/mp4',
      sizeBytes: body.length,
    });

    const putRes = await fetch(init.parts[0].url, {
      method: 'PUT',
      body,
    });
    expect(putRes.ok).toBe(true);

    const video = await service.completeUpload(userId, init.videoId, {
      parts: [{ partNumber: 1, etag: putRes.headers.get('etag') as string }],
    });

    expect(video.status).toBe(VideoStatus.Processing);
    expect(video.upload_id).toBeNull();

    // The object was really assembled in storage with the uploaded bytes.
    const head = await storage.headObject(init.storageKey);
    expect(head.contentLength).toBe(body.length);
  });
});
