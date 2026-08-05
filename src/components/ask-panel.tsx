'use client';

import { useState, useCallback, useRef } from 'react';
import type { Recording } from '@/lib/storage';

interface AskPanelProps {
  recordings: Recording[];
}

const SUGGESTIONS = [
  'Which recordings discuss problems with my manager?',
  'Summarise every complaint raised across all recordings.',
  'List each recording and who is speaking in it.',
];

export function AskPanel({ recordings }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const usable = recordings.filter((r) => r.status === 'complete' && r.rawText.trim());

  const ask = useCallback(
    async (q: string) => {
      if (!q.trim() || usable.length === 0) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setBusy(true);
      setError('');
      setAnswer('');

      try {
        const res = await fetch('/api/ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: q,
            documents: usable.map((r) => ({
              id: r.id,
              title: r.analysis?.title ? `${r.analysis.title} (${r.fileName})` : r.fileName,
              // Raw is the faithful record; prefer it as the evidence base.
              text: r.rawText || r.polishedText,
            })),
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error || `Request failed (HTTP ${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let acc = '';

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          acc += decoder.decode(value, { stream: true });
          setAnswer(acc);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Something went wrong');
      } finally {
        setBusy(false);
      }
    },
    [usable],
  );

  if (usable.length === 0) return null;

  return (
    <div className="rounded-xl border border-zinc-800/60 bg-zinc-900/30 p-4 space-y-3">
      <div>
        <h2 className="text-sm font-medium text-zinc-200">Ask across all recordings</h2>
        <p className="text-[11px] text-zinc-600 mt-0.5">
          Searches {usable.length} transcribed recording{usable.length === 1 ? '' : 's'}. Answers
          cite the recording they came from.
        </p>
      </div>

      <div className="flex gap-2">
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && ask(question)}
          placeholder="Which recordings mention my performance review?"
          className="flex-1 bg-zinc-900/60 border border-zinc-700/50 rounded-lg px-3 py-2 text-sm
                     text-zinc-200 placeholder:text-zinc-600 focus:outline-none
                     focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500/40"
        />
        <button
          onClick={() => ask(question)}
          disabled={busy || !question.trim()}
          className="px-4 py-2 rounded-lg bg-blue-500/15 border border-blue-500/25 text-blue-300
                     text-sm hover:bg-blue-500/25 transition-colors disabled:opacity-40
                     disabled:cursor-not-allowed"
        >
          {busy ? 'Asking...' : 'Ask'}
        </button>
      </div>

      {!answer && !busy && (
        <div className="flex flex-wrap gap-1.5">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              onClick={() => {
                setQuestion(s);
                ask(s);
              }}
              className="px-2 py-1 rounded bg-zinc-800/60 text-zinc-400 text-[11px]
                         hover:bg-zinc-800 hover:text-zinc-300 transition-colors text-left"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {error && <p className="text-xs text-red-400/90">{error}</p>}

      {answer && (
        <div className="bg-zinc-950/40 rounded-lg border border-zinc-800/60 p-4 max-h-[45vh] overflow-y-auto">
          <div className="text-zinc-300 text-[13px] leading-[1.75] whitespace-pre-wrap">
            {answer}
          </div>
        </div>
      )}
    </div>
  );
}
