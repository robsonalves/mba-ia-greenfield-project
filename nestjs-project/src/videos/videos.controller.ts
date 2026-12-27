import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { JwtPayload } from '../auth/auth.types';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { parseRangeHeader } from './range.util';
import { InitiateUploadResult, VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft and returns presigned part URLs so ' +
      'the client uploads the file directly to object storage (up to 10GB) ' +
      'without routing the bytes through the API.',
  })
  @ApiResponse({ status: 201, description: 'Upload initiated' })
  async initiate(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<InitiateUploadResult> {
    return this.videosService.initiateUpload(user.sub, dto);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Finalizes the multipart upload and enqueues background processing ' +
      '(metadata extraction + thumbnail). Moves the video to "processing".',
  })
  async complete(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<VideoResponseDto> {
    const video = await this.videosService.completeUpload(user.sub, id, dto);
    return VideoResponseDto.from(video);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: "List the current channel's videos" })
  async listMine(@CurrentUser() user: JwtPayload): Promise<VideoResponseDto[]> {
    const videos = await this.videosService.listChannelVideos(user.sub);
    return videos.map((v) => VideoResponseDto.from(v));
  }

  @Public()
  @Get(':publicId')
  @ApiParam({ name: 'publicId' })
  @ApiOperation({ summary: 'Get public video metadata' })
  async getOne(@Param('publicId') publicId: string): Promise<VideoResponseDto> {
    const video = await this.videosService.findByPublicId(publicId);
    return VideoResponseDto.from(video);
  }

  @Public()
  @Get(':publicId/stream')
  @ApiParam({ name: 'publicId' })
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Supports HTTP Range requests (206 Partial Content) so the player ' +
      'starts without downloading the whole file.',
  })
  async stream(
    @Param('publicId') publicId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const video = await this.videosService.resolvePlayable(publicId);
    const size = await this.videosService.sourceSize(video);
    const rangeHeader = req.headers.range;
    const range = parseRangeHeader(rangeHeader, size);

    if (rangeHeader && !range) {
      res
        .status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
        .setHeader('Content-Range', `bytes */${size}`)
        .end();
      return;
    }

    const object = await this.videosService.openSourceRange(
      video,
      range ?? undefined,
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', object.contentType);

    if (range) {
      res.status(HttpStatus.PARTIAL_CONTENT);
      res.setHeader(
        'Content-Range',
        object.contentRange ?? `bytes ${range.start}-${range.end}/${size}`,
      );
      res.setHeader('Content-Length', range.end - range.start + 1);
    } else {
      res.status(HttpStatus.OK);
      res.setHeader('Content-Length', size);
    }

    object.body.pipe(res);
  }

  @Public()
  @Get(':publicId/download')
  @ApiParam({ name: 'publicId' })
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Redirects to a short-lived presigned URL so the download is served ' +
      'directly by object storage, not proxied through the API.',
  })
  async download(
    @Param('publicId') publicId: string,
    @Res() res: Response,
  ): Promise<void> {
    const video = await this.videosService.resolvePlayable(publicId);
    const url = await this.videosService.downloadUrl(video);
    res.redirect(HttpStatus.FOUND, url);
  }

  @Public()
  @Get(':publicId/thumbnail')
  @ApiParam({ name: 'publicId' })
  @ApiOperation({ summary: 'Get the generated thumbnail' })
  async thumbnail(
    @Param('publicId') publicId: string,
    @Res() res: Response,
  ): Promise<void> {
    const object = await this.videosService.openThumbnail(publicId);
    res.setHeader('Content-Type', object.contentType);
    res.setHeader('Content-Length', object.contentLength);
    object.body.pipe(res);
  }
}
