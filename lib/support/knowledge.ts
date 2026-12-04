import "server-only";
import { FEATURES, HERO, PLATFORM_PITCH } from "../marketing/content";
import { pricingBrief } from "../marketing/plan-copy";
import { copyPlans } from "../billing/plans";
import { PLATFORMS, PLATFORM_META, type Platform } from "../domain";
import { publicLive } from "../marketing/product";
import { liveNow } from "../social/registry";
import { ACTIVE_JOBS_MAX, CANDIDATES_MAX, CLIP_MAX_SEC, CLIP_MIN_SEC, MIN_SOURCE_SEC } from "../clipper/settings-core";
import { BROWSER_MAX_SEC } from "../clipper/executor-core";
import { UPGRADE_COPY } from "../intelligence/entitlements-core";
import { MIN_SAMPLE } from "../intelligence/core";

/**
 * R1351: the Clipper and Intelligence, which the brief never mentioned, so Pip told a creator asking "how does the
 * clipper work?" that Outlly has no clipper. Every limit is read from the constants the Clipper enforces
 * (lib/clipper/settings-core.ts, executor-core.ts) and the Personal Intelligence points from UPGRADE_COPY, so this
 * cannot drift from the product. Which paid plans carry Personal Intelligence is an admin setting, so no plan is named.
 */
export const CLIPPER_BRIEF = [
  `Clipper (in the sidebar): turn one long video (a talk, a podcast or a vlog, at least ${MIN_SOURCE_SEC} seconds, MP4 or MOV) into ranked 9:16 shorts.`,
  `It runs in the browser tab, so for now a video can be up to ${BROWSER_MAX_SEC / 60} minutes long, and the tab must stay open while it works; a stopped job can be resumed from the Clipper page.`,
  `Steps: upload, the Clipper transcribes the video, finds up to ${CANDIDATES_MAX} moments worth their own clip (${CLIP_MIN_SEC} to ${CLIP_MAX_SEC} seconds each) and gives each one a reason; you approve or reject each moment, trim it, reframe it to 9:16 by sliding the window (there is no automatic speaker tracking in this version), choose subtitles, and render it.`,
  `Then Post this clip opens it in Create with the caption and hook filled in, where you publish or schedule it like any post. Nothing is posted until you say so. You can also download the rendered clip.`,
  `Moments are ranked by AI when your plan includes AI features (within a daily Clipper allowance); otherwise Outlly's built-in rules rank them. When the daily AI allowance is used up, the page says the rule detector found the moments that time. Up to ${ACTIVE_JOBS_MAX} videos can be in progress at once. The upload counts toward your plan's monthly upload allowance and per-file size limit.`,
].join(" ");

export const INTELLIGENCE_BRIEF = [
  `Intelligence (sidebar): Content Intelligence shows what your published posts actually did, compared like with like (each platform and format only against itself), over 7, 28 or 90 days, judged on the objective you pick (Awareness, Engagement, Community, or the Traffic, Leads and Sales proxies). Every claim shows its numbers, sample size and confidence, and a number a platform does not report is named, never counted as zero.`,
  `It needs at least ${MIN_SAMPLE} published posts with numbers in the period (Instagram, YouTube and Facebook give per-post numbers). It includes a growth overview, topic and category insights, and a weekly intelligence report, the same one Monday's email sends.`,
  `${UPGRADE_COPY.title} is part of the paid plans (Billing shows which): ${UPGRADE_COPY.points.join(" ")}`,
].join(" ");

/**
 * Everything Pip may state as an Outlly fact, besides the FAQ: built from the same copy the site shows,
 * so the bot and the landing page can never disagree. Live platforms follow the admin's keys, and (R1352) plans and
 * their limits follow the plan rows, never a static list.
 */
export async function productBrief() {
  const [keyed, plans] = await Promise.all([liveNow().catch(() => [] as Platform[]), copyPlans()]);
  // R1367: "live" is what every account can use (publicLive), the rule the landing page and the feature pages use. A
  // platform whose keys are saved but whose approval is not confirmed is "not live yet" here too.
  const live = publicLive(keyed);
  const soon = PLATFORMS.filter((p) => !live.includes(p)).map((p) => PLATFORM_META[p].name);
  return [
    `Outlly: ${HERO.sub}`,
    `Live platforms right now: ${live.map((p) => PLATFORM_META[p as keyof typeof PLATFORM_META].name).join(", ") || "none yet"}. Not live yet (switch on once the platform approves our app): ${soon.join(", ") || "none"}.`,
    `Features:\n${FEATURES.map((f) => `- ${f.title}: ${f.body}`).join("\n")}`,
    `Platforms:\n${PLATFORM_PITCH.map((p) => `- ${p.name} (${p.format}): ${p.blurb} Needs: ${p.needs} Specs: ${p.specs.join("; ")}`).join("\n")}`,
    `Pricing: ${pricingBrief(plans)}`,
    `Clipper: ${CLIPPER_BRIEF}`,
    `Intelligence: ${INTELLIGENCE_BRIEF}`,
    `Where things are in the studio: Home (overview, setup checklist and a storage card), Create (upload a video, AI hooks, captions and titles per platform, publish or schedule), Clipper (a long video into ranked 9:16 shorts), Intelligence (what your posts did and why), Calendar (scheduled posts), Content (every post and its per-platform status, retry failed ones), Analytics, Inbox (comments with AI reply suggestions), Accounts (connect or reconnect Instagram, YouTube, X), Billing (plan, invoices, cancel, and what you have used this period: posts, AI captions, uploads and storage, and replies when your plan caps them), Settings (profile, time zone, team, Storage: your files, what they take up, Trash and the upload meter, Security: two-step sign-in and sign out everywhere, Data & Privacy: download my data, delete account), Support (help centre and your requests). Upload and storage usage is on Home, in Billing and in Settings > Storage; Content lists posts, not usage.`,
  ].join("\n\n");
}
