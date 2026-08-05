'use client';

import { useState, useCallback } from 'react';
import type { Recording } from '@/lib/storage';

interface RecordingCardProps {
  recording: Recording;
  /** Live progress text when this recording is the one being processed. */
  activeMessage?: string;
  activeProgress?: number;
  livePolish?: string;
  onRemove: (id: string) => void;
  /** Highlight term from the library search box. */
  highlight?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function Highlighted({ text, term }: { text: string; term?: string }) {
  if (!term || !term.trim()) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRegExp(term.trim())})`, 'gi'));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === term.trim().toLowerCase() ? (
          <mark key={i} className="bg-yellow-400/25 text-yellow-100 rounded px-0.5">
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

const STATUS_STYLES: Record<string, string> = {
  queued: 'bg-zinc-800 text-zinc-400',
  processing: 'bg-blue-500/15 text-blue-300',
  complete: 'bg-emerald-500/15 text-emerald-300',
  error: 'bg-red-500/15 text-red-300',
};

export function RecordingCard({
  recording,
  activeMessage,
  activeProgress,
  livePolish,
  onRemove,
  highlight,
}: RecordingCardProps) {
  const [open, setOpen] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);

  const isActive = recording.status === 'processing';
  const text = showRaw ? recording.rawText : recording.polishedText;
  const displayText = isActive && livePolish ? livePolish : text;

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [text]);

  const handleDownload = useCallback(() => {
    const base = recording.fileName.replace(/\.[^.]+$/, '');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${base}${showRaw ? '-raw' : ''}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }, [text, showRaw, recording.fileName]);

  const analysis = recording.analysis;
  const hits = analysis?.matches?.filter((m) => m.relevant) ?? [];

  return (
    <div
      className={[
        'rounded-xl border bg-zinc-900/40 transition-colors',
        hits.length > 0 ? 'border-amber-500/30' : 'border-zinc-800/60',
      ].join(' ')}
    >
      <div className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                  STATUS_STYLES[recording.status] ?? STATUS_STYLES.queued
                }`}
              >
                {recording.status}
              </span>
              {recording.truncated && (
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-300"
                  title="The polish model hit its output limit. The raw transcript is complete."
                >
                  truncated
                </span>
              )}
              {recording.speakers.length > 0 && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-violet-500/15 text-violet-300">
                  {recording.speakers.length} speakers
                </span>
              )}
            </div>

            <h3 className="text-sm font-medium text-zinc-200 mt-2 truncate">
              <Highlighted text={analysis?.title || recording.fileName} term={highlight} />
            </h3>
            <p className="text-[11px] text-zinc-600 font-mono truncate mt-0.5">
              {recording.fileName}
            </p>
          </div>

          <button
            onClick={() => onRemove(recording.id)}
            title="Remove"
            className="text-zinc-600 hover:text-red-400 transition-colors shrink-0 p-1"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {isActive && (
          <div className="mt-3 space-y-1.5">
            <div className="h-1 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-blue-500 to-blue-400 rounded-full transition-all duration-500"
                style={{ width: `${activeProgress ?? 0}%` }}
              />
            </div>
            <p className="text-[11px] text-zinc-500">{activeMessage}</p>
          </div>
        )}

        {recording.status === 'error' && (
          <p className="mt-2 text-xs text-red-400/90 leading-relaxed">{recording.error}</p>
        )}

        {analysis && (
          <div className="mt-3 space-y-2.5">
            <p className="text-xs text-zinc-400 leading-relaxed">
              <Highlighted text={analysis.summary} term={highlight} />
            </p>

            {analysis.topics?.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {analysis.topics.map((t) => (
                  <span
                    key={t}
                    className="px-1.5 py-0.5 rounded bg-zinc-800/70 text-zinc-400 text-[10px]"
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}

            {hits.length > 0 && (
              <div className="space-y-1.5 rounded-lg bg-amber-500/[0.06] border border-amber-500/15 p-2.5">
                {hits.map((m) => (
                  <div key={m.focus}>
                    <p className="text-[11px] font-medium text-amber-300">
                      Matches: {m.focus}{' '}
                      <span className="text-amber-400/60 font-normal">({m.confidence})</span>
                    </p>
                    {m.evidence && (
                      <p className="text-[11px] text-zinc-400 italic mt-0.5 leading-relaxed">
                        &ldquo;{m.evidence}&rdquo;
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {(recording.rawText || displayText) && (
          <button
            onClick={() => setOpen((v) => !v)}
            className="mt-3 text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
          >
            {open ? '− Hide transcript' : '+ Show transcript'}
          </button>
        )}
      </div>

      {open && (
        <div className="border-t border-zinc-800/60 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center bg-zinc-900 rounded-lg p-0.5 text-xs">
              <button
                onClick={() => setShowRaw(false)}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  !showRaw ? 'bg-zinc-700/80 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Polished
              </button>
              <button
                onClick={() => setShowRaw(true)}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  showRaw ? 'bg-zinc-700/80 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Raw
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={handleCopy}
                className="px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 rounded hover:bg-zinc-800/80 transition-colors"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                onClick={handleDownload}
                className="px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 rounded hover:bg-zinc-800/80 transition-colors"
              >
                Download
              </button>
            </div>
          </div>

          {showRaw && (
            <p className="text-[11px] text-zinc-600 leading-relaxed">
              Raw is the model&rsquo;s unedited output — the faithful record. Polished has been
              reformatted by a second model.
            </p>
          )}

          <div className="bg-zinc-950/40 rounded-lg border border-zinc-800/60 p-4 max-h-[50vh] overflow-y-auto">
            <div className="text-zinc-300 text-[13px] leading-[1.8] whitespace-pre-wrap">
              {displayText ? (
                <Highlighted text={displayText} term={highlight} />
              ) : (
                <span className="text-zinc-600 italic">No content</span>
              )}
            </div>
          </div>

          <p className="text-[11px] text-zinc-600">
            {displayText.split(/\s+/).filter(Boolean).length.toLocaleString()} words
          </p>
        </div>
      )}
    </div>
  );
}
