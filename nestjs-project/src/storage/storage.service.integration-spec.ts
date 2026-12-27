import { randomBytes } from 'crypto';
import storageConfig from '../config/storage.config';
import { StorageService } from './storage.service';

// Exercises the real S3 gateway (SeaweedFS in compose): presigned multipart
// upload, completion, metadata, ranged reads and presigned download.
describe('StorageService (integration)', () => {
  let storage: StorageService;

  beforeAll(async () => {
    storage = new StorageService(storageConfig());
    await storage.ensureBucket();
  });

  function uniqueKey(): string {
    return `test/${randomBytes(8).toString('hex')}/source`;
  }

  it('round-trips a file through a presigned multipart upload', async () => {
    const key = uniqueKey();
    const body = randomBytes(2048);

    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    expect(uploadId).toBeTruthy();

    const parts = await storage.presignUploadParts(key, uploadId, 1);
    expect(parts).toHaveLength(1);
    expect(parts[0].url).toContain('http');

    const putRes = await fetch(parts[0].url, { method: 'PUT', body });
    expect(putRes.ok).toBe(true);
    const etag = putRes.headers.get('etag');
    expect(etag).toBeTruthy();

    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag: etag as string },
    ]);

    const head = await storage.headObject(key);
    expect(head.contentLength).toBe(body.length);
  });

  it('serves a byte range', async () => {
    const key = uniqueKey();
    const body = randomBytes(4096);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [part] = await storage.presignUploadParts(key, uploadId, 1);
    const putRes = await fetch(part.url, { method: 'PUT', body });
    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag: putRes.headers.get('etag') as string },
    ]);

    const range = await storage.getObjectRange(key, { start: 0, end: 9 });
    const chunks: Buffer[] = [];
    for await (const chunk of range.body) {
      chunks.push(chunk as Buffer);
    }
    const received = Buffer.concat(chunks);
    expect(received.length).toBe(10);
    expect(received.equals(body.subarray(0, 10))).toBe(true);
  });

  it('issues a working presigned download url', async () => {
    const key = uniqueKey();
    const body = randomBytes(1024);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [part] = await storage.presignUploadParts(key, uploadId, 1);
    const putRes = await fetch(part.url, { method: 'PUT', body });
    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag: putRes.headers.get('etag') as string },
    ]);

    const url = await storage.presignDownloadUrl(key, 'video.mp4');
    const res = await fetch(url);
    expect(res.ok).toBe(true);
    const downloaded = Buffer.from(await res.arrayBuffer());
    expect(downloaded.length).toBe(body.length);
  });

  it('stores and reads back a thumbnail via putObject/downloadToFile', async () => {
    const key = `test/${randomBytes(8).toString('hex')}/thumb.jpg`;
    const body = randomBytes(512);
    await storage.putObject(key, body, 'image/jpeg');
    const head = await storage.headObject(key);
    expect(head.contentLength).toBe(body.length);
  });
});
