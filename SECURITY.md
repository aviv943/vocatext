# Security policy

## Supported versions

VocaText is an actively developed application rather than a released library. Security
fixes are applied to the `main` branch, and deployments should track it.

| Version | Supported |
|---|---|
| `main` | ✅ |
| Older tags | ❌ |

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report privately through GitHub:

1. Go to the [Security tab](https://github.com/aviv943/vocatext/security/advisories).
2. Click **Report a vulnerability**.
3. Describe the issue, how to reproduce it, and the impact you believe it has.

If GitHub private reporting is unavailable to you, open a normal issue containing only
"security report, please make contact" — with no technical detail — and a maintainer
will arrange a private channel.

### What to expect

- **Acknowledgement** within a few days.
- **An assessment** — whether it is reproducible and how severe — after that.
- **A fix** on `main`, with credit in the release notes unless you prefer otherwise.

This is a small volunteer-maintained project, so please read those as good-faith
intentions rather than a contractual SLA.

### Please do

- Give us reasonable time to fix an issue before disclosing it publicly.
- Test only against your own deployment. Do not attack anyone else's instance.
- Include a proof of concept if you have one — it speeds everything up.

## Scope

### In scope

- Exposure of `OPENAI_API_KEY` or any other server-side secret.
- Server-side request forgery, injection, or path traversal in the API routes.
- Bypassing the input validation or rate limiting in `/api/transcribe` and
  `/api/polish`.
- Cross-site scripting through transcription output rendering.
- Anything allowing a third party to spend an operator's OpenAI credits without
  authorisation.
- Dependency vulnerabilities with a demonstrated impact on this app.

### Out of scope

These are known properties of the design, documented rather than hidden:

- **The API routes are unauthenticated.** VocaText has no user model. A public
  deployment without auth in front of it is expected to be abusable — that is why
  [DEPLOYMENT.md](docs/DEPLOYMENT.md#before-you-expose-this-publicly) opens with
  instructions to put protection in front of it. Reports amounting to "an unprotected
  deployment can be used by anyone" describe the documented behaviour.
- **In-memory rate limiting is per-instance.** It does not hold across serverless
  instances or survive cold starts. Documented in
  [ARCHITECTURE.md](docs/ARCHITECTURE.md) and
  [DEPLOYMENT.md](docs/DEPLOYMENT.md#rate-limiting-in-production).
- **`x-forwarded-for` is trusted.** It is client-controllable unless a trusted proxy
  overwrites it. Correct behind Vercel or a properly configured nginx; not on a naked
  origin.
- **The FFmpeg core is loaded from unpkg.** A pinned third-party CDN dependency, called
  out in the [roadmap](README.md#roadmap) as something to remove.
- **There is no Content-Security-Policy.** Deliberate, because WASM instantiation and
  the CDN fetch require specific allowances; explained in
  [CONFIGURATION.md](docs/CONFIGURATION.md#security-headers).
- Findings against a deployment you do not operate.
- Vulnerabilities in the OpenAI API itself — report those to OpenAI.

A report that turns one of the above into a *concrete* exploit — for example, a way to
extract the API key, or to bypass validation entirely — is very much in scope. It is
the general design property that is not.

## For operators

If you run VocaText, your security posture depends mostly on deployment choices:

1. **Set a spending limit** on your OpenAI account. It is the only control that holds
   when everything else fails.
2. **Use a dedicated, revocable API key** for each deployment.
3. **Put authentication in front of the app** if it is publicly reachable — Vercel
   Deployment Protection, basic auth in middleware, or Cloudflare Access.
4. **Tighten the rate limits** and back them with a shared store for multi-instance
   deployments.
5. **Never prefix the key with `NEXT_PUBLIC_`.** That publishes it to every visitor.
6. **Keep dependencies current.** Dependabot is configured in this repo; run
   `npm audit` on your fork too.

The full checklist is in
[DEPLOYMENT.md](docs/DEPLOYMENT.md#post-deploy-checklist).

## If you leak a key

Speed matters more than tidiness:

1. **Revoke it immediately** at
   [platform.openai.com/api-keys](https://platform.openai.com/api-keys).
2. Create a replacement and update your deployment.
3. Check [usage](https://platform.openai.com/usage) for unexpected activity.

Rewriting git history is not sufficient. Assume any key that has been pushed to a
public repository is compromised, even briefly.
