import { HttpError, json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { UpstashSwitch, pingUpstash, readUpstashSwitch, saveUpstashSwitch, upstashKeysSet, upstashOn } from "@/lib/upstash-switch";
import { upstashStatus } from "@/lib/upstash-status";

export const dynamic = "force-dynamic";

/** R1467: the Upstash switch (Setting "upstash:config"). GET = card status; PUT {on} turns it on or off. */
export const GET = adminRoute("integrations", async () => json({ status: await upstashStatus() }));

export const PUT = adminRoute(
  "integrations",
  async (req, { admin }) => {
    const { on } = UpstashSwitch.parse(await req.json());
    const before = await readUpstashSwitch().catch(() => upstashOn());
    let ms: number | undefined;
    if (on) {
      if (!upstashKeysSet()) throw new HttpError(400, "Add UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN to the server's environment, then redeploy.", "UPSTASH_KEYS_MISSING");
      const ping = await pingUpstash();
      if (!ping.ok) throw new HttpError(502, `${ping.message} Upstash stays off.`, "UPSTASH_UNREACHABLE");
      ms = ping.ms;
    }
    await saveUpstashSwitch(on);
    if (before !== on) await adminEvent("integration", `${admin.name} turned Upstash ${on ? "on" : "off"}`, undefined, "/admin/integrations");
    return json({ status: await upstashStatus(), ms });
  },
  [20, 60_000],
);
