import { json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { saveXNumbersConfig, xNumbersConfig, xNumbersStatus, XNumbersConfig } from "@/lib/insights/x-numbers";

export const dynamic = "force-dynamic";

/** R1432: the "X post numbers" switch and its monthly ceiling of billed post reads (Setting "x-numbers:config"). */
export const GET = adminRoute("platforms", async () => {
  const [config, status] = await Promise.all([xNumbersConfig(), xNumbersStatus()]);
  return json({ config, status });
});

export const PUT = adminRoute(
  "platforms",
  async (req, { admin }) => {
    const config = await saveXNumbersConfig(XNumbersConfig.parse(await req.json()));
    await adminEvent("integration", `${admin.name} turned X post numbers ${config.enabled ? "on" : "off"}`, `Monthly ceiling: ${config.monthlyReads} post reads`, "/admin/platforms");
    return json({ config, status: await xNumbersStatus() });
  },
  [30, 60_000],
);
