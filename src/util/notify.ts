import notifier from "node-notifier";

/** Best-effort desktop notification; falls back to a terminal bell. */
export function notify(title: string, message: string): void {
  try {
    notifier.notify({ title, message, sound: true });
  } catch {
    process.stdout.write("\x07");
  }
}
