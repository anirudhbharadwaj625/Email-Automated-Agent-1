import { Annotation } from "@langchain/langgraph";
import type { ParsedThread } from "../services/email-parser.js";
import type { Assessment, DraftResult, ReplyAnalysis } from "./schemas.js";

/** Last-write-wins channel with a stable default, so nodes can read it early. */
function channel<T>(initial: T) {
  return Annotation<T>({
    reducer: (_previous: T, next: T) => next,
    default: () => initial,
  });
}

export interface DigestState {
  sinceMs: number;
  threads: ParsedThread[];
  assessments: Assessment[];
  headline: string;
  markdown: string;
  savedCount: number;
  errors: string[];
}

export const DigestAnnotation = Annotation.Root({
  sinceMs: channel<number>(24 * 3_600_000),
  threads: channel<ParsedThread[]>([]),
  assessments: channel<Assessment[]>([]),
  headline: channel<string>(""),
  markdown: channel<string>(""),
  savedCount: channel<number>(0),
  errors: Annotation<string[]>({
    reducer: (previous: string[], next: string[]) => [...previous, ...next],
    default: () => [],
  }),
});

export interface DraftState {
  target: string;
  userEmail: string;
  thread: ParsedThread | null;
  analysis: ReplyAnalysis | null;
  subject: string;
  body: string;
  gmailDraftId: string | null;
  errors: string[];
}

export const DraftAnnotation = Annotation.Root({
  target: channel<string>(""),
  userEmail: channel<string>(""),
  thread: channel<ParsedThread | null>(null),
  analysis: channel<ReplyAnalysis | null>(null),
  subject: channel<string>(""),
  body: channel<string>(""),
  gmailDraftId: channel<string | null>(null),
  errors: Annotation<string[]>({
    reducer: (previous: string[], next: string[]) => [...previous, ...next],
    default: () => [],
  }),
});

export type DraftGraphResult = DraftState & { draft?: DraftResult };
