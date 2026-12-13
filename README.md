# NexusPro Chatbot

A full-stack, multi-functional AI assistant platform: streaming chat, voice, image generation,
image analysis, video generation, live web research, an AI app/website builder, persistent memory,
accounts and admin diagnostics.

- **Frontend:** React 18 + Vite (single-page app, dark/light themes, mobile-first responsive layout)
- **Backend:** Node.js + Express (server-side provider calls, SSE streaming, sessions, rate limits)
- **Storage:** built-in durable JSON store, or Supabase Postgres when configured
- **AI:** Groq (chat, vision, Whisper speech-to-text, PlayAI text-to-speech), keyless image generation,
  fal.ai video generation, Tavily/Brave/SerpAPI/DuckDuckGo web research

## Quick start

```bash
npm install
cp .env.example .env      # optional: add keys for the features you want
npm run build             # build the client into client/dist
npm start                 # http://localhost:3000
```

`npm test` runs the end-to-end API regression suite (17 checks) against a temporary data
directory with deterministic mock providers, so it needs no network or API keys.

## Features

| Area | What works |
| --- | --- |
| Chat | Streaming answers, modes (general, academic, code, math, faith, writing, builder), markdown + code rendering, copy/edit/regenerate/continue, attachments (images and text/code files) |
| History | Auto-saved conversations, rename, delete, search, resume, shareable read-only links, per-account isolation |
| Memory | User-controlled memory with list/edit/delete/clear, optional automatic memory extraction from chats |
| Voice | Microphone capture, Whisper transcription, spoken replies via PlayAI, voice selection, hands-free loop, mute/stop |
| Images | Text-to-image with styles and aspect ratios, prompt enhancement, gallery, download, delete, 6 images/day free allowance |
| Video | Text-to-video and image-to-video, 5–30 s per clip, 4 minutes per week tracked and reset weekly, progress polling, download |
| Research | Live search with citations and clickable sources, clearly labelled retrieval time and unverifiable content |
| Builder | Dedicated coding/architecture mode producing project structures, schemas, API and deployment plans |
| Accounts | Email + password signup/login, guest sessions, verification and password-reset tokens, profile edits, data export, account deletion |
| Ops | `/api/health`, `/api/diagnostics` with per-subsystem status, cause, action and auto-repairability |

## Environment variables

All values are server-side only; nothing secret is shipped to the browser.
Configure them in **AppJet Settings → Environment variables** (or `.env` locally).

| Variable | Required | Purpose / behaviour without it |
| --- | --- | --- |
| `GROQ_API_KEY` | **Required for chat, voice, vision** | Language model, Whisper transcription, PlayAI speech. Without it the UI reports the missing key and chat/voice are unavailable. Free key: <https://console.groq.com/keys> |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Optional | Postgres storage for accounts, conversations, memories and media records across restarts and devices. Without them the app uses its local JSON store (single instance, cleared when the container is replaced). |
| `VIDEO_PROVIDER_API_KEY` (or `FAL_KEY`) | Required for video | fal.ai queue API. Without it the video studio reports "not configured" instead of faking output. |
| `IMAGE_PROVIDER_API_KEY` | Optional | Any OpenAI-compatible image endpoint (`IMAGE_BASE_URL`, `IMAGE_MODEL`). Without it keyless Pollinations is used. |
| `TAVILY_API_KEY` / `BRAVE_SEARCH_API_KEY` / `SERPAPI_API_KEY` | Optional | Higher-quality research sources. Without them DuckDuckGo + Wikipedia are used. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Optional | Verification and password-reset email. Without it tokens are still issued and surfaced to the account owner in-app. |
| `ADMIN_EMAILS` | Optional | Comma-separated emails granted the admin role. |
| `IMAGE_DAILY_LIMIT`, `VIDEO_WEEKLY_SECONDS`, `MESSAGE_DAILY_LIMIT` | Optional | Usage allowances (defaults: 6, 240, 400). |
| `DEV_MOCK_PROVIDERS` | Tests only | Deterministic offline providers used by `npm test`. Never enable in production. |

`PORT` is supplied by the host; the server binds `0.0.0.0`.

## API surface

```
POST   /api/auth/signup | login | logout | guest        GET /api/auth/me
POST   /api/auth/verify-email | forgot-password | reset-password
PATCH  /api/auth/profile          DELETE /api/auth/account      GET /api/auth/export

GET    /api/conversations        POST /api/conversations
GET    /api/conversations/:id    PATCH/DELETE /api/conversations/:id
POST   /api/conversations/:id/share   DELETE /api/conversations/:id/share
GET    /api/share/:shareId       GET /api/usage

POST   /api/chat (SSE stream)    POST /api/research
GET    /api/memories             POST /api/memories   PATCH/DELETE /api/memories/:id   DELETE /api/memories

GET    /api/images/options       GET /api/images   POST /api/images/generate   DELETE /api/images/:id
GET    /api/videos               POST /api/videos  GET /api/videos/:id         DELETE /api/videos/:id
GET    /api/voice/voices         POST /api/voice/transcribe   POST /api/voice/speak

GET    /api/health               GET /api/diagnostics
```

## Deployment

`Dockerfile` is a multi-stage Alpine build (build → production image, non-root UID 10001, port 3000).
The container serves the built SPA and the API from the same origin, so cookies and streaming need no
extra CORS or proxy configuration.

## Known limitations

- The local JSON store is per-container: without Supabase, data is lost when the container is replaced
  (AppJet Free plan has no persistent disk).
- Voice uses record → transcribe → answer → speak (fast, but not a single WebSocket duplex stream).
  The provider layer is modular so a real-time speech provider can be added.
- Video generation requires a paid-capable fal.ai key; image generation quality depends on the
  configured image provider.
- Provider quotas (Groq/fal.ai free tiers) are external and surface as explicit errors in Diagnostics.
