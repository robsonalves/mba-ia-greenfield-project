import { ApiProperty } from '@nestjs/swagger';
import { Video, VideoStatus } from '../entities/video.entity';

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'a1B2c3D4e5F' })
  publicId: string;

  @ApiProperty({ format: 'uuid' })
  channelId: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;

  @ApiProperty({ nullable: true, example: 12.5 })
  durationSeconds: number | null;

  @ApiProperty({ nullable: true, example: 1048576 })
  sizeBytes: number | null;

  @ApiProperty({ nullable: true, example: 'video/mp4' })
  contentType: string | null;

  @ApiProperty({ example: '/videos/a1B2c3D4e5F/stream' })
  streamUrl: string;

  @ApiProperty({ example: '/videos/a1B2c3D4e5F/download' })
  downloadUrl: string;

  @ApiProperty({ nullable: true, example: '/videos/a1B2c3D4e5F/thumbnail' })
  thumbnailUrl: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  static from(video: Video): VideoResponseDto {
    const dto = new VideoResponseDto();
    dto.id = video.id;
    dto.publicId = video.public_id;
    dto.channelId = video.channel_id;
    dto.title = video.title;
    dto.status = video.status;
    dto.durationSeconds = video.duration_seconds;
    dto.sizeBytes = video.size_bytes;
    dto.contentType = video.content_type;
    dto.streamUrl = `/videos/${video.public_id}/stream`;
    dto.downloadUrl = `/videos/${video.public_id}/download`;
    dto.thumbnailUrl = video.thumbnail_key
      ? `/videos/${video.public_id}/thumbnail`
      : null;
    dto.createdAt = video.created_at;
    dto.updatedAt = video.updated_at;
    return dto;
  }
}
