import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  Min,
  MaxLength,
} from 'class-validator';

// 10 GB — the upper bound the platform supports for a single video.
export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 * 1024 * 1024;

export class CreateVideoDto {
  @ApiProperty({ example: 'My first upload', maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title: string;

  @ApiProperty({ example: 'video/mp4' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @Matches(/^video\/[\w.+-]+$/, {
    message: 'contentType must be a video/* MIME type',
  })
  contentType: string;

  @ApiProperty({
    example: 1048576,
    description: 'Total size of the file in bytes (max 10GB).',
    minimum: 1,
    maximum: MAX_VIDEO_SIZE_BYTES,
  })
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  sizeBytes: number;
}
