import { z } from "zod";
import { json, HttpError } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { getConfig, saveConfig } from "@/lib/settings";
import { blockedBots, canBlock } from "@/lib/seo/crawlers";
import { seoAudit } from "@/lib/seo/audit";

export const dynamic = "force-dynamic";

export const GET = adminRoute("seo", async () => json({ blocked: blockedBots(await getConfig("seo")) }));

const Body = z.object({ bot: z.string().min(1).max(60), blocked: z.boolean() }).strict();

export const PATCH = adminRoute("seo", async (req, { admin }) => {
  const b = Body.parse(await req.json());
  if (!canBlock(b.bot)) throw new HttpError(400, "That crawler can't be switched from here.", "LOCKED");
  const before = blockedBots(await getConfig("seo"));
  const cfg = await saveConfig("seo", { blockedBots: { [b.bot]: b.blocked } });
  const after = blockedBots(cfg);
  await seoAudit(admin, "seo.crawler", { targetId: b.bot, before, after });
  return json({ blocked: after });
}, [30, 60_000]);
