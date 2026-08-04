'use client';

import { useState, useRef, useCallback } from 'react';
import { AudioProcessor, type ProgressCallback } from '@/lib/audio-processor';
import { AUTO_DETECT, SAME_AS_SOURCE } from '@/lib/constants';

export type TranscriptionStep =
  | 'idle'
  | 'initializing'
  | 'processing'
  | 'transcribing'
  | 'polishing'
  | 'complete'
  | 'error';

export interface LanguageOptions {
  sourceLanguage: string;
  targetLanguage: string;
}

export interface TranscriptionState {
  step: TranscriptionStep;
  progress: number;
  message: string;
  currentChunk: number;
  totalChunks: number;
  rawText: string;
  polishedText: string;
  error: string;
  fileName: string;
}

const MAX_WORDS_PER_POLISH_SEGMENT = 2000;

function splitForPolishing(parts: string[]): string[] {
  const segments: string[] = [];
  let current = '';
  let currentWords = 0;

  for (const part of parts) {
    const partWords = part.split(/\s+/).filter(Boolean).length;

    if (currentWords > 0 && currentWords + partWords > MAX_WORDS_PER_POLISH_SEGMENT) {
      segments.push(current.trim());
      current = part;
      currentWords = partWords;
    } else {
      current += (current ? '\n\n' : '') + part;
      currentWords += partWords;
    }
  }

  if (current.trim()) {
    segments.push(current.trim());
  }

  return segments;
}

const INITIAL: TranscriptionState = {
  step: 'idle',
  progress: 0,
  message: '',
  currentChunk: 0,
  totalChunks: 0,
  rawText: '',
  polishedText: '',
  error: '',
  fileName: '',
};

export function useTranscription() {
  const [state, setState] = useState<TranscriptionState>(INITIAL);
  const processorRef = useRef<AudioProcessor | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const patch = useCallback(
    (partial: Partial<TranscriptionState>) => setState((s) => ({ ...s, ...partial })),
    [],
  );

  const transcribe = useCallback(
    async (file: File, languageOptions?: LanguageOptions) => {
      const sourceLanguage = languageOptions?.sourceLanguage ?? AUTO_DETECT;
      const targetLanguage = languageOptions?.targetLanguage ?? SAME_AS_SOURCE;
      const processor = new AudioProcessor();
      processorRef.current = processor;

      const controller = new AbortController();
      abortRef.current = controller;
      const { signal } = controller;

      try {
        patch({ ...INITIAL, step: 'initializing', fileName: file.name, message: 'Loading audio processor...' });

        const onProgress: ProgressCallback = ({ progress, message }) => patch({ progress, message });
        await processor.initialize(onProgress);

        if (signal.aborted) return;

        patch({ step: 'processing', progress: 0, message: 'Processing audio...' });
        const chunks = await processor.process(file, onProgress);
        console.log(`[Transcribe] Audio processing complete: ${chunks.length} chunk(s)`);

        if (signal.aborted) return;

        patch({
          step: 'transcribing',
          progress: 0,
          currentChunk: 0,
          totalChunks: chunks.length,
          message: chunks.length > 1 ? `Transcribing part 1 of ${chunks.length}...` : 'Transcribing...',
        });

        const parts: string[] = [];

        for (let i = 0; i < chunks.length; i++) {
          const formData = new FormData();
          formData.append('audio', chunks[i], `chunk_${i}.mp3`);
          if (sourceLanguage !== AUTO_DETECT) {
            formData.append('language', sourceLanguage);
          }

          const res = await fetch('/api/transcribe', { method: 'POST', body: formData, signal });

          if (!res.ok) {
            const body = await res.json().catch(() => null);
            throw new Error(body?.error || `Transcription failed (HTTP ${res.status})`);
          }

          const { text } = await res.json();
          parts.push(text);

          const done = i + 1;
          patch({
            currentChunk: done,
            progress: Math.round((done / chunks.length) * 100),
            message:
              done < chunks.length
                ? `Transcribing part ${done + 1} of ${chunks.length}...`
                : 'Transcription complete',
          });
        }

        const rawText = parts.join('\n\n');

        const segments = splitForPolishing(parts);
        console.log(`[Transcribe] Polishing ${segments.length} segment(s)`);

        patch({ step: 'polishing', progress: 0, rawText, message: `Polishing segment 1 of ${segments.length}...` });

        let polishedText = '';

        for (let s = 0; s < segments.length; s++) {
          patch({
            progress: Math.round((s / segments.length) * 100),
            message: segments.length > 1
              ? `Polishing segment ${s + 1} of ${segments.length}...`
              : 'Polishing transcription...',
          });

          const polishBody: { text: string; targetLanguage?: string } = { text: segments[s] };
          if (targetLanguage !== SAME_AS_SOURCE) {
            polishBody.targetLanguage = targetLanguage;
          }

          const polishRes = await fetch('/api/polish', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(polishBody),
            signal,
          });

          if (!polishRes.ok || !polishRes.body) {
            const body = await polishRes.json().catch(() => null);
            throw new Error(body?.error || `Polishing failed (HTTP ${polishRes.status})`);
          }

          const reader = polishRes.body.getReader();
          const decoder = new TextDecoder();

          if (s > 0) {
            polishedText += '\n\n';
          }

          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            polishedText += decoder.decode(value, { stream: true });
            patch({ polishedText });
          }
        }

        patch({ step: 'complete', progress: 100, polishedText, message: 'Done' });
        processor.terminate();
      } catch (err) {
        if (signal.aborted) return;
        const message = err instanceof Error ? err.message : 'An unexpected error occurred';
        patch({ step: 'error', error: message, message });
        processor.terminate();
      }
    },
    [patch],
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    processorRef.current?.terminate();
    processorRef.current = null;
    setState(INITIAL);
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    processorRef.current?.terminate();
    processorRef.current = null;
    setState(INITIAL);
  }, []);

  return { state, transcribe, cancel, reset } as const;
}
