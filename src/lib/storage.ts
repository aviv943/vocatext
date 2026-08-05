/**
 * Persistent local storage for transcripts.
 *
 * IndexedDB rather than localStorage: fifteen hour-long transcripts is easily
 * several megabytes, which overruns the ~5 MB localStorage ceiling. Everything
 * stays on this device — nothing is uploaded, and clearing site data deletes it.
 */

export interface AnalysisMatch {
  focus: string;
  relevant: boolean;
  confidence: 'high' | 'medium' | 'low';
  evidence: string;
}

export interface Analysis {
  title: string;
  summary: string;
  topics: string[];
  speakers: string;
  keyPoints: string[];
  sentiment: string;
  matches: AnalysisMatch[];
}

export type RecordingStatus = 'queued' | 'processing' | 'complete' | 'error';

export interface Recording {
  id: string;
  fileName: string;
  fileSize: number;
  createdAt: number;
  updatedAt: number;
  status: RecordingStatus;
  rawText: string;
  polishedText: string;
  speakers: string[];
  truncated: boolean;
  error?: string;
  analysis?: Analysis;
  /** Transcription model actually used, for provenance. */
  model?: string;
}

const DB_NAME = 'vocatext';
const DB_VERSION = 1;
const STORE = 'recordings';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open database.'));
  });

  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = fn(transaction.objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Storage operation failed.'));
      }),
  );
}

export async function saveRecording(recording: Recording): Promise<void> {
  await tx('readwrite', (store) => store.put({ ...recording, updatedAt: Date.now() }));
}

export async function deleteRecording(id: string): Promise<void> {
  await tx('readwrite', (store) => store.delete(id));
}

export async function loadRecordings(): Promise<Recording[]> {
  try {
    const all = await tx<Recording[]>('readonly', (store) => store.getAll());
    return all.sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    console.error('[Storage] Could not load recordings:', err);
    return [];
  }
}

export async function clearAll(): Promise<void> {
  await tx('readwrite', (store) => store.clear());
}

/** Stable id without relying on crypto.randomUUID, which needs a secure context. */
export function newId(): string {
  return `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
