'use client';

import { LANGUAGES, AUTO_DETECT, SAME_AS_SOURCE } from '@/lib/constants';

interface LanguageSelectorProps {
  sourceLanguage: string;
  targetLanguage: string;
  onSourceChange: (code: string) => void;
  onTargetChange: (code: string) => void;
}

function ChevronIcon() {
  return (
    <svg
      className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={2}
      stroke="currentColor"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
    </svg>
  );
}

const selectClasses = [
  'appearance-none w-full bg-zinc-800/60 border border-zinc-700/50 rounded-lg',
  'pl-3 pr-8 py-2 text-xs text-zinc-300',
  'focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500/40',
  'transition-colors cursor-pointer hover:border-zinc-600/60',
].join(' ');

export function LanguageSelector({
  sourceLanguage,
  targetLanguage,
  onSourceChange,
  onTargetChange,
}: LanguageSelectorProps) {
  return (
    <div className="flex items-end gap-3 w-full">
      <div className="flex-1 min-w-0">
        <label className="block text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500 mb-1.5">
          Source language
        </label>
        <div className="relative">
          <select
            value={sourceLanguage}
            onChange={(e) => onSourceChange(e.target.value)}
            className={selectClasses}
          >
            <option value={AUTO_DETECT}>Auto-detect</option>
            {LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.name}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </div>
      </div>

      <div className="shrink-0 pb-2">
        <svg
          className="w-4 h-4 text-zinc-600"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
        </svg>
      </div>

      <div className="flex-1 min-w-0">
        <label className="block text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500 mb-1.5">
          Output language
        </label>
        <div className="relative">
          <select
            value={targetLanguage}
            onChange={(e) => onTargetChange(e.target.value)}
            className={selectClasses}
          >
            <option value={SAME_AS_SOURCE}>Same as source</option>
            {LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.name}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </div>
      </div>
    </div>
  );
}
