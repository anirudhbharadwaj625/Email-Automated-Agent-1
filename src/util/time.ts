const DURATION_RE = /^(\d+(?:\.\d+)?)\s*(s|m|h|d|w)$/i;
const UNITS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/** Parse a CLI duration like "24h", "7d", "30m" into milliseconds. */
export function parseDuration(input: string): number {
  const match = DURATION_RE.exec(input.trim());
  if (!match) {
    throw new Error(`Invalid duration "${input}". Examples: 30m, 24h, 7d, 2w.`);
  }
  return Number(match[1]) * UNITS[match[2].toLowerCase()];
}

export function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 3_600_000);
}

/** Human readable "in 3h" / "2h overdue" / "just now". */
export function formatRelative(date: Date, now = new Date()): string {
  const deltaMs = date.getTime() - now.getTime();
  const abs = Math.abs(deltaMs);
  if (abs < 60_000) return "just now";
  const minutes = Math.floor(abs / 60_000);
  if (minutes < 60) return deltaMs >= 0 ? `in ${minutes}m` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return deltaMs >= 0 ? `in ${hours}h` : `${hours}h overdue`;
  const days = Math.floor(hours / 24);
  return deltaMs >= 0 ? `in ${days}d` : `${days}d overdue`;
}

export function formatDateTime(date: Date): string {
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}
