const store = new Map<string, number[]>();

let lastCleanup = 0;
const CLEANUP_INTERVAL_MS = 60_000;

/**
 * VocaText is designed to run locally against your own API key, where the only
 * request source is you. A tight limit there is pure downside: batch-processing
 * fifteen recordings can legitimately fire dozens of requests a minute, and
 * throttling yourself mid-batch just fails the job.
 *
 * So the defaults are generous, and both are env-overridable. Lower them if you
 * expose this deployment to anyone else.
 */
const DEFAULT_TRANSCRIBE_PER_MIN = 120;
const DEFAULT_POLISH_PER_MIN = 120;

function limitFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function transcribeLimit(): number {
  return limitFromEnv('RATE_LIMIT_TRANSCRIBE_PER_MIN', DEFAULT_TRANSCRIBE_PER_MIN);
}

export function polishLimit(): number {
  return limitFromEnv('RATE_LIMIT_POLISH_PER_MIN', DEFAULT_POLISH_PER_MIN);
}

function cleanupStaleEntries(windowMs: number) {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = now;
  for (const [key, timestamps] of store) {
    if (timestamps[timestamps.length - 1] < now - windowMs) {
      store.delete(key);
    }
  }
}

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
): { allowed: boolean; retryAfterMs: number } {
  cleanupStaleEntries(windowMs);

  const now = Date.now();
  const timestamps = store.get(key) ?? [];
  const valid = timestamps.filter((t) => now - t < windowMs);

  if (valid.length >= maxRequests) {
    const retryAfterMs = valid[0] + windowMs - now;
    store.set(key, valid);
    return { allowed: false, retryAfterMs };
  }

  valid.push(now);
  store.set(key, valid);
  return { allowed: true, retryAfterMs: 0 };
}

export function getClientIP(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return request.headers.get('x-real-ip') ?? 'unknown';
}
