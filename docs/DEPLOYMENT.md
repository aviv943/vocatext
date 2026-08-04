# Deployment

VocaText is a stateless Next.js app with no database and no background jobs, so
deployment is genuinely simple. The parts that need thought are function timeouts,
rate limiting across instances, and — most importantly — not handing your OpenAI
budget to the internet.

- [Before you expose this publicly](#before-you-expose-this-publicly)
- [Vercel](#vercel)
- [Docker](#docker)
- [Node.js on your own server](#nodejs-on-your-own-server)
- [Other platforms](#other-platforms)
- [Environment variables in production](#environment-variables-in-production)
- [Rate limiting in production](#rate-limiting-in-production)
- [Function timeouts](#function-timeouts)
- [Post-deploy checklist](#post-deploy-checklist)

---

## Before you expose this publicly

Read this section before the deploy, not after the bill.

**There is no authentication.** Anyone who can reach `/api/transcribe` and
`/api/polish` can spend your OpenAI credits. The routes are open by design — the app
has no user model — so the protection has to come from you.

At minimum, do all three:

1. **Set a hard spending limit** in your
   [OpenAI billing settings](https://platform.openai.com/settings/organization/limits).
   This is the only backstop that works regardless of what else fails.
2. **Use a dedicated API key** for this deployment, so you can revoke it without
   touching anything else.
3. **Put something in front of the routes.** Options, in rough order of effort:
   - Vercel [Deployment Protection](https://vercel.com/docs/deployment-protection) —
     password or SSO in front of the whole app, one setting, no code.
   - Basic auth in `middleware.ts`.
   - Cloudflare Access, or a WAF rule limiting `/api/*` by IP or rate.
   - Real authentication (NextAuth, Clerk, Auth0) if it is a product rather than a
     personal tool.

Then tighten the built-in limits: reduce the `checkRateLimit` budgets (see
[CONFIGURATION.md](CONFIGURATION.md#rate-limits)) and move them to a shared store
(below).

**A private deployment** — behind SSO, on a VPN, or on localhost — needs none of this.
Know which one you are running.

---

## Vercel

The path of least resistance. Vercel builds Next.js natively, and VocaText needs no
services beyond the app itself.

### One-click

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Faviv943%2Fvocatext&env=OPENAI_API_KEY&envDescription=Your%20OpenAI%20API%20key&envLink=https%3A%2F%2Fplatform.openai.com%2Fapi-keys&project-name=vocatext&repository-name=vocatext)

Clones the repo, prompts for `OPENAI_API_KEY`, builds, and deploys.

### From the CLI

```bash
npm i -g vercel
```

```bash
vercel
```

Add the key, then deploy to production:

```bash
vercel env add OPENAI_API_KEY production
```

```bash
vercel --prod
```

### From the dashboard

Import the GitHub repo, add `OPENAI_API_KEY` under **Settings → Environment
Variables**, and deploy. Framework detection, build command, and output directory all
resolve automatically.

### Vercel specifics worth knowing

- **Function duration.** Both routes declare `maxDuration = 60`. Hobby plans cap
  function duration below that on some runtimes — if you see transcription fail at a
  consistent time on large chunks, this is why. Reduce
  `CHUNK_CONFIG.maxSizeBytes` to 2 MB, or upgrade the plan.
- **Rate limiting is per-instance.** Vercel runs many instances; each keeps its own
  counters. See [below](#rate-limiting-in-production).
- **`x-forwarded-for` is trustworthy** here — Vercel's proxy sets it — so
  `getClientIP()` returns the real client address.
- **Regions.** Put functions near your users, not near OpenAI; the audio upload from
  the browser is the latency-sensitive hop.

---

## Docker

No official image is published — build your own.

Create `Dockerfile` in the project root:

```dockerfile
# ---- deps ----
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---- build ----
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---- runtime ----
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs \
 && adduser  --system --uid 1001 nextjs

COPY --from=builder /app/public       ./public
COPY --from=builder /app/.next        ./.next
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json

USER nextjs
EXPOSE 3000
CMD ["npm", "run", "start"]
```

Build and run:

```bash
docker build -t vocatext .
```

```bash
docker run -p 3000:3000 -e OPENAI_API_KEY=sk-your-key vocatext
```

> **Do not bake the key into the image.** Pass it at runtime with `-e`, or use Docker
> secrets. A key in a layer stays in the layer even if a later layer deletes it.

### docker-compose

```yaml
services:
  vocatext:
    build: .
    ports:
      - "3000:3000"
    environment:
      - OPENAI_API_KEY=${OPENAI_API_KEY}
    restart: unless-stopped
```

```bash
OPENAI_API_KEY=sk-your-key docker compose up -d
```

### Smaller images

For a leaner runtime, add `output: 'standalone'` to `next.config.ts` and copy
`.next/standalone` plus `.next/static` instead of the full `node_modules`. It cuts
image size substantially; it is left out above because it needs a config change that
would otherwise be invisible to someone reading this repo.

---

## Node.js on your own server

```bash
git clone https://github.com/aviv943/vocatext.git && cd vocatext
```

```bash
npm ci && npm run build
```

Provide the key and start:

```bash
OPENAI_API_KEY=sk-your-key npm run start
```

The app listens on port 3000. Override with `PORT=8080`.

### Keeping it alive with systemd

`/etc/systemd/system/vocatext.service`:

```ini
[Unit]
Description=VocaText
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/srv/vocatext
Environment=NODE_ENV=production
EnvironmentFile=/srv/vocatext/.env.production
ExecStart=/usr/bin/npm run start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Put `OPENAI_API_KEY=...` in `/srv/vocatext/.env.production`, then `chmod 600` it and
`chown` it to the service user.

```bash
sudo systemctl enable --now vocatext
```

### nginx reverse proxy

```nginx
server {
    listen 443 ssl http2;
    server_name vocatext.example.com;

    ssl_certificate     /etc/letsencrypt/live/vocatext.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/vocatext.example.com/privkey.pem;

    # Compressed chunks are ~4 MB; leave headroom.
    client_max_body_size 32M;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;

        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Streaming polish must not be buffered, or it arrives all at once.
        proxy_buffering off;
        proxy_cache     off;

        # Transcription of a large chunk can take a while.
        proxy_read_timeout 120s;
    }
}
```

Three lines above are load-bearing and commonly missed:

- **`client_max_body_size 32M`** — the default 1 MB rejects every audio chunk with a
  413.
- **`proxy_buffering off`** — without it, nginx buffers the polish stream and the user
  sees nothing until it completes, defeating the entire point of streaming.
- **`X-Forwarded-For`** — without it, every client shares the `'unknown'` rate-limit
  bucket.

---

## Other platforms

| Platform | Notes |
|---|---|
| **Netlify** | Works via the Next.js runtime. Check the function timeout on your plan — streaming responses need a recent runtime version. |
| **Railway / Render** | Detect Next.js automatically. Long-running containers, so the in-memory rate limiter works properly. |
| **Fly.io** | Use the Dockerfile above. Single-region single-instance keeps rate limiting coherent. |
| **AWS Amplify / Azure Static Web Apps** | Supported, but verify streaming responses pass through the CDN layer un-buffered before committing. |
| **Cloudflare Workers** | Not supported as-is. The OpenAI SDK path and Node runtime assumptions would need reworking. |

The two questions to ask any platform: **does it allow streaming responses**, and
**what is the function timeout**? Everything else about this app is ordinary.

---

## Environment variables in production

Set these through your platform's environment configuration — never commit them.

| Variable | Required | Notes |
|---|---|---|
| `OPENAI_API_KEY` | **Yes** | Use a dedicated, revocable key |
| `TRANSCRIPTION_MODEL` | No | Defaults to `gpt-4o-transcribe` |
| `POLISH_MODEL` | No | Defaults to `gpt-4o-mini` |

Reminders:

- Next.js reads env vars at **startup**. Changing one requires a restart or redeploy.
- Never prefix the key with `NEXT_PUBLIC_` — that publishes it to the browser.
- Rotate the key if it is ever pasted into a log, an issue, or a screenshot.

---

## Rate limiting in production

The built-in limiter ([`src/lib/rate-limit.ts`](../src/lib/rate-limit.ts)) stores
counters in process memory. What that means depends on where you deploy:

| Deployment | Behaviour |
|---|---|
| Single long-running server (Docker, systemd, Railway) | Works as intended |
| Multiple instances behind a load balancer | Each instance counts separately — effective limit is *N × configured* |
| Serverless (Vercel, Netlify) | Same, plus counters reset on cold start |

For real limits, back it with a shared store. The function signature is designed to be
swappable — replace the body of `checkRateLimit` and every call site keeps working.

With [Upstash Redis](https://upstash.com):

```ts
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';

const limiter = new Ratelimit({
  redis: Redis.fromEnv(),
  limiter: Ratelimit.slidingWindow(10, '60 s'),
  analytics: true,
});

export async function checkRateLimit(key: string) {
  const { success, reset } = await limiter.limit(key);
  return { allowed: success, retryAfterMs: Math.max(0, reset - Date.now()) };
}
```

The call sites become `await checkRateLimit(...)`, and the `maxRequests`/`windowMs`
arguments move into the limiter config.

Also verify `getClientIP()` returns something real in your topology. Behind a proxy
that does not set `x-forwarded-for`, every client collapses into one `'unknown'`
bucket and the limiter becomes a global throttle instead of a per-client one.

---

## Function timeouts

Both routes declare:

```ts
export const maxDuration = 60;
```

This is a request to the platform, not a guarantee. Common caps: Vercel Hobby is
lower than 60 s on some runtimes; Netlify's default is 10 s on the free tier;
self-hosted Node has no cap at all.

If transcription fails consistently on larger files at a consistent elapsed time,
the timeout is the cause. Fixes, in order of preference:

1. Lower `CHUNK_CONFIG.maxSizeBytes` to 2 MB — smaller uploads, faster per-request
   turnaround, more granular progress.
2. Switch `TRANSCRIPTION_MODEL` to `gpt-4o-mini-transcribe`, which returns faster.
3. Raise the platform's limit (usually a paid plan).

The polish route rarely hits this, because streaming starts sending bytes almost
immediately.

---

## Post-deploy checklist

```
[ ] OPENAI_API_KEY is set in the platform's env config, not in a committed file
[ ] A spending limit is set on the OpenAI account
[ ] The key is dedicated to this deployment and revocable
[ ] Auth or deployment protection is in front of /api/* (or the deploy is private)
[ ] Rate limits reviewed for your exposure level
[ ] A real file transcribes end to end in the deployed environment
[ ] Polished text streams in progressively (not all at once — check proxy buffering)
[ ] A file over 4 MB compressed transcribes correctly (exercises the chunking path)
[ ] Translation to a non-Latin script renders correctly (exercises stream decoding)
[ ] HTTPS works and HSTS is acceptable for your domain and all subdomains
```

---

Next: [Configuration](CONFIGURATION.md) · [Troubleshooting](TROUBLESHOOTING.md) · [Architecture](ARCHITECTURE.md)
