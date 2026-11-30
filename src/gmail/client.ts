import type { OAuth2Client } from "google-auth-library";
import { google, type gmail_v1 } from "googleapis";

function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value)
    ? value
    : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function buildRawMessage(input: {
  from: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}): string {
  const headers = [
    `From: ${input.from}`,
    `To: ${input.to}`,
    `Subject: ${encodeHeader(input.subject)}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${input.inReplyTo}`] : []),
    ...(input.references ? [`References: ${input.references}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  const message = `${headers.join("\r\n")}\r\n\r\n${input.body.replace(/\r?\n/g, "\r\n")}`;
  return Buffer.from(message, "utf8").toString("base64url");
}

export interface DraftInput {
  to: string;
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
}

/** Consumer Gmail accounts have a low per-minute quota; back off on 429/quota errors. */
async function withQuotaRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!/\b429\b|quota|rate limit|too many requests/i.test(message) || attempt === 3) {
        throw error;
      }
      const wait = [8000, 15000, 30000][attempt];
      console.warn(`  Gmail quota reached; retrying in ${wait / 1000}s`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw lastError;
}

/** Thin wrapper over the Gmail API with only the operations this agent needs. */
export class GmailClient {
  private readonly gmail: gmail_v1.Gmail;
  private cachedEmail?: string;

  constructor(private readonly auth: OAuth2Client) {
    this.gmail = google.gmail({ version: "v1", auth });
  }

  async getEmail(): Promise<string> {
    if (!this.cachedEmail) {
      const { data } = await this.gmail.users.getProfile({ userId: "me" });
      this.cachedEmail = data.emailAddress ?? "me";
    }
    return this.cachedEmail;
  }

  async listThreadIds(query: string, maxResults: number): Promise<string[]> {
    const { data } = await withQuotaRetry(() =>
      this.gmail.users.threads.list({
        userId: "me",
        q: query,
        maxResults,
      })
    );
    return (data.threads ?? []).flatMap((thread) => (thread.id ? [thread.id] : []));
  }

  async getThread(id: string): Promise<gmail_v1.Schema$Thread | null> {
    const { data } = await withQuotaRetry(() =>
      this.gmail.users.threads.get({
        userId: "me",
        id,
        format: "full",
      })
    );
    return data ?? null;
  }

  async getMessage(id: string): Promise<gmail_v1.Schema$Message | null> {
    const { data } = await withQuotaRetry(() =>
      this.gmail.users.messages.get({
        userId: "me",
        id,
        format: "full",
      })
    );
    return data ?? null;
  }

  /** Create a Gmail draft in the reply thread. Never sends. */
  async createDraft(input: DraftInput): Promise<string> {
    const from = await this.getEmail();
    const raw = buildRawMessage({ ...input, from });
    const { data } = await this.gmail.users.drafts.create({
      userId: "me",
      requestBody: {
        message: { raw, ...(input.threadId ? { threadId: input.threadId } : {}) },
      },
    });
    if (!data.id) throw new Error("Gmail did not return a draft id.");
    return data.id;
  }

  /** Send a message to the account owner only (used for reminder digests). */
  async sendToSelf(subject: string, body: string): Promise<string> {
    const email = await this.getEmail();
    const raw = buildRawMessage({ from: email, to: email, subject, body });
    const { data } = await this.gmail.users.messages.send({
      userId: "me",
      requestBody: { raw },
    });
    return data.id ?? "";
  }
}
