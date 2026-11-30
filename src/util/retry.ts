/** Retry transient LLM errors (Groq rate limits, malformed structured output). */
export async function withRetry<T>(
  fn: () => Promise<T>,
  label: string,
  attempts = 3
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) break;
      const message = error instanceof Error ? error.message : String(error);
      const match = /try again in (\d+(?:\.\d+)?)s/i.exec(message);
      const wait = match ? Number(match[1]) * 1000 + 500 : 3000 * (attempt + 1);
      console.warn(
        `  ${label} failed (${message.slice(0, 140)}); retrying in ${Math.ceil(wait / 1000)}s`
      );
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 90_000)));
    }
  }
  throw lastError;
}
