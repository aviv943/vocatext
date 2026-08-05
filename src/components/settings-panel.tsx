'use client';

import { useState } from 'react';
import { LANGUAGES, AUTO_DETECT, SAME_AS_SOURCE } from '@/lib/constants';
import { TRANSCRIPTION_MODELS } from '@/lib/models';

export interface Settings {
  sourceLanguage: string;
  targetLanguage: string;
  transcriptionModel: string;
  context: string;
  keywords: string;
  focus: string;
}

export const DEFAULT_SETTINGS: Settings = {
  sourceLanguage: AUTO_DETECT,
  targetLanguage: SAME_AS_SOURCE,
  transcriptionModel: 'gpt-transcribe',
  context: '',
  keywords: '',
  focus: '',
};

export function parseList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const selectClass =
  'w-full bg-zinc-900/60 border border-zinc-700/50 rounded-lg px-3 py-2 text-sm ' +
  'text-zinc-200 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500/40';

const labelClass =
  'block text-[10px] font-semibold uppercase tracking-[0.15em] text-zinc-500 mb-1.5';

interface SettingsPanelProps {
  settings: Settings;
  onChange: (settings: Settings) => void;
  disabled?: boolean;
}

export function SettingsPanel({ settings, onChange, disabled }: SettingsPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    onChange({ ...settings, [key]: value });

  const spec = TRANSCRIPTION_MODELS[settings.transcriptionModel];

  return (
    <div className="w-full space-y-4">
      {/* Focus topics: the whole point of batch mode — what are you looking for? */}
      <div>
        <label className={labelClass} htmlFor="focus">
          What are you looking for?
        </label>
        <textarea
          id="focus"
          value={settings.focus}
          onChange={(e) => set('focus', e.target.value)}
          disabled={disabled}
          rows={2}
          placeholder={'e.g. disagreements with my manager\nperformance review feedback'}
          className={`${selectClass} resize-y font-normal`}
        />
        <p className="text-[11px] text-zinc-600 mt-1.5 leading-relaxed">
          One topic per line. Every recording is checked against these and flagged if it
          genuinely discusses one, with a supporting quote. Leave blank to just transcribe.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelClass} htmlFor="model">
            Transcription mode
          </label>
          <select
            id="model"
            value={settings.transcriptionModel}
            onChange={(e) => set('transcriptionModel', e.target.value)}
            disabled={disabled}
            className={selectClass}
          >
            {Object.values(TRANSCRIPTION_MODELS).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          {spec && <p className="text-[11px] text-zinc-600 mt-1.5 leading-relaxed">{spec.hint}</p>}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelClass} htmlFor="src">
              Spoken language
            </label>
            <select
              id="src"
              value={settings.sourceLanguage}
              onChange={(e) => set('sourceLanguage', e.target.value)}
              disabled={disabled}
              className={selectClass}
            >
              <option value={AUTO_DETECT}>Auto-detect</option>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="tgt">
              Output language
            </label>
            <select
              id="tgt"
              value={settings.targetLanguage}
              onChange={(e) => set('targetLanguage', e.target.value)}
              disabled={disabled}
              className={selectClass}
            >
              <option value={SAME_AS_SOURCE}>Same as source</option>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.name}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
      >
        {expanded ? '− Hide' : '+ Show'} accuracy options
      </button>

      {expanded && (
        <div className="space-y-3 pt-1">
          <div>
            <label className={labelClass} htmlFor="context">
              Context
            </label>
            <textarea
              id="context"
              value={settings.context}
              onChange={(e) => set('context', e.target.value)}
              disabled={disabled || (spec ? !spec.supportsPrompt : false)}
              rows={2}
              placeholder="e.g. A one-to-one meeting between an employee and their line manager."
              className={`${selectClass} resize-y disabled:opacity-40`}
            />
            <p className="text-[11px] text-zinc-600 mt-1.5">
              {spec && !spec.supportsPrompt
                ? 'The speaker-labelling model does not accept context.'
                : 'Describe the recording. Helps the model resolve ambiguous audio.'}
            </p>
          </div>

          <div>
            <label className={labelClass} htmlFor="keywords">
              Expected names and terms
            </label>
            <textarea
              id="keywords"
              value={settings.keywords}
              onChange={(e) => set('keywords', e.target.value)}
              disabled={disabled || (spec ? !spec.supportsKeywords : false)}
              rows={2}
              placeholder="Daniela, Kessler, Sprint Retro, Jira"
              className={`${selectClass} resize-y disabled:opacity-40`}
            />
            <p className="text-[11px] text-zinc-600 mt-1.5">
              {spec && !spec.supportsKeywords
                ? 'Only available on the best-accuracy model.'
                : 'Comma-separated. The single biggest lever for getting names spelled right.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
