import { json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { CommunitySwitch, communityOn, saveCommunitySwitch } from "@/lib/community/stats";

export const dynamic = "force-dynamic";

/** R1479: the Live tab switch (Setting "community:config"). GET = {on}; PUT {on} shows or hides the tab for everyone. */
export const GET = adminRoute("platforms", async () => json({ on: await communityOn() }));

export const PUT = adminRoute(
  "platforms",
  async (req, { admin }) => {
    const { on } = CommunitySwitch.parse(await req.json());
    const before = await communityOn();
    await saveCommunitySwitch(on);
    if (before !== on) await adminEvent("integration", `${admin.name} turned the Live tab ${on ? "on" : "off"}`, undefined, "/admin/platforms");
    return json({ on });
  },
  [30, 60_000],
);
