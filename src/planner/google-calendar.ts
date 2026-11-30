import type { OAuth2Client } from "google-auth-library";
import { google, type calendar_v3 } from "googleapis";

export interface CalendarEvent {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  htmlLink?: string;
}

export interface NewCalendarEvent {
  title: string;
  description?: string;
  startsAt: Date;
  endsAt: Date;
}

function parseDay(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

function eventTimes(event: calendar_v3.Schema$Event): { start: Date; end: Date; allDay: boolean } | null {
  if (event.start?.dateTime && event.end?.dateTime) {
    const start = new Date(event.start.dateTime);
    const end = new Date(event.end.dateTime);
    return Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())
      ? null
      : { start, end, allDay: false };
  }
  if (event.start?.date && event.end?.date) {
    const start = parseDay(event.start.date);
    const end = parseDay(event.end.date);
    return Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())
      ? null
      : { start, end, allDay: true };
  }
  return null;
}

/** Read-only listing plus one write method that callers must invoke explicitly. */
export class CalendarClient {
  private readonly calendar: calendar_v3.Calendar;

  constructor(auth: OAuth2Client) {
    this.calendar = google.calendar({ version: "v3", auth });
  }

  async listEvents(from: Date, to: Date): Promise<CalendarEvent[]> {
    const { data } = await this.calendar.events.list({
      calendarId: "primary",
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 250,
    });

    return (data.items ?? []).flatMap((item) => {
      if (!item.id || item.status === "cancelled") return [];
      const times = eventTimes(item);
      if (!times) return [];
      return [{
        id: item.id,
        title: item.summary || "(busy)",
        startsAt: times.start,
        endsAt: times.end,
        allDay: times.allDay,
        htmlLink: item.htmlLink ?? undefined,
      }];
    });
  }

  /** Only called after the user presses an explicit "Add to Calendar" button. */
  async createEvent(input: NewCalendarEvent): Promise<{ id: string; htmlLink?: string }> {
    const { data } = await this.calendar.events.insert({
      calendarId: "primary",
      requestBody: {
        summary: input.title,
        description: input.description,
        start: { dateTime: input.startsAt.toISOString() },
        end: { dateTime: input.endsAt.toISOString() },
      },
    });
    if (!data.id) throw new Error("Google Calendar did not return an event id.");
    return { id: data.id, htmlLink: data.htmlLink ?? undefined };
  }
}
