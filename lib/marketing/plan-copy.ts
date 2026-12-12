/**
 * R1352: plan limits in the landing copy, the help centre and Pip, read from the live plan rows.
 *
 * The copy was typed once ("the Free plan holds 50 MB in total") and the plans were edited in Admin > Pricing since,
 * so on 12-02 the pricing card said 1 GB while How it works, the FAQ, the help centre and Pip still said 50 MB.
 * Every sentence here is built from the numbers the server enforces, so an admin's edit reaches the copy on the next
 * request. Pure and client-safe (no DB, no "use client"): server code passes the plans in through copyPlans() in
 * lib/billing/plans.ts, which already caps each file limit at the server maximum, exactly as an upload meets it.
 *
 * R1353: what is enforced depends on the plan's quota policy (lib/storage/quota-core.ts, reserveUpload): "auto" on a
 * free plan means the MONTHLY upload allowance and no storage total at all, so "1 GB in total" was not true while the
 * live Free row ran on auto. uploadLimits() resolves the policy the same way entitlements() does, and every sentence
 * names only the limits it turns on.
 */
import { PRICING_NOTE, PRICING_PAID_NOTE, SIZE_FAQ_A, type Faq, type Step } from "./content";
import { inboxReplyLimitLine, planFeatures, priceLabel, type PublicPlan } from "../billing/money";
import { fmtBytes, MB } from "../billing/access-core";
import { monthlyAllowanceMb, resolvePolicy, usesMonthly, usesStorage, type QuotaPolicy } from "../storage/quota-core";

export type CopyPlan = Pick<
  PublicPlan,
  | "slug" | "name" | "note" | "features" | "state" | "priceMinor" | "currency" | "interval" | "accountLimit"
  | "storageMb" | "maxUploadMb" | "postLimit" | "postPeriod" | "replyLimit" | "aiCaptions" | "captionVideos"
  | "burnCaptions" | "aiMonthly" | "xPostLimit" | "platformLimit" | "analyticsDays" | "uploadMonthlyMb" | "quotaPolicy"
  | "clipMinutes"
> & Partial<Pick<PublicPlan, "agentRuns" | "agentReplies" | "perks" | "keywordReplies">>;

/** "1 GB", "1.5 GB", "100 MB": binary megabytes, the same label the storage meter shows (fmtBytes). */
export const sizeLabel = (mb: number) => fmtBytes(Math.max(0, mb) * MB);

/** "a, b and c". */
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * The upload limits a plan really enforces (R1353), in MB, 0 = not capped: the per-file cap, the storage total (only
 * when the policy counts storage) and the monthly upload allowance (only when it counts uploads; an empty allowance
 * is the server default). Same resolution as entitlements(): "auto" is monthly on a free plan, storage on a paid one.
 */
export function uploadLimits(p: CopyPlan): { policy: QuotaPolicy; fileMb: number; storageMb: number; monthlyMb: number } {
  const policy = resolvePolicy(p.quotaPolicy, p.priceMinor > 0);
  return {
    policy,
    fileMb: Math.max(0, p.maxUploadMb),
    storageMb: usesStorage(policy) ? Math.max(0, p.storageMb) : 0,
    monthlyMb: usesMonthly(policy) ? monthlyAllowanceMb(p.uploadMonthlyMb) : 0,
  };
}

/** The free plan the copy describes: the "free" row, else the first plan on sale at no price. Hidden or coming-soon plans never count. */
export function freePlan<T extends CopyPlan>(plans: readonly T[]): T | null {
  const open = plans.filter((p) => p.state === "available");
  return open.find((p) => p.slug === "free") ?? open.find((p) => p.priceMinor === 0) ?? null;
}

/** Paid plans on sale, in card order. */
const paidPlans = <T extends CopyPlan>(plans: readonly T[], free: T | null) => plans.filter((p) => p !== free && p.state === "available" && p.priceMinor > 0);

/** The totals a plan enforces, as clauses: "2 GB of uploads a month", "1 GB in total". */
function totals(l: ReturnType<typeof uploadLimits>, words: { month: string; store: string }) {
  return [l.monthlyMb > 0 ? `${sizeLabel(l.monthlyMb)} ${words.month}` : "", l.storageMb > 0 ? `${sizeLabel(l.storageMb)} ${words.store}` : ""].filter(Boolean);
}

/** The Free plan's upload limits as a short clause ("up to 100 MB a file, 2 GB of uploads a month on Free"), or "" when it sets none. */
export function freeUploadClause(plans: readonly CopyPlan[]): string {
  const f = freePlan(plans);
  if (!f) return "";
  const l = uploadLimits(f);
  if (l.storageMb > 0 && !l.monthlyMb && (!l.fileMb || l.fileMb >= l.storageMb)) return `the ${f.name} plan holds ${sizeLabel(l.storageMb)} in total`;
  const parts = [l.fileMb > 0 ? `up to ${sizeLabel(l.fileMb)} a file` : "", and(totals(l, { month: "of uploads a month", store: "in total" }))].filter(Boolean);
  return parts.length ? `${parts.join(", ")} on ${f.name}` : "";
}

/** How it works with the live Free limits in step 01. The static copy is returned as it is when there is nothing to add. */
export function stepsFor(steps: readonly Step[], plans: readonly CopyPlan[]): Step[] {
  const clause = freeUploadClause(plans);
  return steps.map((s) => (clause && s.n === "01" && s.body.startsWith("Drag in a file ") ? { ...s, body: s.body.replace("Drag in a file ", `Drag in a file (${clause}) `) } : s));
}

/** What a paid plan enforces, for the FAQ's paid sentence. */
function paidLimit(p: CopyPlan) {
  const l = uploadLimits(p);
  const t = totals(l, { month: "of uploads a month", store: "of storage" });
  return t.length ? and(t) : l.policy === "storage" ? "no storage cap" : l.policy === "monthly" ? "no monthly upload cap" : "no upload or storage cap";
}

/** The FAQ's size answer from the live plans; SIZE_FAQ_A (no numbers, always true) when there is no free plan to read. */
export function sizeAnswer(plans: readonly CopyPlan[]): string {
  const f = freePlan(plans);
  if (!f) return SIZE_FAQ_A;
  const l = uploadLimits(f);
  const file = l.fileMb > 0 ? sizeLabel(l.fileMb) : "";
  const month = l.monthlyMb > 0 ? sizeLabel(l.monthlyMb) : "";
  const store = l.storageMb > 0 ? sizeLabel(l.storageMb) : "";
  let head: string;
  if (store && !month && (!file || l.fileMb >= l.storageMb)) head = `Yes. The ${f.name} plan gives you ${store} of storage, and one file can use all of it.`;
  else if (!file && !month && !store) return SIZE_FAQ_A;
  else {
    const lead = file ? `Yes. On the ${f.name} plan one file can be up to ${file}` : `Yes. On the ${f.name} plan`;
    const rest = month && store ? `you can upload ${month} a month and keep up to ${store} in storage`
      : month ? `you can upload ${month} in total each month; deleting a file does not give that back, and the allowance starts again every month`
      : store ? `everything you upload shares ${store} of storage`
      : usesStorage(l.policy) ? "with no cap on total storage"
      : "with no monthly upload cap";
    head = `${lead}${!file ? " " : rest.startsWith("with ") ? ", " : ", and "}${rest}.`;
  }
  // Only true while the largest file that can fit is small: a long 4K export runs to gigabytes.
  const ceiling = Math.min(...[l.fileMb, l.storageMb, l.monthlyMb].filter((x) => x > 0));
  const clip = ceiling <= 500 ? " A trimmed vertical clip usually fits; a long 4K export will not." : "";
  const paid = paidPlans(plans, f);
  // Every paid plan measured by storage alone: one list of sizes ("no cap" for an uncapped one). "Instead" only
  // when Free counts monthly uploads and not storage; "hold more" only when Free has a storage total of its own.
  const allStorage = paid.length > 0 && paid.every((p) => uploadLimits(p).policy === "storage");
  const stored = (p: CopyPlan) => (p.storageMb > 0 ? `${sizeLabel(p.storageMb)} on ${p.name}` : `no cap on ${p.name}`);
  // "Hold more" compares like with like: only when Free is measured by storage too.
  const more = !paid.length ? ""
    : allStorage && store && !month ? ` Paid plans hold more storage: ${and(paid.map(stored))}.`
    : allStorage && month && !usesStorage(l.policy) ? ` Paid plans count the storage you keep instead: ${and(paid.map(stored))}.`
    : ` On paid plans: ${and(paid.map((p) => `${paidLimit(p)} on ${p.name}`))}.`;
  const bigger = paid.filter((p) => p.maxUploadMb > (l.fileMb || Infinity));
  const sizes = [...new Set(bigger.map((p) => p.maxUploadMb))];
  const files = !bigger.length ? ""
    : sizes.length === 1 && bigger.length === paid.length ? ` One file can be up to ${sizeLabel(sizes[0])} on any paid plan.`
    : ` One file can be up to ${and(bigger.map((p) => `${sizeLabel(p.maxUploadMb)} on ${p.name}`))}.`;
  return `${head}${clip}${more}${files}`;
}

export const CLIP_FAQ_Q = "What is a clip minute?";
/** The same fact without numbers, for pages that quote no limits (/compare, /llms.txt). */
export const CLIPS_PLAN_LINE = "Ready-to-post clips, cut from a long video, framed on the speaker and captioned on Outlly's servers, are on paid plans with a monthly allowance of video minutes. The free plan still finds the moments worth posting and exports clips from the browser tab.";

/** R1366: server clips are sold only while a visible plan has clip minutes (the renderer is on for this deployment). */
export const clipsOn = (plans: readonly CopyPlan[]) => plans.some((p) => p.state !== "hidden" && (p.clipMinutes ?? 0) > 0);

/** The clip-minute answer from the live plans, or "" while no visible plan sells ready-to-post clips. */
export function clipAnswer(plans: readonly CopyPlan[]): string {
  if (!clipsOn(plans)) return "";
  const shown = plans.filter((p) => p.state !== "hidden");
  const withClips = shown.filter((p) => (p.clipMinutes ?? 0) > 0);
  const each = and(withClips.map((p, i) => `${p.clipMinutes}${i === 0 ? " minutes" : ""} on ${p.name}`));
  const f = freePlan(shown);
  const free = f && !(f.clipMinutes > 0) ? ` On ${f.name}, Outlly still finds the moments worth posting and you export the clips from your browser tab.` : "";
  return "Ready-to-post clips are made on Outlly's servers: cut from your long video, framed on the speaker, captions burned in, even while the tab is closed. "
    + "A clip minute is one minute of the long video you upload. Each video counts once, the first time it is made into clips, and edits and re-renders of those clips are free. "
    + `Each month you get ${each}.${free}`;
}

/** The FAQ with the size answer filled in from the live plans, and the clip-minute answer while clips are sold. Any other answer, and an edited size answer, is left as it is. */
export function faqsFor<T extends Faq>(faqs: readonly T[], plans: readonly CopyPlan[]): T[] {
  const clip = clipAnswer(plans);
  const extra = clip && !faqs.some((f) => f.q === CLIP_FAQ_Q) ? [{ q: CLIP_FAQ_Q, a: clip } as T] : [];
  if (!faqs.some((f) => f.a === SIZE_FAQ_A)) return [...faqs, ...extra];
  const a = sizeAnswer(plans);
  return [...faqs.map((f) => (f.a === SIZE_FAQ_A ? { ...f, a } : f)), ...extra];
}

/**
 * R1367: a limit line as public pages print it. planLimits() says "unlimited" for a limit the plan does not set;
 * public copy never uses that word (fair use still applies), so /pricing and /llms-full.txt say "no set limit on".
 */
export const publicLimit = (line: string) => line.replace(/^unlimited (.+)$/, (_, what: string) => `no set limit on ${what}`);

/** Every limit a plan enforces, in words: what Pip may quote. The card text alone can be out of date or leave a number out. */
/** R1440: the Outlly Agent's enforced allowance (lib/agent/usage.ts); "" when the agent isn't on the plan. */
function agentLimit(p: CopyPlan): string {
  const runs = p.agentRuns ?? 0;
  if (runs <= 0 || (p.perks != null && !p.perks.includes("agent"))) return "";
  const replies = p.agentReplies ?? 0;
  return replies > 0
    ? `Outlly Agent: ${runs} tasks and ${replies} automatic replies a month (it uses the plan's AI requests)`
    : `Outlly Agent: ${runs} tasks a month (it uses the plan's AI requests; replies wait for your approval)`;
}

export function planLimits(p: CopyPlan, clips = false): string[] {
  const l = uploadLimits(p);
  return [
    p.postLimit > 0 ? `${p.postLimit} posts a ${p.postPeriod}` : "unlimited posts",
    p.xPostLimit === -1 ? "X is not on this plan" : p.xPostLimit > 0 ? `${p.xPostLimit} posts to X a month` : "",
    p.platformLimit > 0 ? `up to ${p.platformLimit} supported ${p.platformLimit === 1 ? "platform" : "platforms"} connected at once` : "",
    !p.aiCaptions ? "no AI captions" : p.captionVideos > 0 ? `AI captions on ${p.captionVideos} videos a month` : "AI captions on every video",
    p.aiCaptions && !p.burnCaptions ? "captions cannot be burned into the video on this plan" : "",
    p.aiMonthly > 0 ? `${p.aiMonthly} AI requests a month` : "",
    inboxReplyLimitLine(p.replyLimit),
    agentLimit(p),
    // R1455b: plain word matching, no AI, so no monthly count; Outlly paces each account under Meta's hourly limit.
    p.keywordReplies ? "keyword auto-replies on Instagram comments (a public reply and a private message) with no monthly cap, up to 500 messages an hour per account" : "",
    l.fileMb > 0 ? `one file up to ${sizeLabel(l.fileMb)}` : "",
    usesMonthly(l.policy) ? (l.monthlyMb > 0 ? `${sizeLabel(l.monthlyMb)} of uploads a month (deleting a file does not give it back; the allowance starts again each month)` : "no monthly upload cap") : "",
    usesStorage(l.policy) ? (l.storageMb > 0 ? `${sizeLabel(l.storageMb)} of storage in total` : "no storage cap")
      : l.monthlyMb > 0 ? "the storage kept is not capped on this plan; only the monthly upload allowance counts"
      : "the storage kept is not capped on this plan",
    `${p.analyticsDays > 0 ? p.analyticsDays : 90} days of analytics history`,
    !clips ? "" : (p.clipMinutes ?? 0) > 0
      ? `ready-to-post clips from ${p.clipMinutes} minutes of video a month (each video counts once; edits and re-renders are free)`
      : "no ready-to-post clips on the server; Outlly still finds the moments and the clips export from the browser tab",
  ].filter(Boolean);
}

/** One plan's line in Pip's brief. Empty parts are left out rather than shown as ". Card: .". */
function planLine(p: CopyPlan, clips: boolean) {
  const note = p.note.trim().replace(/[.\s]+$/, "");
  const card = planFeatures(p).filter((x) => x.trim());
  return `- ${p.name} (${p.state === "soon" ? "coming soon" : "on sale"}, ${priceLabel(p)}):${note ? ` ${note}.` : ""}${card.length ? ` Card: ${card.join("; ")}.` : ""} Limits: ${planLimits(p, clips).join("; ")}.`;
}

/** Pip's pricing section: the pricing section's own note, then each visible plan with its card text and its enforced limits. */
export function pricingBrief(plans: readonly CopyPlan[]): string {
  const shown = plans.filter((p) => p.state !== "hidden");
  if (!shown.length) return "The plans could not be read just now. Do not state any plan limit or price; point the person to the pricing section on the home page.";
  const paid = paidPlans(shown, freePlan(shown)).length > 0;
  const currency = shown.find((p) => p.priceMinor > 0)?.currency;
  return [
    paid ? PRICING_PAID_NOTE : PRICING_NOTE,
    currency ? `Prices below are the regular monthly price in ${currency}. The pricing section shows the visitor's own currency, yearly prices and any first-time offer, so for those point the person there.` : "",
    // A card is the admin's marketing text and can lag an edit; the limits are the numbers uploads and posts meet.
    "Card is what the plan's card says; Limits are what the product enforces. When a card line and a limit disagree, the limit is what Outlly enforces: quote the limit.",
    ...shown.map((p) => planLine(p, clipsOn(shown))),
  ].filter(Boolean).join("\n");
}
