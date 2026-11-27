# Prizes

Hosts put up a prize; players join for free; your server decides the winners; Zend's prize rules
hold the money until then. Entry fees and stakes aren't available.

## Prize or hold

Pass `kind: "hold"` when the money isn't a prize: paying a creator, a job, a bounty, a deposit.
Zend then says "Hold ₦15,000", "Join to get paid from", "Decision made", "Paid out" and "Money
returned" instead of prize and winner wording. The default is `"prize"`. Only the words change;
the rules, limits and webhooks are the same. `getPrize` returns `kind`.

## Setup

1. `zend apps resolver-key` → put `resolverKey` in your manifest, keep `ZEND_RESOLVER_SEED` on your server.
2. Add the `prize` permission and `results: "app"` or `"checked"`.

## Lifecycle

```
create (host funds) → join (players, free) → resolve (your server signs)
   → wait (disputeSecs, see below) → paid
              ↳ correct once (your server)   ↳ host cancels → all back to host
no result by resolveBy → all back to host
```

## Timing

| Setting | Rule |
|---|---|
| `joinInSecs` | At least 60. Joining closes at this time |
| `resolveInSecs` | The results deadline. Later than `joinInSecs`, at most 30 days |
| `disputeSecs` | The wait after results. Default 3600. Under 600 is raised to 600. At most 7 days |
| `maxPlayers` | 1–500 (`INVALID_MAX_PLAYERS`) |

Times count from when the host creates the prize. Times outside these rules fail with
`INVALID_DEADLINES`.

- Results only after joining closes (`TOO_EARLY`, with the closing time) and before the results
  deadline (`RESULT_DEADLINE_PASSED`).
- The dispute window starts when Zend accepts the result. The one correction starts it again.
- Zend pays the winners when the window ends, and returns the whole prize to the host when the
  results deadline passes with no result. It checks about every 60 seconds.
- Host cancel works only during the dispute window and returns the whole prize to the host.
  Before results or after the window: `WINDOW_CLOSED`.

## In your page

```ts
const prize = await zend.prize.create({
  amount: 20, joinInSecs: 3600, resolveInSecs: 86400, maxPlayers: 32,
  disputeSecs: 3600, reference: "tournament_9", interactionId,
});
await zend.prize.join(prize.id);    // players
await zend.prize.cancel(prize.id);  // host, only during the wait after results
```

## On your server

```ts
const zend = new ZendServer(process.env.ZEND_APP_KEY!);
const p = await zend.getPrize(prizeId);          // p.players: [{ address, app_user_id }]
const first = p.players.find((x) => x.app_user_id === winnerId).address;
await zend.resolvePrize(prizeId, [first], [20], process.env.ZEND_RESOLVER_SEED!);
// Made a mistake? Once, during the wait:
await zend.resolvePrize(prizeId, [other], [20], process.env.ZEND_RESOLVER_SEED!, true);
```

Rules (checked by Zend and by the prize contract): winners must have joined, no repeats, at most
50 winners, total ≤ the prize. Anything left over returns to the host.

## The wait after a result

`disputeSecs` is how long the host can stop a payout after your server sends the result. Zend
applies these limits and never refuses a prize for them: it raises the wait instead.

| Tier | Shortest wait |
|---|---|
| private | 10 minutes |
| public | 2 minutes |
| growth | 1 minute |

A wait under 10 minutes also needs a pot of at most $20 and is limited to 50 prizes per app and 10
per host in a rolling day; past that the wait is 10 minutes. `getPrize().dispute_secs` shows the
wait Zend applied. A shorter wait gives the host less time to catch a wrong result, so use the
shortest only when your results are checked before you send them.

## Webhooks

`prize.created`, `prize.joined`, `prize.resolved`, `prize.paid` (`reason: "finalized"`),
`prize.refunded` (`reason`: `vetoed` or `no_result`). Payloads: [webhooks.md](webhooks.md#events).

## Limits

A prize is at least $1 (`BELOW_MINIMUM`). The largest is the lower of your tier's maximum and a
Zend-wide cap, currently $20 (`APP_LIMIT_AMOUNT` above it):

| Tier | Tier maximum | Largest prize today |
|---|---|---|
| private | $20 | $20 |
| public | $100 | $20 |
| growth | $500 | $20 |
