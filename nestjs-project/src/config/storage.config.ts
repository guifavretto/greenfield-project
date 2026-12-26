import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => {
  const endpoint = process.env.S3_ENDPOINT || 'http://minio:9000';

  return {
    endpoint,
    publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || endpoint,
    region: process.env.S3_REGION || 'us-east-1',
    accessKeyId: process.env.S3_ACCESS_KEY || 'streamtube',
    secretAccessKey: process.env.S3_SECRET_KEY || 'streamtube123',
    bucket: process.env.S3_BUCKET || 'streamtube-videos',
    presignedUrlExpiresIn: parseInt(
      process.env.S3_PRESIGNED_URL_EXPIRES_IN || '3600',
      10,
    ),
    maxFileSizeBytes: parseInt(
      process.env.VIDEO_MAX_FILE_SIZE_BYTES || '10737418240',
      10,
    ),
    multipartPartSizeBytes: parseInt(
      process.env.VIDEO_MULTIPART_PART_SIZE_BYTES || '10485760',
      10,
    ),
  };
});
