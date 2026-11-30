import type { Config } from "../config.js";
import type { ParsedThread } from "../services/email-parser.js";
import { withRetry } from "../util/retry.js";
import { truncate } from "../util/time.js";
import type { LLM } from "./llm.js";
import {
  TRIAGE_SYSTEM,
  triageUserPrompt,
  type TriageInput,
} from "./prompts.js";
import { TriageSchema, type Assessment, type TriageResult } from "./schemas.js";

const CHUNK_SIZE = 4;

function clampScore(value: number): number {
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
}

function fallbackAssessment(thread: ParsedThread): Assessment {
  return {
    messageId: thread.latest.id,
    threadId: thread.threadId,
    score: 0.3,
    category: "fyi",
    needsReply: false,
    reason: "Automatic fallback: LLM triage was unavailable for this email.",
    summary: truncate(thread.latest.text || thread.latest.snippet, 240),
    actionItems: [],
  };
}

/** Light heuristic adjustments on top of the LLM score. */
function adjustScore(assessment: Assessment, thread: ParsedThread): number {
  let score = assessment.score;
  const message = thread.latest;
  if (
    message.isMailingList ||
    assessment.category === "newsletter" ||
    assessment.category === "spam"
  ) {
    score -= 0.15;
  }
  if (
    !message.isMailingList &&
    message.to.length <= 2 &&
    /(urgent|asap|deadline|today|by eod|please reply|let me know)/i.test(message.text)
  ) {
    score += 0.08;
  }
  if (thread.messages.length > 3) score += 0.03;
  return clampScore(score);
}

/** Score and summarise threads with structured Groq output, in small batches. */
export async function triageThreads(
  llm: LLM,
  threads: ParsedThread[],
  _cfg: Config
): Promise<Assessment[]> {
  if (!threads.length) return [];
  const structured = llm.withStructuredOutput(TriageSchema, { name: "email_triage" });
  const assessments: Assessment[] = [];

  for (let index = 0; index < threads.length; index += CHUNK_SIZE) {
    const chunk = threads.slice(index, index + CHUNK_SIZE);
    const inputs: TriageInput[] = chunk.map((thread) => ({
      messageId: thread.latest.id,
      from: `${thread.latest.from.name || ""} <${thread.latest.from.email}>`.trim(),
      to: thread.latest.to.map((address) => address.email),
      subject: thread.latest.subject,
      date: thread.latest.date.toISOString(),
      threadLength: thread.messages.length,
      body: truncate(thread.latest.text, 700),
    }));

    try {
      const output = await withRetry<TriageResult>(
        async () => {
          const result = (await structured.invoke([
            { role: "system", content: TRIAGE_SYSTEM },
            { role: "user", content: triageUserPrompt(inputs) },
          ])) as TriageResult;
          if (!Array.isArray(result?.results)) {
            throw new Error("LLM returned a non-array 'results' field");
          }
          return result;
        },
        `triage batch ${index / CHUNK_SIZE + 1}`
      );
      const byId = new Map(output.results.map((item) => [item.messageId, item]));

      for (const thread of chunk) {
        const base = byId.get(thread.latest.id);
        if (!base) {
          assessments.push(fallbackAssessment(thread));
          continue;
        }
        const { messageId: _messageId, ...rest } = base;
        assessments.push({
          ...rest,
          messageId: thread.latest.id,
          threadId: thread.threadId,
          score: adjustScore({ ...rest, messageId: thread.latest.id }, thread),
        });
      }
    } catch (error) {
      console.warn(
        `  Triage failed for batch ${index / CHUNK_SIZE + 1}: ${String(error)}`
      );
      for (const thread of chunk) assessments.push(fallbackAssessment(thread));
    }
  }

  return assessments;
}

/** Compact representation of triaged threads passed to the digest-writing LLM. */
export function buildDigestData(
  threads: ParsedThread[],
  assessments: Assessment[]
): string {
  const byId = new Map(assessments.map((item) => [item.messageId, item]));
  const lines = threads.map((thread) => {
    const assessment = byId.get(thread.latest.id);
    return [
      `id: ${thread.latest.id}`,
      `from: ${thread.latest.from.email}`,
      `subject: ${thread.latest.subject}`,
      `date: ${thread.latest.date.toISOString()}`,
      `score: ${assessment?.score ?? 0}`,
      `category: ${assessment?.category ?? "fyi"}`,
      `needsReply: ${assessment?.needsReply ?? false}`,
      `summary: ${assessment?.summary ?? truncate(thread.latest.text, 200)}`,
      `reason: ${assessment?.reason ?? ""}`,
      `actions: ${(assessment?.actionItems ?? []).join(" | ")}`,
      "",
    ].join("\n");
  });
  return lines.join("\n");
}
