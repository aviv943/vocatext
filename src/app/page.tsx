'use client';

import { useState, useCallback, useMemo } from 'react';
import { useLibrary } from '@/hooks/use-library';
import { UploadZone } from '@/components/upload-zone';
import { RecordingCard } from '@/components/recording-card';
import { AskPanel } from '@/components/ask-panel';
import {
  SettingsPanel,
  DEFAULT_SETTINGS,
  parseList,
  type Settings,
} from '@/components/settings-panel';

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

export default function Home() {
  const { recordings, active, queueLength, loaded, enqueue, cancelAll, remove, reanalyzeAll } =
    useLibrary();

  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [search, setSearch] = useState('');
  const [matchesOnly, setMatchesOnly] = useState(false);

  const busy = active !== null || queueLength > 0;

  const handleFiles = useCallback(
    (files: File[]) => {
      enqueue(
        files,
        {
          sourceLanguage: settings.sourceLanguage,
          targetLanguage: settings.targetLanguage,
          transcriptionModel: settings.transcriptionModel,
          context: settings.context.trim() || undefined,
          keywords: parseList(settings.keywords),
        },
        parseList(settings.focus),
      );
    },
    [enqueue, settings],
  );

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return recordings.filter((r) => {
      if (matchesOnly && !(r.analysis?.matches ?? []).some((m) => m.relevant)) return false;
      if (!term) return true;
      const haystack = [
        r.fileName,
        r.analysis?.title ?? '',
        r.analysis?.summary ?? '',
        ...(r.analysis?.topics ?? []),
        r.rawText,
        r.polishedText,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [recordings, search, matchesOnly]);

  const matchCount = recordings.filter((r) =>
    (r.analysis?.matches ?? []).some((m) => m.relevant),
  ).length;

  const exportAll = useCallback(() => {
    const done = recordings.filter((r) => r.status === 'complete');
    const body = done
      .map((r) => {
        const head = [
          `${'='.repeat(70)}`,
          `FILE:    ${r.fileName}`,
          r.analysis?.title ? `TITLE:   ${r.analysis.title}` : '',
          r.analysis?.summary ? `SUMMARY: ${r.analysis.summary}` : '',
          r.analysis?.topics?.length ? `TOPICS:  ${r.analysis.topics.join(', ')}` : '',
          `${'='.repeat(70)}`,
        ]
          .filter(Boolean)
          .join('\n');
        return `${head}\n\n--- POLISHED ---\n${r.polishedText}\n\n--- RAW ---\n${r.rawText}\n`;
      })
      .join('\n\n');

    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vocatext-transcripts-${done.length}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }, [recordings]);

  return (
    <div className="relative min-h-screen bg-zinc-950 flex flex-col">
      <div className="fixed inset-0 bg-hero-glow pointer-events-none animate-pulse-glow" />

      <main className="relative flex-1 w-full max-w-3xl mx-auto px-4 py-12 sm:py-16 space-y-8">
        <header className="text-center">
          <div className="flex items-center justify-center gap-3 mb-3">
            <WaveformIcon className="w-7 h-7 animate-float" />
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-brand-gradient">
              VocaText
            </h1>
          </div>
          <p className="text-zinc-400 text-sm max-w-lg mx-auto leading-relaxed">
            Transcribe a pile of recordings at once, then find the ones that matter.
            Everything stays on this device except the compressed audio.
          </p>
        </header>

        <UploadZone onFilesSelect={handleFiles} disabled={false} />

        <SettingsPanel settings={settings} onChange={setSettings} disabled={busy} />

        {busy && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-blue-500/20 bg-blue-500/[0.05] px-4 py-2.5">
            <p className="text-xs text-blue-300">
              {active ? `Working on ${active.fileName}` : 'Starting...'}
              {queueLength > 0 && ` — ${queueLength} more waiting`}
            </p>
            <button
              onClick={cancelAll}
              className="text-xs text-zinc-400 hover:text-red-400 transition-colors shrink-0"
            >
              Cancel all
            </button>
          </div>
        )}

        {recordings.length > 0 && <AskPanel recordings={recordings} />}

        {recordings.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-xs font-semibold uppercase tracking-[0.15em] text-zinc-500">
                Recordings ({recordings.length})
              </h2>
              <div className="flex items-center gap-2">
                {parseList(settings.focus).length > 0 && (
                  <button
                    onClick={() => reanalyzeAll(parseList(settings.focus))}
                    disabled={busy}
                    className="text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors disabled:opacity-40"
                  >
                    Re-check topics
                  </button>
                )}
                <button
                  onClick={exportAll}
                  className="text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors"
                >
                  Export all
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search across every transcript..."
                className="flex-1 bg-zinc-900/60 border border-zinc-700/50 rounded-lg px-3 py-2 text-sm
                           text-zinc-200 placeholder:text-zinc-600 focus:outline-none
                           focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500/40"
              />
              {matchCount > 0 && (
                <button
                  onClick={() => setMatchesOnly((v) => !v)}
                  className={`px-3 py-2 rounded-lg text-xs border transition-colors shrink-0 ${
                    matchesOnly
                      ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                      : 'bg-zinc-900/60 border-zinc-700/50 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Matches ({matchCount})
                </button>
              )}
            </div>

            {filtered.length === 0 ? (
              <p className="text-xs text-zinc-600 text-center py-6">
                Nothing matches that filter.
              </p>
            ) : (
              <div className="space-y-3">
                {filtered.map((r) => (
                  <RecordingCard
                    key={r.id}
                    recording={r}
                    activeMessage={active?.id === r.id ? active.progress.message : undefined}
                    activeProgress={active?.id === r.id ? active.progress.progress : undefined}
                    livePolish={active?.id === r.id ? active.livePolish : undefined}
                    onRemove={remove}
                    highlight={search}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {loaded && recordings.length === 0 && (
          <section className="text-center py-8">
            <h2 className="text-xs font-semibold uppercase tracking-[0.15em] text-zinc-500 mb-5">
              How it works
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
              {[
                {
                  step: '01',
                  title: 'Drop them all in',
                  desc: 'Select every recording at once. They queue up and run one after another.',
                },
                {
                  step: '02',
                  title: 'Say what you seek',
                  desc: 'Each recording gets a summary, topics, and a flag if it matches.',
                },
                {
                  step: '03',
                  title: 'Search and ask',
                  desc: 'Search every transcript, or ask a question across all of them at once.',
                },
              ].map(({ step, title, desc }) => (
                <div
                  key={step}
                  className="rounded-xl border border-zinc-800/60 bg-zinc-900/30 p-4"
                >
                  <div className="text-[10px] font-bold tracking-[0.15em] text-blue-400/60 uppercase mb-1.5">
                    Step {step}
                  </div>
                  <h3 className="text-sm font-semibold text-zinc-200 mb-1">{title}</h3>
                  <p className="text-xs text-zinc-500 leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      <footer className="relative border-t border-zinc-800/40 py-5 px-4">
        <div className="max-w-3xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] text-zinc-600">
          <div className="flex items-center gap-2">
            <WaveformIcon className="w-3.5 h-3.5 opacity-50" />
            <span>VocaText</span>
            <span className="text-zinc-700">&middot;</span>
            <span>Transcripts stay in this browser</span>
          </div>
          <span className="px-2 py-0.5 rounded bg-zinc-800/50 text-zinc-500 text-[10px] font-medium">
            v0.2.0
          </span>
        </div>
      </footer>
    </div>
  );
}
