// ZApp Check: a throwaway ZApp that runs every Zend feature a deal app needs, end to end.
// One process: serves the page, answers it, receives Zend's webhooks, and runs the test bot.
//
//   ZEND_APP_KEY=zapp_sk_... ZEND_WEBHOOK_SECRET=zapp_whsec_... ZEND_RESOLVER_SEED=<hex> \
//   APP_SLUG=zapp-check BOT=<handle> node server.mjs
//
// Every step's outcome is kept in memory and shown on the page (GET /api/log).
import http from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { ZendServer, verifyWebhook } from "@zendfi/appkit/server";
import { ZendBot } from "@zendfi/appkit/bot";

const PORT = Number(process.env.PORT ?? 8787);
const SLUG = process.env.APP_SLUG ?? "zapp-check";
const BASE = process.env.ZEND_API ?? "https://api.usezend.app";
const need = (k) => process.env[k] || (console.error(`Set ${k}`), process.exit(1));
const zend = new ZendServer(need("ZEND_APP_KEY"), BASE);
const WEBHOOK_SECRET = need("ZEND_WEBHOOK_SECRET");
const RESOLVER_SEED = need("ZEND_RESOLVER_SEED");
const SDK = readFileSync(createRequire(import.meta.url).resolve("@zendfi/appkit"));
const PAGE = readFileSync(new URL("./index.html", import.meta.url));
const APP_LINK = `https://app.usezend.app/apps/${SLUG}`;

// ── Results log ───────────────────────────────────────────────────────────
const log = [];
const note = (step, ok, detail = "") => {
  const e = { at: new Date().toISOString(), step, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) };
  log.push(e);
  if (log.length > 300) log.shift();
  console.log(`${ok === true ? "PASS" : ok === false ? "FAIL" : "INFO"}  ${step}  ${e.detail.slice(0, 300)}`);
};
const err = (e) => `${e?.code ?? ""} ${e?.status ?? ""} ${e?.message ?? e}`.trim();

// ── Sessions: Zend's appSession → our own short token ──────────────────────
const sessions = new Map(); // token → user from verifySession
const userOf = (req) => sessions.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));

// ── Test bot ───────────────────────────────────────────────────────────────
let bot = null;
if (process.env.BOT) {
  bot = process.env.ZEND_BOT_API_KEY ? ZendBot.fromEnv() : await ZendBot.fromFile(process.env.BOT);
  try {
    const me = await bot.me();
    note("bot: signs in", true, `@${me.handle}, scopes ${me.scopes.join(",")}`);
    note("bot: linked to this app (me().app)", me.app?.slug === SLUG, me.app ?? "not linked: add \"bot\" to the manifest and deploy");
  } catch (e) {
    note("bot: signs in", false, err(e));
  }
  bot.onMessage(async (msg, ctx) => {
    note("bot: received a message", true, `from @${msg.from.handle}: ${msg.text.slice(0, 80)}`);
    try {
      await ctx.reply(`Got it. Tap to open the check: ${APP_LINK}?ping=${encodeURIComponent(msg.id.slice(0, 12))}`);
      note("bot: replied with an app link", true);
    } catch (e) {
      note("bot: replied with an app link", false, err(e));
    }
  });
  bot.onError((e) => note("bot: error", false, err(e)));
  bot.start().catch((e) => note("bot: stopped", false, err(e)));
}

// ── HTTP ───────────────────────────────────────────────────────────────────
const body = (req) => new Promise((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res(b)); });
const send = (res, code, data, type = "application/json") => {
  res.writeHead(code, {
    "content-type": type,
    "content-security-policy": "frame-ancestors 'self' https://app.usezend.app",
    "cache-control": "no-store",
  });
  res.end(type === "application/json" ? JSON.stringify(data) : data);
};

const routes = {
  "GET /": (req, res) => send(res, 200, PAGE, "text/html; charset=utf-8"),
  "GET /sdk.js": (req, res) => send(res, 200, SDK, "text/javascript"),
  "GET /.well-known/zend-app.json": (req, res) => {
    res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify({ app: SLUG }));
  },
  "GET /api/log": (req, res) => send(res, 200, { log }),

  // Page reports what it saw, so one log holds both sides.
  "POST /api/note": async (req, res, b) => { note(`page: ${b.step}`, b.ok ?? null, b.detail ?? ""); send(res, 200, { ok: true }); },

  "POST /api/session": async (req, res, b) => {
    try {
      const u = await zend.verifySession(b.appSession);
      const token = randomBytes(18).toString("hex");
      sessions.set(token, u);
      note("server: verifySession", true, `@${u.username} ${u.app_user_id} human=${u.human_verified ?? "?"}`);
      send(res, 200, { token, user: u });
    } catch (e) {
      note("server: verifySession", false, err(e));
      send(res, 401, { error: err(e) });
    }
  },

  // Server-only move: accepted → done. The page tries the same move first and must be refused.
  "POST /api/finish": async (req, res, b) => {
    if (!userOf(req)) return send(res, 401, { error: "sign in" });
    try {
      const i = await zend.updateInteraction(b.interactionId, { state: "done", idempotency_key: `${b.interactionId}:done` });
      note("server: serverOnly move accepted→done", i.state === "done", `state ${i.state}`);
      send(res, 200, i);
    } catch (e) {
      note("server: serverOnly move accepted→done", false, err(e));
      send(res, 400, { error: err(e) });
    }
  },

  // The bot messages the signed-in person, who connected the app but may never have written to it.
  "POST /api/bot-ping": async (req, res) => {
    const u = userOf(req);
    if (!u) return send(res, 401, { error: "sign in" });
    if (!bot) return send(res, 400, { error: "no BOT configured" });
    try {
      await bot.say(u.username, `ZApp Check here. Tap to go back: ${APP_LINK}?ping=bot`, `ping-${Date.now()}`);
      note("bot: first message to someone who connected the app", true, `@${u.username}`);
      send(res, 200, { ok: true });
    } catch (e) {
      note("bot: first message to someone who connected the app", false, err(e));
      send(res, 400, { error: err(e) });
    }
  },

  // Prize result from our server: share 0..1 of the pot to the one player (0 = nobody).
  "POST /api/prize/resolve": async (req, res, b) => {
    if (!userOf(req)) return send(res, 401, { error: "sign in" });
    try {
      const p = await zend.getPrize(b.prizeId);
      note("server: getPrize", true, { status: p.status, pot: p.pot_usd, players: p.players?.length });
      const winners = b.share > 0 ? [p.players[0].address] : [];
      const amounts = b.share > 0 ? [Math.floor(p.pot_usd * b.share * 1e6) / 1e6] : [];
      const r = await zend.resolvePrize(b.prizeId, winners, amounts, RESOLVER_SEED);
      note("server: resolvePrize", r.status === "resolved", { winners: r.winners, dispute_ends: r.dispute_ends });
      send(res, 200, r);
    } catch (e) {
      // Sending too early is a test too: Zend must refuse a result before joining closes.
      note(`server: resolvePrize${b.expectRefusal ? " (expected refusal)" : ""}`, b.expectRefusal ? true : false, err(e));
      send(res, 400, { error: err(e) });
    }
  },

  "POST /zend/webhook": async (req, res, b, raw) => {
    const ok = verifyWebhook(raw, String(req.headers["x-zend-signature"] ?? ""), WEBHOOK_SECRET);
    if (!ok) { note("webhook: signature", false, "bad signature"); return send(res, 401, {}); }
    const e = JSON.parse(raw);
    const d = e.data ?? {};
    note(`webhook: ${e.type}`, true, d.prize ? { status: d.prize.status, reason: d.reason, winners: d.prize.winners } : { state: d.state, id: d.id ?? d.interaction_id });
    send(res, 200, { ok: true });
  },
};

http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const h = routes[`${req.method} ${path}`];
  if (!h) return send(res, 404, { error: "not found" });
  const raw = req.method === "POST" ? await body(req) : "";
  let b = {};
  try { b = raw && !path.startsWith("/zend/") ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: "bad json" }); }
  try { await h(req, res, b, raw); } catch (e) { note(`server error ${path}`, false, err(e)); send(res, 500, { error: err(e) }); }
}).listen(PORT, () => console.log(`ZApp Check on :${PORT}, app ${SLUG}${bot ? `, bot @${process.env.BOT}` : ""}`));
