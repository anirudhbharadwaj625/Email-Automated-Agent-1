import { MongoClient, type Collection, type Db, type ObjectId } from "mongodb";
import type { Assessment } from "../agent/schemas.js";

export interface MessageDoc {
  _id: string;
  threadId: string;
  rfcMessageId?: string;
  from: string;
  to: string[];
  subject: string;
  date: Date;
  labels: string[];
  snippet: string;
  text: string;
  isSent: boolean;
  isUnread: boolean;
  importance?: Assessment;
  processedAt: Date;
}

export type PendingStatus = "pending" | "overdue" | "drafted" | "done";

export interface PendingDoc {
  _id: string;
  threadId: string;
  messageId: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  score: number;
  priority: "high" | "normal";
  status: PendingStatus;
  deadlineAt: Date;
  createdAt: Date;
  lastCheckedAt: Date;
  draftId?: string;
  resolvedAt?: Date;
}

export interface DigestDoc {
  _id?: ObjectId;
  date: Date;
  sinceMs: number;
  headline: string;
  markdown: string;
  threadCount: number;
}

export interface DraftDoc {
  _id: string;
  threadId: string;
  messageId: string;
  subject: string;
  to: string;
  body: string;
  createdAt: Date;
}

export interface MetaDoc {
  _id: string;
  value: unknown;
}

export class Store {
  readonly messages: Collection<MessageDoc>;
  readonly pending: Collection<PendingDoc>;
  readonly digests: Collection<DigestDoc>;
  readonly drafts: Collection<DraftDoc>;
  readonly meta: Collection<MetaDoc>;

  private constructor(
    private readonly client: MongoClient,
    db: Db
  ) {
    this.messages = db.collection<MessageDoc>("messages");
    this.pending = db.collection<PendingDoc>("pending_responses");
    this.digests = db.collection<DigestDoc>("digests");
    this.drafts = db.collection<DraftDoc>("drafts");
    this.meta = db.collection<MetaDoc>("meta");
  }

  static async connect(url: string, dbName: string): Promise<Store> {
    const client = new MongoClient(url);
    await client.connect();
    const db = client.db(dbName);
    const store = new Store(client, db);
    await store.pending.createIndex({ status: 1, deadlineAt: 1 });
    await store.pending.createIndex({ threadId: 1 });
    await store.messages.createIndex({ threadId: 1 });
    await store.messages.createIndex({ date: -1 });
    await store.digests.createIndex({ date: -1 });
    return store;
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async getMessage(id: string): Promise<MessageDoc | null> {
    return this.messages.findOne({ _id: id });
  }

  async upsertMessage(doc: MessageDoc): Promise<void> {
    await this.messages.updateOne({ _id: doc._id }, { $set: doc }, { upsert: true });
  }

  async upsertPending(doc: PendingDoc): Promise<void> {
    await this.pending.updateOne({ _id: doc._id }, { $set: doc }, { upsert: true });
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    const doc = await this.meta.findOne({ _id: key });
    return doc?.value as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.meta.updateOne({ _id: key }, { $set: { value } }, { upsert: true });
  }
}
