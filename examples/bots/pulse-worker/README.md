# Pulse on Cloudflare Workers

Zend sends each message to this Worker as a signed webhook. The Worker asks a small Gemini model what to
say and replies through the bot API. Nothing runs between messages, so there is no server to keep awake.

Anyone can chat with the bot. Only `OWNER` can make it spend or post, and payments above `MAX_PAY` are
refused in the Worker before they reach Zend. The owner's limits in Zend apply on top.

## Test it on your machine

```bash
cd examples/bots/pulse-worker
npm install
GEMINI_API_KEY=... npm test      # runs the Worker code against a fake Zend and the real Gemini API
```

## Deploy

You need a Cloudflare account and a bot made with `zend bot create`.

```bash
npx wrangler login
npx wrangler kv namespace create PULSE_KV      # paste the id it prints into wrangler.toml
```

Set `OWNER` in `wrangler.toml`, then set the secrets (each command asks for the value):

```bash
npx wrangler secret put ZEND_BOT_API_KEY       # "apiKey" in ~/.zend/bots/<handle>.json
npx wrangler secret put ZEND_BOT_PRIVATE_KEY   # "privateKey"; only needed for payments
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy                            # prints https://pulse-bot.<you>.workers.dev
```

Tell Zend where to send events, and keep the secret it prints:

```bash
zend bot webhook set pulsebot https://pulse-bot.<you>.workers.dev --events message.received
# Secret (shown once): whsec_...
npx wrangler secret put ZEND_WEBHOOK_SECRET    # paste that value
zend bot webhook test pulsebot                 # should say delivered
```

Stop any other copy of the bot (a laptop or server running `gemini-pulse.mjs`) before you switch over, or
both will answer.

## Things to know

- Zend waits 10 seconds for an answer and retries. The Worker answers at once and finishes the model call
  and the reply afterwards. If something fails after that, check `npx wrangler tail`.
- Chat history (the last few messages per chat) and "already answered" markers live in KV for a day. KV's
  free plan allows a limited number of writes a day, and each message writes twice.
- Zend can deliver an event more than once. The Worker skips ones it has seen.
- The webhook secret and bot keys are Worker secrets. They never go in `wrangler.toml` or git.
- Payment signing uses the Workers Web Crypto API. The test proves it produces the same signature as the
  Node SDK, but run a small real payment before relying on it.
