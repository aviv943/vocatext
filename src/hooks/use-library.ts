'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { runPipeline, type PipelineOptions, type PipelineProgress } from '@/lib/pipeline';
import {
  loadRecordings,
  saveRecording,
  deleteRecording,
  newId,
  type Recording,
  type Analysis,
} from '@/lib/storage';

export interface ActiveJob {
  id: string;
  fileName: string;
  progress: PipelineProgress;
  livePolish: string;
}

const EMPTY_PROGRESS: PipelineProgress = {
  step: 'queued',
  progress: 0,
  message: 'Waiting...',
  currentChunk: 0,
  totalChunks: 0,
};

export function useLibrary() {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [active, setActive] = useState<ActiveJob | null>(null);
  const [queueLength, setQueueLength] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // Files live only in memory — they are never persisted, and never uploaded.
  const queueRef = useRef<{ recording: Recording; file: File; options: PipelineOptions }[]>([]);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const focusRef = useRef<string[]>([]);

  useEffect(() => {
    loadRecordings().then((rows) => {
      setRecordings(rows);
      setLoaded(true);
    });
  }, []);

  const upsert = useCallback((recording: Recording) => {
    setRecordings((prev) => {
      const next = prev.filter((r) => r.id !== recording.id);
      return [recording, ...next].sort((a, b) => b.createdAt - a.createdAt);
    });
    void saveRecording(recording);
  }, []);

  /** Ask the model to index one transcript so it can be triaged without reading it. */
  const analyze = useCallback(
    async (recording: Recording, focus: string[], signal?: AbortSignal): Promise<Recording> => {
      if (!recording.rawText.trim()) return recording;

      try {
        const res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: recording.polishedText || recording.rawText,
            focus,
          }),
          signal,
        });

        if (!res.ok) {
          const body = await res.json().catch(() => null);
          console.warn('[Library] Analysis failed:', body?.error ?? res.status);
          return recording;
        }

        const { analysis } = (await res.json()) as { analysis: Analysis };
        return { ...recording, analysis };
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        console.warn('[Library] Analysis error:', err);
        return recording;
      }
    },
    [],
  );

  const drain = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;

    while (queueRef.current.length > 0) {
      const job = queueRef.current.shift()!;
      setQueueLength(queueRef.current.length);

      const controller = new AbortController();
      abortRef.current = controller;

      let current: Recording = { ...job.recording, status: 'processing' };
      upsert(current);
      setActive({
        id: current.id,
        fileName: current.fileName,
        progress: { ...EMPTY_PROGRESS, step: 'initializing' },
        livePolish: '',
      });

      try {
        const result = await runPipeline(
          job.file,
          job.options,
          controller.signal,
          (patch) =>
            setActive((a) =>
              a && a.id === current.id
                ? { ...a, progress: { ...a.progress, ...patch } }
                : a,
            ),
          (text) =>
            setActive((a) => (a && a.id === current.id ? { ...a, livePolish: text } : a)),
        );

        current = {
          ...current,
          status: 'complete',
          rawText: result.rawText,
          polishedText: result.polishedText,
          speakers: result.speakers,
          truncated: result.truncated,
          model: job.options.transcriptionModel,
        };
        upsert(current);

        // Index it immediately so the library is searchable as soon as it lands.
        setActive((a) =>
          a && a.id === current.id
            ? { ...a, progress: { ...a.progress, step: 'analyzing', message: 'Summarising...' } }
            : a,
        );

        const analyzed = await analyze(current, focusRef.current, controller.signal);
        if (analyzed !== current) upsert(analyzed);
      } catch (err) {
        if (controller.signal.aborted || (err as Error)?.name === 'AbortError') {
          // A cancelled job is removed rather than left as a phantom error row.
          setRecordings((prev) => prev.filter((r) => r.id !== current.id));
          void deleteRecording(current.id);
          break;
        }
        const message = err instanceof Error ? err.message : 'Transcription failed';
        console.error(`[Library] ${current.fileName} failed:`, err);
        upsert({ ...current, status: 'error', error: message });
      }
    }

    abortRef.current = null;
    setActive(null);
    setQueueLength(0);
    runningRef.current = false;
  }, [analyze, upsert]);

  const enqueue = useCallback(
    (files: File[], options: PipelineOptions, focus: string[]) => {
      focusRef.current = focus;

      for (const file of files) {
        const recording: Recording = {
          id: newId(),
          fileName: file.name,
          fileSize: file.size,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          status: 'queued',
          rawText: '',
          polishedText: '',
          speakers: [],
          truncated: false,
        };
        queueRef.current.push({ recording, file, options });
        upsert(recording);
      }

      setQueueLength(queueRef.current.length);
      void drain();
    },
    [drain, upsert],
  );

  /** Cancel the in-flight job and drop everything still waiting. */
  const cancelAll = useCallback(() => {
    const pending = queueRef.current.map((j) => j.recording.id);
    queueRef.current = [];
    setQueueLength(0);
    setRecordings((prev) => prev.filter((r) => !pending.includes(r.id)));
    for (const id of pending) void deleteRecording(id);
    abortRef.current?.abort();
  }, []);

  const remove = useCallback((id: string) => {
    setRecordings((prev) => prev.filter((r) => r.id !== id));
    void deleteRecording(id);
  }, []);

  /** Re-run analysis across the library against a new set of focus topics. */
  const reanalyzeAll = useCallback(
    async (focus: string[]) => {
      focusRef.current = focus;
      const done = recordings.filter((r) => r.status === 'complete');
      for (const recording of done) {
        const updated = await analyze(recording, focus);
        if (updated !== recording) upsert(updated);
      }
    },
    [recordings, analyze, upsert],
  );

  return {
    recordings,
    active,
    queueLength,
    loaded,
    enqueue,
    cancelAll,
    remove,
    reanalyzeAll,
  } as const;
}
