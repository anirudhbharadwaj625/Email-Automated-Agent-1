import { randomUUID } from "node:crypto";
import {
  PLANNER_SYSTEM,
  SUMMARY_SYSTEM,
  plannerUserPrompt,
  summaryUserPrompt,
} from "../agent/prompts.js";
import type { LLM } from "../agent/llm.js";
import {
  PlanSchema,
  SummarySchema,
  type PlanResult,
  type SummaryResult,
} from "../agent/schemas.js";
import type { Config } from "../config.js";
import type {
  PlanBlockDoc,
  PlanDoc,
  Store,
  TaskDoc,
  TaskPriority,
} from "../db/mongo.js";
import type { Context } from "../context.js";
import { withRetry } from "../util/retry.js";
import type { CalendarEvent } from "./google-calendar.js";

export interface DayRange {
  key: string;
  from: Date;
  to: Date;
  label: string;
}

export interface TaskInput {
  title: string;
  notes?: string;
  dueAt?: string;
  priority?: TaskPriority;
}

export interface DayData {
  day: DayRange;
  tasks: TaskDoc[];
  finished: TaskDoc[];
  events: CalendarEvent[];
  plan: PlanDoc | null;
}

export function resolveDay(input = "today"): DayRange {
  const now = new Date();
  const value = input.trim().toLowerCase();
  let base = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (value === "tomorrow") {
    base.setDate(base.getDate() + 1);
  } else if (value !== "today" && value !== "") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error('Use "today", "tomorrow", or a date like 2026-11-30.');
    }
    const [year, month, day] = value.split("-").map(Number);
    base = new Date(year, month - 1, day);
    if (Number.isNaN(base.getTime())) throw new Error(`Invalid date "${input}".`);
  }

  const key = [
    base.getFullYear(),
    String(base.getMonth() + 1).padStart(2, "0"),
    String(base.getDate()).padStart(2, "0"),
  ].join("-");
  const to = new Date(base);
  to.setDate(to.getDate() + 1);
  return {
    key,
    from: base,
    to,
    label: base.toLocaleDateString(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
    }),
  };
}

function urgencyText(task: Pick<TaskDoc, "title" | "notes">): string {
  return `${task.title} ${task.notes ?? ""}`.toLowerCase();
}

function inferGooglePriority(task: {
  title: string;
  notes: string;
  dueAt?: Date;
}): TaskPriority {
  if (/urgent|asap|today|deadline|important/.test(urgencyText(task))) return "high";
  if (!task.dueAt) return "normal";
  const hours = (task.dueAt.getTime() - Date.now()) / 3_600_000;
  if (hours < 24) return "high";
  if (hours < 72) return "normal";
  return "low";
}

function priorityScore(task: TaskDoc, now = new Date()): number {
  let score = task.priority === "high" ? 3 : task.priority === "normal" ? 2 : 0.5;
  if (task.dueAt) {
    const hours = (task.dueAt.getTime() - now.getTime()) / 3_600_000;
    if (hours < 0) score += 2;
    else if (hours < 24) score += 1.2;
    else if (hours < 72) score += 0.4;
  }
  if (/urgent|asap|today|deadline|must/.test(urgencyText(task))) score += 0.8;
  return score;
}

function defaultMinutes(task: TaskDoc, cfg: Config): number {
  const base = cfg.PLANNER_TASK_MINUTES;
  const raw = task.priority === "high" ? base * 2 : task.priority === "low" ? base / 2 : base;
  return Math.max(15, Math.min(240, Math.round(raw)));
}

function fallbackReason(task: TaskDoc): string {
  if (task.dueAt && task.dueAt.getTime() < Date.now()) {
    return "Past its due time, so it goes first.";
  }
  if (task.priority === "high") return "Marked high priority.";
  if (task.dueAt) return `Due ${task.dueAt.toLocaleDateString()}.`;
  return "Open work for today.";
}

function parseClock(value: string, day: Date): Date {
  const [hours, minutes] = value.split(":").map(Number);
  const result = new Date(day);
  result.setHours(hours, minutes, 0, 0);
  return result;
}

interface Slot {
  start: Date;
  end: Date;
}

function maxDate(a: Date, b: Date): Date {
  return a.getTime() > b.getTime() ? a : b;
}

function minDate(a: Date, b: Date): Date {
  return a.getTime() < b.getTime() ? a : b;
}

function freeSlots(day: DayRange, cfg: Config, events: CalendarEvent[]): Slot[] {
  const start = parseClock(cfg.PLANNER_WORK_START, day.from);
  const end = parseClock(cfg.PLANNER_WORK_END, day.from);
  if (end <= start) end.setDate(end.getDate() + 1);

  const busy = events
    .filter((event) => !event.allDay)
    .map((event) => ({
      start: maxDate(event.startsAt, start),
      end: minDate(event.endsAt, end),
    }))
    .filter((range) => range.end.getTime() > range.start.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  const slots: Slot[] = [];
  let cursor = new Date(start);
  for (const range of busy) {
    if (range.start.getTime() > cursor.getTime()) {
      slots.push({ start: new Date(cursor), end: new Date(range.start) });
    }
    cursor = maxDate(cursor, range.end);
  }
  if (cursor.getTime() < end.getTime()) {
    slots.push({ start: cursor, end });
  }
  return slots.filter(
    (slot) => slot.end.getTime() - slot.start.getTime() >= 15 * 60_000
  );
}

/** Pull Google Tasks into MongoDB so local priority/done state is preserved. */
export async function refreshTasks(ctx: Context): Promise<TaskDoc[]> {
  const googleTasks = await ctx.googleTasks.list(ctx.cfg.PLANNER_GOOGLE_TASKLIST);
  for (const item of googleTasks) {
    if (item.status === "completed") continue;
    const id = `google:${item.id}`;
    const existing = await ctx.store.getTask(id);
    await ctx.store.upsertTask({
      _id: id,
      title: item.title,
      notes: item.notes,
      dueAt: item.dueAt,
      priority: existing?.priority ?? inferGooglePriority(item),
      status: existing?.status === "done" ? "done" : "open",
      source: "google",
      sourceId: item.id,
      createdAt: existing?.createdAt ?? new Date(),
      completedAt: existing?.completedAt,
    });
  }
  return ctx.store.tasks.find({}).sort({ createdAt: -1 }).toArray();
}

export async function createTask(ctx: Context, input: TaskInput): Promise<TaskDoc> {
  const title = input.title?.trim();
  if (!title) throw new Error("A task title is required.");
  const dueAt = input.dueAt ? new Date(input.dueAt) : undefined;
  if (dueAt && Number.isNaN(dueAt.getTime())) throw new Error("Due date is not valid.");

  const doc: TaskDoc = {
    _id: randomUUID(),
    title,
    notes: input.notes?.slice(0, 1000) ?? "",
    dueAt,
    priority: input.priority ?? "normal",
    status: "open",
    source: "local",
    createdAt: new Date(),
  };
  await ctx.store.upsertTask(doc);
  return doc;
}

export async function completeTask(ctx: Context, id: string): Promise<TaskDoc> {
  const task = await ctx.store.getTask(id);
  if (!task) throw new Error("Task not found.");
  const updated: TaskDoc = { ...task, status: "done", completedAt: new Date() };
  await ctx.store.upsertTask(updated);
  return updated;
}

export async function getDayData(ctx: Context, dateInput?: string): Promise<DayData> {
  const day = resolveDay(dateInput);
  await refreshTasks(ctx);
  const [allTasks, events, plan] = await Promise.all([
    ctx.store.tasks.find({}).toArray(),
    ctx.calendar.listEvents(day.from, day.to),
    ctx.store.plans.findOne({ _id: day.key }),
  ]);
  const now = new Date();

  const tasks = allTasks
    .filter((task) => task.status === "open")
    .sort(
      (a, b) =>
        priorityScore(b, now) - priorityScore(a, now) ||
        (a.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
          (b.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER)
    );
  const finished = allTasks
    .filter(
      (task) =>
        task.status === "done" &&
        task.completedAt &&
        task.completedAt >= day.from &&
        task.completedAt < day.to
    )
    .sort((a, b) => (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0));

  return { day, tasks, finished, events, plan };
}

export async function buildSchedule(ctx: Context, dateInput?: string): Promise<PlanDoc> {
  const data = await getDayData(ctx, dateInput);
  const hints = new Map<string, { minutes: number; reason: string }>();
  let headline = `A calm plan for ${data.day.label}.`;

  if (data.tasks.length) {
    try {
      const structured = ctx.llm.withStructuredOutput(PlanSchema, { name: "daily_plan" });
      const result = (await withRetry<PlanResult>(
        async () =>
          (await structured.invoke([
            { role: "system", content: PLANNER_SYSTEM },
            {
              role: "user",
              content: plannerUserPrompt(
                JSON.stringify(
                  {
                    date: data.day.key,
                    events: data.events.map((event) => ({
                      title: event.title,
                      startsAt: event.startsAt.toISOString(),
                      endsAt: event.endsAt.toISOString(),
                      allDay: event.allDay,
                    })),
                    tasks: data.tasks.map((task) => ({
                      id: task._id,
                      title: task.title,
                      notes: task.notes,
                      priority: task.priority,
                      dueAt: task.dueAt?.toISOString() ?? null,
                    })),
                  },
                  null,
                  2
                )
              ),
            },
          ])) as PlanResult,
        "daily plan"
      ));
      if (result.headline?.trim()) headline = result.headline.trim();
      for (const block of result.blocks ?? []) {
        if (hints.has(block.taskId)) continue;
        hints.set(block.taskId, {
          minutes: Math.max(15, Math.min(240, Math.round(block.minutes))),
          reason: block.reason?.trim() || fallbackReason(data.tasks.find((t) => t._id === block.taskId)!),
        });
      }
    } catch (error) {
      console.warn(`  Planner used simple priority fallback: ${String(error)}`);
    }
  }

  const slots = freeSlots(data.day, ctx.cfg, data.events);
  const blocks: PlanBlockDoc[] = [];
  const unscheduled: string[] = [];

  for (const task of data.tasks) {
    const minutes = hints.get(task._id)?.minutes ?? defaultMinutes(task, ctx.cfg);
    const reason = hints.get(task._id)?.reason ?? fallbackReason(task);
    const index = slots.findIndex(
      (slot) => slot.end.getTime() - slot.start.getTime() >= minutes * 60_000
    );
    if (index < 0) {
      unscheduled.push(task._id);
      continue;
    }
    const slot = slots[index];
    const startsAt = new Date(slot.start);
    const endsAt = new Date(startsAt.getTime() + minutes * 60_000);
    slot.start = endsAt;
    if (slot.end.getTime() - slot.start.getTime() < 15 * 60_000) slots.splice(index, 1);
    blocks.push({
      id: randomUUID(),
      taskId: task._id,
      title: task.title,
      startsAt,
      endsAt,
      priority: task.priority,
      reason,
      source: task.source,
    });
  }

  const plan: PlanDoc = {
    _id: data.day.key,
    date: data.day.key,
    headline,
    blocks,
    unscheduled,
    summary: "",
    updatedAt: new Date(),
  };
  await ctx.store.upsertPlan(plan);
  return plan;
}

function fallbackSummary(data: DayData, plan: PlanDoc): string {
  const lines: string[] = [];
  lines.push("## Finished");
  lines.push(
    data.finished.length
      ? data.finished.map((task) => `- ${task.title}`).join("\n")
      : "- Nothing marked done today."
  );
  lines.push("\n## Still waiting");
  lines.push(
    plan.blocks.length
      ? plan.blocks.map((block) => `- ${block.title} (planned)`).join("\n")
      : "- No tasks were planned."
  );
  if (plan.unscheduled.length) lines.push("\n## First thing tomorrow\n- Start with the tasks that did not fit today.");
  return lines.join("\n");
}

export async function buildEveningSummary(
  ctx: Context,
  dateInput?: string
): Promise<{ date: string; markdown: string; draftId: string }> {
  const data = await getDayData(ctx, dateInput);
  const plan = data.plan ?? (await buildSchedule(ctx, dateInput));
  const titleById = new Map<string, string>([
    ...data.tasks.map((task) => [task._id, task.title] as const),
    ...data.finished.map((task) => [task._id, task.title] as const),
  ]);

  const payload = JSON.stringify(
    {
      date: data.day.key,
      finished: data.finished.map((task) => task.title),
      planned: plan.blocks.map((block) => ({
        title: block.title,
        startsAt: block.startsAt.toISOString(),
        endsAt: block.endsAt.toISOString(),
        addedToCalendar: Boolean(block.calendarEventId),
      })),
      notFitted: plan.unscheduled.map((id) => titleById.get(id) ?? "task"),
      calendarEvents: data.events.map((event) => event.title),
    },
    null,
    2
  );

  let markdown = fallbackSummary(data, plan);
  try {
    const structured = ctx.llm.withStructuredOutput(SummarySchema, {
      name: "evening_summary",
    });
    const result = (await withRetry<SummaryResult>(
      async () =>
        (await structured.invoke([
          { role: "system", content: SUMMARY_SYSTEM },
          { role: "user", content: summaryUserPrompt(payload) },
        ])) as SummaryResult,
      "evening summary"
    ));
    if (result.markdown?.trim()) markdown = result.markdown.trim();
  } catch (error) {
    console.warn(`  Evening summary used plain fallback: ${String(error)}`);
  }

  const draftId = await ctx.gmail.createDraft({
    to: await ctx.gmail.getEmail(),
    subject: `Evening progress — ${data.day.key}`,
    body: markdown,
  });

  await ctx.store.upsertPlan({
    ...plan,
    summary: markdown,
    summaryDraftId: draftId,
    updatedAt: new Date(),
  });

  return { date: data.day.key, markdown, draftId };
}

export async function approveBlock(
  ctx: Context,
  dateInput: string | undefined,
  blockId: string
): Promise<{ eventId: string; htmlLink?: string; alreadyCreated: boolean }> {
  if (!blockId) throw new Error("A schedule block id is required.");
  const day = resolveDay(dateInput);
  const plan = await ctx.store.plans.findOne({ _id: day.key });
  if (!plan) throw new Error("Grow a schedule first.");
  const block = plan.blocks.find((item) => item.id === blockId);
  if (!block) throw new Error("Schedule block not found.");
  if (block.calendarEventId) {
    return { eventId: block.calendarEventId, alreadyCreated: true };
  }

  const created = await ctx.calendar.createEvent({
    title: block.title,
    description: `Planner block (${block.priority} priority). ${block.reason}`,
    startsAt: block.startsAt,
    endsAt: block.endsAt,
  });
  block.calendarEventId = created.id;
  await ctx.store.upsertPlan({ ...plan, updatedAt: new Date() });
  return { eventId: created.id, htmlLink: created.htmlLink, alreadyCreated: false };
}

export async function llmHeadline(ctx: Context, dateInput?: string): Promise<string> {
  const data = await getDayData(ctx, dateInput);
  return data.tasks.length ? `${data.tasks.length} task(s) waiting for a slot.` : "No open tasks right now.";
}

export type PlannerLLM = LLM;
