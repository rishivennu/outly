import "server-only";
import { env } from "./env";
import { creds } from "./social/keys";
import type { CloudKeys } from "./cloud-core";

/**
 * R1461: the pickers' public keys, from the environment. Dropbox needs its app key; Drive needs a browser API key,
 * an OAuth web client (its own, else the YouTube one) and the Cloud project number. Missing pieces hide that picker.
 * All of these are public by design (they go to the browser); no secret is read here.
 */
export function cloudKeys(): CloudKeys {
  const clientId = env.GOOGLE_PICKER_CLIENT_ID || creds("youtube").clientId;
  return {
    dropbox: env.DROPBOX_APP_KEY || null,
    drive: env.GOOGLE_PICKER_API_KEY && env.GOOGLE_PICKER_APP_ID && clientId ? { apiKey: env.GOOGLE_PICKER_API_KEY, clientId, appId: env.GOOGLE_PICKER_APP_ID } : null,
  };
}
