import { createLLM, type LLM } from "./agent/llm.js";
import { loadConfig, type Config } from "./config.js";
import { Store } from "./db/mongo.js";
import { getAuthenticatedClient } from "./gmail/auth.js";
import { GmailClient } from "./gmail/client.js";
import { CalendarClient } from "./planner/google-calendar.js";
import { GoogleTasksClient } from "./planner/google-tasks.js";

/** Shared runtime: configuration, Google clients, MongoDB store and Groq LLM. */
export interface Context {
  cfg: Config;
  gmail: GmailClient;
  calendar: CalendarClient;
  googleTasks: GoogleTasksClient;
  store: Store;
  llm: LLM;
}

export async function openContext(): Promise<Context> {
  const cfg = loadConfig();
  const auth = await getAuthenticatedClient(cfg);
  return {
    cfg,
    gmail: new GmailClient(auth),
    calendar: new CalendarClient(auth),
    googleTasks: new GoogleTasksClient(auth),
    store: await Store.connect(cfg.MONGODB_URL, cfg.MONGODB_DB),
    llm: createLLM(cfg),
  };
}
