import type { LLM } from "../agent/llm.js";
import { triageThreads } from "../agent/triage.js";
import type { Assessment } from "../agent/schemas.js";
import type { Config } from "../config.js";
import type { Store, MessageDoc } from "../db/mongo.js";
import type { GmailClient } from "../gmail/client.js";
import { parseThread, type ParsedThread } from "./email-parser.js";

export interface SyncResult {
  threads: number;
  newPending: number;
  resolved: number;
  errors: number;
}

export interface SyncDeps {
  gmail: GmailClient;
  store: Store;
  llm: LLM;
  cfg: Config;
}

function isAutomatedSender(email: string): boolean {
  const localPart = email.split("@")[0].toLowerCase();
  return /^(no-?reply|noreply|donotreply|do-not-reply|mailer-daemon|postmaster|notification|notifications|alert|alerts|auto-?reply|bounce)/.test(
    localPart
  );
}

function toDoc(
  message: ParsedThread["latest"],
  importance: Assessment | undefined,
  processedAt: Date
): MessageDoc {
  return {
    _id: message.id,
    threadId: message.threadId,
    ...(message.rfcMessageId ? { rfcMessageId: message.rfcMessageId } : {}),
    from: message.from.name
      ? `${message.from.name} <${message.from.email}>`
      : message.from.email,
    to: message.to.map((address) => address.email),
    subject: message.subject,
    date: message.date,
    labels: message.labels,
    snippet: message.snippet,
    text: message.text,
    isSent: message.isSent,
    isUnread: message.isUnread,
    ...(importance ? { importance } : {}),
    processedAt,
  };
}

/** Pull recent threads, persist messages, score unread mail, and update reminders. */
export async function syncInbox(
  deps: SyncDeps,
  fallbackSinceMs = 24 * 3_600_000,
  ignoreCheckpoint = false
): Promise<SyncResult> {
  const { gmail, store, llm, cfg } = deps;
  const result: SyncResult = { threads: 0, newPending: 0, resolved: 0, errors: 0 };
  const lastSyncAt = await store.getMeta<number>("lastSyncAt");
  const since =
    ignoreCheckpoint || lastSyncAt === undefined
      ? Date.now() - fallbackSinceMs
      : lastSyncAt;
  const maxResults = Math.max(cfg.DIGEST_MAX_THREADS * 2, 100);
  const query = `in:anywhere after:${Math.floor(since / 1000)}`;
  const ids = await gmail.listThreadIds(query, maxResults);
  const userEmail = (await gmail.getEmail()).toLowerCase();
  const incoming: ParsedThread[] = [];

  for (const id of ids) {
    try {
      const raw = await gmail.getThread(id);
      const parsed = raw ? parseThread(raw) : null;
      if (!parsed) continue;

      for (const message of parsed.messages) {
        const prior = await store.getMessage(message.id);
        await store.upsertMessage(toDoc(message, prior?.importance, new Date()));
      }

      // A SENT message as the newest item means you already answered this thread.
      if (parsed.latest.isSent) {
        const closed = await store.pending.updateMany(
          {
            threadId: parsed.threadId,
            status: { $in: ["pending", "overdue", "drafted"] },
          },
          { $set: { status: "done", resolvedAt: new Date(), lastCheckedAt: new Date() } }
        );
        result.resolved += closed.modifiedCount;
      } else if (parsed.latestIncoming) {
        incoming.push(parsed);
      }
      result.threads += 1;
    } catch (error) {
      result.errors += 1;
      console.warn(`  Sync skipped thread ${id}: ${String(error)}`);
    }
  }

  // Re-score unread threads and threads that have never been assessed.
  const toTriage: ParsedThread[] = [];
  for (const thread of incoming) {
    const latest = thread.latestIncoming!;
    const existing = await store.getMessage(latest.id);
    if (latest.isUnread || !existing?.importance) toTriage.push(thread);
  }
  const assessed = await triageThreads(llm, toTriage, cfg);
  const assessmentMap = new Map(assessed.map((item) => [item.messageId, item]));

  for (const thread of incoming) {
    const latest = thread.latestIncoming!;
    const existing = await store.getMessage(latest.id);
    const assessment = assessmentMap.get(latest.id) ?? existing?.importance;

    if (assessment) {
      await store.upsertMessage(toDoc(latest, assessment, existing?.processedAt ?? new Date()));
    }

    if (
      !latest.isMailingList &&
      !isAutomatedSender(latest.from.email) &&
      !latest.from.email.toLowerCase().includes(userEmail) &&
      assessment?.needsReply
    ) {
      const id = `${latest.threadId}:${latest.id}`;
      const existing = await store.pending.findOne({ _id: id });
      if (existing?.status === "done") continue;

      const now = new Date();
      const high = assessment.score >= 0.8;
      const hours = high ? cfg.PENDING_SLA_HIGH_HOURS : cfg.PENDING_SLA_HOURS;
      await store.upsertPending({
        _id: id,
        threadId: latest.threadId,
        messageId: latest.id,
        subject: latest.subject,
        fromName: latest.from.name || latest.from.email,
        fromEmail: latest.from.email,
        score: assessment.score,
        priority: high ? "high" : "normal",
        status: existing?.status === "drafted" ? "drafted" : "pending",
        deadlineAt: existing?.deadlineAt ?? new Date(now.getTime() + hours * 3_600_000),
        createdAt: existing?.createdAt ?? now,
        lastCheckedAt: now,
        ...(existing?.draftId ? { draftId: existing.draftId } : {}),
      });
      result.newPending += 1;
    }
  }

  await store.setMeta("lastSyncAt", Date.now());
  return result;
}
