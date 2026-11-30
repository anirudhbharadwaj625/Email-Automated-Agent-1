# Web Interface Plan — Fernhollow-style Email Agent

## Decisions (confirmed)

- Visual: adapt the `design.md` night-valley aesthetic with our own lightweight
  canvas particle field. The original gladeye engine chunks/assets are not present,
  so they are not used.
- Screens: Fernhollow-style hero → email dashboard.
- Stack: Express API + vanilla HTML/CSS/JS, **Tailwind CSS** (compiled locally,
  no frontend framework build step), reusing the existing Gmail/Mongo/Groq code.
- Features in UI: unread digest, important emails, pending reminders, draft composer.

## Files

```
src/context.ts         # shared Context (Gmail + Mongo + LLM), extracted from CLI
src/web/server.ts      # Express API + static file serving
web/index.html         # hero + dashboard markup (Tailwind classes)
web/app.js             # API calls, rendering, interactions, ambient audio
web/valley.js          # animated glowing-flower canvas
web/input.css          # Tailwind v4 source + custom styles
web/styles.css         # generated CSS (build artifact)
WEB_PLAN.md
```

## API (all JSON, errors as { error: string })

| Method | Route | Action |
| --- | --- | --- |
| GET | `/api/status` | last sync, unread/important/pending/draft counts |
| POST | `/api/sync` | run `syncInbox` |
| GET | `/api/digest?since=24h` | run DigestGraph, return headline + Markdown |
| GET | `/api/important?limit=20` | scored unread emails from MongoDB |
| GET | `/api/reminders` | pending/overdue replies |
| POST | `/api/drafts` | `{target, instructions}` → run DraftGraph → save Gmail draft |

Safety is unchanged: drafts only; no endpoint sends a reply.

## Design mapping

- Black background, cream `#f5efe2`, Antonio display face, Manrope body.
- Hero: wordmark, headline "Grown, not built.", caption, round arrow button that
  enters the dashboard, corner sound toggle (subtle WebAudio drone, muted by default).
- Canvas: glowing point-sprite flowers drifting toward the viewer, cursor repulsion
  and glow, vignette overlay, reduced-motion support.
- Dashboard: stat strip, digest panel (safe Markdown rendering), important list with
  score badges, reminders with overdue states and per-item draft buttons, draft
  composer with result panel, sync button, toast feedback.

## Commands

```
npm run build       # tsc + Tailwind CSS build
npm run web         # start API + UI (http://127.0.0.1:3001 in this project's .env)
```

`WEB_PORT` in `.env` overrides the port. The web process reuses the cached Gmail
OAuth token and local MongoDB; no second login is needed.
