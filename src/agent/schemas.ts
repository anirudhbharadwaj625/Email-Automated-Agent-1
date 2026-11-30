import { z } from "zod";

export const AssessmentSchema = z.object({
  score: z.number().min(0).max(1),
  category: z.enum(["actionable", "needs_reply", "fyi", "newsletter", "spam"]),
  needsReply: z.boolean(),
  reason: z.string().max(300),
  summary: z.string().max(600),
  actionItems: z.array(z.string().max(200)).max(8),
});

export const TriageSchema = z.object({
  results: z.array(AssessmentSchema.extend({ messageId: z.string() })),
});

export const DigestSchema = z.object({
  headline: z.string().max(300),
  markdown: z.string(),
});

export const ReplyAnalysisSchema = z.object({
  needsReply: z.boolean(),
  tone: z.enum(["formal", "friendly", "brief", "empathetic", "neutral"]),
  keyPoints: z.array(z.string().max(300)).max(10),
  recipientName: z.string().max(100),
  recipientEmail: z.string().max(200),
  suggestedSubject: z.string().max(200),
});

export const DraftSchema = z.object({
  subject: z.string().max(200),
  body: z.string().min(1),
});

export type Assessment = z.infer<typeof AssessmentSchema> & {
  messageId: string;
  threadId?: string;
};
export type Category = Assessment["category"];
export type TriageResult = z.infer<typeof TriageSchema>;
export type DigestResult = z.infer<typeof DigestSchema>;
export type ReplyAnalysis = z.infer<typeof ReplyAnalysisSchema>;
export type DraftResult = z.infer<typeof DraftSchema>;

export const PlanSchema = z.object({
  headline: z.string().max(220),
  blocks: z.array(
    z.object({
      taskId: z.string(),
      minutes: z.number().int().min(15).max(240),
      reason: z.string().max(220),
    })
  ).max(30),
});

export const SummarySchema = z.object({
  markdown: z.string().min(1),
});

export type PlanResult = z.infer<typeof PlanSchema>;
export type SummaryResult = z.infer<typeof SummarySchema>;

export const ComposeSchema = z.object({
  body: z.string().min(1),
});

export type ComposeResult = z.infer<typeof ComposeSchema>;
