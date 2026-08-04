'use client';

import type { TranscriptionState, TranscriptionStep } from '@/hooks/use-transcription';

interface ProgressTrackerProps {
  state: TranscriptionState;
}

const STEPS: { key: TranscriptionStep; label: string }[] = [
  { key: 'initializing', label: 'Preparing' },
  { key: 'processing', label: 'Processing audio' },
  { key: 'transcribing', label: 'Transcribing' },
  { key: 'polishing', label: 'Polishing' },
];

const STEP_ORDER: Record<TranscriptionStep, number> = {
  idle: -1,
  initializing: 0,
  processing: 1,
  transcribing: 2,
  polishing: 3,
  complete: 4,
  error: -1,
};

export function ProgressTracker({ state }: ProgressTrackerProps) {
  const currentOrder = STEP_ORDER[state.step];

  return (
    <div className="w-full space-y-8">
      {/* File name */}
      <div className="flex items-center gap-2.5 text-zinc-400 text-sm">
        <svg
          className="w-4 h-4 shrink-0 text-zinc-500"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z"
          />
        </svg>
        <span className="truncate font-mono text-xs">{state.fileName}</span>
      </div>

      {/* Steps */}
      <div className="space-y-4">
        {STEPS.map(({ key, label }, index) => {
          const order = STEP_ORDER[key];
          const isActive = state.step === key;
          const isDone = currentOrder > order;
          const isPending = currentOrder < order;

          return (
            <div key={key} className="flex items-center gap-3">
              <div
                className={[
                  'w-7 h-7 rounded-full flex items-center justify-center shrink-0',
                  'text-xs font-medium transition-all duration-300',
                  isDone ? 'bg-blue-500/15 text-blue-400' : '',
                  isActive ? 'bg-blue-500/10 text-blue-400 ring-2 ring-blue-500/25' : '',
                  isPending ? 'bg-zinc-800/80 text-zinc-600' : '',
                ].join(' ')}
              >
                {isDone ? (
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
                  </svg>
                ) : isActive ? (
                  <div className="w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
                ) : (
                  <span>{index + 1}</span>
                )}
              </div>

              <span
                className={[
                  'text-sm transition-colors duration-300',
                  isActive ? 'text-zinc-200' : isDone ? 'text-zinc-400' : 'text-zinc-600',
                ].join(' ')}
              >
                {label}
              </span>
            </div>
          );
        })}
      </div>

      {/* Progress bar */}
      <div className="space-y-2.5">
        <div className="h-1 bg-zinc-800 rounded-full overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-blue-500 to-blue-400 rounded-full transition-all duration-500 ease-out"
            style={{ width: `${state.progress}%` }}
          />
        </div>
        <p className="text-zinc-500 text-xs">{state.message}</p>
      </div>
    </div>
  );
}
