const store = new Map<string, number[]>();

let lastCleanup = 0;
const CLEANUP_INTERVAL_MS = 60_000;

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
