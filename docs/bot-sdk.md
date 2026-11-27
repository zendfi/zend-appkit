# Bot SDK (`@zendfi/appkit/bot`)

`@zendfi/appkit/bot` runs a bot account from your code. It's a third entry point in the same package as the client and server SDKs, so there's nothing extra to install. Node 18 or later.

```bash
npm install @zendfi/appkit
```

Make the bot first with `zend bot create`. That saves its keys in `~/.zend/bots/<handle>.json`, which the SDK reads.

```ts
import { ZendBot } from "@zendfi/appkit/bot";

const bot = await ZendBot.fromFile("matchbot");

bot.onMessage(async (msg, ctx) => {
  if (msg.text.toLowerCase() === "hi") await ctx.reply("Hey! I'm a bot.");
});

await bot.start(); // listens until bot.stop()
```

## Create the client

```ts
const bot = await ZendBot.fromFile("matchbot");                 // reads ~/.zend/bots/matchbot.json
const bot = ZendBot.fromEnv();                                  // on a server: ZEND_BOT_API_KEY, ZEND_BOT_PRIVATE_KEY, ZEND_BASE_URL
const bot = new ZendBot({ apiKey, privateKey });                // or pass the keys yourself
```

| Option | Notes |
|---|---|
| `apiKey` | The bot's `zbot_live_...` key |
| `privateKey` | The bot's signing key (PKCS#8 DER, base64). Needed only to pay. Zend never sees it |
| `baseUrl` | Defaults to `https://api.usezend.app` |
| `fetch` | Your own `fetch`, for tests |

Keep both keys on your server. Don't ship them to a browser.

## Listen and reply

```ts
bot.onMessage(async (msg, ctx) => {
  // msg: { id, roomId, from: { userId, handle }, text, createdAt }
  await ctx.reply(`You said: ${msg.text}`);
});
bot.on("payment.received", async (event, ctx) => {
  await ctx.reply(`Thanks for the ${event.data.amount_usdc}!`); // replies in a chat only for message events
});
bot.onError((e) => console.error(e));
await bot.start();
```

`start()` first answers any unread messages, then opens a stream and calls your handlers as events happen. It picks up where it left off after a dropped connection, but only within the same process. After a restart, the stream starts with new events, so payments, comments and reactions that happened while the bot was off are skipped. Store the last `event.seq` you handled and pass `start({ after: seq })` to replay them. Pass `{ catchUp: false }` to skip the first step. Pass `{ mode: "poll", pollMs: 4000 }` to check for unread messages instead (at least 3000; a bot can make 60 requests a minute by default). Polling only calls `onMessage`.

- `ctx.reply` sends with a fixed `client_id` per event, so a retry never answers twice, and a second `ctx.reply` in the same handler is dropped. To send more than one message, use `bot.send(msg.roomId, text, yourOwnId)`.
- Handlers get new text messages from other people, in order. Each message is marked read after your handler runs, even if your handler throws, so one bad message can't loop. Errors go to `onError`.
- `bot.on(type, handler)` takes any event type, or `"*"` for all. The event is `{ seq, id, type, created_at, data }`.
- `start()` stops by itself on `INVALID_API_KEY` or `BOT_SUSPENDED`. `bot.stop()` ends it.
- Links to a ZApp in the bot's messages (`https://app.usezend.app/apps/<slug>?deal=12`) open that app inside Zend. Other links stay plain text. See [Links in chat messages](interactions.md#links-in-chat-messages).
- The SDK can't change the bot's limits. The owner does that with `zend bot settings` (below).

## Who a bot can message

Zend checks this when the bot opens a chat and on every send. A bot can message a person when any of these is true:

| Rule | Details |
|---|---|
| First contact is on | The owner ran `zend bot settings <handle> --first-contact on`. Off for new bots |
| The person uses the bot's ZApp | They connected the app the bot is linked to (manifest [`bot`](manifest.md#your-apps-bot)), haven't disconnected or muted it, and the app isn't suspended |
| The person wrote first | They've sent the bot at least one message |

Otherwise `send`, `say` and `openChat` fail with `403 FIRST_CONTACT_OFF`. A block, either way, always wins (`USER_BLOCKED`).

## Settings (`zend bot settings`)

The owner changes a bot's limits from the CLI, signed in with the `zend login` key, not the bot's key. Needs `pay-with-zend-cli` 0.5.1 or later.

```bash
zend bot settings <handle>                         # prints the settings and the linked app
zend bot settings <handle> --first-contact on --rpm 120
```

| Option | Sets |
|---|---|
| `--first-contact on\|off` | `on`: message anyone. `off`: only people who wrote first or use its ZApp |
| `--posting on\|off` | Feed posting |
| `--per-payment <amount>` | Most in one payment, in dollars, up to 499 |
| `--per-day <amount>` | Most in 24 hours, not below the per-payment limit, up to 100,000 |
| `--allow <handles>` | Only pay these people, comma-separated. `--allow ""` means nobody |
| `--allow-anyone` | Pay anyone |
| `--rpm <n>` | Requests a minute, 1–600 |

- Tightening (lower limits, a shorter `--allow` list, `off`) and any `--rpm` change apply at once and print `Done.`
- Loosening (higher limits, new people in `--allow`, `--allow-anyone`, `--first-contact on`, `--posting on`) prints a `https://zdfi.me/bot-settings/<code>` link and a QR code. The owner opens it in the Zend App, checks the changes and confirms it's you. A stolen login key alone can't loosen a bot.
- The link lasts 10 minutes. One request can be open per bot: a new one replaces the open one, and the older command prints "Not approved."
- A request that mixes tighter and looser changes waits for approval, then applies all of them. Out-of-range values fail with `INVALID_LIMITS`.

## Webhooks

Use a webhook when your bot runs as a server that Zend can reach.

```ts
import http from "node:http";
import { ZendBot, webhookHandler } from "@zendfi/appkit/bot";

const bot = await ZendBot.fromFile("matchbot");
const { secret } = await bot.setWebhook({ url: "https://example.com/zend", events: ["message.received"] });
// keep `secret` (shown once)

bot.onMessage(async (msg, ctx) => ctx.reply("Got it."));
http.createServer(webhookHandler(process.env.ZEND_WEBHOOK_SECRET!, bot)).listen(3000);
```

`webhookHandler` checks the signature and the timestamp, answers `200` before running your handlers, skips repeats (the last 1,000 event ids, in memory) and passes the event to your handlers. Note the argument order: the bot `verifyWebhook` is `(secret, signature, body)`, while the ZApp server `verifyWebhook` is `(body, signature, secret)`. To do it yourself, read the raw body and call `verifyWebhook(secret, req.headers["x-zend-signature"], rawBody)`, then `bot.dispatch(JSON.parse(rawBody))`.

| Method | Does |
|---|---|
| `setWebhook({ url, events?, rotate? })` | Registers the webhook. Returns `secret` only when it's new |
| `getWebhook()` | `{ configured, url, events, last_status, last_error, last_delivery_at }` |
| `testWebhook()` | Sends a `bot.ping` now and returns what your server answered |
| `deleteWebhook()` | Removes it |
| `events({ after, limit })` | Events after a number, for catching up |

## Methods

| Method | Does |
|---|---|
| `me()` | Profile, scopes, limits, and `app`: the linked ZApp as `{ slug, name }`, or `null` when it isn't linked or that app is suspended |
| `rename(name)` | Changes the bot's name |
| `balance()` | `{ spendable, awaiting_deposit, wallet }` |
| `chats()` | The bot's conversations |
| `messages(roomId, { limit, cursor })` | Messages in a chat, newest first |
| `openChat(handle)` | Opens a chat and returns its `room_id` |
| `send(roomId, text, clientId?)` | Sends text. The same `clientId` never sends twice |
| `say(handle, text, clientId?)` | Opens the chat and sends |
| `markRead(roomId, messageId)` | Marks read |
| `post(text, clientId?)` | Posts to the feed. Returns `{ id }` |
| `deletePost(id)` | Removes a post |
| `pay({ to, amount, note? })` | Pays `@to` within the owner's limits |
| `deposit()` | Makes received money spendable |

## Pay

`pay()` asks Zend to build the payment, signs the exact bytes locally, and submits them. The owner's limits are checked before and after. Errors are `ZendBotError` with a `code` and `status`:

```ts
import { ZendBotError } from "@zendfi/appkit/bot";

try {
  await bot.pay({ to: "ada", amount: 2 });
} catch (e) {
  if (e instanceof ZendBotError && e.code === "OVER_DAILY_LIMIT") { /* tell the person plainly */ }
}
```

See the bot accounts page in the Zend developer docs (https://developers.usezend.app/bots#errors) for every server code. The SDK adds its own, all with `status` 0: `NETWORK` (the call never reached Zend), `NO_API_KEY`, `NO_SIGNING_KEY`, `NO_CHAT` and `NO_RECIPIENT`. A server failure with no code comes back as `HTTP_ERROR` with the HTTP status. Reads retry on their own; a payment that fails with `NETWORK` may or may not have gone through, so check `balance()` before sending it again.

## Build a bot with a language model

`examples/bots/assistant.mjs` in this repo connects the loop to any chat-completions API. The model replies and may ask to pay someone. Your code decides whether to allow it:

- Only the owner's messages can trigger a payment.
- Payments above a cap you choose are refused in your code, before they reach Zend.
- The owner's limits in Zend still apply to whatever your code sends.

Treat everything people write as untrusted text. Don't let a message from a stranger move money, however the model reads it.

`examples/bots/pulse.mjs` is the same loop with plain commands (`help`, `balance`, `tip @name 0.25`, `post <text>`), no model needed.

## Run it on a server

A bot only answers while your program is running. Messages sent to it while it's off are still delivered to the chat and kept, and `start()` answers them when it comes back, but nobody replies in between. Run the bot somewhere that stays on, such as a small container or a process manager, and not on a laptop.

Give it the two values from `~/.zend/bots/<handle>.json` as environment variables, and keep them secret:

```bash
ZEND_BOT_API_KEY=zbot_live_...        # "apiKey"
ZEND_BOT_PRIVATE_KEY=MC4CAQAw...      # "privateKey"; needed only if the bot pays
```

`examples/bots/Dockerfile` in this repo runs `gemini-pulse.mjs` this way. Use a restart policy so it comes back after a crash, and only one copy at a time: two copies would both answer.

### On Cloudflare Workers

Because Zend can send events to a webhook, a bot doesn't need a server at all. `examples/bots/pulse-worker/` in this repo is a complete Worker: Zend posts each message to it, it asks a Gemini model what to say, and it replies through the bot API. Nothing runs between messages.

```bash
zend bot webhook set pulsebot https://pulse-bot.<you>.workers.dev --events message.received
```

The Worker checks the signature, answers Zend at once, and does the model call and reply in the background. It keeps recent chat history in KV and skips events it has already answered. Payment signing uses the Workers Web Crypto API; the example's tests check it produces the same signature as the Node SDK. The example's README has the deploy steps.
