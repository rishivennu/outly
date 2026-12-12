import { json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { Release3Config, release3, saveRelease3 } from "@/lib/release3";

export const dynamic = "force-dynamic";

const NAMES: Record<keyof Release3Config, string> = { threadChains: "Threads threads", linkedinPdf: "LinkedIn PDF posts", recycling: "Automatic reposting" };

/** Release 3 switches (Setting "release3:config"). Each is off until a real account test passes. */
export const GET = adminRoute("platforms", async () => json({ config: await release3() }));

export const PUT = adminRoute(
  "platforms",
  async (req, { admin }) => {
    const before = await release3();
    const config = await saveRelease3(Release3Config.parse(await req.json()));
    for (const k of Object.keys(NAMES) as (keyof Release3Config)[])
      if (before[k] !== config[k]) await adminEvent("integration", `${admin.name} turned ${NAMES[k]} ${config[k] ? "on" : "off"}`, undefined, "/admin/platforms");
    return json({ config });
  },
  [30, 60_000],
);
