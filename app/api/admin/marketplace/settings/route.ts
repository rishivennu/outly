import { z } from "zod";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { getConfig } from "@/lib/settings";
import { probeRoute, saveMarketplaceConfig } from "@/lib/marketplace/sellers";
import { mpSettingsView } from "@/lib/marketplace/views";
import { needPerm } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";
const NO_STORE = { "cache-control": "private, no-store" };

/** R1597 marketplace settings, secrets redacted. Every admin who can open the panel may read them. */
export const GET = adminRoute("store", async () => json(await mpSettingsView(), { headers: NO_STORE }));

const secret = z.union([z.string().trim().max(300), z.null()]).optional();
const int = (min: number, max: number) => z.number().int().min(min).max(max).optional();
const Body = z
  .object({
    enabled: z.boolean().optional(),
    sellerOnboarding: z.boolean().optional(),
    checkout: z.boolean().optional(),
    transfers: z.boolean().optional(),
    mode: z.enum(["test", "live"]).optional(),
    test: z.object({ keyId: z.string().trim().max(100).optional(), keySecret: secret, webhookSecret: secret }).strict().optional(),
    live: z.object({ webhookSecret: secret }).strict().optional(),
    commissionBps: int(0, 5000),
    minCommissionMinor: int(0, 10_000_000),
    holdDays: int(0, 90),
    feeBearer: z.enum(["platform", "seller"]).optional(),
    minPriceMinor: int(100, 100_000_000),
    maxPriceMinor: int(100, 100_000_000),
    termsVersion: z.string().trim().min(1).max(40).optional(),
    tax: z
      .object({ gstOnCommission: z.boolean(), gstBps: z.number().int(), applyTds: z.boolean(), tdsBps: z.number().int(), tdsNoPanBps: z.number().int(), tdsExemptMinor: z.number().int(), applyTcs: z.boolean(), tcsBps: z.number().int(), note: z.string().max(500) })
      .partial()
      .strict()
      .optional(),
  })
  .strict();

/**
 * Save (super admins only). Lane MA's saveMarketplaceConfig runs core.configProblems on the merged result; the
 * live-checkout rule is also checked here first, so Outlly never takes money for sellers without Route transfers.
 * saveMarketplaceConfig writes the audit row.
 */
export const PUT = adminRoute("store", async (req, { admin }) => {
  needPerm(admin.role, "settings");
  const patch = Body.parse(await req.json());
  const before = await getConfig("marketplace");
  const next = { mode: patch.mode ?? before.mode, checkout: patch.checkout ?? before.checkout, transfers: patch.transfers ?? before.transfers };
  if (next.mode === "live" && next.checkout && !next.transfers) throw new HttpError(400, "Live checkout is refused unless transfers is also on.", "LIVE_NEEDS_TRANSFERS", { problems: ["Live checkout is refused unless transfers is also on."] });
  if (next.transfers && !next.checkout) throw new HttpError(400, "Transfers need checkout on.", "INVALID", { problems: ["Transfers need checkout on."] });
  const r = await saveMarketplaceConfig(admin, patch);
  if (!r.ok) throw new HttpError(400, r.problems.join(" "), "INVALID", { problems: r.problems });
  return json({ ...(await mpSettingsView()), message: "Saved." });
}, [30, 60_000]);

const Probe = z.object({ action: z.literal("probe"), accountId: z.string().trim().max(40).regex(/^(acc_[A-Za-z0-9]+)?$/).optional() });

/** The Route check: one read of a linked account proves Route is on for these keys. */
export const POST = adminRoute("store", async (req, { admin }) => {
  needPerm(admin.role, "settings");
  const b = Probe.parse(await req.json());
  const r = await probeRoute(admin, b.accountId || undefined);
  return json({ ...r, ...(await mpSettingsView()) });
}, [10, 60_000]);
