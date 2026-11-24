// Checks that need only the app key: run before the phone steps.
//   set -a; . secrets.env; set +a; node server-checks.mjs
import { ZendServer, verifyWebhook } from "@zendfi/appkit/server";
import { createHmac } from "node:crypto";

const BASE = process.env.ZEND_API ?? "https://api.usezend.app";
const key = process.env.ZEND_APP_KEY;
const zend = new ZendServer(key, BASE);
let failed = 0;
const check = async (name, f, ok) => {
  try {
    const r = await f();
    const pass = ok(r, null);
    if (!pass) failed++;
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}  ${JSON.stringify(r).slice(0, 160)}`);
  } catch (e) {
    const pass = ok(null, e);
    if (!pass) failed++;
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}  ${e.status ?? ""} ${e.code ?? ""} ${e.message}`);
  }
};
const raw = (path) => fetch(`${BASE}/api/zend/v2${path}`, { headers: { authorization: `Bearer ${key}` } })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

await check("app key accepted (unknown interaction is 404, not 401)",
  () => zend.getInteraction("int_doesnotexist0"), (r, e) => e?.status === 404);
await check("prize lookup works (unknown prize is 404)",
  () => zend.getPrize("0x" + "1".repeat(64)), (r, e) => e?.status === 404);
await check("resolve refuses a bad prize before signing anything on chain",
  () => zend.resolvePrize("0x" + "1".repeat(64), [], [], process.env.ZEND_RESOLVER_SEED), (r, e) => e?.status === 404);
await check("missed-webhook catch-up: GET /apps/server/events",
  () => raw("/apps/server/events"), (r) => r?.status === 200);
await check("payments lookup by reference",
  () => raw("/apps/server/payments?reference=check-none"), (r) => r?.status === 200);
await check("bad app key refused",
  () => new ZendServer("zapp_sk_wrong", BASE).getInteraction("int_x"), (r, e) => e?.status === 401);

// Webhook signature helper agrees with Zend's format (t=<unix>,v1=hmac(secret, "t.body")).
const t = Math.floor(Date.now() / 1000);
const sig = createHmac("sha256", process.env.ZEND_WEBHOOK_SECRET).update(`${t}.{"x":1}`).digest("hex");
const okSig = verifyWebhook('{"x":1}', `t=${t},v1=${sig}`, process.env.ZEND_WEBHOOK_SECRET);
const badSig = verifyWebhook('{"x":2}', `t=${t},v1=${sig}`, process.env.ZEND_WEBHOOK_SECRET);
console.log(`${okSig && !badSig ? "PASS" : "FAIL"}  webhook signature check`);
if (!(okSig && !badSig)) failed++;

console.log(failed ? `\n${failed} failed` : "\nAll server checks passed");
process.exit(failed ? 1 : 0);
