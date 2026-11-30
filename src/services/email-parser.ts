import type { gmail_v1 } from "googleapis";

export interface MailAddress {
  name: string;
  email: string;
}

export interface ParsedMessage {
  id: string;
  threadId: string;
  rfcMessageId?: string;
  references?: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  date: Date;
  labels: string[];
  snippet: string;
  text: string;
  isSent: boolean;
  isUnread: boolean;
  isMailingList: boolean;
}

export interface ParsedThread {
  threadId: string;
  messages: ParsedMessage[];
  latest: ParsedMessage;
  latestIncoming?: ParsedMessage;
}

function headerMap(payload?: gmail_v1.Schema$MessagePart): Map<string, string> {
  const map = new Map<string, string>();
  for (const header of payload?.headers ?? []) {
    if (header.name && header.value) map.set(header.name.toLowerCase(), header.value);
  }
  return map;
}

export function parseAddressList(raw?: string): MailAddress[] {
  if (!raw) return [];
  const parts = raw.split(/,\s*(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const result: MailAddress[] = [];
  for (const part of parts) {
    const value = part.trim();
    if (!value) continue;
    const bracket = /^(.*?)\s*<([^>]+)>$/.exec(value);
    if (bracket) {
      result.push({
        name: bracket[1].replace(/^"|"$/g, "").trim(),
        email: bracket[2].trim(),
      });
    } else if (value.includes("@")) {
      result.push({ name: "", email: value });
    }
  }
  return result;
}

function decodeBase64Url(data?: string | null): string {
  if (!data) return "";
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export function stripQuotedText(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .+(wrote|sent):\s*$/i.test(line)) break;
    if (/^\s*-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i.test(line)) break;
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function htmlToText(html: string): string {
  const withoutBlocks = html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const withBreaks = withoutBlocks
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n");
  const stripped = withBreaks.replace(/<[^>]+>/g, " ");
  return stripQuotedText(decodeEntities(stripped).replace(/[ \t]+/g, " "));
}

function extractBody(payload?: gmail_v1.Schema$MessagePart): string {
  if (!payload) return "";
  const parts: string[] = [];
  const htmlParts: string[] = [];

  const walk = (part: gmail_v1.Schema$MessagePart): void => {
    if (part.mimeType === "text/plain" && !part.filename && part.body?.data) {
      parts.push(decodeBase64Url(part.body.data));
    } else if (part.mimeType === "text/html" && !part.filename && part.body?.data) {
      htmlParts.push(decodeBase64Url(part.body.data));
    }
    for (const child of part.parts ?? []) walk(child);
  };

  if (payload.mimeType === "text/plain" && payload.body?.data) {
    parts.push(decodeBase64Url(payload.body.data));
  } else if (payload.mimeType === "text/html" && payload.body?.data) {
    htmlParts.push(decodeBase64Url(payload.body.data));
  } else {
    walk(payload);
  }

  if (parts.length) return stripQuotedText(parts.join("\n"));
  if (htmlParts.length) return htmlToText(htmlParts.join("\n"));
  return "";
}

export function parseMessage(message: gmail_v1.Schema$Message): ParsedMessage {
  const headers = headerMap(message.payload);
  const labels = message.labelIds ?? [];
  const dateValue = headers.get("date") ?? "";
  const parsedDate = new Date(dateValue);

  return {
    id: message.id ?? "",
    threadId: message.threadId ?? "",
    rfcMessageId: headers.get("message-id"),
    references: headers.get("references"),
    from: parseAddressList(headers.get("from"))[0] ?? { name: "", email: "unknown" },
    to: parseAddressList(headers.get("to")),
    cc: parseAddressList(headers.get("cc")),
    subject: headers.get("subject") ?? "(no subject)",
    date: Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate,
    labels,
    snippet: message.snippet ?? "",
    text: extractBody(message.payload) || message.snippet || "",
    isSent: labels.includes("SENT"),
    isUnread: labels.includes("UNREAD"),
    isMailingList: headers.has("list-unsubscribe") || headers.has("list-id"),
  };
}

export function parseThread(thread: gmail_v1.Schema$Thread): ParsedThread | null {
  const messages = (thread.messages ?? [])
    .map(parseMessage)
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  if (!messages.length) return null;
  const latest = messages[messages.length - 1];
  const latestIncoming = [...messages].reverse().find((message) => !message.isSent);
  return { threadId: latest.threadId, messages, latest, latestIncoming };
}

export function addressLabel(address: MailAddress): string {
  return address.name || address.email;
}

export function formatAddressList(addresses: MailAddress[], limit = 3): string {
  const labels = addresses.map(addressLabel);
  return labels.length > limit
    ? `${labels.slice(0, limit).join(", ")} +${labels.length - limit}`
    : labels.join(", ");
}
