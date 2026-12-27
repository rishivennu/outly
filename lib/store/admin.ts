import "server-only";
import { getConfig, redact } from "../settings";
import { storeDodo } from "./dodo";
import { appBase } from "./products";

/** R1594 store settings as the admin page sees them: secrets only as "set" and their last four characters. */
export async function storeSettingsView() {
  const cfg = await getConfig("store");
  const [live, test] = await Promise.all([storeDodo("live"), storeDodo("test")]);
  return { settings: redact("store", cfg), keys: { live: !!live.apiKey, test: !!test.apiKey }, webhookUrl: `${appBase()}/api/store/webhooks/dodo` };
}
