#!/usr/bin/env node
import { Command } from "commander";
import pc from "picocolors";
import { buildDigestGraph } from "./agent/digest-graph.js";
import { buildDraftGraph } from "./agent/draft-graph.js";
import type { DigestState, DraftState } from "./agent/state.js";
import { loadGmailConfig } from "./config.js";
import { openContext, type Context } from "./context.js";
import { interactiveLogin } from "./gmail/auth.js";
import {
  buildEveningSummary,
  buildSchedule,
  completeTask,
  createTask,
  getDayData,
  type DayData,
  type TaskInput,
} from "./planner/service.js";
import { composeNewDraft } from "./services/compose.js";
import { getReminders, sendReminderDigest, watchReminders } from "./services/reminders.js";
import {
  printDigest,
  printDraft,
  printErrors,
  printImportant,
  printReminders,
  printSync,
  section,
} from "./services/render.js";
import { syncInbox } from "./services/sync.js";
import { parseDuration } from "./util/time.js";

async function withContext(fn: (ctx: Context) => Promise<void>): Promise<void> {
  const ctx = await openContext();
  try {
    await fn(ctx);
  } finally {
    await ctx.store.close();
  }
}

async function run(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(pc.red(`\n${label} failed: ${message}`));
    process.exitCode = 1;
  }
}

const program = new Command();

program
  .name("email-agent")
  .description(
    "Email and daily planner agent — summarise mail, draft replies, and plan your day."
  )
  .version("0.1.0")
  .addHelpText(
    "after",
    [
      "",
      "Examples:",
      "  email-agent login",
      "  email-agent sync",
      "  email-agent digest --since 24h",
      "  email-agent important --limit 10",
      "  email-agent draft last",
      "  email-agent compose --to someone@example.com --subject \"Hello\" --instructions \"say hi\"",
      "  email-agent reminders --watch",
      "  email-agent planner today",
      "  email-agent planner add \"Send report\" --priority high",
      "  email-agent planner schedule",
      "  email-agent planner summary",
    ].join("\n")
  );

program
  .command("login")
  .description("Authorise access to Gmail via the OAuth2 consent flow")
  .action(() =>
    run("login", async () => {
      const tokens = await interactiveLogin(loadGmailConfig());
      console.log(
        pc.green(
          `\nGmail authorised (expires: ${
            tokens.expiry_date ? new Date(tokens.expiry_date).toLocaleString() : "unknown"
          }).`
        )
      );
    })
  );

program
  .command("sync")
  .description("Pull recent Gmail threads, score them, and update pending-response state")
  .option("--since <duration>", "re-scan this window instead of using the last checkpoint")
  .action((options: { since?: string }) =>
    run("sync", () =>
      withContext(async (ctx) => {
        const sinceMs = options.since ? parseDuration(options.since) : undefined;
        printSync(
          await syncInbox(
            ctx,
            sinceMs ?? 24 * 3_600_000,
            sinceMs !== undefined
          )
        );
      })
    )
  );

program
  .command("digest")
  .description("Summarise unread emails in a time window")
  .option("--since <duration>", "time window, e.g. 24h, 7d", "24h")
  .action((options: { since: string }) =>
    run("digest", () =>
      withContext(async (ctx) => {
        const sinceMs = parseDuration(options.since);
        section(`Unread digest — last ${options.since}`);
        const result = (await buildDigestGraph(ctx).invoke({ sinceMs })) as DigestState;
        printErrors(result.errors ?? []);
        printDigest(result.headline, result.markdown);
      })
    )
  );

program
  .command("important")
  .description("List important unread emails above the configured score threshold")
  .option("--limit <number>", "maximum number of emails to show", "10")
  .action((options: { limit: string }) =>
    run("important", () =>
      withContext(async (ctx) => {
        const limit = Number.parseInt(options.limit, 10);
        if (!Number.isFinite(limit) || limit <= 0) throw new Error("--limit must be a positive number");
        const messages = await ctx.store.messages
          .find({
            isUnread: true,
            "importance.score": { $gte: ctx.cfg.IMPORTANT_MIN_SCORE },
          })
          .sort({ "importance.score": -1, date: -1 })
          .limit(limit)
          .toArray();
        printImportant(messages);
      })
    )
  );

program
  .command("draft")
  .description("Draft a reply to a Gmail message id (or 'last') and save it in Gmail Drafts")
  .argument("<target>", "Gmail message id, or 'last' for the most overdue reply")
  .option("--instructions <text>", "extra guidance for the draft")
  .action((target: string, options: { instructions?: string }) =>
    run("draft", () =>
      withContext(async (ctx) => {
        const result = (await buildDraftGraph({
          ...ctx,
          instructions: options.instructions,
        }).invoke({
          target,
          userEmail: await ctx.gmail.getEmail(),
        })) as DraftState;
        printErrors(result.errors ?? []);
        if (!result.gmailDraftId) {
          throw new Error("No draft was created. Fix the warnings above and try again.");
        }
        printDraft({
          subject: result.subject,
          to: result.analysis?.recipientEmail ?? "",
          body: result.body,
          draftId: result.gmailDraftId,
        });
      })
    )
  );

program
  .command("compose")
  .description("Write a new message to any address and save it as a Gmail draft")
  .requiredOption("--to <address>", "recipient email address")
  .requiredOption("--subject <text>", "subject line")
  .option("--instructions <text>", "what the message should say", "a short, friendly note")
  .action((options: { to: string; subject: string; instructions: string }) =>
    run("compose", () =>
      withContext(async (ctx) => {
        const result = await composeNewDraft(ctx, options);
        printDraft({
          subject: result.subject,
          to: result.to,
          body: result.body,
          draftId: result.draftId,
        });
      })
    )
  );

program
  .command("reminders")
  .description("Show replies you owe; optionally watch in the background or email yourself")
  .option("--watch", "poll Gmail continuously and notify on overdue replies")
  .option("--digest", "send the reminder digest to your own Gmail address")
  .option("--interval <minutes>", "watch interval in minutes", "5")
  .action((options: { watch?: boolean; digest?: boolean; interval: string }) =>
    run("reminders", () =>
      withContext(async (ctx) => {
        if (options.watch && options.digest) {
          throw new Error("Use either --watch or --digest, not both.");
        }
        if (options.digest) {
          const summary = await sendReminderDigest(ctx.gmail, ctx.store, ctx.cfg);
          console.log(
            pc.green(
              `Sent reminder digest to yourself: ${summary.total} pending, ` +
                `${summary.overdue} overdue.`
            )
          );
          return;
        }
        if (options.watch) {
          const intervalMinutes = Number.parseInt(options.interval, 10);
          if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
            throw new Error("--interval must be a positive number of minutes");
          }
          await watchReminders(ctx, intervalMinutes);
          return;
        }
        printReminders(await getReminders(ctx.store));
      })
    )
  );

function printDay(data: DayData): void {
  console.log(pc.bold(`\n${data.day.label}`));
  console.log(pc.dim(`  ${data.day.key}`));

  console.log(pc.bold("\nCalendar"));
  if (!data.events.length) console.log("  No events.");
  for (const event of data.events) {
    const time = event.allDay
      ? "all day"
      : `${event.startsAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}–${event.endsAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    console.log(`  ${time.padEnd(14)} ${event.title}`);
  }

  console.log(pc.bold("\nOpen tasks"));
  if (!data.tasks.length) console.log("  Nothing open. Nice.");
  for (const task of data.tasks) {
    const due = task.dueAt ? ` · due ${task.dueAt.toLocaleString()}` : "";
    console.log(`  [${task.priority}] ${task.title}${due}  (${task._id})`);
  }

  if (data.plan) {
    console.log(pc.bold(`\n${data.plan.headline}`));
    for (const block of data.plan.blocks) {
      const time = block.startsAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      console.log(`  ${time}  ${block.title}  — ${block.reason}`);
    }
    if (data.plan.summary) {
      console.log(pc.bold("\nEvening note"));
      console.log(data.plan.summary);
    }
  }
  console.log("");
}

const planner = program
  .command("planner")
  .description("Read calendar/tasks, build a daily schedule, and write an evening note");

planner
  .command("today")
  .description("Show today's calendar, tasks, and saved plan")
  .option("--date <date>", "today, tomorrow, or YYYY-MM-DD")
  .action((options: { date?: string }) =>
    run("planner today", () =>
      withContext(async (ctx) => printDay(await getDayData(ctx, options.date)))
    )
  );

planner
  .command("add <title>")
  .description("Add a local task")
  .option("--notes <text>", "short note")
  .option("--due <date>", "due date/time")
  .option("--priority <level>", "high, normal, or low", "normal")
  .action((title: string, options: { notes?: string; due?: string; priority: string }) =>
    run("planner add", () =>
      withContext(async (ctx) => {
        const input: TaskInput = {
          title,
          notes: options.notes,
          dueAt: options.due,
          priority: ["high", "normal", "low"].includes(options.priority)
            ? (options.priority as TaskInput["priority"])
            : "normal",
        };
        const task = await createTask(ctx, input);
        console.log(pc.green(`Added "${task.title}" (${task._id}).`));
      })
    )
  );

planner
  .command("done <id>")
  .description("Mark a task done")
  .action((id: string) =>
    run("planner done", () =>
      withContext(async (ctx) => {
        const task = await completeTask(ctx, id);
        console.log(pc.green(`Done: ${task.title}`));
      })
    )
  );

planner
  .command("schedule")
  .description("Build today's schedule around calendar events")
  .option("--date <date>", "today, tomorrow, or YYYY-MM-DD")
  .action((options: { date?: string }) =>
    run("planner schedule", () =>
      withContext(async (ctx) => {
        const plan = await buildSchedule(ctx, options.date);
        console.log(pc.green(plan.headline));
        for (const block of plan.blocks) {
          const time = block.startsAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          console.log(`  ${time}  ${block.title}  — ${block.reason}`);
        }
        if (!plan.blocks.length) console.log("  No slots found for open tasks.");
      })
    )
  );

planner
  .command("summary")
  .description("Write an evening note and save it as a Gmail draft")
  .option("--date <date>", "today, tomorrow, or YYYY-MM-DD")
  .action((options: { date?: string }) =>
    run("planner summary", () =>
      withContext(async (ctx) => {
        const result = await buildEveningSummary(ctx, options.date);
        console.log(pc.green(`Evening note saved as Gmail draft ${result.draftId}.`));
        console.log(result.markdown);
      })
    )
  );

await program.parseAsync(process.argv);
