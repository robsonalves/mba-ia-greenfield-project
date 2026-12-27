import { Injectable } from '@nestjs/common';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface ProbeResult {
  durationSeconds: number | null;
  metadata: Record<string, unknown>;
}

// Wraps ffprobe/ffmpeg. The binaries are invoked with execFile (no shell), so
// user-controlled paths cannot inject commands. Kept separate from the queue
// so the media logic can be tested against real files on its own.
@Injectable()
export class FfmpegService {
  async probe(filePath: string): Promise<ProbeResult> {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ]);
    const data = JSON.parse(stdout) as {
      format?: { duration?: string };
    } & Record<string, unknown>;
    const rawDuration = data.format?.duration;
    const durationSeconds =
      rawDuration !== undefined ? parseFloat(rawDuration) : null;
    return {
      durationSeconds:
        durationSeconds !== null && !Number.isNaN(durationSeconds)
          ? durationSeconds
          : null,
      metadata: data,
    };
  }

  // Grabs a single frame as a JPEG thumbnail, scaled to 640px wide.
  async generateThumbnail(
    filePath: string,
    outputPath: string,
    atSeconds: number,
  ): Promise<void> {
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss',
      String(Math.max(0, atSeconds)),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:-1',
      '-f',
      'image2',
      outputPath,
    ]);
  }
}
