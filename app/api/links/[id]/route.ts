import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { parsePatch } from "@/lib/patch-body";
import { cleanLabel } from "@/lib/bio/core";
import { shortLinks } from "@/lib/short-links";
import { SHORT_LABEL_MAX } from "@/lib/short-links/core";

export const dynamic = "force-dynamic";

async function owned(userId: string, id: string) {
  const l = await db.shortLink.findFirst({ where: { id: id.slice(0, 40), userId }, select: { id: true } });
  if (!l) throw new HttpError(404, "That short link is gone. Refresh the page.", "NOT_FOUND");
  return l;
}
const tz = async (userId: string) => (await db.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } })).timezone;

const Body = z.object({ label: z.string().max(200), enabled: z.boolean() });

/**
 * R1458: rename a short link (an empty name goes back to the address) or switch it off. Off, a tap goes to the
 * Outlly home page instead, and the link still counts nothing. Editors are kept out by lib/team/roles.ts.
 */
export const PATCH = route<{ params: { id: string } }>(async (req, { user, params }) => {
  const l = await owned(user.id, params.id);
  const b = parsePatch(Body, await req.json());
  await db.shortLink.update({
    where: { id: l.id },
    data: { ...(b.label !== undefined ? { label: cleanLabel(b.label, SHORT_LABEL_MAX) || null } : {}), ...(b.enabled !== undefined ? { enabled: b.enabled } : {}) },
  });
  return json(await shortLinks(user.id, await tz(user.id)));
});

/** Remove a short link and its counts. Posts that carry it send visitors to the home page from then on. */
export const DELETE = route<{ params: { id: string } }>(async (_req, { user, params }) => {
  const l = await owned(user.id, params.id);
  await db.shortLink.delete({ where: { id: l.id } });
  await db.linkStatDay.deleteMany({ where: { kind: "short-tap", refId: l.id } });
  return json(await shortLinks(user.id, await tz(user.id)));
});
