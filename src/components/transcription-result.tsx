'use client';

import { useState, useCallback } from 'react';

interface TranscriptionResultProps {
  rawText: string;
  polishedText: string;
  fileName: string;
  onReset: () => void;
}

export function TranscriptionResult({ rawText, polishedText, fileName, onReset }: TranscriptionResultProps) {
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeText = showRaw ? rawText : polishedText;

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(activeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = activeText;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [activeText]);

  const handleDownload = useCallback(() => {
    const baseName = fileName.replace(/\.[^.]+$/, '');
    const suffix = showRaw ? '-raw' : '';
    const blob = new Blob([activeText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${baseName}${suffix}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [activeText, showRaw, fileName]);

  const wordCount = activeText.split(/\s+/).filter(Boolean).length;

  return (
    <div className="w-full space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3">
        {/* View toggle */}
        <div className="flex items-center bg-zinc-900 rounded-lg p-0.5 text-xs">
          <button
            onClick={() => setShowRaw(false)}
            className={`px-3 py-1.5 rounded-md transition-colors ${
              !showRaw ? 'bg-zinc-700/80 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            Polished
          </button>
          <button
            onClick={() => setShowRaw(true)}
            className={`px-3 py-1.5 rounded-md transition-colors ${
              showRaw ? 'bg-zinc-700/80 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            Raw
          </button>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1">
          <button
            onClick={handleCopy}
            title="Copy to clipboard"
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-zinc-400
                       hover:text-zinc-200 rounded-lg hover:bg-zinc-800/80 transition-colors"
          >
            {copied ? (
              <svg className="w-3.5 h-3.5 text-emerald-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
              </svg>
            ) : (
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 0 0-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75"
                />
              </svg>
            )}
            <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            onClick={handleDownload}
            title="Download as text file"
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-zinc-400
                       hover:text-zinc-200 rounded-lg hover:bg-zinc-800/80 transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3"
              />
            </svg>
            <span className="hidden sm:inline">Download</span>
          </button>
        </div>
      </div>

      {/* Text content */}
      <div className="bg-zinc-900/40 rounded-xl border border-zinc-800/60 p-6 max-h-[60vh] overflow-y-auto">
        <div className="text-zinc-200 text-[14px] leading-[1.8] whitespace-pre-wrap font-[var(--font-geist-sans)]">
          {activeText || <span className="text-zinc-600 italic">No content</span>}
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between text-xs text-zinc-600 px-1">
        <span>{wordCount.toLocaleString()} words</span>
        <button
          onClick={onReset}
          className="text-zinc-500 hover:text-zinc-300 transition-colors underline underline-offset-2 decoration-zinc-700"
        >
          New transcription
        </button>
      </div>
    </div>
  );
}
