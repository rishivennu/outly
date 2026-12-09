import "server-only";
import { z } from "zod";
import { HttpError } from "./http";
import { apiBlock } from "./api-keys";
import { entitlements } from "./billing/entitlements";
import type { SessionUser } from "./auth";
import { WEBHOOK_EVENTS } from "./webhook-events";

/* R1424: the Settings > API and webhooks screen's shared bits (app/api/developer/*). */

export const keyBody = z.object({ name: z.string().trim().min(1, "Give the key a name.").max(60, "Keep the name under 60 characters.") }).strict();
export const webhookBody = z
  .object({
    url: z.string().trim().min(1, "Paste the URL Outlly should send events to.").max(2000),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, "Pick at least one event.").max(WEBHOOK_EVENTS.length),
  })
  .strict();
export const activeBody = z.object({ active: z.boolean() }).strict();

/** Webhooks belong to the studio, so only its owner adds or removes them. */
export function assertOwner(user: Pick<SessionUser, "role">) {
  if (user.role !== "owner") throw new HttpError(403, "Only the studio owner can manage webhooks.", "ROLE");
}

export async function apiAccess(ownerId: string) {
  const e = await entitlements(ownerId);
  const block = apiBlock(e);
  return { allowed: !block, planName: e.planName, block };
}
