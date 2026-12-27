import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { createTestDataSource } from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { Video, VideoStatus } from './video.entity';

const ENTITIES = [User, Channel, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let channelId: string;

  beforeAll(async () => {
    dataSource = createTestDataSource(ENTITIES);
    await dataSource.initialize();
    videos = dataSource.getRepository(Video);

    const user = await dataSource
      .getRepository(User)
      .save(
        dataSource
          .getRepository(User)
          .create({ email: 'owner@example.com', password: 'x' }),
      );
    const channel = await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'owner',
        nickname: 'owner',
        user_id: user.id,
      }),
    );
    channelId = channel.id;
  });

  afterAll(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await dataSource.destroy();
  });

  afterEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
  });

  function draft(overrides: Partial<Video> = {}): Video {
    return videos.create({
      public_id: `pub${Math.random().toString(36).slice(2, 10)}`,
      channel_id: channelId,
      title: 'Clip',
      storage_key: 'videos/x/source',
      ...overrides,
    });
  }

  it('defaults status to draft and timestamps', async () => {
    const saved = await videos.save(draft());
    expect(saved.status).toBe(VideoStatus.Draft);
    expect(saved.created_at).toBeInstanceOf(Date);
    expect(saved.id).toBeDefined();
  });

  it('enforces a unique public_id', async () => {
    const a = await videos.save(draft({ public_id: 'DUPLICATE01' }));
    expect(a.id).toBeDefined();
    await expect(
      videos.save(draft({ public_id: 'DUPLICATE01' })),
    ).rejects.toBeInstanceOf(QueryFailedError);
  });

  it('round-trips bigint size as number and jsonb metadata', async () => {
    const saved = await videos.save(
      draft({
        size_bytes: 9 * 1024 * 1024 * 1024, // 9GB
        metadata: { format: { duration: '42.0' }, codec: 'h264' },
        duration_seconds: 42,
      }),
    );
    const reloaded = await videos.findOneByOrFail({ id: saved.id });
    expect(typeof reloaded.size_bytes).toBe('number');
    expect(reloaded.size_bytes).toBe(9 * 1024 * 1024 * 1024);
    expect(reloaded.metadata).toEqual({
      format: { duration: '42.0' },
      codec: 'h264',
    });
    expect(reloaded.duration_seconds).toBe(42);
  });

  it('rejects an invalid status enum value', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO "videos" (public_id, channel_id, title, status, storage_key)
         VALUES ('badstatus01', $1, 'x', 'bogus', 'k')`,
        [channelId],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
  });
});
