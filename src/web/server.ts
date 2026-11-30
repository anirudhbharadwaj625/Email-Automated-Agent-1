import { fileURLToPath } from "node:url";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { buildDigestGraph } from "../agent/digest-graph.js";
import { buildDraftGraph } from "../agent/draft-graph.js";
import type { DigestState, DraftState } from "../agent/state.js";
import { openContext, type Context } from "../context.js";
import type { TaskPriority } from "../db/mongo.js";
import { composeNewDraft } from "../services/compose.js";
import {
  approveBlock,
  buildEveningSummary,
  buildSchedule,
  completeTask,
  createTask,
  getDayData,
} from "../planner/service.js";
import { getReminders } from "../services/reminders.js";
import { syncInbox } from "../services/sync.js";
import { parseDuration } from "../util/time.js";

interface DigestPayload {
  headline: string;
  markdown: string;
  threadCount: number;
  errors: string[];
}

const ctx: Context = await openContext();
const app = express();

// A 7-day digest reads up to 40 threads; cache briefly so Regrow can't exhaust
// Gmail's per-minute quota. Sync clears the cache so fresh mail still shows up.
const DIGEST_CACHE_MS = 10 * 60_000;
const digestCache = new Map<string, { at: number; data: DigestPayload }>();

app.use(express.json({ limit: "32kb" }));
app.use(express.static(fileURLToPath(new URL("../../web/", import.meta.url))));

function route(
  handler: (req: Request, res: Response) => Promise<void>
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}

app.get(
  "/api/status",
  route(async (_req, res) => {
    const [lastSyncAt, unread, important, pending, drafts, tasks] = await Promise.all([
      ctx.store.getMeta<number>("lastSyncAt"),
      ctx.store.messages.countDocuments({ isUnread: true }),
      ctx.store.messages.countDocuments({
        isUnread: true,
        "importance.score": { $gte: ctx.cfg.IMPORTANT_MIN_SCORE },
      }),
      ctx.store.pending.countDocuments({ status: { $in: ["pending", "overdue"] } }),
      ctx.store.drafts.countDocuments({}),
      ctx.store.tasks.countDocuments({ status: "open" }),
    ]);
    res.json({
      account: await ctx.gmail.getEmail(),
      model: ctx.cfg.GROQ_MODEL,
      lastSyncAt: lastSyncAt ?? null,
      unread,
      important,
      pending,
      drafts,
      tasks,
    });
  })
);

app.post(
  "/api/sync",
  route(async (_req, res) => {
    const result = await syncInbox(ctx);
    digestCache.clear();
    res.json(result);
  })
);

app.get(
  "/api/digest",
  route(async (req, res) => {
    const since = String(req.query.since ?? "24h");
    const cached = digestCache.get(since);
    if (cached && Date.now() - cached.at < DIGEST_CACHE_MS) {
      res.json({ ...cached.data, cached: true });
      return;
    }
    const sinceMs = parseDuration(since);
    const result = (await buildDigestGraph(ctx).invoke({ sinceMs })) as DigestState;
    const data: DigestPayload = {
      headline: result.headline,
      markdown: result.markdown,
      threadCount: result.savedCount,
      errors: result.errors ?? [],
    };
    if (!data.errors.length && !data.markdown.startsWith("_Digest generation failed")) {
      digestCache.set(since, { at: Date.now(), data });
    }
    res.json(data);
  })
);

app.get(
  "/api/important",
  route(async (req, res) => {
    const requested = Number.parseInt(String(req.query.limit ?? "20"), 10);
    const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 100) : 20;
    const messages = await ctx.store.messages
      .find({
        isUnread: true,
        "importance.score": { $gte: ctx.cfg.IMPORTANT_MIN_SCORE },
      })
      .project({ text: 0, labels: 0, to: 0, rfcMessageId: 0 })
      .sort({ "importance.score": -1, date: -1 })
      .limit(limit)
      .toArray();
    res.json(messages);
  })
);

app.get(
  "/api/reminders",
  route(async (_req, res) => {
    res.json(await getReminders(ctx.store));
  })
);

app.post(
  "/api/drafts",
  route(async (req, res) => {
    const target = typeof req.body?.target === "string" ? req.body.target.trim() : "";
    if (!target) {
      res.status(400).json({ error: "A message id (or 'last') is required." });
      return;
    }
    const instructions =
      typeof req.body?.instructions === "string"
        ? req.body.instructions.slice(0, 1000)
        : undefined;
    const result = (await buildDraftGraph({ ...ctx, instructions }).invoke({
      target,
      userEmail: await ctx.gmail.getEmail(),
    })) as DraftState;

    if (!result.gmailDraftId) {
      res.status(400).json({
        error: result.errors?.join("; ") || "The agent could not create a draft.",
      });
      return;
    }
    res.json({
      draftId: result.gmailDraftId,
      subject: result.subject,
      to: result.analysis?.recipientEmail ?? "",
      body: result.body,
      warnings: result.errors ?? [],
    });
  })
);

app.post(
  "/api/drafts/new",
  route(async (req, res) => {
    const text = (field: string): string =>
      typeof req.body?.[field] === "string" ? req.body[field].trim() : "";
    res.json(
      await composeNewDraft(ctx, {
        to: text("to"),
        subject: text("subject").slice(0, 200),
        instructions: text("instructions").slice(0, 1000),
      })
    );
  })
);

function dateArg(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

app.get(
  "/api/planner",
  route(async (req, res) => {
    res.json(await getDayData(ctx, dateArg(req.query.date)));
  })
);

app.post(
  "/api/planner/tasks",
  route(async (req, res) => {
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    if (!title) {
      res.status(400).json({ error: "A task title is required." });
      return;
    }
    const allowed: TaskPriority[] = ["high", "normal", "low"];
    const priority: TaskPriority = allowed.includes(req.body?.priority)
      ? req.body.priority
      : "normal";
    const task = await createTask(ctx, {
      title,
      notes: typeof req.body?.notes === "string" ? req.body.notes.slice(0, 1000) : "",
      dueAt: typeof req.body?.dueAt === "string" ? req.body.dueAt : undefined,
      priority,
    });
    res.json(task);
  })
);

app.post(
  "/api/planner/tasks/:id/done",
  route(async (req, res) => {
    res.json(await completeTask(ctx, String(req.params.id)));
  })
);

app.post(
  "/api/planner/schedule",
  route(async (req, res) => {
    res.json(await buildSchedule(ctx, dateArg(req.body?.date)));
  })
);

app.post(
  "/api/planner/approve",
  route(async (req, res) => {
    const blockId = typeof req.body?.blockId === "string" ? req.body.blockId.trim() : "";
    if (!blockId) {
      res.status(400).json({ error: "A schedule block id is required." });
      return;
    }
    res.json(await approveBlock(ctx, dateArg(req.body?.date), blockId));
  })
);

app.post(
  "/api/planner/summary",
  route(async (req, res) => {
    res.json(await buildEveningSummary(ctx, dateArg(req.body?.date)));
  })
);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("[api]", message);
  res.status(500).json({ error: message });
});

const port = Number.parseInt(String(process.env.WEB_PORT ?? "3000"), 10);
const server = app.listen(port, "127.0.0.1", () => {
  console.log(`Email Agent UI running at http://127.0.0.1:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    void ctx.store.close().then(() => process.exit(0));
  });
}
