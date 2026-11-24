# ZApp Check

A throwaway private ZApp that runs every Zend feature a deal app like Kobolt needs, end to end, against production. One Node process serves the page, answers it, takes Zend's webhooks and runs a test bot. Every result shows in the page's **Log** and in the server's output (`PASS` / `FAIL`).

## Setup (done once)

```bash
zend apps create zapp-check "ZApp Check"      # keep ZEND_APP_KEY and ZEND_WEBHOOK_SECRET
zend apps resolver-key                         # keep ZEND_RESOLVER_SEED; the public key goes in the manifest
```
Secrets live in `~/.zend/zapp-check/secrets.env` (mode 600), never in this folder.

Run it:
```bash
set -a; . ~/.zend/zapp-check/secrets.env; set +a
APP_SLUG=zapp-check node server.mjs            # add BOT=<handle> once the bot exists
cloudflared tunnel --config <empty.yml> --url http://localhost:8787
```
Fill `zapp.template.json` with the tunnel origin and the resolver key, then `zend apps deploy zapp.json`. A new tunnel address means a new deploy.

## Checks that need no phone

`node server-checks.mjs`: app key, prize lookup, result refused for an unknown prize, the missed-webhooks endpoint, payments lookup, a wrong key refused, webhook signatures.

## Phone steps

Two accounts: **A** (owns the app) and **B**. In a chat between them, A taps **+ → Apps → ZApp Check → Run checks**.

| # | Who | Do | Expect |
|---|---|---|---|
| 1 | A | Open from the chat | Consent sheet; page shows "Signed in", the interaction id and both names |
| 2 | B | Tap **Accept (page move)** | State becomes `accepted` |
| 3 | B | **Try "done" from the page** | Refused with `TRANSITION_SERVER_ONLY` (logged as PASS) |
| 4 | A | **Finish from the server** | State `done`; `interaction.updated` webhook arrives |
| 5 | A | **Post a card** (in a new check, before finishing) | Card appears in the chat and opens the page |
| 6 | A and B | **Join and say hello** on both | Each sees the other in the room and gets the message |
| 7 | B | Never write to the bot. Tap **Ask the bot to message me** | B gets a DM from the bot. The chat header says "Automated · from ZApp Check" |
| 8 | B | Tap the link in the bot's message | ZApp Check opens inside Zend with `?ping=bot` in the log |
| 9 | B | Write anything to the bot | The bot replies with a link; tap it |
| 10 | A | `zend bot settings <handle> --first-contact on` | Prints a link; approving on A's phone finishes the command |

### Prize steps (need $1 on A; both accounts are ours, so it comes back)

| # | Who | Do | Expect |
|---|---|---|---|
| 11 | A | **Host: create $1 prize** | Zend's sheet; prize id fills in; `prize.created` webhook |
| 12 | A | **Send result now** within 2 minutes | Refused because joining is still open (PASS) |
| 13 | B | Paste the id, **Other phone: join**, within 2 minutes | `prize.joined` webhook |
| 14 | A | After 2 minutes, **Send result: half to the player** | `prize.resolved`; push "Results are in" |
| 15 | | Wait about 11 minutes | `prize.paid`; B gets $0.50, A gets $0.50 back |

Optional second prize: create, join, result, then A taps **Host: stop the payout** during the wait → `prize.refunded` with reason `vetoed`, all $1 back to A.

## The bot

```bash
zend bot create "ZApp Check Bot" --handle <handle> --scopes read,dm_send
```
Approve on A's phone (A needs Zend's human check). Then set `"bot": "<handle>"` in the manifest, deploy, and restart the server with `BOT=<handle>`.
