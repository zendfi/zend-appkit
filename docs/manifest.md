# Manifest

Upload with `PUT /api/zend/v2/apps/:id/manifest`. Each upload creates a new version and makes it
active. Invalid manifests return `422 INVALID_MANIFEST` with every problem in `errors[]`.
Unknown top-level fields are rejected.

## Fields

| Field | Type | Required | Rules |
|---|---|---|---|
| `app` | string | yes | Must equal your app slug |
| `name` | string | yes | 1–24 chars, plain language |
| `version` | string | yes | Your own version label |
| `origins` | string[] | yes | 1–5 `https://host[:port]`, no path/query, not on `usezend.app` |
| `entry` | string | no (`/`) | Path opened by default |
| `visibility` | `private` \| `public` | no (`private`) | `public` sends the app to review |
| `permissions` | string[] | no | See below |
| `chatActions` | object[] | no | Entries in the chat **Apps** tray |
| `cardTypes` | string[] | no | `result`, `invite`, `status`; needs `post_card` |
| `interactionTypes` | object | no | Map of type name → state machine |
| `custody` | `contract` \| `creator` | no (`contract`) | Public apps must use `contract` |
| `adapters` | string[] | no | Must be empty for now |
| `webhook` | string | no | `https` URL |
| `limits` | object | no | Only `cardsPerUserPerDay`, ≤ your tier |
| `description` | string | public apps | One line for Discover, ≤ 140 chars, plain language |
| `category` | string | no | `games`, `friends`, `events`, `community` or `tools` (Discover section) |
| `about` | string | no | The long description on your Discover page. Up to 1200 characters in at most 8 paragraphs (a blank line between them), plain language. Changing it never sends a listed app back to review |
| `whatsNew` | string | no | What changed in this version. One line, up to 280 characters, plain language. Shown with the version and date |
| `website` | string | no | Your website: `https://`, no username or password in the link, up to 200 characters |
| `brandColor` | string | no | Your app's colour as `#rrggbb`. Zend uses it on the screens it draws around your app (welcome, consent, loading) |
| `standalone` | boolean | no | `true` to open at `<slug>.z.usezend.app`. Your pages must allow it: see "Your own address" in the screen guide |
| `developer` | object | public apps | `{ name, support, privacy }` (support: email or https; privacy: https) |
| `results` | `none` \| `app` \| `checked` | no (`none`) | How results are decided; required (not `none`) with `prize` |
| `resolverKey` | hex string | with `prize` | 32-byte Ed25519 public key that signs prize results |
| `bot` | string | no | @handle of a bot you own. People who connected the app can hear from it without writing first, and Zend shows "from {name}" next to it. One bot per app; changing it sends a listed app back to review. See [Your app's bot](#your-apps-bot) |


## Your app's bot

Name one of your bots in `bot` (`"bot": "kobolt"`) to make it the app's own automated account.

- Zend checks the bot is yours when you upload the manifest. A bot can belong to one app.
- The consent sheet tells people "@kobolt, its automated account, can message you about what you do in Kobolt."
- People who connected the app (and haven't muted it) can get messages from the bot without writing to it first. Everyone else still has to write first, unless you turn first contact on.
- Zend shows **Automated · from Kobolt** under the bot's name in chats and on its profile. Tapping it opens the app.
- `bot.me()` returns `app: { slug, name }` for a linked bot. People payloads (chats, profiles)
  describe it with `automated: true` and `automated_app: { slug, name }`.
- Links to your app in the bot's messages (`https://app.usezend.app/apps/<slug>?deal=12`) open the app inside Zend. See [Links in chat messages](interactions.md#links-in-chat-messages).

Rules:

| Rule | Detail |
|---|---|
| Handle | 3–20 characters of `a-z`, `0-9`, `.` and `_`. A leading `@` is removed and the handle is lower-cased |
| Owner | An active bot account owned by the app's owner (made with `zend bot create`) |
| One app per bot | A bot linked to another app is refused |
| Review | Adding, changing or removing `bot` sends a listed app back to review |
| Unlink | Leave `bot` out and deploy |
| Suspended app | The link has no effect: no "from" line, `app` is `null`, and connecting the app no longer lets the bot write first |

A bad handle, a handle that isn't one of your active bots, or a bot linked to another app fails
the upload with `INVALID_MANIFEST`, and the reason is in `errors`.

## App icon

Your icon shows in Discover, the app tray, Zend's confirm sheets and the bar above your app.
Upload the image itself; Zend checks it and hosts it, so people never load it from your server.

```sh
zend apps icon my-app ./icon.png          # signed in with `zend login`
ZEND_APP_KEY=zapp_sk_... zend apps icon my-app ./icon.png   # CI
zend apps create my-app "My App" --icon ./icon.png
```

Or `PUT /api/zend/v2/apps/server/icon` with your app key and the image as the body
(`content-type: image/png`).

- PNG, JPEG or WebP, up to 1 MB.
- Square, at least 256 × 256 (512 × 512 is ideal). Non-square images are refused, not cropped.
- Zend resizes it to 512 × 512 and saves a fresh PNG, dropping anything else in the file.
- **Private apps:** the new icon is live at once.
- **Public apps:** the new icon is reviewed first; the current one stays until it's approved.
  `zend apps info` shows a waiting icon.
- Don't use Zend's logo or another brand's; icons that impersonate are rejected.

Without an icon, Zend shows your app's first letter.

## Permissions

| Permission | Unlocks | User consent |
|---|---|---|
| `post_card` | `postCard` | "Post to your feed and chats" toggle |
| `update_bubble` | reserved | — |
| `pay` | `pay` | per payment |
| `request_payment` | `request` | per request |
| `create_link` | `createLink` | per link |
| `email` | email in `verifySession` | "See your email" toggle |
| `wallet_address` | address in `verifySession` | "Send money straight to you" toggle |
| `contacts` | reserved | "See people you choose to share" toggle |
| `attest` | `attest` | none |
| `prize` | `prize.*` | per prize |
| `unlock` | `unlock.*`, server `/apps/server/unlock/*` | per purchase |
| `connect` | `people.connect`, `people.chat` | none; the user's own tap, Zend confirms after |

Consent toggles start off. Users can change them in Settings → Connected apps.

## chatActions

```json
{ "id": "challenge", "label": "Challenge", "sheet": "/play", "interaction": "challenge" }
```
- `id` unique; `label` 1–24 chars, plain language; `sheet` a path on your first origin.
- `interaction` (optional) must be a key of `interactionTypes`. Zend creates that interaction
  with the chat's other person and opens `sheet?interaction=<id>`.

## interactionTypes

```json
"challenge": {
  "states": ["sent", "accepted", "resolved", "expired"],
  "initial": "sent",
  "transitions": { "sent": ["accepted", "expired"], "accepted": ["resolved", "expired"] },
  "terminal": ["resolved", "expired"]
}
```
- 1–12 unique states; `initial` and every `terminal` must be in `states`.
- Transitions may only reference known states. Terminal states can't have transitions.
- If you declare an `expired` state, Zend moves unfinished interactions there at their deadline.

## Plain-language check

`name`, chat action labels, and card text can't contain: sui, blockchain, chain, crypto, token,
usdc, stablecoin, gas, wallet, escrow, contract, zklogin, seed. See [copy-guide.md](copy-guide.md).
