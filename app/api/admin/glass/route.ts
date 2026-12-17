import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { getConfig, saveConfig } from "@/lib/settings";
import { normalizeGlass } from "@/lib/ui-style";

export const GET = adminRoute("site", async () => json({ glass: normalizeGlass(await getConfig("glass")) }));

const Body = z.object({ offer: z.boolean().optional(), intro: z.boolean().optional() }).strict();

/** R1501: Admin > Dashboard style > Liquid Glass: whether people may turn it on, and whether the card invites them. */
export const PUT = adminRoute("site", async (req) => {
  const b = Body.parse(await req.json());
  return json({ glass: normalizeGlass(await saveConfig("glass", b)) });
}, [60, 60_000]);

export const dynamic = "force-dynamic";
