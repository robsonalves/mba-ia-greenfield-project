import { Job } from 'bullmq';
import { VideosService } from '../videos.service';
import { ProcessVideoJobData } from '../videos.constants';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

function jobFor(videoId: string): Job<ProcessVideoJobData> {
  return { data: { videoId } } as Job<ProcessVideoJobData>;
}

describe('VideoProcessor', () => {
  it('delegates to the processing pipeline on success', async () => {
    const processing = { process: jest.fn().mockResolvedValue(undefined) };
    const videos = { markFailed: jest.fn() };
    const processor = new VideoProcessor(
      processing as unknown as VideoProcessingService,
      videos as unknown as VideosService,
    );

    await processor.process(jobFor('vid-1'));

    expect(processing.process).toHaveBeenCalledWith('vid-1');
    expect(videos.markFailed).not.toHaveBeenCalled();
  });

  it('marks the video failed and rethrows when processing throws', async () => {
    const boom = new Error('ffprobe failed');
    const processing = { process: jest.fn().mockRejectedValue(boom) };
    const videos = { markFailed: jest.fn().mockResolvedValue(undefined) };
    const processor = new VideoProcessor(
      processing as unknown as VideoProcessingService,
      videos as unknown as VideosService,
    );

    await expect(processor.process(jobFor('vid-2'))).rejects.toThrow(
      'ffprobe failed',
    );
    expect(videos.markFailed).toHaveBeenCalledWith('vid-2', 'ffprobe failed');
  });
});
