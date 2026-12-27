import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKey: process.env.S3_ACCESS_KEY!,
  secretKey: process.env.S3_SECRET_KEY!,
  bucket: process.env.S3_BUCKET || 'streamtube-videos',
  forcePathStyle: (process.env.S3_FORCE_PATH_STYLE || 'true') === 'true',
  uploadPartSizeBytes:
    parseInt(process.env.UPLOAD_PART_SIZE_MB || '64', 10) * 1024 * 1024,
  presignedUrlExpirationSeconds: parseInt(
    process.env.PRESIGNED_URL_EXPIRATION_SECONDS || '3600',
    10,
  ),
}));
