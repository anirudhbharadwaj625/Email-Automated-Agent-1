import { END, START, StateGraph } from "@langchain/langgraph";
import type { Config } from "../config.js";
import type { Store } from "../db/mongo.js";
import type { GmailClient } from "../gmail/client.js";
import { parseThread, type ParsedThread } from "../services/email-parser.js";
import { withRetry } from "../util/retry.js";
import {
  DigestAnnotation,
  type DigestState,
} from "./state.js";
import type { LLM } from "./llm.js";
import { DIGEST_PLAIN_SYSTEM, digestUserPrompt } from "./prompts.js";
import type { Assessment } from "./schemas.js";
import { buildDigestData, triageThreads } from "./triage.js";

export interface DigestDeps {
  llm: LLM;
  gmail: GmailClient;
  store: Store;
  cfg: Config;
}

/** LangGraph: fetch unread -> triage -> write digest -> persist to MongoDB. */
export function buildDigestGraph(deps: DigestDeps) {
  const { llm, gmail, store, cfg } = deps;
  let totalInWindow = 0;

  const fetchUnread = async (state: typeof DigestAnnotation.State) => {
    const cutoff = new Date(Date.now() - state.sinceMs);
    const query = `in:inbox is:unread after:${Math.floor(cutoff.getTime() / 1000)}`;
    // Count the whole window cheaply (ids only), but read only the configured cap.
    const scanLimit = Math.max(cfg.DIGEST_MAX_THREADS * 10, 200);
    const allIds = await gmail.listThreadIds(query, scanLimit);
    totalInWindow = allIds.length;
    const ids = allIds.slice(0, cfg.DIGEST_MAX_THREADS);
    const threads: ParsedThread[] = [];
    const errors: string[] = [];

    for (const id of ids) {
      try {
        const raw = await gmail.getThread(id);
        const parsed = raw ? parseThread(raw) : null;
        if (parsed) threads.push(parsed);
      } catch (error) {
        errors.push(`Could not read thread ${id}: ${String(error)}`);
      }
    }
    return { threads, errors };
  };

  const assess = async (state: typeof DigestAnnotation.State) => {
    // Reuse scores produced by `sync`; only score threads we have never seen.
    const assessments: Assessment[] = [];
    const missing: ParsedThread[] = [];
    for (const thread of state.threads) {
      const stored = await store.getMessage(thread.latest.id);
      if (stored?.importance) {
        assessments.push({
          ...stored.importance,
          messageId: thread.latest.id,
          threadId: thread.threadId,
        });
      } else {
        missing.push(thread);
      }
    }
    assessments.push(...(await triageThreads(llm, missing, cfg)));
    return { assessments };
  };

  const summarise = async (state: typeof DigestAnnotation.State) => {
    if (!state.threads.length) {
      return {
        headline: "Your inbox is clear — nothing unread in this window.",
        markdown: "_No unread emails in this period._",
      };
    }
    // Full input first; if the model returns nothing, retry with fewer threads.
    const attempts = [
      buildDigestData(state.threads, state.assessments),
      buildDigestData(state.threads.slice(0, 20), state.assessments),
    ];
    let markdown = "";
    let lastError = "";
    for (const [index, data] of attempts.entries()) {
      try {
        const response = await withRetry(
          () =>
            llm.invoke(
              [
                { role: "system", content: DIGEST_PLAIN_SYSTEM },
                { role: "user", content: digestUserPrompt(data) },
              ],
              { max_tokens: 8192, reasoning_effort: "low" }
            ),
          `digest summarise attempt ${index + 1}`,
          2
        );
        markdown = String(response.content ?? "").trim();
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (markdown) break;
    }
    if (!markdown) {
      return {
        headline: `${state.threads.length} unread thread(s) in this window`,
        markdown: "_Digest generation failed — try a shorter window and Regrow._",
        errors: [
          lastError || "The AI returned an empty digest even after a shorter retry.",
        ],
      };
    }
    const headline =
      totalInWindow > state.threads.length
        ? `Showing the ${state.threads.length} most recent of ${totalInWindow} unread thread(s)`
        : `${totalInWindow} unread thread(s) in this window`;
    return { headline, markdown };
  };

  const persist = async (state: typeof DigestAnnotation.State) => {
    const now = new Date();
    for (const thread of state.threads) {
      const assessment = state.assessments.find(
        (item) => item.messageId === thread.latest.id
      );
      for (const message of thread.messages) {
        const isLatest = message.id === thread.latest.id;
        await store.upsertMessage({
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
          ...(isLatest && assessment ? { importance: assessment } : {}),
          processedAt: now,
        });
      }
    }
    await store.digests.insertOne({
      date: now,
      sinceMs: state.sinceMs,
      headline: state.headline,
      markdown: state.markdown,
      threadCount: state.threads.length,
    });
    return { savedCount: state.threads.length };
  };

  return new StateGraph(DigestAnnotation)
    .addNode("fetchUnread", fetchUnread)
    .addNode("assess", assess)
    .addNode("summarise", summarise)
    .addNode("persist", persist)
    .addEdge(START, "fetchUnread")
    .addEdge("fetchUnread", "assess")
    .addEdge("assess", "summarise")
    .addEdge("summarise", "persist")
    .addEdge("persist", END)
    .compile();
}

export type DigestGraphResult = DigestState;
