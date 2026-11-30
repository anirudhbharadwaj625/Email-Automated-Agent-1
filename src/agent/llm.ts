import { ChatGroq } from "@langchain/groq";
import type { Config } from "../config.js";

export type LLM = ChatGroq;

export function createLLM(cfg: Config): LLM {
  return new ChatGroq({
    apiKey: cfg.GROQ_API_KEY,
    model: cfg.GROQ_MODEL,
    temperature: 0.2,
    maxTokens: 4096,
    // Reasoning models otherwise burn the whole output budget before writing text.
    reasoningEffort: "low",
    maxRetries: 2,
  });
}
