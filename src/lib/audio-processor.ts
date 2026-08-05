import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import { AUDIO_CONFIG, CHUNK_CONFIG } from './constants';

function toAudioBlob(data: Uint8Array | string): Blob {
  if (typeof data === 'string') return new Blob([data], { type: 'audio/mpeg' });
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return new Blob([copy], { type: 'audio/mpeg' });
}

export type ProgressInfo = {
  stage: 'loading' | 'processing' | 'chunking';
  progress: number;
  message: string;
};

export type ProgressCallback = (info: ProgressInfo) => void;

const CORE_VERSION = '0.12.6';
const CORE_BASE_URL = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`;

async function fetchBlobURL(
  url: string,
  mimeType: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const response = await fetch(url);
  const contentLength = Number(response.headers.get('Content-Length')) || 0;

  if (!response.body || contentLength === 0) {
    const buf = await response.arrayBuffer();
    return URL.createObjectURL(new Blob([buf], { type: mimeType }));
  }

  const reader = response.body.getReader();
  const parts: ArrayBuffer[] = [];
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    received += value.length;
    onProgress?.(received / contentLength);
  }

  return URL.createObjectURL(new Blob(parts, { type: mimeType }));
}

export class AudioProcessor {
  private ffmpeg: FFmpeg | null = null;
  private loaded = false;
  private ffmpegLogs: string[] = [];

  async initialize(onProgress?: ProgressCallback): Promise<void> {
    if (this.loaded) return;

    onProgress?.({ stage: 'loading', progress: 0, message: 'Downloading audio processor...' });
    this.ffmpeg = new FFmpeg();

    this.ffmpeg.on('log', ({ message }) => {
      this.ffmpegLogs.push(message);
      console.debug('[ffmpeg]', message);
    });

    const coreURL = await toBlobURL(`${CORE_BASE_URL}/ffmpeg-core.js`, 'text/javascript');

    const wasmURL = await fetchBlobURL(
      `${CORE_BASE_URL}/ffmpeg-core.wasm`,
      'application/wasm',
      (fraction) => {
        onProgress?.({
          stage: 'loading',
          progress: Math.round(fraction * 90),
          message: 'Downloading audio processor...',
        });
      },
    );

    await this.ffmpeg.load({ coreURL, wasmURL });

    URL.revokeObjectURL(coreURL);
    URL.revokeObjectURL(wasmURL);

    this.loaded = true;
    onProgress?.({ stage: 'loading', progress: 100, message: 'Audio processor ready' });
  }

  async process(file: File, onProgress?: ProgressCallback): Promise<Blob[]> {
    const ffmpeg = this.requireFFmpeg();
    this.ffmpegLogs = [];

    onProgress?.({ stage: 'processing', progress: 0, message: 'Reading file...' });

    const ext = file.name.split('.').pop()?.toLowerCase() || 'mp4';
    const inputName = `input.${ext}`;
    const outputName = 'compressed.mp3';

    console.log(`[AudioProcessor] Input file: ${file.name} | ${(file.size / 1024 / 1024).toFixed(1)} MB | type: ${file.type}`);

    const fileData = new Uint8Array(await file.arrayBuffer());
    await ffmpeg.writeFile(inputName, fileData);
    console.log(`[AudioProcessor] Written to virtual FS: ${inputName} (${fileData.byteLength} bytes)`);

    ffmpeg.on('progress', ({ progress, time }) => {
      onProgress?.({
        stage: 'processing',
        progress: Math.min(Math.round(progress * 100), 99),
        message: 'Compressing audio...',
      });
      if (Math.round(progress * 100) % 20 === 0) {
        console.log(`[AudioProcessor] Encoding progress: ${(progress * 100).toFixed(1)}% | time: ${(time / 1_000_000).toFixed(1)}s`);
      }
    });

    const exitCode = await ffmpeg.exec([
      '-i', inputName,
      '-vn',
      // Loudness-normalise quiet or uneven recordings before encoding. This is
      // the cheapest accuracy win available for phone audio.
      ...(AUDIO_CONFIG.normalizeFilter ? ['-af', AUDIO_CONFIG.normalizeFilter] : []),
      '-ac', String(AUDIO_CONFIG.channels),
      '-ar', String(AUDIO_CONFIG.sampleRate),
      '-b:a', AUDIO_CONFIG.bitrate,
      '-f', AUDIO_CONFIG.format,
      outputName,
    ]);

    console.log(`[AudioProcessor] FFmpeg exit code: ${exitCode}`);
    if (exitCode !== 0) {
      const recentLogs = this.ffmpegLogs.slice(-20).join('\n');
      console.error(`[AudioProcessor] FFmpeg failed. Last logs:\n${recentLogs}`);
      throw new Error(`Audio processing failed (ffmpeg exit code ${exitCode}). Check browser console for details.`);
    }

    onProgress?.({ stage: 'processing', progress: 100, message: 'Compression complete' });

    const outputData = await ffmpeg.readFile(outputName);
    const outputBlob = toAudioBlob(outputData);
    await this.deleteFiles(inputName);

    const estimatedDurationMin = (outputBlob.size / 4000 / 60).toFixed(1);
    console.log(`[AudioProcessor] Compressed output: ${(outputBlob.size / 1024 / 1024).toFixed(2)} MB | estimated ~${estimatedDurationMin} min`);

    if (outputBlob.size <= CHUNK_CONFIG.maxSizeBytes) {
      console.log(`[AudioProcessor] Single chunk (under ${CHUNK_CONFIG.maxSizeBytes / 1024 / 1024} MB limit) — sending as-is`);
      await this.deleteFiles(outputName);
      return [outputBlob];
    }

    return this.split(outputName, outputBlob.size, onProgress);
  }

  private async split(
    sourceName: string,
    totalSize: number,
    onProgress?: ProgressCallback,
  ): Promise<Blob[]> {
    const ffmpeg = this.requireFFmpeg();
    const overlap = CHUNK_CONFIG.overlapSeconds;
    const bytesPerSecond = (parseInt(AUDIO_CONFIG.bitrate) * 1000) / 8;
    const totalDuration = totalSize / bytesPerSecond;
    const numChunks = Math.ceil(totalSize / CHUNK_CONFIG.maxSizeBytes);
    const chunkDuration = Math.ceil(totalDuration / numChunks) + overlap;

    console.log(`[AudioProcessor] Splitting: totalSize=${(totalSize / 1024 / 1024).toFixed(2)} MB | est. duration=${(totalDuration / 60).toFixed(1)} min | chunks=${numChunks} | chunkDuration=${chunkDuration}s`);

    onProgress?.({ stage: 'chunking', progress: 0, message: `Splitting into ${numChunks} parts...` });

    const blobs: Blob[] = [];

    for (let i = 0; i < numChunks; i++) {
      const start = i * (chunkDuration - overlap);
      const chunkName = `chunk_${i}.mp3`;

      const chunkExit = await ffmpeg.exec([
        // `-ss` BEFORE `-i` is input seeking: ffmpeg jumps straight to the
        // offset. After `-i` it would decode and discard from zero on every
        // chunk, which turns splitting a long file into quadratic work.
        // Safe here because the stream is CBR MP3 being stream-copied, so
        // seek accuracy is one frame (~26 ms).
        '-ss', String(start),
        '-i', sourceName,
        '-t', String(chunkDuration),
        '-c:a', 'copy',
        chunkName,
      ]);

      if (chunkExit !== 0) {
        console.error(`[AudioProcessor] Chunk ${i} split failed (exit ${chunkExit})`);
      }

      const data = await ffmpeg.readFile(chunkName);
      const blob = toAudioBlob(data);
      blobs.push(blob);
      console.log(`[AudioProcessor] Chunk ${i}: start=${start}s | size=${(blob.size / 1024).toFixed(0)} KB`);
      await this.deleteFiles(chunkName);

      onProgress?.({
        stage: 'chunking',
        progress: Math.round(((i + 1) / numChunks) * 100),
        message: `Split part ${i + 1} of ${numChunks}`,
      });
    }

    console.log(`[AudioProcessor] Total chunks: ${blobs.length} | sizes: [${blobs.map(b => `${(b.size / 1024).toFixed(0)}KB`).join(', ')}]`);
    await this.deleteFiles(sourceName);
    return blobs;
  }

  terminate() {
    try { this.ffmpeg?.terminate(); } catch { /* noop */ }
    this.ffmpeg = null;
    this.loaded = false;
  }

  private requireFFmpeg(): FFmpeg {
    if (!this.ffmpeg || !this.loaded) {
      throw new Error('AudioProcessor not initialized. Call initialize() first.');
    }
    return this.ffmpeg;
  }

  private async deleteFiles(...names: string[]) {
    for (const name of names) {
      try { await this.ffmpeg?.deleteFile(name); } catch { /* noop */ }
    }
  }
}
