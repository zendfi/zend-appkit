# Webhooks

Set `webhook` in your manifest. Zend POSTs JSON:

```json
{ "id": "6f1c…", "type": "payment.completed", "created_at": "2026-11-02T10:00:00Z", "data": { … } }
```

Headers: `x-zend-signature: t=<unix>,v1=<hex>` and `x-zend-event-id: <id>`.

## Events

| Type | `data` |
|---|---|
| `interaction.created` | The interaction (see [interactions.md](interactions.md)) |
| `interaction.updated` | The interaction after the change |
| `payment.completed` | A `pay`: `{ payment_id, from, to, amount_usd, price_ngn, ngn_per_usd, rate_id, reference }`. Split payments and pay-to-read purchases add `parts` and `transaction_id`. An ask link payment: `{ ask_link_id, from, to, amount_usd, reference }`, plus `method: "bank_transfer"` when paid by Nigerian bank transfer |
| `link.claimed` | `{ link_id, by, amount_usd, reference }` |
| `random.drawn` | A draw finished: `{ interaction_id, label, kind, n, k, value, transaction_id, attestation, verify: { package, registry } }`. Once per draw, whether a page or your server asked |
| `prize.created` | The host funded a prize. `data` is the prize |
| `prize.joined` | A player joined: `{ prize_id, by }` |
| `prize.resolved` | Zend accepted your server's result, or its one correction: `{ prize, digest }`. The dispute window starts now |
| `prize.paid` | The dispute window ended and the winners were paid: `{ prize, reason: "finalized", digest }` |
| `prize.refunded` | The whole prize went back to the host: `{ prize, reason, digest }`. `reason` is `vetoed` (the host cancelled during the dispute window) or `no_result` (no result by the results deadline) |
| `unlock.listed` / `unlock.bought` / `unlock.gifted` | See [unlock.md](unlock.md#webhooks) |
| `people.connected` | `{ from, to, interaction_id, mutual, at }`: `from` added `to`; `mutual` when `to` had already added `from` |

`from`, `to` and `by` are `appUserId`s (`by` on `link.claimed` may be null if the collector has
never connected your app). `price_ngn`, `ngn_per_usd` and `rate_id` are `null` unless the payment
was priced in Naira.

`prize` (and `data` on `prize.created`) is `{ id, app, app_name, host, pot_usd, pot_ngn,
max_players, player_count, join_deadline, resolve_deadline, dispute_secs, dispute_ends, status,
winners, corrected, reference, interaction_id, joined, is_host }`, the same shape as
`zend.prize.get`. In webhooks `joined` and `is_host` are always `false`. `status` is `open`,
`resolved`, `paid` or `refunded`. `winners` is `[{ address, amount_usd, app_user_id }]` once
there's a result. `digest` is the transaction digest of the step that changed the prize.

## Verifying

`v1 = hex(HMAC-SHA256(webhook_secret, "<t>.<raw body>"))`. Use the raw body, before JSON parsing.

```ts
import { verifyWebhook } from "@zendfi/appkit/server";
app.post("/zend/webhook", express.text({ type: "*/*" }), (req, res) => {
  if (!verifyWebhook(req.body, req.header("x-zend-signature") ?? "", SECRET)) return res.sendStatus(401);
  const e = JSON.parse(req.body);
  // dedupe on e.id, then handle
  res.sendStatus(200);
});
```
`verifyWebhook` rejects signatures older than 5 minutes.

## Delivery

- Any 2xx is success. Anything else, or a 10 s timeout, is retried.
- Retries back off from 30 s, doubling, up to 12 attempts (about a day), then stop.
- Events can arrive more than once and out of order. Dedupe on `id`; use interaction `version`
  to ignore stale updates.
- Missed some? `GET /apps/server/events`.
