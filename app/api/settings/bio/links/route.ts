import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { bioEditor, ensurePage } from "@/lib/bio";
import { BIO_LABEL_MAX, MAX_BIO_LINKS, cleanBioUrl, cleanLabel } from "@/lib/bio/core";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

const Body = z.object({ label: z.string().max(200), url: z.string().max(2000) });

/** R1457: add a button at the bottom of the page. */
export const POST = route(
  async (req, { user }) => {
    if (user.actor) throw new HttpError(403, "Only the studio owner can change the link page.", "NOT_OWNER");
    const b = Body.parse(await req.json());
    const label = cleanLabel(b.label, BIO_LABEL_MAX);
    if (!label) throw new HttpError(400, "Give the button a name.", "LABEL");
    const url = cleanBioUrl(b.url, siteUrl());
    if (!url) throw new HttpError(400, "That address can't be used. Paste a full web address that starts with https://.", "URL");
    await ensurePage(user.id);
    const count = await db.bioLink.count({ where: { userId: user.id } });
    if (count >= MAX_BIO_LINKS) throw new HttpError(400, `A page holds up to ${MAX_BIO_LINKS} buttons. Remove one first.`, "LIMIT");
    const last = await db.bioLink.findFirst({ where: { userId: user.id }, orderBy: { position: "desc" }, select: { position: true } });
    const made = await db.bioLink.create({ data: { userId: user.id, label, url, position: (last?.position ?? -1) + 1 }, select: { id: true } });
    // Two adds at the same moment can both pass the count. The first MAX_BIO_LINKS buttons stay; a later one steps back.
    const kept = await db.bioLink.findMany({ where: { userId: user.id }, orderBy: [{ position: "asc" }, { id: "asc" }], take: MAX_BIO_LINKS, select: { id: true } });
    if (!kept.some((k) => k.id === made.id)) {
      await db.bioLink.delete({ where: { id: made.id } }).catch(() => null);
      throw new HttpError(400, `A page holds up to ${MAX_BIO_LINKS} buttons. Remove one first.`, "LIMIT");
    }
    return json(await bioEditor(user.id), { status: 201 });
  },
  { limit: [40, 60_000] },
);
