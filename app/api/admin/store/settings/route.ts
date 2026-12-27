import { z } from "zod";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { canManageStoreMoney } from "@/lib/admin/perms";
import { getConfig, saveConfig } from "@/lib/settings";
import { dodoKeyMode } from "@/lib/billing/dodo-core";
import { connectWebhook, pingDodo, storeDodo } from "@/lib/store/dodo";
import { appBase, audit } from "@/lib/store/products";
import { storeSettingsView as view } from "@/lib/store/admin";

export const dynamic = "force-dynamic";

export const GET = adminRoute("store", async () => json(await view(), { headers: { "cache-control": "private, no-store" } }));

const secret = z.union([z.string().trim().max(300), z.null()]).optional();
const Body = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(["test", "live"]).optional(),
  test: z.object({ apiKey: secret, webhookSecret: secret }).optional(),
  live: z.object({ webhookSecret: secret }).optional(),
  supportEmail: z.union([z.literal(""), z.string().trim().toLowerCase().max(200).pipe(z.email("Enter a valid support email."))]).optional(),
});

/**
 * Save. Turning the store on needs the chosen mode's API key and its webhook (so payments can be confirmed), and only
 * super and finance admins change what takes money: on and off, the mode and the keys.
 */
export const PUT = adminRoute("store", async (req, { admin }) => {
  const b = Body.parse(await req.json());
  const money = b.enabled !== undefined || b.mode !== undefined || b.test !== undefined || b.live !== undefined;
  if (money && !canManageStoreMoney(admin.role)) throw new HttpError(403, "Only super and finance admins can change payments for the store.", "FORBIDDEN");
  if (b.test?.apiKey && dodoKeyMode(b.test.apiKey) === "live") throw new HttpError(400, "That is a live key. The test key starts with dodo_test_ (Dodo dashboard, Test mode, Developer, API keys).", "LIVE_KEY");
  const before = await getConfig("store");
  const next = { ...before, ...(b.enabled !== undefined ? { enabled: b.enabled } : {}), ...(b.mode ? { mode: b.mode } : {}) };
  if (next.enabled) {
    const c = await storeDodo(next.mode);
    const key = next.mode === "test" && b.test?.apiKey ? b.test.apiKey : c.apiKey;
    const hook = (next.mode === "test" ? b.test?.webhookSecret : b.live?.webhookSecret) || before[next.mode].webhookSecret;
    if (!key) throw new HttpError(400, next.mode === "live" ? "Live mode uses the live Dodo API key from Admin > Payments. Add it there first." : "Add the Dodo test API key first.", "NO_KEY");
    if (!hook) throw new HttpError(400, `Connect the ${next.mode} webhook before turning the store on, so payments can be confirmed.`, "NO_WEBHOOK");
  }
  await saveConfig("store", b);
  await audit(admin, "store.settings", "store_settings", null, { enabled: next.enabled, mode: next.mode, keys: !!(b.test || b.live) }, { enabled: before.enabled, mode: before.mode });
  return json(await view());
}, [30, 60_000]);

const Action = z.object({ action: z.enum(["connect_webhook", "ping"]), mode: z.enum(["test", "live"]) });

/** Connect (register on Dodo, or find, and keep its signing secret) or test the webhook and key for one mode. */
export const POST = adminRoute("store", async (req, { admin }) => {
  const a = Action.parse(await req.json());
  const c = await storeDodo(a.mode);
  if (a.action === "ping") return json({ ...(await pingDodo(c)), ...(await view()) });
  if (!canManageStoreMoney(admin.role)) throw new HttpError(403, "Only super and finance admins can connect payments.", "FORBIDDEN");
  if (!c.apiKey) throw new HttpError(400, a.mode === "live" ? "Add the live Dodo API key under Admin > Payments first." : "Save the Dodo test API key first.", "NO_KEY");
  const url = `${appBase()}/api/store/webhooks/dodo`;
  if (!url.startsWith("https://")) throw new HttpError(400, "Dodo only sends webhooks to an https address. Connect it from the live site.", "NOT_HTTPS");
  let r: { id: string; secret: string; created: boolean };
  try {
    r = await connectWebhook(c, url);
  } catch (e) {
    throw new HttpError(502, `Dodo Payments: ${(e as Error).message}`, "DODO");
  }
  await saveConfig("store", { [a.mode]: { webhookSecret: r.secret } });
  await audit(admin, "store.webhook.connect", "store_settings", null, { mode: a.mode, webhookId: r.id, created: r.created });
  return json({ ok: true, message: r.created ? `Webhook created on Dodo (${a.mode}) and connected.` : `Webhook found on Dodo (${a.mode}) and connected.`, ...(await view()) });
}, [20, 60_000]);
