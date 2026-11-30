import { config as loadDotenv } from "dotenv";
import { homedir } from "node:os";
import { z } from "zod";

loadDotenv({ quiet: true });

const GmailEnvSchema = z.object({
  GMAIL_CLIENT_ID: z.string().min(1, "GMAIL_CLIENT_ID is required"),
  GMAIL_CLIENT_SECRET: z.string().min(1, "GMAIL_CLIENT_SECRET is required"),
  GMAIL_REDIRECT_URI: z
    .string()
    .url()
    .default("http://127.0.0.1:5123/oauth2/callback"),
  TOKEN_CACHE_PATH: z.string().optional(),
});

const EnvSchema = GmailEnvSchema.extend({
  MONGODB_URL: z.string().min(1, "MONGODB_URL is required"),
  MONGODB_DB: z.string().default("email_agent"),
  GROQ_API_KEY: z.string().min(1, "GROQ_API_KEY is required"),
  GROQ_MODEL: z.string().default("openai/gpt-oss-20b"),
  IMPORTANT_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.6),
  PENDING_SLA_HIGH_HOURS: z.coerce.number().positive().default(8),
  PENDING_SLA_HOURS: z.coerce.number().positive().default(24),
  DIGEST_MAX_THREADS: z.coerce.number().int().positive().default(40),
  PLANNER_WORK_START: z.string().regex(/^\d{2}:\d{2}$/).default("09:00"),
  PLANNER_WORK_END: z.string().regex(/^\d{2}:\d{2}$/).default("18:00"),
  PLANNER_TASK_MINUTES: z.coerce.number().int().min(15).max(240).default(45),
  PLANNER_GOOGLE_TASKLIST: z.string().min(1).default("@default"),
});

export type GmailConfig = z.infer<typeof GmailEnvSchema>;
export type Config = z.infer<typeof EnvSchema>;

let cachedConfig: Config | undefined;
let cachedGmailConfig: GmailConfig | undefined;

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
}

export function loadConfig(): Config {
  if (cachedConfig) return cachedConfig;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(
      `Invalid or missing configuration in .env:\n${formatIssues(parsed.error)}\n\n` +
        `Copy .env.example to .env and fill in the values.`
    );
  }
  cachedConfig = parsed.data;
  return cachedConfig;
}

/** Login only needs Gmail credentials, not Mongo/Groq. */
export function loadGmailConfig(): GmailConfig {
  if (cachedGmailConfig) return cachedGmailConfig;
  const parsed = GmailEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(
      `Invalid or missing Gmail configuration in .env:\n${formatIssues(parsed.error)}`
    );
  }
  cachedGmailConfig = parsed.data;
  return cachedGmailConfig;
}

export function tokenCachePath(cfg: GmailConfig): string {
  const raw = cfg.TOKEN_CACHE_PATH || "~/.email-agent/gmail-token.json";
  return raw.startsWith("~") ? homedir() + raw.slice(1) : raw;
}
