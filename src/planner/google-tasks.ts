import type { OAuth2Client } from "google-auth-library";
import { google, type tasks_v1 } from "googleapis";

export interface GoogleTask {
  id: string;
  title: string;
  notes: string;
  dueAt?: Date;
  status: "needsAction" | "completed";
}

/** Read-only wrapper around the primary Google Tasks list. */
export class GoogleTasksClient {
  private readonly tasks: tasks_v1.Tasks;

  constructor(auth: OAuth2Client) {
    this.tasks = google.tasks({ version: "v1", auth });
  }

  async list(tasklist: string): Promise<GoogleTask[]> {
    const { data } = await this.tasks.tasks.list({
      tasklist,
      maxResults: 200,
      showCompleted: false,
      showHidden: false,
    });

    return (data.items ?? []).flatMap((item) => {
      if (!item.id || !item.title) return [];
      const dueAt = item.due ? new Date(item.due) : undefined;
      return [{
        id: item.id,
        title: item.title,
        notes: item.notes ?? "",
        dueAt: dueAt && !Number.isNaN(dueAt.getTime()) ? dueAt : undefined,
        status: item.status === "completed" ? "completed" : "needsAction",
      }];
    });
  }
}
