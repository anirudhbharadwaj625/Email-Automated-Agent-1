import { COMPOSE_SYSTEM, composeUserPrompt } from "../agent/prompts.js";
import { ComposeSchema, type ComposeResult } from "../agent/schemas.js";
import type { Context } from "../context.js";
import { withRetry } from "../util/retry.js";

export interface ComposeInput {
  to: string;
  subject: string;
  instructions: string;
}

export interface ComposeOutput extends ComposeInput {
  body: string;
  draftId: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Write a brand-new message to any address and save it as a Gmail draft. Never sends. */
export async function composeNewDraft(
  ctx: Context,
  input: ComposeInput
): Promise<ComposeOutput> {
  const to = input.to?.trim() ?? "";
  const subject = input.subject?.trim() ?? "";
  if (!EMAIL_RE.test(to)) throw new Error("Enter a valid email address.");
  if (!subject) throw new Error("A subject is required.");
  const instructions = input.instructions?.trim() || "A short, friendly note.";

  let body = instructions;
  try {
    const structured = ctx.llm.withStructuredOutput(ComposeSchema, {
      name: "new_message",
    });
    const result = (await withRetry<ComposeResult>(
      async () =>
        (await structured.invoke([
          { role: "system", content: COMPOSE_SYSTEM },
          {
            role: "user",
            content: composeUserPrompt(
              JSON.stringify({ to, subject, instructions }, null, 2)
            ),
          },
        ])) as ComposeResult,
      "new draft"
    ));
    if (result.body?.trim()) body = result.body.trim();
  } catch (error) {
    console.warn(`  New draft used your instructions as the body: ${String(error)}`);
  }

  const draftId = await ctx.gmail.createDraft({ to, subject, body });
  return { to, subject, instructions, body, draftId };
}
