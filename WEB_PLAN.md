# Web Interface Plan — Fernhollow-style Email Agent

## Decisions (confirmed)

- Visual: adapt the `design.md` night-valley aesthetic with our own lightweight
  canvas particle field. The original gladeye engine chunks/assets are not present,
  so they are not used.
- Screens: Fernhollow-style hero → email dashboard.
- Stack: Express API + vanilla HTML/CSS/JS, **Tailwind CSS** (compiled locally,
  no frontend framework build step), reusing the existing Gmail/Mongo/Groq code.
- Features in UI: unread digest, important emails, pending reminders, draft composer,
  daily planner (tasks, schedule, evening note).

## Files

```
src/context.ts              # shared Context (Gmail + Calendar + Tasks + Mongo + LLM)
src/web/server.ts           # Express API + static file serving
src/planner/service.ts      # rank tasks, fit slots, evening note, explicit approve
src/planner/google-calendar.ts  # read events + one explicit create method
src/planner/google-tasks.ts # read-only Google Tasks wrapper
src/gmail/auth.ts           # one OAuth consent for mail + Calendar + Tasks scopes
src/db/mongo.ts             # planner_tasks + planner_plans collections
web/index.html              # hero + dashboard + planner markup (Tailwind classes)
web/app.js                  # API calls, rendering, interactions, ambient audio
web/valley.js               # animated glowing-flower canvas
web/input.css               # Tailwind v4 source + custom styles
web/styles.css              # generated CSS (build artifact)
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
| POST | `/api/drafts` | `{target, instructions}` → run DraftGraph → save reply draft |
| POST | `/api/drafts/new` | `{to, subject, instructions}` → write a new message → save Gmail draft |
| GET | `/api/planner?date=YYYY-MM-DD` | calendar events, tasks, saved plan for a day |
| POST | `/api/planner/tasks` | `{title, notes, priority, dueAt}` → add a local task |
| POST | `/api/planner/tasks/:id/done` | mark a task done |
| POST | `/api/planner/schedule` | rank + fit tasks around events, store the plan |
| POST | `/api/planner/approve` | `{blockId}` → create one Calendar event for that block |
| POST | `/api/planner/summary` | evening note → show in web + save as Gmail draft |

Safety is unchanged: drafts only; no endpoint sends a reply. Calendar is read-only except
for `/api/planner/approve`, which the UI calls only when the user presses **Add to
Calendar**. Google Tasks are mirrored to MongoDB so local priority/done state survives;
Google Tasks itself is never written to.

## Design mapping

- Black background, cream `#f5efe2`, Antonio display face, Manrope body.
- Hero: wordmark, headline "Grown, not built.", caption, round arrow button that
  enters the dashboard, corner sound toggle (subtle WebAudio drone, muted by default).
- Canvas: glowing point-sprite flowers drifting toward the viewer, cursor repulsion
  and glow, vignette overlay, reduced-motion support.
- Dashboard: stat strip, digest panel (safe Markdown rendering), important list with
  score badges, reminders with overdue states and per-item draft buttons, draft
  composer with result panel (reply form + new-message form sharing one result panel),
  planner section split into three boxes — **1 · Your tasks** (collapsed add-form),
  **2 · Your real calendar** (read-only Google Calendar events), and **3 · Suggested
  plan** (schedule blocks with collapsed reasons, per-block **Add to Calendar**, and
  evening note) — sync button, toast feedback.
- Small `?` tooltips explain each area on hover/focus/tap; they open via an `is-open`
  class because `:focus-within` proved unreliable in browser tests.

## Commands

```
npm run build       # tsc + Tailwind CSS build
npm run web         # start API + UI (http://127.0.0.1:3001 in this project's .env)
```

`WEB_PORT` in `.env` overrides the port (3001 in this project). The web process reuses
the cached Google OAuth token and local MongoDB. A **one-time** re-consent is needed after
adding the Calendar/Tasks scopes: run `npm start -- login` and approve the new permissions.

Planner knobs in `.env`: `PLANNER_WORK_START` / `PLANNER_WORK_END` (working window),
`PLANNER_TASK_MINUTES` (base slot length), `PLANNER_GOOGLE_TASKLIST` (default `@default`). The working window uses your
machine's local time.
