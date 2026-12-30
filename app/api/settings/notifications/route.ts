import { json, route } from "@/lib/http";
import { applyPatch, type NotifyPatch } from "@/lib/notify-core";
import { NotifyPatchInput } from "@/lib/notify-input";
import { loadNotifyPrefs, saveNotifyPrefs, sourcesOf } from "@/lib/notify";
import { vapidKeys } from "@/lib/push/vapid";
import { devicesOf } from "@/lib/push/web-devices";

export const dynamic = "force-dynamic";

/**
 * Settings > Notifications (1118). Owner only, like the rest of /api/settings (lib/team/roles.ts): the
 * notices are about the owner's accounts, posts and billing.
 */
export const GET = route(async (_req, { user }) => {
  const [{ tz, ...prefs }, v, devices, accounts] = await Promise.all([loadNotifyPrefs(user.id), vapidKeys(), devicesOf(user.id), sourcesOf(user.id)]);
  return json({ prefs, tz, publicKey: v.publicKey, devices, accounts });
});

export const PATCH = route(
  async (req, { user }) => {
    const patch = NotifyPatchInput.parse(await req.json()) as NotifyPatch;
    const { tz: _tz, ...cur } = await loadNotifyPrefs(user.id);
    const prefs = await saveNotifyPrefs(user.id, applyPatch(cur, patch));
    return json({ prefs });
  },
  { limit: [60, 60_000] },
);
