// Queue that carries video-processing jobs from the API (producer) to the
// worker (consumer). Kept in one place so producer and consumer never drift.
export const VIDEO_QUEUE = 'video-processing';

// Job name for "extract metadata + generate thumbnail" work.
export const VIDEO_PROCESS_JOB = 'process-video';

export interface ProcessVideoJobData {
  videoId: string;
}
