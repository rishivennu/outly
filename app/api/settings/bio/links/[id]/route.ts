import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { parsePatch } from "@/lib/patch-body";
import { bioEditor } from "@/lib/bio";
import { BIO_LABEL_MAX, cleanBioUrl, cleanLabel } from "@/lib/bio/core";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

async function owned(userId: string, id: string) {
  const l = await db.bioLink.findFirst({ where: { id: id.slice(0, 40), userId }, select: { id: true } });
  if (!l) throw new HttpError(404, "That button is gone. Refresh the page.", "NOT_FOUND");
  return l;
}

const Body = z.object({ label: z.string().max(200), url: z.string().max(2000), enabled: z.boolean() });

/** R1457: rename a button, change where it goes, or switch it off (it stays in the list, off the page). */
export const PATCH = route<{ params: { id: string } }>(async (req, { user, params }) => {
  if (user.actor) throw new HttpError(403, "Only the studio owner can change the link page.", "NOT_OWNER");
  const l = await owned(user.id, params.id);
  const b = parsePatch(Body, await req.json());
  const data: { label?: string; url?: string; enabled?: boolean } = {};
  if (b.label !== undefined) {
    data.label = cleanLabel(b.label, BIO_LABEL_MAX);
    if (!data.label) throw new HttpError(400, "Give the button a name.", "LABEL");
  }
  if (b.url !== undefined) {
    const url = cleanBioUrl(b.url, siteUrl());
    if (!url) throw new HttpError(400, "That address can't be used. Paste a full web address that starts with https://.", "URL");
    data.url = url;
  }
  if (b.enabled !== undefined) data.enabled = b.enabled;
  await db.bioLink.update({ where: { id: l.id }, data });
  return json(await bioEditor(user.id));
});

export const DELETE = route<{ params: { id: string } }>(async (_req, { user, params }) => {
  if (user.actor) throw new HttpError(403, "Only the studio owner can change the link page.", "NOT_OWNER");
  const l = await owned(user.id, params.id);
  await db.bioLink.delete({ where: { id: l.id } });
  await db.linkStatDay.deleteMany({ where: { kind: "bio-tap", refId: l.id } });
  return json(await bioEditor(user.id));
});
