/**
 * Bot helpers (Node 18+). Run a Zend bot account from code: read and send messages, post to the
 * feed, get paid, and pay within the limits its owner set.
 *
 * A bot has two secrets and keeps both on your machine or server:
 *  - the API key (`zbot_live_...`), which signs the bot in;
 *  - the signing key, which signs its payments. Zend never sees it.
 * `zend bot create` makes both and saves them in `~/.zend/bots/<handle>.json`.
 */
import { createHmac, createPrivateKey, createPublicKey, sign, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { blake2b } from "@noble/hashes/blake2b";

export class ZendBotError extends Error {
  constructor(message: string, public code: string, public status: number) {
    super(message);
    this.name = "ZendBotError";
  }
}

export interface BotProfile {
  id: string;
  name: string;
  handle: string;
  avatar_url: string | null;
  scopes: string[];
  limits: { per_payment: number; per_day: number; recipient_allowlist: string[] | null; dm_first_contact: boolean };
  /** The ZApp this bot is linked to (manifest `"bot"`), or null. Its users can hear from the bot without writing first. */
  app: { slug: string; name: string } | null;
}

/** A text message someone sent to the bot. */
export interface BotMessage {
  id: string;
  roomId: string;
  /** The sender's user id and @handle (no `@`). */
  from: { userId: string; handle: string };
  text: string;
  createdAt: string;
}

export interface BotContext {
  /** Sends a reply in the same chat. */
  reply(text: string): Promise<void>;
  /** Pays the person who wrote, or anyone else. */
  pay(p: { to?: string; amount: number; note?: string }): Promise<PayResult>;
}

export interface PayResult {
  transaction_id?: string;
  [k: string]: unknown;
}

export interface ZendBotOptions {
  /** The bot's `zbot_live_...` key. */
  apiKey: string;
  /** The bot's signing key, PKCS#8 DER as base64. Needed only to pay. */
  privateKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** One thing that happened to the bot. `seq` orders events; resume from the last one you saw. */
export interface BotEvent {
  seq: number;
  id: string;
  type: BotEventType;
  created_at: string;
  data: Record<string, any>;
}

export type BotEventType =
  | "message.received"
  | "payment.received"
  | "post.comment"
  | "post.reaction"
  | "bot.paused"
  | "bot.resumed"
  | "bot.ping";

export type EventHandler = (event: BotEvent, ctx: BotContext) => void | Promise<void>;

export type MessageHandler = (message: BotMessage, ctx: BotContext) => void | Promise<void>;

const SEEN_LIMIT = 500;

export class ZendBot {
  private apiKey: string;
  private privateKey?: string;
  private baseUrl: string;
  private fetchFn: typeof fetch;
  private handlers: MessageHandler[] = [];
  private errorHandlers: ((e: unknown) => void)[] = [];
  private eventHandlers: { type: string; handler: EventHandler }[] = [];
  private lastSeq = 0;
  private seen = new Set<string>();
  private meCache?: BotProfile;
  private running = false;
  private wake?: () => void;
  private abort?: AbortController;

  constructor(opts: ZendBotOptions) {
    this.apiKey = opts.apiKey;
    this.privateKey = opts.privateKey;
    this.baseUrl = (opts.baseUrl ?? "https://api.usezend.app").replace(/\/$/, "");
    this.fetchFn = opts.fetch ?? fetch;
  }

  /** Loads a bot made with `zend bot create` from `~/.zend/bots/<handle>.json` (or `dir`). */
  static async fromFile(handle: string, dir = join(homedir(), ".zend", "bots"), baseUrl?: string) {
    const raw = await readFile(join(dir, `${handle.replace(/^@/, "").toLowerCase()}.json`), "utf8");
    const f = JSON.parse(raw) as { apiKey?: string; privateKey?: string };
    if (!f.apiKey) throw new ZendBotError("This bot has no key yet. It may not have been approved.", "NO_API_KEY", 0);
    return new ZendBot({ apiKey: f.apiKey, privateKey: f.privateKey, baseUrl });
  }

  /** Loads a bot from `ZEND_BOT_API_KEY` and `ZEND_BOT_PRIVATE_KEY` (the two values in the bot's file), for servers. */
  static fromEnv(env: Record<string, string | undefined> = process.env, baseUrl?: string) {
    const apiKey = env.ZEND_BOT_API_KEY;
    if (!apiKey) throw new ZendBotError("Set ZEND_BOT_API_KEY.", "NO_API_KEY", 0);
    return new ZendBot({ apiKey, privateKey: env.ZEND_BOT_PRIVATE_KEY, baseUrl: baseUrl ?? env.ZEND_BASE_URL });
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    // A read that never reached Zend is safe to repeat; a write isn't (it may have gone through).
    const attempts = method === "GET" ? 3 : 1;
    let r!: Response;
    for (let i = 1; i <= attempts; i++) {
      try {
        r = await this.fetchFn(`${this.baseUrl}/api/v1/bot${path}`, {
          method,
          headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        break;
      } catch (e) {
        if (i === attempts) throw new ZendBotError("Couldn't reach Zend. Check the connection and try again.", "NETWORK", 0);
        await new Promise((res) => setTimeout(res, 500 * i));
      }
    }
    const json: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new ZendBotError(json.message ?? `HTTP ${r.status}`, json.error ?? "HTTP_ERROR", r.status);
    return json as T;
  }

  // ── Profile and balance ────────────────────────────────────────────────────────────────

  async me(): Promise<BotProfile> {
    this.meCache = await this.req<BotProfile>("GET", "/me");
    return this.meCache;
  }

  rename(displayName: string) {
    return this.req<{ ok: true }>("PATCH", "/me", { display_name: displayName });
  }

  /** `spendable` is what the bot can send now. Run `deposit()` if money arrived but isn't spendable. */
  balance() {
    return this.req<{ spendable: { amount: string }; awaiting_deposit: { amount: string }; wallet: { address: string } }>("GET", "/balance");
  }

  // ── Messages ───────────────────────────────────────────────────────────────────────────

  chats() {
    return this.req<{ threads: any[] }>("GET", "/dm");
  }

  messages(roomId: string, opts: { limit?: number; cursor?: string } = {}) {
    const q = new URLSearchParams();
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.cursor) q.set("cursor", opts.cursor);
    const qs = q.toString();
    return this.req<{ messages: any[]; next_cursor: string | null }>("GET", `/dm/${encodeURIComponent(roomId)}/messages${qs ? `?${qs}` : ""}`);
  }

  /** Opens (or finds) the chat with `@handle`. The person must have written first unless the owner turned on first contact. */
  async openChat(handle: string): Promise<string> {
    const r = await this.req<{ room_id: string }>("POST", `/dm/with/${encodeURIComponent(handle.replace(/^@/, ""))}`);
    return r.room_id;
  }

  /** `clientId` makes a retry safe: the same id never sends twice. */
  async send(roomId: string, text: string, clientId?: string) {
    return this.req<{ id: string }>("POST", `/dm/${encodeURIComponent(roomId)}/messages`, { content: text, client_id: clientId });
  }

  async say(handle: string, text: string, clientId?: string) {
    return this.send(await this.openChat(handle), text, clientId);
  }

  markRead(roomId: string, lastMessageId: string) {
    return this.req("POST", `/dm/${encodeURIComponent(roomId)}/read`, { last_message_id: lastMessageId });
  }

  // ── Feed ───────────────────────────────────────────────────────────────────────────────

  /** Only the owner and people who have chatted with or paid the bot see it. */
  post(text: string, clientId?: string) {
    return this.req<{ id: string }>("POST", "/posts", { text, client_id: clientId });
  }

  deletePost(id: string) {
    return this.req("DELETE", `/posts/${encodeURIComponent(id)}`);
  }

  // ── Money ──────────────────────────────────────────────────────────────────────────────

  /**
   * Pays `@to` from the bot. Zend builds the payment and checks the owner's limits, the bot signs
   * it here, and Zend sends it. Rejects with `OVER_PAYMENT_LIMIT`, `OVER_DAILY_LIMIT` or
   * `RECIPIENT_NOT_ALLOWED` when a limit says no.
   */
  async pay(p: { to: string; amount: number; note?: string }): Promise<PayResult> {
    const prep = await this.req<{ transaction_data_bcs: string }>("POST", "/pay/prepare", { to: p.to.replace(/^@/, ""), amount: p.amount });
    return this.req<PayResult>("POST", "/pay/submit", {
      transaction_data_bcs: prep.transaction_data_bcs,
      signature: this.signTransaction(prep.transaction_data_bcs),
      note: p.note,
    });
  }

  /** Makes money the bot received spendable. Moves nothing to anyone else. */
  async deposit(): Promise<PayResult> {
    const prep = await this.req<{ transaction_data_bcs: string }>("POST", "/pay/deposit/prepare");
    return this.req<PayResult>("POST", "/pay/deposit/submit", {
      transaction_data_bcs: prep.transaction_data_bcs,
      signature: this.signTransaction(prep.transaction_data_bcs),
    });
  }

  /**
   * ed25519 over blake2b-256 of the intent prefix `[0, 0, 0]` and the transaction bytes, returned as
   * base64 of: flag byte `0x00`, the 64-byte signature, the 32-byte public key.
   */
  private signTransaction(txBase64: string): string {
    if (!this.privateKey) throw new ZendBotError("This bot has no signing key, so it can't pay.", "NO_SIGNING_KEY", 0);
    const tx = Buffer.from(txBase64, "base64");
    const message = new Uint8Array(3 + tx.length);
    message.set(tx, 3);
    const digest = blake2b(message, { dkLen: 32 });
    const key = createPrivateKey({ key: Buffer.from(this.privateKey, "base64"), format: "der", type: "pkcs8" });
    const signature = sign(null, Buffer.from(digest), key);
    const publicKey = createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32);
    return Buffer.concat([Buffer.from([0x00]), signature, publicKey]).toString("base64");
  }

  // ── Listening ──────────────────────────────────────────────────────────────────────────

  // ── Events and webhooks ────────────────────────────────────────────────────────────────

  /** Events after a sequence number, oldest first. Zend keeps them for 7 days. */
  events(opts: { after?: number; limit?: number } = {}) {
    const q = new URLSearchParams();
    if (opts.after !== undefined) q.set("after", String(opts.after));
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return this.req<{ events: BotEvent[]; next: number }>("GET", `/events${qs ? `?${qs}` : ""}`);
  }

  /** Registers (or changes) the bot's webhook. The secret is returned only when it's new. */
  setWebhook(opts: { url: string; events?: BotEventType[]; rotate?: boolean }) {
    return this.req<{ url: string; events: string[] | null; secret: string | null }>("PUT", "/webhook", opts);
  }

  getWebhook() {
    return this.req<{ configured: boolean; url?: string; events?: string[] | null; last_status?: string | null; last_error?: string | null }>("GET", "/webhook");
  }

  deleteWebhook() {
    return this.req<{ deleted: true }>("DELETE", "/webhook");
  }

  /** Sends a `bot.ping` to the webhook now and says what your server answered. */
  testWebhook() {
    return this.req<{ delivered: boolean; status?: number; error?: string }>("POST", "/webhook/test");
  }

  /** Runs `handler` for an event type (or `"*"` for all). Works with `start()` and webhooks. */
  on(type: BotEventType | "*", handler: EventHandler) {
    this.eventHandlers.push({ type, handler });
    return this;
  }

  /**
   * Feeds one event to your handlers, as `start()` does. Call it from your own webhook route, or
   * use `webhookHandler()`. Events can arrive twice or out of order: use `event.id` to skip repeats.
   */
  async dispatch(event: BotEvent) {
    const ctx = this.contextFor(event);
    if (event.type === "message.received" && this.seen.has(event.data.message_id)) return; // already answered while catching up
    if (event.type === "message.received" && typeof event.data.text === "string" && event.data.message_type === "text") {
      const msg: BotMessage = {
        id: event.data.message_id,
        roomId: event.data.room_id,
        from: { userId: event.data.from?.user_id, handle: event.data.from?.handle },
        text: event.data.text,
        createdAt: event.data.created_at,
      };
      this.remember(msg.id);
      for (const h of this.handlers) {
        try {
          await h(msg, ctx);
        } catch (e) {
          this.fail(e);
        }
      }
      await this.markRead(msg.roomId, msg.id).catch((e) => this.fail(e));
    }
    for (const { type, handler } of this.eventHandlers) {
      if (type !== "*" && type !== event.type) continue;
      try {
        await handler(event, ctx);
      } catch (e) {
        this.fail(e);
      }
    }
  }

  private contextFor(event: BotEvent): BotContext {
    const room = event.data.room_id as string | undefined;
    const from = event.data.from?.handle as string | undefined;
    return {
      reply: async (text) => {
        if (!room) throw new ZendBotError("This event has no chat to reply in.", "NO_CHAT", 0);
        await this.send(room, text, `reply:${event.id}`);
      },
      pay: (p) => {
        const to = p.to ?? from;
        if (!to) throw new ZendBotError("Say who to pay.", "NO_RECIPIENT", 0);
        return this.pay({ to, amount: p.amount, note: p.note });
      },
    };
  }

  /** Calls `handler` for each new text message from someone else. Add as many as you like. */
  onMessage(handler: MessageHandler) {
    this.handlers.push(handler);
    return this;
  }

  /** Called when polling or a handler fails. Without one, errors are printed to stderr. */
  onError(handler: (e: unknown) => void) {
    this.errorHandlers.push(handler);
    return this;
  }

  /**
   * Listens until `stop()` is called, calling your `onMessage` and `on()` handlers.
   *
   * `mode: "stream"` (default) keeps one connection open and gets events as they happen. It picks up
   * where it left off after a drop. `mode: "poll"` checks for unread messages every `pollMs`
   * (at least 3000; a bot may make 60 requests a minute by default) and only calls `onMessage`.
   *
   * On start, unread messages are answered first (`catchUp: false` to skip that), so a bot that was
   * off or restarted doesn't miss people. Each message is marked read after your handler runs, even if the handler throws, so one bad
   * message can't loop. Errors go to `onError`. It stops by itself on `INVALID_API_KEY` or `BOT_SUSPENDED`.
   */
  async start(opts: { mode?: "stream" | "poll"; pollMs?: number; after?: number; catchUp?: boolean } = {}) {
    if (this.running) return;
    this.running = true;
    this.meCache ??= await this.me();
    if ((opts.mode ?? "stream") === "poll") return this.poll(opts.pollMs);
    // Answer anything that arrived while the bot was off, then listen for new events.
    if (opts.catchUp !== false) {
      try {
        await this.tick(this.meCache);
      } catch (e) {
        this.fail(e);
      }
    }
    return this.streamLoop(opts.after);
  }

  private async streamLoop(after?: number) {
    let delay = 1000;
    if (after !== undefined) this.lastSeq = after;
    while (this.running) {
      try {
        await this.readStream();
        delay = 1000;
      } catch (e) {
        if (!this.running) break;
        this.fail(e);
        const code = e instanceof ZendBotError ? e.code : "";
        if (code === "INVALID_API_KEY" || code === "BOT_SUSPENDED") {
          this.running = false;
          break;
        }
        // An older Zend server has no stream. Poll instead of retrying forever.
        if (e instanceof ZendBotError && e.status === 404) {
          console.error("[zend bot] This Zend server has no event stream yet. Polling instead.");
          return this.poll();
        }
        delay = Math.min(delay * 2, 30_000);
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, delay);
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
    }
  }

  private async readStream() {
    this.abort = new AbortController();
    const headers: Record<string, string> = { authorization: `Bearer ${this.apiKey}`, accept: "text/event-stream" };
    if (this.lastSeq > 0) headers["last-event-id"] = String(this.lastSeq);
    const r = await this.fetchFn(`${this.baseUrl}/api/v1/bot/events/stream`, { headers, signal: this.abort.signal }).catch((e) => {
      if (!this.running) return null;
      throw new ZendBotError("Couldn't reach Zend. Check the connection and try again.", "NETWORK", 0);
    });
    if (!r) return;
    if (!r.ok || !r.body) {
      const j: any = await r.json().catch(() => ({}));
      throw new ZendBotError(j.message ?? `HTTP ${r.status}`, j.error ?? "HTTP_ERROR", r.status);
    }
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let cut: number;
        while ((cut = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          let data = "";
          for (const line of block.split("\n")) if (line.startsWith("data:")) data += line.slice(5).trim();
          if (!data) continue; // a keep-alive comment
          const ev = JSON.parse(data) as BotEvent;
          if (ev.seq <= this.lastSeq) continue;
          this.lastSeq = ev.seq;
          await this.dispatch(ev);
        }
      }
    } catch (e) {
      if (this.running && !(e instanceof ZendBotError)) throw new ZendBotError("The connection dropped.", "NETWORK", 0);
    }
  }

  private async poll(pollMs?: number) {
    const base = Math.max(3000, pollMs ?? 4000);
    const me = this.meCache as BotProfile;
    let delay = base;
    while (this.running) {
      try {
        await this.tick(me);
        delay = base;
      } catch (e) {
        this.fail(e);
        const code = e instanceof ZendBotError ? e.code : "";
        if (code === "INVALID_API_KEY" || code === "BOT_SUSPENDED") {
          this.running = false;
          break;
        }
        delay = Math.min(delay * 2, 30_000);
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, delay);
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
    }
  }

  stop() {
    this.running = false;
    this.abort?.abort();
    this.wake?.();
  }

  private fail(e: unknown) {
    if (this.errorHandlers.length === 0) console.error("[zend bot]", e instanceof Error ? e.message : e);
    for (const h of this.errorHandlers) h(e);
  }

  private async tick(me: BotProfile) {
    const { threads } = await this.chats();
    for (const t of threads) {
      const unread = Number(t.unread_count ?? 0);
      if (unread <= 0 || !this.running) continue;
      const roomId = t.room_id as string;
      const { messages } = await this.messages(roomId, { limit: Math.min(50, unread + 5) });
      // Newest first from the server. Take the unread ones from other people, oldest first.
      const mine = messages.filter((m) => m.sender_user_id !== me.id);
      const fresh = mine.slice(0, unread).reverse().filter((m) => !this.seen.has(m.id));
      for (const m of fresh) {
        this.remember(m.id);
        if (m.message_type !== "text" || m.deleted_at || typeof m.content !== "string") continue;
        const msg: BotMessage = {
          id: m.id,
          roomId,
          from: { userId: m.sender_user_id, handle: m.sender_zendtag },
          text: m.content,
          createdAt: m.created_at,
        };
        const ctx: BotContext = {
          reply: async (text) => {
            await this.send(roomId, text, `reply:${m.id}`);
          },
          pay: (p) => this.pay({ to: p.to ?? msg.from.handle, amount: p.amount, note: p.note }),
        };
        for (const h of this.handlers) {
          try {
            await h(msg, ctx);
          } catch (e) {
            this.fail(e);
          }
        }
      }
      const newest = messages[0];
      if (newest) await this.markRead(roomId, newest.id).catch((e) => this.fail(e));
    }
  }

  private remember(id: string) {
    this.seen.add(id);
    if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value as string);
  }
}

/**
 * Checks a webhook delivery. `signature` is the `x-zend-signature` header (`t=<unix>,v1=<hex>`), `body`
 * is the raw request body exactly as received, and `secret` is the `whsec_...` value from `setWebhook`.
 * Rejects deliveries older than `toleranceSec` (default 5 minutes).
 */
export function verifyWebhook(secret: string, signature: string | undefined, body: string, toleranceSec = 300): boolean {
  if (!signature) return false;
  const parts = Object.fromEntries(signature.split(",").map((p) => p.trim().split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec || !parts.v1) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * A Node `http` handler that verifies each delivery and passes the event to `bot.dispatch`. Answer
 * quickly: Zend waits 10 seconds, then retries. Use it with `http.createServer(webhookHandler(...))`
 * or call it from Express as `app.post("/zend", webhookHandler(...))` (it reads the raw body itself).
 */
export function webhookHandler(secret: string, bot: ZendBot) {
  const seen = new Set<string>();
  return (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (!verifyWebhook(secret, req.headers["x-zend-signature"] as string | undefined, body)) {
        res.statusCode = 401;
        return res.end();
      }
      res.statusCode = 200;
      res.end();
      const event = JSON.parse(body) as BotEvent;
      if (seen.has(event.id)) return;
      seen.add(event.id);
      if (seen.size > 1000) seen.delete(seen.values().next().value as string);
      void bot.dispatch(event);
    });
  };
}
