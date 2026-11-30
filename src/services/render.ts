import pc from "picocolors";
import type { MessageDoc, PendingDoc } from "../db/mongo.js";
import { formatDateTime, formatRelative, truncate } from "../util/time.js";
import type { SyncResult } from "./sync.js";

export function section(title: string): void {
  console.log(`\n${pc.bold(pc.blue(title))}`);
}

export function printDigest(headline: string, markdown: string): void {
  console.log(`\n${pc.bold(headline)}`);
  console.log(markdown);
}

export function printImportant(messages: MessageDoc[]): void {
  if (!messages.length) {
    console.log("\nNo important unread emails above the configured threshold.");
    return;
  }
  section("Important unread emails");
  messages.forEach((message, index) => {
    const score = message.importance?.score.toFixed(2) ?? "?";
    console.log(
      `${pc.bold(`${index + 1}.`)} ${pc.yellow(`[${score}]`)} ${pc.bold(message.subject)}\n` +
        `   ${pc.dim(message.from)} · ${formatDateTime(message.date)}\n` +
        `   ${truncate(message.importance?.reason || message.snippet, 160)}\n` +
        `   ${pc.dim(`id: ${message._id}`)}`
    );
  });
}

export function printReminders(items: PendingDoc[]): void {
  if (!items.length) {
    console.log(pc.green("\nNo pending responses. You're all caught up!"));
    return;
  }
  section("Pending responses");
  for (const item of items) {
    const badge =
      item.status === "overdue"
        ? pc.red("OVERDUE")
        : item.priority === "high"
          ? pc.yellow("DUE SOON")
          : pc.cyan("DUE");
    console.log(
      `${badge.padEnd(16)} ${pc.bold(item.subject)}\n` +
        `  from ${item.fromName} <${item.fromEmail}> · ${formatRelative(item.deadlineAt)} ` +
        `(${formatDateTime(item.deadlineAt)})\n` +
        `  ${pc.dim(`id: ${item.messageId}${item.draftId ? ` · draft: ${item.draftId}` : ""}`)}`
    );
  }
}

export function printDraft(args: {
  subject: string;
  to: string;
  body: string;
  draftId: string | null;
}): void {
  section("Reply draft saved to Gmail Drafts");
  console.log(`${pc.bold("To:")} ${args.to}\n${pc.bold("Subject:")} ${args.subject}`);
  console.log(`\n${args.body}`);
  console.log(pc.dim(`\nGmail draft id: ${args.draftId ?? "unknown"}`));
  console.log(pc.dim("Review and send it from Gmail — the agent never sends replies."));
}

export function printSync(result: SyncResult): void {
  console.log(
    pc.green(
      `Synced ${result.threads} thread(s): ${result.newPending} pending-response ` +
        `record(s) created/updated, ${result.resolved} marked answered` +
        (result.errors ? `, ${result.errors} error(s)` : "") +
        "."
    )
  );
}

export function printErrors(errors: string[]): void {
  for (const error of errors) console.warn(pc.yellow(`Warning: ${error}`));
}
