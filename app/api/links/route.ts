import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { cleanBioUrl, cleanLabel } from "@/lib/bio/core";
import { createShort, shortLinks } from "@/lib/short-links";
import { SHORT_LABEL_MAX, isOwnLink } from "@/lib/short-links/core";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

const tz = async (userId: string) => (await db.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } })).timezone;

/** R1458: the studio's short links with their taps (Analytics, Links). Members see the studio's links too. */
export const GET = route(async (_req, { user }) => json(await shortLinks(user.id, await tz(user.id))));

const Body = z.object({ url: z.string().max(2000), label: z.string().max(200).optional() });

/** A short link made by hand on the Links tab. */
export const POST = route(
  async (req, { user }) => {
    const b = Body.parse(await req.json());
    const url = cleanBioUrl(b.url, siteUrl());
    if (!url) throw new HttpError(400, "That address can't be used. Paste a full web address that starts with https://.", "URL");
    // A short link to one of our own short links or link pages would count every tap twice.
    if (isOwnLink(url, siteUrl())) throw new HttpError(400, "That is already an Outlly link. Paste the address it goes to instead.", "URL");
    const label = b.label ? cleanLabel(b.label, SHORT_LABEL_MAX) || null : null;
    const made = await createShort(user.id, url, label, "manual");
    return json({ ...(await shortLinks(user.id, await tz(user.id))), made: made.id }, { status: 201 });
  },
  { limit: [60, 3_600_000] },
);
