import { END, START, StateGraph } from "@langchain/langgraph";
import type { Config } from "../config.js";
import type { Store } from "../db/mongo.js";
import type { GmailClient } from "../gmail/client.js";
import {
  parseThread,
  addressLabel,
  type ParsedThread,
} from "../services/email-parser.js";
import { withRetry } from "../util/retry.js";
import { DraftAnnotation } from "./state.js";
import type { LLM } from "./llm.js";
import {
  DRAFT_SYSTEM,
  REPLY_ANALYSIS_SYSTEM,
  draftUserPrompt,
  replyAnalysisUserPrompt,
  type ThreadMessageInput,
} from "./prompts.js";
import {
  DraftSchema,
  ReplyAnalysisSchema,
  type DraftResult,
  type ReplyAnalysis,
} from "./schemas.js";

export interface DraftDeps {
  llm: LLM;
  gmail: GmailClient;
  store: Store;
  cfg: Config;
  instructions?: string;
}

type DraftUpdate = Partial<typeof DraftAnnotation.Update>;

function errorUpdate(label: string, error: unknown): DraftUpdate {
  return { errors: [`${label}: ${error instanceof Error ? error.message : String(error)}`] };
}

function threadInputs(thread: ParsedThread, userEmail: string): ThreadMessageInput[] {
  return thread.messages.slice(-6).map((message) => ({
    sender: message.isSent
      ? `Me <${userEmail}>`
      : `${addressLabel(message.from)} <${message.from.email}>`,
    date: message.date.toISOString(),
    body: message.text.slice(0, 2000),
  }));
}

/** LangGraph: resolve target -> analyse thread -> write reply -> save Gmail draft. */
export function buildDraftGraph(deps: DraftDeps) {
  const { llm, gmail, store, instructions } = deps;

  const loadThread = async (state: typeof DraftAnnotation.State): Promise<DraftUpdate> => {
    try {
      let target = state.target;
      if (target.toLowerCase() === "last") {
        const pending = await store.pending
          .find({ status: { $in: ["pending", "overdue"] } })
          .sort({ deadlineAt: 1 })
          .limit(1)
          .toArray();
        if (pending[0]) {
          target = pending[0].messageId;
        } else {
          const recent = await store.messages
            .find({ isSent: false })
            .sort({ date: -1 })
            .limit(1)
            .toArray();
          if (!recent[0]) throw new Error("No unanswered emails found to draft a reply for.");
          target = recent[0]._id;
        }
      }

      const message = await gmail.getMessage(target);
      if (!message?.threadId) throw new Error(`Gmail message "${target}" was not found.`);
      const rawThread = await gmail.getThread(message.threadId);
      const thread = rawThread ? parseThread(rawThread) : null;
      if (!thread) throw new Error(`Thread "${message.threadId}" could not be loaded.`);
      return { thread };
    } catch (error) {
      return errorUpdate("loadThread", error);
    }
  };

  const analyse = async (state: typeof DraftAnnotation.State): Promise<DraftUpdate> => {
    try {
      if (!state.thread) throw new Error("No thread available to analyse.");
      const thread = state.thread;
      const structured = llm.withStructuredOutput(ReplyAnalysisSchema, {
        name: "reply_analysis",
      });
      const analysis = (await withRetry(
        () =>
          structured.invoke([
            { role: "system", content: REPLY_ANALYSIS_SYSTEM },
            {
              role: "user",
              content: replyAnalysisUserPrompt(
                state.userEmail,
                threadInputs(thread, state.userEmail)
              ),
            },
          ]),
        "reply analysis"
      )) as ReplyAnalysis;
      const recipient =
        state.thread.latestIncoming?.from.email ?? state.thread.latest.from.email;
      const subject = analysis?.suggestedSubject || `Re: ${state.thread.latest.subject}`;
      return {
        analysis: {
          ...analysis,
          recipientEmail: analysis?.recipientEmail || recipient,
          recipientName:
            analysis?.recipientName || addressLabel({ name: "", email: recipient }),
        },
        subject: subject.replace(/^(Re:\s*)+/i, "Re: "),
      };
    } catch (error) {
      return errorUpdate("analyse", error);
    }
  };

  const generate = async (state: typeof DraftAnnotation.State): Promise<DraftUpdate> => {
    try {
      if (!state.thread || !state.analysis) throw new Error("Missing thread or reply analysis.");
      const thread = state.thread;
      const analysis = state.analysis;
      const structured = llm.withStructuredOutput(DraftSchema, { name: "reply_draft" });
      const draft = (await withRetry(
        () =>
          structured.invoke([
            { role: "system", content: DRAFT_SYSTEM },
            {
              role: "user",
              content: draftUserPrompt(
                {
                  tone: analysis.tone,
                  recipientName: analysis.recipientName,
                  keyPoints: analysis.keyPoints,
                  subject: state.subject,
                  messages: threadInputs(thread, state.userEmail),
                },
                instructions
              ),
            },
          ]),
        "reply draft"
      )) as DraftResult;
      return { body: draft?.body ?? "", subject: draft?.subject || state.subject };
    } catch (error) {
      return errorUpdate("generate", error);
    }
  };

  const saveDraft = async (state: typeof DraftAnnotation.State): Promise<DraftUpdate> => {
    try {
      if (!state.thread || !state.body.trim()) throw new Error("Draft body is empty.");
      const incoming = state.thread.latestIncoming ?? state.thread.latest;
      const draftId = await gmail.createDraft({
        to: state.analysis?.recipientEmail || incoming.from.email,
        subject: state.subject,
        body: state.body,
        threadId: state.thread.threadId,
        inReplyTo: incoming.rfcMessageId,
        references: state.thread.messages
          .flatMap((message) => (message.rfcMessageId ? [message.rfcMessageId] : []))
          .join(" "),
      });
      await store.drafts.insertOne({
        _id: draftId,
        threadId: state.thread.threadId,
        messageId: incoming.id,
        subject: state.subject,
        to: state.analysis?.recipientEmail || incoming.from.email,
        body: state.body,
        createdAt: new Date(),
      });
      await store.pending.updateMany(
        { threadId: state.thread.threadId, status: { $in: ["pending", "overdue"] } },
        { $set: { status: "drafted", draftId, lastCheckedAt: new Date() } }
      );
      return { gmailDraftId: draftId };
    } catch (error) {
      return errorUpdate("saveDraft", error);
    }
  };

  return new StateGraph(DraftAnnotation)
    .addNode("loadThread", loadThread)
    .addNode("analyse", analyse)
    .addNode("generate", generate)
    .addNode("saveDraft", saveDraft)
    .addEdge(START, "loadThread")
    .addEdge("loadThread", "analyse")
    .addEdge("analyse", "generate")
    .addEdge("generate", "saveDraft")
    .addEdge("saveDraft", END)
    .compile();
}
