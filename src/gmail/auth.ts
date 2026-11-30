import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { google } from "googleapis";
import type { Credentials, OAuth2Client } from "google-auth-library";
import { tokenCachePath, type GmailConfig } from "../config.js";

/**
 * One consent covers the mail agent and the daily planner.
 * Calendar writes stay behind an explicit web/CLI click in the planner code.
 */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/tasks.readonly",
];

/** Kept for callers that only need the mail scope name. */
export const GMAIL_SCOPES = GOOGLE_SCOPES;

function missingScopes(cached: Credentials): string[] {
  const granted = new Set(String(cached.scope ?? "").split(/\s+/).filter(Boolean));
  return GOOGLE_SCOPES.filter((scope) => !granted.has(scope));
}

export function makeOAuthClient(cfg: GmailConfig): OAuth2Client {
  return new google.auth.OAuth2(
    cfg.GMAIL_CLIENT_ID,
    cfg.GMAIL_CLIENT_SECRET,
    cfg.GMAIL_REDIRECT_URI
  );
}

async function readCachedTokens(cfg: GmailConfig): Promise<Credentials | null> {
  try {
    const raw = await readFile(tokenCachePath(cfg), "utf8");
    return JSON.parse(raw) as Credentials;
  } catch {
    return null;
  }
}

async function cacheTokens(cfg: GmailConfig, tokens: Credentials): Promise<void> {
  const path = tokenCachePath(cfg);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  console.log(`  Saved OAuth tokens to ${path}`);
}

function openBrowser(url: string): void {
  const command =
    process.platform === "win32"
      ? `start "" "${url}"`
      : process.platform === "darwin"
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  try {
    spawn(command, { shell: true, detached: true, stdio: "ignore" }).unref();
  } catch {
    console.log("  Could not open a browser automatically — paste the URL above manually.");
  }
}

/** Run the OAuth2 loopback consent flow and cache the resulting tokens. */
export async function interactiveLogin(cfg: GmailConfig): Promise<Credentials> {
  const client = makeOAuthClient(cfg);
  const redirect = new URL(cfg.GMAIL_REDIRECT_URI);
  const port = Number(redirect.port || (redirect.protocol === "https:" ? 443 : 80));
  const redirectPath = redirect.pathname;

  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, redirect.hostname, resolve);
  });

  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: GOOGLE_SCOPES,
  });

  console.log("\nOpen this URL in your browser to authorise the agent:\n");
  console.log(authUrl);
  console.log("\nWaiting for the OAuth redirect…\n");
  openBrowser(authUrl);

  let finish: (code: string) => void = () => {};
  const codePromise = new Promise<string>((resolve, reject) => {
    finish = resolve;
    const timeout = setTimeout(
      () => reject(new Error("OAuth login timed out after 5 minutes.")),
      5 * 60_000
    );
    timeout.unref();
    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", cfg.GMAIL_REDIRECT_URI);
      if (url.pathname !== redirectPath) {
        res.writeHead(404).end("Not found");
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      if (error || !code) {
        res.writeHead(400).end(`Authorisation failed: ${error ?? "no code"}`);
        clearTimeout(timeout);
        reject(new Error(`Google authorisation failed: ${error ?? "no code returned"}`));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Authentication complete. You can close this window and return to the CLI.");
      clearTimeout(timeout);
      finish(code);
    });
  });

  try {
    const code = await codePromise;
    const { tokens } = await client.getToken(code);
    if (!tokens) throw new Error("Gmail did not return access tokens.");
    await cacheTokens(cfg, tokens);
    return tokens;
  } finally {
    server.close();
  }
}

/** Return an OAuth client with valid credentials, refreshing or re-login as needed. */
export async function getAuthenticatedClient(cfg: GmailConfig): Promise<OAuth2Client> {
  const client = makeOAuthClient(cfg);
  const cached = await readCachedTokens(cfg);
  const scopesMissing = cached ? missingScopes(cached) : GOOGLE_SCOPES;
  if (!cached) {
    console.log("No cached Google credentials found — starting first-time login.\n");
    client.setCredentials(await interactiveLogin(cfg));
  } else if (scopesMissing.length) {
    console.warn(
      `Google account needs ${scopesMissing.length} new permission(s) for the planner — re-opening consent.\n`
    );
    client.setCredentials(await interactiveLogin(cfg));
  } else {
    client.setCredentials(cached);
    try {
      const accessToken = await client.getAccessToken();
      if (!accessToken.token) throw new Error("empty access token");
    } catch {
      console.warn("Cached Google credentials are invalid or expired — re-authenticating.\n");
      client.setCredentials(await interactiveLogin(cfg));
    }
  }

  client.on("tokens", (tokens) => {
    void cacheTokens(cfg, tokens).catch((error: unknown) => {
      console.warn(`  Could not refresh token cache: ${String(error)}`);
    });
  });
  return client;
}
