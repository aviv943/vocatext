'use client';

import { useCallback, useRef, useState } from 'react';
import { ACCEPT_ATTRIBUTE, SUPPORTED_EXTENSIONS, MAX_INPUT_FILE_SIZE } from '@/lib/constants';

interface UploadZoneProps {
  onFileSelect: (file: File) => void;
  disabled?: boolean;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export function UploadZone({ onFileSelect, disabled = false }: UploadZoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const validate = useCallback(
    (file: File) => {
      setError(null);

      if (file.size > MAX_INPUT_FILE_SIZE) {
        setError(`File too large (${formatSize(file.size)}). Maximum is ${formatSize(MAX_INPUT_FILE_SIZE)}.`);
        return;
      }

      const ext = '.' + (file.name.split('.').pop()?.toLowerCase() || '');
      if (!SUPPORTED_EXTENSIONS.includes(ext)) {
        setError(`Unsupported format "${ext}". Accepted: ${SUPPORTED_EXTENSIONS.join(', ')}`);
        return;
      }

      onFileSelect(file);
    },
    [onFileSelect],
  );

  const onDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      if (!disabled) setIsDragging(true);
    },
    [disabled],
  );

  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      if (disabled) return;
      const file = e.dataTransfer.files[0];
      if (file) validate(file);
    },
    [disabled, validate],
  );

  const onClick = useCallback(() => {
    if (!disabled) inputRef.current?.click();
  }, [disabled]);

  const onInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) validate(file);
      if (inputRef.current) inputRef.current.value = '';
    },
    [validate],
  );

  return (
    <div className="w-full">
      <div
        role="button"
        tabIndex={0}
        onClick={onClick}
        onKeyDown={(e) => e.key === 'Enter' && onClick()}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={[
          'relative flex flex-col items-center justify-center',
          'w-full min-h-[260px] p-10',
          'rounded-2xl border-2 border-dashed',
          'transition-all duration-300 cursor-pointer select-none',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
          isDragging
            ? 'border-blue-400/60 bg-blue-500/[0.06] shadow-[0_0_40px_-10px_rgba(96,165,250,0.15)]'
            : 'border-zinc-700/60 hover:border-zinc-500/60 bg-zinc-900/30 hover:bg-zinc-900/50 hover:shadow-[0_0_30px_-10px_rgba(96,165,250,0.08)]',
          disabled ? 'opacity-40 pointer-events-none' : '',
        ].join(' ')}
      >
        <svg
          className={`w-10 h-10 mb-5 transition-colors duration-200 ${
            isDragging ? 'text-blue-400' : 'text-zinc-500'
          }`}
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"
          />
        </svg>

        <p className="text-zinc-300 text-sm font-medium mb-1">
          {isDragging ? 'Drop your file here' : 'Drop your audio or video file here'}
        </p>
        <p className="text-zinc-500 text-xs">or click to browse</p>

        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT_ATTRIBUTE}
          onChange={onInputChange}
          className="hidden"
          disabled={disabled}
        />
      </div>

      {/* Format pills */}
      <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
        {['MP3', 'WAV', 'M4A', 'FLAC', 'OGG', 'MP4', 'MOV', 'WebM', 'MKV'].map((fmt) => (
          <span
            key={fmt}
            className="px-2 py-0.5 rounded bg-zinc-800/50 border border-zinc-700/30
                       text-zinc-500 text-[10px] font-medium tracking-wide"
          >
            {fmt}
          </span>
        ))}
        <span className="text-zinc-600 text-[10px] ml-1">up to 2 GB</span>
      </div>

      {error && (
        <p className="text-red-400/90 text-xs mt-2 text-center">{error}</p>
      )}
    </div>
  );
}
