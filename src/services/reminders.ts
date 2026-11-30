import type { Config } from "../config.js";
import type { PendingDoc, Store } from "../db/mongo.js";
import type { GmailClient } from "../gmail/client.js";
import { formatDateTime, formatRelative } from "../util/time.js";
import { notify } from "../util/notify.js";
import { printReminders } from "./render.js";
import { syncInbox, type SyncDeps } from "./sync.js";

/** Refresh overdue flags and return everything still awaiting a reply. */
export async function getReminders(store: Store): Promise<PendingDoc[]> {
  const now = new Date();
  const overdue = await store.pending
    .find({ status: "pending", deadlineAt: { $lt: now } })
    .project({ _id: 1 })
    .toArray();
  if (overdue.length) {
    await store.pending.updateMany(
      { _id: { $in: overdue.map((item) => item._id) } },
      { $set: { status: "overdue" } }
    );
  }
  return store.pending
    .find({ status: { $in: ["pending", "overdue"] } })
    .sort({ score: -1, deadlineAt: 1 })
    .toArray();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll Gmail on an interval; notify when a reply becomes overdue. */
export async function watchReminders(
  deps: SyncDeps,
  intervalMinutes: number
): Promise<never> {
  console.log(`Watching every ${intervalMinutes} minute(s). Press Ctrl+C to stop.\n`);
  let previous = new Set<string>();

  for (;;) {
    try {
      await syncInbox(deps);
      const items = await getReminders(deps.store);
      const current = new Set(items.map((item) => `${item._id}:${item.status}`));
      for (const item of items) {
        const key = `${item._id}:${item.status}`;
        if (item.status === "overdue" && !previous.has(key)) {
          notify("Reply overdue", `${item.fromName}: ${item.subject}`);
        }
      }
      previous = current;
      console.log(`\n[${new Date().toLocaleTimeString()}] ${items.length} pending response(s)`);
      printReminders(items);
    } catch (error) {
      console.warn(`Watch cycle failed: ${String(error)}`);
    }
    await sleep(intervalMinutes * 60_000);
  }
}

/** Compose and send a pending-response digest to the account owner. */
export async function sendReminderDigest(
  gmail: GmailClient,
  store: Store,
  cfg: Config
): Promise<{ total: number; overdue: number }> {
  const items = await getReminders(store);
  const overdueCount = items.filter((item) => item.status === "overdue").length;
  const lines = [
    "Email Agent — Pending responses",
    "",
    items.length
      ? `${items.length} reply/replies waiting (${overdueCount} overdue).`
      : "Nothing is waiting for a reply. Nice work.",
    "",
  ];

  if (items.length) {
    lines.push("REPLIES WAITING");
    for (const item of items) {
      lines.push(
        `- [${item.status === "overdue" ? "OVERDUE" : "DUE"}] ${item.subject} ` +
          `— ${item.fromName} (${formatRelative(item.deadlineAt, new Date())}, ` +
          `${formatDateTime(item.deadlineAt)})`
      );
    }
    lines.push("");
  }

  const important = await store.messages
    .find({
      isUnread: true,
      "importance.score": { $gte: cfg.IMPORTANT_MIN_SCORE },
    })
    .sort({ date: -1 })
    .limit(5)
    .toArray();
  if (important.length) {
    lines.push("TOP IMPORTANT UNREAD");
    for (const message of important) {
      lines.push(`- ${message.subject} — ${message.from}`);
    }
    lines.push("");
  }

  const subject =
    items.length > 0
      ? `Email Agent — ${items.length} repl${items.length === 1 ? "y" : "ies"} waiting`
      : "Email Agent — inbox reminders";
  await gmail.sendToSelf(subject, lines.join("\n"));
  return { total: items.length, overdue: overdueCount };
}
