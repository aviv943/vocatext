'use client';

import { useState, useCallback } from 'react';
import { useTranscription } from '@/hooks/use-transcription';
import { UploadZone } from '@/components/upload-zone';
import { ProgressTracker } from '@/components/progress-tracker';
import { TranscriptionResult } from '@/components/transcription-result';
import { LanguageSelector } from '@/components/language-selector';
import { AUTO_DETECT, SAME_AS_SOURCE } from '@/lib/constants';

const PROCESSING_STEPS = new Set(['initializing', 'processing', 'transcribing', 'polishing']);

function WaveformIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="2" y="12" width="3" height="8" rx="1.5" fill="url(#wg)" opacity="0.7" />
      <rect x="7" y="8" width="3" height="16" rx="1.5" fill="url(#wg)" opacity="0.85" />
      <rect x="12" y="4" width="3" height="24" rx="1.5" fill="url(#wg)" />
      <rect x="17" y="9" width="3" height="14" rx="1.5" fill="url(#wg)" opacity="0.85" />
      <rect x="22" y="6" width="3" height="20" rx="1.5" fill="url(#wg)" />
      <rect x="27" y="11" width="3" height="10" rx="1.5" fill="url(#wg)" opacity="0.7" />
      <defs>
        <linearGradient id="wg" x1="0" y1="0" x2="0" y2="32" gradientUnits="userSpaceOnUse">
          <stop stopColor="#60a5fa" />
          <stop offset="1" stopColor="#a78bfa" />
        </linearGradient>
      </defs>
    </svg>
  );
}

const BADGES = [
  { label: 'AI-Powered', icon: '⚡' },
  { label: 'Browser Processing', icon: '🔒' },
  { label: 'Real-time Streaming', icon: '⏱' },
];

export default function Home() {
  const { state, transcribe, cancel, reset } = useTranscription();
  const [sourceLanguage, setSourceLanguage] = useState(AUTO_DETECT);
  const [targetLanguage, setTargetLanguage] = useState(SAME_AS_SOURCE);
  const isIdle = state.step === 'idle';

  const handleFileSelect = useCallback(
    (file: File) => transcribe(file, { sourceLanguage, targetLanguage }),
    [transcribe, sourceLanguage, targetLanguage],
  );

  return (
    <div className="relative min-h-screen bg-zinc-950 flex flex-col">
      {/* Background glow */}
      <div className="fixed inset-0 bg-hero-glow pointer-events-none animate-pulse-glow" />

      <main className="relative flex-1 flex flex-col items-center px-4 py-16 sm:py-24">
        {/* Brand header */}
        <header className="text-center mb-12 animate-fade-in-slow">
          <div className="flex items-center justify-center gap-3 mb-4">
            <WaveformIcon className="w-8 h-8 animate-float" />
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-brand-gradient">
              VocaText
            </h1>
          </div>
          <p className="text-zinc-400 text-sm sm:text-base max-w-md mx-auto leading-relaxed">
            Upload audio or video &mdash; get a clean, polished transcription
            powered by AI.
          </p>

          {/* Feature badges */}
          {isIdle && (
            <div className="flex flex-wrap items-center justify-center gap-2 mt-6">
              {BADGES.map(({ label, icon }) => (
                <span
                  key={label}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full
                             bg-zinc-800/60 border border-zinc-700/40 text-zinc-400
                             text-xs font-medium backdrop-blur-sm"
                >
                  <span className="text-[11px]">{icon}</span>
                  {label}
                </span>
              ))}
            </div>
          )}
        </header>

        {/* Content */}
        <div className="w-full max-w-xl">
          {isIdle && (
            <div className="animate-fade-in space-y-5">
              <UploadZone onFileSelect={handleFileSelect} />
              <LanguageSelector
                sourceLanguage={sourceLanguage}
                targetLanguage={targetLanguage}
                onSourceChange={setSourceLanguage}
                onTargetChange={setTargetLanguage}
              />
            </div>
          )}

          {PROCESSING_STEPS.has(state.step) && (
            <div className="animate-fade-in space-y-4">
              <ProgressTracker state={state} />
              <div className="text-center">
                <button
                  onClick={cancel}
                  className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors
                             underline underline-offset-2 decoration-zinc-700"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {state.step === 'complete' && (
            <div className="animate-fade-in">
              <TranscriptionResult
                rawText={state.rawText}
                polishedText={state.polishedText}
                fileName={state.fileName}
                onReset={reset}
              />
            </div>
          )}

          {state.step === 'error' && (
            <div className="animate-fade-in text-center space-y-5">
              <div className="bg-red-500/[0.06] border border-red-500/15 rounded-xl px-6 py-5">
                <p className="text-red-400/90 text-sm leading-relaxed">{state.error}</p>
              </div>
              <button
                onClick={reset}
                className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors
                           underline underline-offset-2 decoration-zinc-700"
              >
                Try again
              </button>
            </div>
          )}
        </div>

        {/* How it works section - only on idle */}
        {isIdle && (
          <section className="mt-20 w-full max-w-2xl animate-fade-in-slow" style={{ animationDelay: '0.2s' }}>
            <h2 className="text-center text-xs font-semibold uppercase tracking-[0.2em] text-zinc-500 mb-8">
              How it works
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {[
                {
                  step: '01',
                  title: 'Upload',
                  desc: 'Drop your audio or video file in any common format.',
                },
                {
                  step: '02',
                  title: 'Transcribe',
                  desc: 'AI processes and transcribes your content in seconds.',
                },
                {
                  step: '03',
                  title: 'Polish & Export',
                  desc: 'Get a clean, readable transcript ready to copy or download.',
                },
              ].map(({ step, title, desc }) => (
                <div
                  key={step}
                  className="group relative rounded-xl border border-zinc-800/60 bg-zinc-900/30
                             p-5 text-center transition-all duration-300
                             hover:border-zinc-700/60 hover:bg-zinc-900/50"
                >
                  <div className="text-[10px] font-bold tracking-[0.15em] text-blue-400/60 uppercase mb-2">
                    Step {step}
                  </div>
                  <h3 className="text-sm font-semibold text-zinc-200 mb-1.5">{title}</h3>
                  <p className="text-xs text-zinc-500 leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="relative border-t border-zinc-800/40 py-6 px-4">
        <div className="max-w-2xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-zinc-600">
          <div className="flex items-center gap-2">
            <WaveformIcon className="w-4 h-4 opacity-50" />
            <span>VocaText</span>
            <span className="text-zinc-700">&middot;</span>
            <span>Audio &amp; video transcription</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800/50 text-zinc-500 text-[10px] font-medium">
              v0.1.0
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
