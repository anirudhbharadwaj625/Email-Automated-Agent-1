# Email Management Agent — Implementation Plan

## Goal

A CLI agent (`email-agent`) that:

1. **Summarises unread emails** — thread-level summaries + an inbox digest.
2. **Identifies important emails** — LLM-scored 0–1 with category and reason.
3. **Drafts replies** — saves drafts to Gmail Drafts for human review.
4. **Reminds about pending responses** — tracks replies you owe, overdue deadlines,
   on-demand CLI list, background watch mode, and an optional daily digest email.

## Stack (confirmed with user)

| Concern        | Choice                                              |
| -------------- | --------------------------------------------------- |
| Runtime        | Node.js 20 + TypeScript (ESM)                       |
| Agent framework| **LangGraph JS** (`@langchain/langgraph`) — `StateGraph` workflows |
| LLM            | **Groq** via `@langchain/groq` (`ChatGroq`)         |
| Email          | **Gmail API** (`googleapis`), OAuth2 personal account |
| Persistence    | **MongoDB** (user provides `MONGODB_URL`)           |
| CLI            | `commander`                                         |
| Schemas        | `zod` (also drives structured LLM output)           |

## Architecture

```
┌────────────────────── CLI (commander) ──────────────────────┐
│  login · sync · digest · important · draft · reminders      │
└──────┬───────────────┬──────────────┬──────────────┬────────┘
       │               │              │              │
  GmailClient      DigestGraph    DraftGraph    ReminderService
  (googleapis)     (LangGraph)    (LangGraph)   (Mongo + Gmail)
       │               │              │              │
       └───────────────┴──────┬───────┴──────────────┘
                              │
                    Groq (ChatGroq, structured output)
                              │
                          MongoDB
```

### LangGraph workflows

**DigestGraph** — `fetchUnread → parse → assessImportance (per-thread, structured LLM)
→ summarise (map-reduce over threads) → persist → render`

**DraftGraph** — `loadThread → analyseThread (needs-reply? tone? key points?)
→ generateDraft → saveToGmailDrafts → persist → render`

State is an `Annotation.Root({...})` object; nodes are pure async functions
sharing state, with error accumulation instead of hard failures.

### Data model (MongoDB, db `email_agent`)

- `messages` — indexed by `_id` (Gmail message id): parsed fields, labels,
  `importance: {score, category, needsReply, reason}`, `summary`,
  `awaitingReply`, `processedAt`.
- `pending_responses` — one doc per reply you owe:
  `{messageId, threadId, subject, fromName, priority, deadlineAt,
  status: pending|overdue|drafted|done, draftId, resolvedAt}`.
  Resolved automatically during `sync` when a `SENT` reply is found in the thread.
- `digests` — stored inbox digests (date, window, markdown content, counts).
- `drafts` — Gmail draft ids + metadata for the `drafts` created by the agent.

### Importance rules (LLM + heuristics)

LLM returns `{score: 0–1, category, needsReply, reason}` per thread.
Categories: `actionable`, `needs_reply`, `fyi`, `newsletter`, `spam`.
Heuristics boost score: direct address (To: only you), mentions of deadline/urgent,
sender in your past-reply contacts; newsletter/list headers penalise.
`important` command lists threads ≥ `IMPORTANT_MIN_SCORE` (default 0.6).

### Pending-response tracking

- During `sync`: threads where the latest message is *from someone else*, addressed
  to you, and `needsReply`/score ≥ threshold → create `pending_responses` with a
  deadline (`PENDING_SLA_HOURS`, default 24h; 8h for high priority).
- During `sync`: if the thread's latest message has label `SENT` → mark `done`.
- `reminders` → prints overdue + due-soon, sorted by priority/deadline.
- `reminders --watch [--interval N]` → poll loop, console output on change
  (uses `node-notifier` if available for desktop toast).
- `reminders --digest` → composes a digest email and **sends it to yourself only**
  (this is the single send path; agent replies are drafts-only).

## Gmail integration

- **OAuth2 desktop flow**: `google.auth.OAuth2` with loopback redirect
  `http://127.0.0.1:5123/oauth2/callback`; local HTTP server captures the code.
  Scopes: `gmail.modify` (read + create drafts + send self-digest).
  Tokens cached at `~/.email-agent/gmail-token.json` (auto-refresh).
- Read: `users.threads.list/get`, `users.messages.list/get`, `users.getProfile`.
- Write: `users.drafts.create` (replies) and `users.messages.send` (self-digest only).
- MIME parsing done in-house: recursive part walk, prefer `text/plain`,
  base64url decode, strip quoted reply blocks (`>` / "On … wrote:").

## CLI surface

```
email-agent login                      # OAuth consent flow
email-agent sync                       # pull new mail, update importance + reminders
email-agent digest [--since 24h]       # summarised unread inbox (runs DigestGraph)
email-agent important [--limit 10]     # top important emails
email-agent draft <messageId>          # draft a reply (runs DraftGraph) → Gmail Drafts
email-agent draft last                 # draft reply to most recent unanswered email
email-agent reminders                  # pending responses: overdue + due soon
email-agent reminders --watch          # background polling
email-agent reminders --digest         # email today's reminders to yourself
```

## Project layout

```
email-agent/
├── PLAN.md · README.md · .env.example · .gitignore
├── package.json · tsconfig.json
└── src/
    ├── index.ts              # CLI entry (commander)
    ├── config.ts             # zod-validated env config
    ├── gmail/
    │   ├── auth.ts           # OAuth2 flow + token cache
    │   └── client.ts         # Gmail API wrapper (threads, messages, drafts, send)
    ├── db/
    │   └── mongo.ts          # connection + typed collections + upserts
    ├── agent/
    │   ├── state.ts          # LangGraph Annotation state types
    │   ├── prompts.ts        # all LLM prompts
    │   ├── schemas.ts        # zod schemas for structured output
    │   ├── digest-graph.ts   # DigestGraph (summarise + importance)
    │   ├── draft-graph.ts    # DraftGraph (reply drafting)
    │   └── llm.ts            # ChatGroq factory
    ├── services/
    │   ├── email-parser.ts   # MIME/text extraction, quote stripping
    │   ├── sync.ts           # ingest + importance + pending-response detection
    │   ├── reminders.ts      # list / watch / daily digest email
    │   └── render.ts         # terminal output (tables, colors)
    └── util/
        ├── time.ts           # "24h"/"7d" duration parsing, deadline maths
        └── notify.ts         # watch-mode notification helper
```

## Build order

1. Scaffold: `package.json`, `tsconfig.json`, `.env.example`, `.gitignore`.
2. `config.ts` (zod env), `util/time.ts`.
3. Gmail: `auth.ts` → `client.ts` → `email-parser.ts`.
4. Mongo: `db/mongo.ts` (collections, upserts, indexes).
5. Agent core: `llm.ts`, `schemas.ts`, `prompts.ts`, `state.ts`.
6. Graphs: `digest-graph.ts`, `draft-graph.ts`.
7. Services: `sync.ts`, `reminders.ts`, `render.ts`, `notify.ts`.
8. CLI wiring: `index.ts` with all commands.
9. README (setup walkthrough: Google Cloud console, Groq key, Mongo URL).
10. `npm install` + `tsc --noEmit` clean build + smoke-test with `--help`.

## Setup prerequisites (user)

- `MONGODB_URL` — provided by user.
- `GROQ_API_KEY` — provided by user.
- Gmail OAuth client (Desktop app) → `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` from
  Google Cloud Console with the Gmail API enabled (README has step-by-step).

## Non-goals / safety

- **No automatic sending of replies** — drafts only (the only outbound email is
  the self-addressed reminder digest the user explicitly requests).
- No attachment handling in v1 (listed but not processed).
- No multi-account support in v1 (single Gmail identity).
