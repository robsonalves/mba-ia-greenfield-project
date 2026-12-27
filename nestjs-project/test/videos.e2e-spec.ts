import { randomBytes } from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { StorageService } from '../src/storage/storage.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { User } from '../src/users/entities/user.entity';
import { Channel } from '../src/channels/entities/channel.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let jwt: JwtService;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let counter = 0;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    jwt = moduleFixture.get(JwtService);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    await storage.ensureBucket();
  });

  afterAll(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    throttlerStorage.storage.clear();
  });

  async function newUser(): Promise<{ token: string; channelId: string }> {
    counter++;
    const suffix = `${counter}-${Date.now()}`;
    const user = await dataSource
      .getRepository(User)
      .save(
        dataSource
          .getRepository(User)
          .create({ email: `e2e-${suffix}@example.com`, password: 'x' }),
      );
    const channel = await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: `e2e${counter}`,
        nickname: `e2e-${suffix}`,
        user_id: user.id,
      }),
    );
    const token = await jwt.signAsync({ sub: user.id, email: user.email });
    return { token, channelId: channel.id };
  }

  async function seedReady(
    channelId: string,
    publicId: string,
    bytes: Buffer,
  ): Promise<void> {
    const key = `videos/${publicId}/source`;
    await storage.putObject(key, bytes, 'video/mp4');
    await dataSource.getRepository(Video).save(
      dataSource.getRepository(Video).create({
        public_id: publicId,
        channel_id: channelId,
        title: 'Ready clip',
        status: VideoStatus.Ready,
        storage_key: key,
        content_type: 'video/mp4',
        size_bytes: bytes.length,
        duration_seconds: 1,
      }),
    );
  }

  const server = () => app.getHttpServer();

  it('rejects an unauthenticated upload', () =>
    request(server())
      .post('/videos')
      .send({ title: 'x', contentType: 'video/mp4', sizeBytes: 100 })
      .expect(401));

  it('validates the upload payload', async () => {
    const { token } = await newUser();
    await request(server())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: '', contentType: 'text/plain', sizeBytes: -5 })
      .expect(400);
  });

  it('runs the upload lifecycle from draft to processing', async () => {
    const { token } = await newUser();
    const body = randomBytes(2048);

    const init = await request(server())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Clip', contentType: 'video/mp4', sizeBytes: body.length })
      .expect(201);
    expect(init.body.parts.length).toBeGreaterThanOrEqual(1);
    expect(init.body.status).toBe('draft');

    const put = await fetch(init.body.parts[0].url as string, {
      method: 'PUT',
      body,
    });
    expect(put.ok).toBe(true);

    const complete = await request(server())
      .post(`/videos/${init.body.videoId}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ partNumber: 1, etag: put.headers.get('etag') }] })
      .expect(200);
    expect(complete.body.status).toBe('processing');
    expect(complete.body.streamUrl).toContain('/stream');
  });

  it('exposes public metadata for a ready video', async () => {
    const { channelId } = await newUser();
    await seedReady(channelId, 'metaReady01', randomBytes(500));

    const res = await request(server()).get('/videos/metaReady01').expect(200);
    expect(res.body.status).toBe('ready');
    expect(res.body.publicId).toBe('metaReady01');
  });

  it('streams a ready video fully (200) and by range (206)', async () => {
    const { channelId } = await newUser();
    const bytes = randomBytes(10000);
    await seedReady(channelId, 'streamReady1', bytes);

    const full = await request(server())
      .get('/videos/streamReady1/stream')
      .expect(200);
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(Number(full.headers['content-length'])).toBe(10000);

    const partial = await request(server())
      .get('/videos/streamReady1/stream')
      .set('Range', 'bytes=0-99')
      .expect(206);
    expect(partial.headers['content-range']).toBe('bytes 0-99/10000');
    expect(Number(partial.headers['content-length'])).toBe(100);
  });

  it('redirects a download to a presigned url', async () => {
    const { channelId } = await newUser();
    await seedReady(channelId, 'dlReady0001', randomBytes(500));

    const res = await request(server())
      .get('/videos/dlReady0001/download')
      .expect(302);
    expect(res.headers.location).toContain('http');
    expect(res.headers.location).toContain('dlReady0001');
  });

  it('refuses to stream a video that is still processing', async () => {
    const { channelId } = await newUser();
    await dataSource.getRepository(Video).save(
      dataSource.getRepository(Video).create({
        public_id: 'processing01',
        channel_id: channelId,
        title: 'Processing',
        status: VideoStatus.Processing,
        storage_key: 'videos/processing01/source',
      }),
    );
    await request(server()).get('/videos/processing01/stream').expect(409);
  });
});
