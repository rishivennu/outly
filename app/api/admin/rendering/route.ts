import { z } from "zod";
import { json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { getConfig, saveConfig } from "@/lib/settings";
import { isRolloutStep, normalizeRollout, rolloutLine } from "@/lib/render/rollout-core";

export const dynamic = "force-dynamic";

/** R1585: who is offered making videos on their own device (Setting "rendering"). */
export const GET = adminRoute("platforms", async () => json({ rendering: normalizeRollout(await getConfig("rendering")) }));

const Body = z.object({ editor: z.boolean().optional(), clipper: z.boolean().optional(), percent: z.number().refine(isRolloutStep, "Choose 5, 10, 25, 50 or 100.").optional() }).strict();

/** Saves one or more of the three choices; reaches every studio the next time it opens the export window or the Clipper. */
export const PUT = adminRoute(
  "platforms",
  async (req, { admin }) => {
    const b = Body.parse(await req.json());
    const before = normalizeRollout(await getConfig("rendering"));
    const rendering = normalizeRollout(await saveConfig("rendering", b));
    if (before.editor !== rendering.editor || before.clipper !== rendering.clipper || before.percent !== rendering.percent) await adminEvent("integration", `${admin.name} changed device rendering: ${rolloutLine(rendering)}`, undefined, "/admin/platforms");
    return json({ rendering });
  },
  [30, 60_000],
);
