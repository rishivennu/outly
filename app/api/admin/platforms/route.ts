import { z } from "zod";
import { HttpError, json } from "@/lib/http";
import { adminRoute, adminEvent } from "@/lib/admin/route";
import { getConfig, redact, saveConfig, KEYED_PLATFORMS } from "@/lib/settings";
import { CREDENTIAL_PLATFORMS, PLATFORM_META, PLATFORMS, isCorePlatform } from "@/lib/domain";
import { hasCredentials, livePlatforms, loadKeys } from "@/lib/social/registry";
import { credentialPlatformOn } from "@/lib/social/keys";
import { PLATFORM_STATUS, platformStatus } from "@/lib/admin/platform-status";
import { revalidatePricing } from "@/lib/billing/plans";

const secret = z.union([z.string().trim().max(600), z.null()]).optional();
const Body = z.object({
  platform: z.enum(KEYED_PLATFORMS),
  clientId: z.string().trim().max(300),
  clientSecret: secret,
  /** Instagram and Facebook only (1031f): false = don't ask for the messaging permissions. */
  dms: z.boolean().optional(),
  /** Instagram (R1199): true = ask every creator for the insights permission. LinkedIn (R1463): post numbers for everyone. */
  insights: z.boolean().optional(),
  /** Instagram only (R1455): true = keyword auto-replies open to every paid plan. */
  autoReplies: z.boolean().optional(),
  /** Facebook only (R1462): true = Page comments in the inbox for everyone (asks for the comment permissions). */
  comments: z.boolean().optional(),
  /** Facebook only (R1481): true = ask every creator for read_insights (Page reach, impressions, Reel plays). */
  pageInsights: z.boolean().optional(),
});
/** R1426/R1427: Bluesky and Telegram have no app keys, only an on or off switch (off by default). */
const Switch = z.object({ platform: z.enum(CREDENTIAL_PLATFORMS), on: z.boolean() }).strict();

/** `live` is what the studio offers (core platforms always); `ready` is which platforms creators can actually connect. */
const readyPlatforms = () => PLATFORMS.filter(hasCredentials);
const switches = () => Object.fromEntries(CREDENTIAL_PLATFORMS.map((p) => [p, credentialPlatformOn(p)]));

export const GET = adminRoute("platforms", async () => {
  await loadKeys();
  return json({ platforms: redact("platforms", await getConfig("platforms")), live: livePlatforms(), ready: readyPlatforms(), switches: switches() });
});

export const PUT = adminRoute("platforms", async (req, { admin }) => {
  const raw = await req.json();
  const sw = Switch.safeParse(raw);
  if (sw.success) {
    const { platform, on } = sw.data;
    const v = await saveConfig("platforms", { [platform]: { on } });
    await loadKeys();
    const name = PLATFORM_META[platform].name;
    await adminEvent("integration", `${admin.name} switched ${name} ${on ? "on" : "off"}`, `${name}: ${on ? "creators can connect it" : "only super admins can connect it"}`, "/admin/platforms");
    return json({ platforms: redact("platforms", v), live: livePlatforms(), ready: readyPlatforms(), switches: switches() });
  }
  const b = Body.parse(raw);
  if ((b.platform === "instagram" || b.platform === "facebook") && b.clientId) {
    const other = (await getConfig("platforms"))[b.platform === "instagram" ? "facebook" : "instagram"]?.clientId?.trim();
    if (other && other === b.clientId)
      throw new HttpError(
        400,
        b.platform === "instagram"
          ? "That's the Meta App ID (the one Facebook uses). Instagram needs its own: in your Meta app open Instagram > API setup with Instagram login and copy the Instagram app ID and secret."
          : "That ID is saved as the Instagram app ID. Facebook needs the Meta App ID from App settings > Basic.",
      );
  }
  const dmCapable = b.platform === "instagram" || b.platform === "facebook";
  const storeInsights = (b.platform === "instagram" || b.platform === "linkedin") && b.insights !== undefined;
  const storeAuto = b.platform === "instagram" && b.autoReplies !== undefined;
  const storeComments = b.platform === "facebook" && b.comments !== undefined;
  const storePageInsights = b.platform === "facebook" && b.pageInsights !== undefined;
  const v = await saveConfig("platforms", { [b.platform]: { clientId: b.clientId, clientSecret: b.clientSecret, ...(dmCapable && b.dms !== undefined ? { dms: b.dms } : {}), ...(storeInsights ? { insights: b.insights } : {}), ...(storeAuto ? { autoReplies: b.autoReplies } : {}), ...(storeComments ? { comments: b.comments } : {}), ...(storePageInsights ? { pageInsights: b.pageInsights } : {}) } });
  await loadKeys();
  // R1455b: the plan cards name keyword auto-replies only while they are on, so the pricing pages follow at once.
  if (storeAuto) revalidatePricing();
  const live = livePlatforms();
  const ready = readyPlatforms();
  const name = PLATFORM_META[b.platform].name;
  const saved = v[b.platform];
  const status = platformStatus({ core: isCorePlatform(b.platform), ready: ready.includes(b.platform), idSet: !!saved?.clientId, secretSet: !!saved?.clientSecret });
  await adminEvent("integration", `${admin.name} updated ${name} keys`, `${name}: ${PLATFORM_STATUS[status].label}${dmCapable && b.dms !== undefined ? `, direct messages ${b.dms ? "on" : "off"}` : ""}${storeInsights ? `, ${b.platform === "linkedin" ? "post numbers" : "insights"} ${b.insights ? "on" : "off"}` : ""}${storeAuto ? `, keyword auto-replies ${b.autoReplies ? "on" : "off"}` : ""}${storeComments ? `, Page comments ${b.comments ? "on" : "off"}` : ""}${storePageInsights ? `, Page insights ${b.pageInsights ? "on" : "off"}` : ""}`, "/admin/platforms");
  return json({ platforms: redact("platforms", v), live, ready, switches: switches() });
}, [30, 60_000]);

export const dynamic = "force-dynamic";
