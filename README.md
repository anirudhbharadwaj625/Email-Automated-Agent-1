# Email-Automated-Agent-1

## Email Management Agent (`email-agent`)

A Node.js agent with a CLI and a web interface that manages your Gmail inbox with
LangGraph + Groq + MongoDB:

- **Summarises unread emails** — per-thread triage and a compact Markdown digest.
- **Identifies important emails** — 0–1 importance score, category, reason, action items.
- **Drafts replies** — creates Gmail Drafts for you to review; it never sends a reply.
- **Reminds you about pending responses** — CLI list, background watch with desktop
  notifications, and an optional daily digest sent to your own address.
- **Plans your day** — reads Google Calendar and tasks, builds a schedule, prioritises work,
  and writes an evening progress note as a Gmail draft.

For a plain-language, user's-eye view of the app, see [USER_GUIDE.md](./USER_GUIDE.md).
Technical plans: [PLAN.md](./PLAN.md) (CLI) and [WEB_PLAN.md](./WEB_PLAN.md) (web UI).

## Requirements

- Node.js **20+**
- A running MongoDB server (this machine has MongoDB 8.2 at `D:\tools\mongodb82`,
  listening on `127.0.0.1:27017`) or a MongoDB Atlas connection string
- A [Groq API key](https://console.groq.com/keys)
- A Google Cloud OAuth2 **Desktop app** client with the Gmail, Calendar, and Tasks APIs enabled

## Setup

### 1. Install

```bash
cd email-agent
npm install
cp .env.example .env
```

`.env` is already configured for the local MongoDB at `mongodb://127.0.0.1:27017/`,
your Groq key, and your Gmail OAuth client. If you later switch to Atlas, replace
`MONGODB_URL` with the SRV string — note that this company network blocks the
`mongodb.net` SRV lookup, which is why local MongoDB is used here. Optional knobs
(model, SLA hours, thresholds) are documented inside the file.

### 2. Google Cloud / Google OAuth

1. Open [Google Cloud Console → APIs & Services → Library](https://console.cloud.google.com/apis/library),
   enable the **Gmail API**, **Google Calendar API**, and **Google Tasks API**.
2. Configure the **OAuth consent screen** (External or Internal). If External, add your
   Gmail address as a **Test user** while the app is in testing.
3. Go to **Credentials → Create credentials → OAuth client ID → Desktop app**.
4. Copy the Client ID and Client secret into `.env`.
5. The redirect URI in `.env` defaults to `http://127.0.0.1:5123/oauth2/callback`.
   For Desktop app clients Google accepts loopback redirects without separately
   registering them; if you change it, keep `.env` and the OAuth client in sync.
6. Run `npm start -- login` once after upgrading. The cached token is checked for the
   planner scopes; the consent screen reopens automatically if any are missing.

### 3. Authorise and build

```bash
npm run login     # opens a browser for Gmail consent; tokens are cached locally
npm run build     # compile TypeScript into dist/
npm start -- --help
```

You can also run without building: `npm run dev -- digest`.

## Commands

| Command | What it does |
| --- | --- |
| `email-agent login` | Run/refresh the Gmail OAuth consent flow. |
| `email-agent sync` | Pull threads new since the last checkpoint, score unread mail, open/close pending-response records. |
| `email-agent sync --since 7d` | Re-scan a fixed window, ignoring the checkpoint (useful after changing rules). |
| `email-agent digest --since 24h` | Summarise unread emails from the last window (`30m`, `24h`, `7d`, …). |
| `email-agent important --limit 10` | List important unread emails above `IMPORTANT_MIN_SCORE`. |
| `email-agent draft <messageId>` | Draft a reply to a specific Gmail message and save it in Gmail Drafts. |
| `email-agent draft last` | Draft a reply to the most overdue pending response. |
| `email-agent draft last --instructions "keep it short"` | Include extra guidance for the drafter. |
| `email-agent compose --to someone@example.com --subject "Hello" --instructions "say hi"` | Write a new message to any address and save it as a Gmail draft. |
| `email-agent reminders` | Show replies that are due or overdue. |
| `email-agent reminders --watch --interval 5` | Poll every 5 minutes and notify on newly overdue replies. |
| `email-agent reminders --digest` | Send a reminder digest email to your own Gmail address. |
| `email-agent planner today` | Show today's calendar events, tasks, and saved plan. |
| `email-agent planner add <title>` | Add a local task (`--priority`, `--due`, `--notes`). |
| `email-agent planner done <id>` | Mark a task done. |
| `email-agent planner schedule` | Build a schedule around calendar events. |
| `email-agent planner summary` | Write an evening note and save it as a Gmail draft. |

Message ids are printed by `digest` (as `id:xxxx`) and `important`; they are the Gmail
message ids used by `draft`.

### Suggested daily workflow

```bash
email-agent sync
email-agent digest --since 24h
email-agent important --limit 5
email-agent reminders
email-agent draft last
email-agent planner today
email-agent planner schedule
email-agent planner summary
```

Then open Gmail Drafts, review the generated reply, edit if needed, and send it yourself.
Once you send it, the next `sync` detects the `SENT` message and closes the reminder.

## Web interface

A Fernhollow-inspired dashboard (animated night valley, digest, important mail,
reminders, draft composer, and a daily planner) is included. It reuses the same cached
Google OAuth token, MongoDB database, and Groq model. A one-time re-consent is needed
once for the new Calendar/Tasks scopes.

```bash
npm run build        # compiles TypeScript AND the Tailwind CSS bundle
npm run web          # starts the API + UI (port from WEB_PORT)
```

Open <http://127.0.0.1:3001>, press the round arrow to enter the dashboard, and use
**Sync mail** / **Regrow** to refresh. `WEB_PORT` in `.env` changes the port. The
server binds to loopback only, so it is not exposed to your network. This machine's
`.env` sets `WEB_PORT=3001` because another application occupies port 3000.

The UI exposes these JSON endpoints:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/status` | account, model, last sync, unread/important/pending/draft counts |
| `POST /api/sync` | run an incremental inbox sync |
| `GET /api/digest?since=24h` | generate the Markdown digest (`12h`, `24h`, `7d`, …) |
| `GET /api/important?limit=20` | top scored unread emails from MongoDB |
| `GET /api/reminders` | pending/overdue replies |
| `POST /api/drafts` | `{ "target": "messageId\|last", "instructions": "..." }` → saves a reply draft |
| `POST /api/drafts/new` | `{ "to", "subject", "instructions" }` → writes a new message and saves it as a Gmail draft |
| `GET /api/planner?date=YYYY-MM-DD` | calendar events, tasks, and the saved plan for a day |
| `POST /api/planner/tasks` | `{ "title", "notes", "priority", "dueAt" }` → adds a local task |
| `POST /api/planner/tasks/:id/done` | marks a task done |
| `POST /api/planner/schedule` | builds and stores a day plan around meetings |
| `POST /api/planner/approve` | `{ "blockId" }` → creates one Calendar event for that block |
| `POST /api/planner/summary` | writes the evening note and saves it as a Gmail draft |

Digest results are cached for 10 minutes per time window (the UI labels them
"cached result") to respect Gmail's per-minute quota; **Sync mail** clears the cache.
A 7-day window reads up to `DIGEST_MAX_THREADS` threads and reports the true total in
the headline, e.g. "Showing the 40 most recent of 86 unread thread(s)".

**Drafts only:** no UI control or API route can send an email. Replies, new messages, and
the evening note all go to Gmail Drafts. Calendar events are created only by `POST /api/planner/approve`, which the
UI calls only when you press **Add to Calendar**. The sound toggle is off by default;
it generates a soft local WebAudio drone and sends nothing.

### Scheduling the daily reminder email

- **Windows Task Scheduler**: create a basic task that runs
  `cmd /c "cd /d "D:\DATA BACKUP\New_folder\Agentic AI\email-agent" && npm start -- reminders --digest"`
  daily.
- **macOS/Linux cron**: `0 8 * * * cd /path/to/email-agent && npm start -- reminders --digest`

## How it works

```
CLI (commander) / Web UI (Express)
 ├─ GmailClient (googleapis, OAuth2) ── threads, messages, drafts, self-email
 ├─ DigestGraph  (LangGraph): fetchUnread → assess → summarise → persist
 ├─ DraftGraph   (LangGraph): loadThread → analyse → generate → saveDraft
 └─ ReminderService: sync → pending_responses → list/watch/self-digest
  └─ PlannerService: Calendar + Google Tasks → rank → fit slots → evening note
                    ↕ structured Groq calls (ChatGroq + zod)
                    ↕ MongoDB (messages, pending, digests, drafts, tasks, plans, meta)
```

- **Importance** comes from a structured Groq call per batch of five threads, with light
  heuristics (mailing lists penalised, deadline language and long threads boosted).
- **Pending responses** are created during `sync` when the newest message in a thread is
  from a real person, addressed to you, and the triage says a reply is needed. Automated
  `no-reply` senders and mailing lists are excluded. Deadlines use
  `PENDING_SLA_HIGH_HOURS` (score ≥ 0.8) and `PENDING_SLA_HOURS` (normal).
  They close automatically when a `SENT` reply appears in the thread.
- **Daily planner**: Google Tasks are mirrored into MongoDB on each planner read; local
  tasks live there too. Priority uses high/normal/low plus due time and deadline words.
  Groq suggests durations and plain reasons; a deterministic slot fitter places work
  around calendar events. Even if Groq fails, the fitter still works.
- **Calendar writes** happen only through the explicit **Add to Calendar** action, which
  calls `calendar.events.insert` for one block. Reading uses read-only scopes.
- **Safety**: reply drafts and evening notes are only ever saved via `users.drafts.create`. The only
  outbound `messages.send` path is `reminders --digest`, addressed to your own account.
  Email bodies are treated as untrusted data — the agent does not follow instructions in them.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `MONGODB_URL` | required | MongoDB connection string |
| `MONGODB_DB` | `email_agent` | Database name |
| `GROQ_API_KEY` | required | Groq API key |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Chat model for triage/summaries/drafts (use a model your Groq key has access to) |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` | required | OAuth2 Desktop app credentials |
| `GMAIL_REDIRECT_URI` | `http://127.0.0.1:5123/oauth2/callback` | OAuth loopback redirect |
| `TOKEN_CACHE_PATH` | `~/.email-agent/gmail-token.json` | Where tokens are cached |
| `IMPORTANT_MIN_SCORE` | `0.6` | Importance threshold |
| `PENDING_SLA_HIGH_HOURS` / `PENDING_SLA_HOURS` | `8` / `24` | Reply deadlines |
| `DIGEST_MAX_THREADS` | `40` | Max threads fetched per digest; sync fetches twice this |
| `WEB_PORT` | `3000` (`3001` here) | Port for the web UI / API (`npm run web`) |
| `PLANNER_WORK_START` / `PLANNER_WORK_END` | `09:00` / `18:00` | Working window used by the slot fitter |
| `PLANNER_TASK_MINUTES` | `45` | Base task length (high = 2×, low = ½) |
| `PLANNER_GOOGLE_TASKLIST` | `@default` | Google Tasks list read by the planner |

## Troubleshooting

- **`invalid_grant` / repeated login prompts**: delete the token cache
  (`~/.email-agent/gmail-token.json` by default) and run `email-agent login` again.
- **Gmail 403 "access denied"**: confirm the Gmail API is enabled and your address is a
  test user on the consent screen, or re-consent so the `gmail.modify` scope is granted.
- **No emails in `digest`**: the command intentionally uses `is:unread`; run `important`
  for previously scored mail or widen `--since`.
- **Planner asks for login again**: expected once after adding Calendar/Tasks scopes. Run
  `npm start -- login` and approve the new permissions.
- **Planner shows no tasks**: check that the Tasks API is enabled and that
  `PLANNER_GOOGLE_TASKLIST` points to the right list (`@default` is usual).
- **Groq rate limits**: lower `DIGEST_MAX_THREADS`, or run `sync` less frequently.
- **Type check / build**: `npm run typecheck` and `npm run build` should both be clean.

## License

MIT
