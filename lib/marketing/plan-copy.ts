/**
 * R1352: plan limits in the landing copy, the help centre and Pip, read from the live plan rows.
 *
 * The copy was typed once ("the Free plan holds 50 MB in total") and the plans were edited in Admin > Pricing since,
 * so on 12-02 the pricing card said 1 GB while How it works, the FAQ, the help centre and Pip still said 50 MB.
 * Every sentence here is built from the numbers the server enforces, so an admin's edit reaches the copy on the next
 * request. Pure and client-safe (no DB, no "use client"): server code passes the plans in through copyPlans() in
 * lib/billing/plans.ts, which already caps each file limit at the server maximum, exactly as an upload meets it.
 */
import { PRICING_NOTE, PRICING_PAID_NOTE, SIZE_FAQ_A, type Faq, type Step } from "./content";
import { planFeatures, priceLabel, type PublicPlan } from "../billing/money";
import { fmtBytes, MB } from "../billing/access-core";

export type CopyPlan = Pick<
  PublicPlan,
  | "slug" | "name" | "note" | "features" | "state" | "priceMinor" | "currency" | "interval" | "accountLimit"
  | "storageMb" | "maxUploadMb" | "postLimit" | "postPeriod" | "replyLimit" | "aiCaptions" | "captionVideos"
  | "burnCaptions" | "aiMonthly" | "xPostLimit" | "platformLimit" | "analyticsDays"
>;

/** "1 GB", "1.5 GB", "100 MB": binary megabytes, the same label the storage meter shows (fmtBytes). */
export const sizeLabel = (mb: number) => fmtBytes(Math.max(0, mb) * MB);

/** "a, b and c". */
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The free plan the copy describes: the "free" row, else the first plan on sale at no price. Hidden or coming-soon plans never count. */
export function freePlan<T extends CopyPlan>(plans: readonly T[]): T | null {
  const open = plans.filter((p) => p.state === "available");
  return open.find((p) => p.slug === "free") ?? open.find((p) => p.priceMinor === 0) ?? null;
}

/** Paid plans on sale, in card order. */
const paidPlans = <T extends CopyPlan>(plans: readonly T[], free: T | null) => plans.filter((p) => p !== free && p.state === "available" && p.priceMinor > 0);

/** The Free plan's upload limits as a short clause ("up to 100 MB a file, 1 GB in total on Free"), or "" when it sets none. */
export function freeUploadClause(plans: readonly CopyPlan[]): string {
  const f = freePlan(plans);
  if (!f) return "";
  const store = f.storageMb > 0 ? sizeLabel(f.storageMb) : "";
  const file = f.maxUploadMb > 0 ? sizeLabel(f.maxUploadMb) : "";
  if (store && (!file || f.maxUploadMb >= f.storageMb)) return `the ${f.name} plan holds ${store} in total`;
  if (store) return `up to ${file} a file, ${store} in total on ${f.name}`;
  return file ? `up to ${file} a file on ${f.name}` : "";
}

/** How it works with the live Free limits in step 01. The static copy is returned as it is when there is nothing to add. */
export function stepsFor(steps: readonly Step[], plans: readonly CopyPlan[]): Step[] {
  const clause = freeUploadClause(plans);
  return steps.map((s) => (clause && s.n === "01" && s.body.startsWith("Drag in a file ") ? { ...s, body: s.body.replace("Drag in a file ", `Drag in a file (${clause}) `) } : s));
}

/** The FAQ's size answer from the live plans; SIZE_FAQ_A (no numbers, always true) when there is no free plan to read. */
export function sizeAnswer(plans: readonly CopyPlan[]): string {
  const f = freePlan(plans);
  if (!f) return SIZE_FAQ_A;
  const store = f.storageMb > 0 ? sizeLabel(f.storageMb) : "";
  const file = f.maxUploadMb > 0 ? sizeLabel(f.maxUploadMb) : "";
  const head =
    store && (!file || f.maxUploadMb >= f.storageMb) ? `Yes. The ${f.name} plan gives you ${store} of storage, and one file can use all of it.`
    : store ? `Yes. On the ${f.name} plan one file can be up to ${file}, and everything you upload shares ${store} of storage.`
    : file ? `Yes. On the ${f.name} plan one file can be up to ${file}, with no cap on total storage.`
    : "";
  if (!head) return SIZE_FAQ_A;
  // Only true while a free file is small: a long 4K export runs to gigabytes.
  const fileMb = file ? f.maxUploadMb : f.storageMb;
  const clip = fileMb <= 500 ? " A trimmed vertical clip usually fits; a long 4K export will not." : "";
  const paid = paidPlans(plans, f);
  const more = paid.map((p) => (p.storageMb > 0 ? `${sizeLabel(p.storageMb)} on ${p.name}` : `no storage cap on ${p.name}`));
  const bigger = paid.filter((p) => p.maxUploadMb > (f.maxUploadMb || Infinity));
  const sizes = [...new Set(bigger.map((p) => p.maxUploadMb))];
  const files = !bigger.length ? ""
    : sizes.length === 1 && bigger.length === paid.length ? ` One file can be up to ${sizeLabel(sizes[0])} on any paid plan.`
    : ` One file can be up to ${and(bigger.map((p) => `${sizeLabel(p.maxUploadMb)} on ${p.name}`))}.`;
  return `${head}${clip}${more.length ? ` Paid plans hold more: ${and(more)}.` : ""}${files}`;
}

/** The FAQ with the size answer filled in from the live plans. Any other answer, and an edited size answer, is left as it is. */
export function faqsFor<T extends Faq>(faqs: readonly T[], plans: readonly CopyPlan[]): T[] {
  if (!faqs.some((f) => f.a === SIZE_FAQ_A)) return [...faqs];
  const a = sizeAnswer(plans);
  return faqs.map((f) => (f.a === SIZE_FAQ_A ? { ...f, a } : f));
}

/** Every limit a plan enforces, in words: what Pip may quote. The card text alone can be out of date or leave a number out. */
export function planLimits(p: CopyPlan): string[] {
  return [
    p.postLimit > 0 ? `${p.postLimit} posts a ${p.postPeriod}` : "unlimited posts",
    p.xPostLimit === -1 ? "X is not on this plan" : p.xPostLimit > 0 ? `${p.xPostLimit} posts to X a month` : "",
    p.platformLimit > 0 ? `any ${p.platformLimit} platforms connected at once` : "",
    !p.aiCaptions ? "no AI captions" : p.captionVideos > 0 ? `AI captions on ${p.captionVideos} videos a month` : "AI captions on every video",
    p.aiCaptions && !p.burnCaptions ? "burning captions into the video is on paid plans" : "",
    p.aiMonthly > 0 ? `${p.aiMonthly} AI requests a month` : "",
    p.replyLimit > 0 ? `${p.replyLimit} inbox replies a week` : "unlimited inbox replies",
    p.maxUploadMb > 0 ? `one file up to ${sizeLabel(p.maxUploadMb)}` : "",
    p.storageMb > 0 ? `${sizeLabel(p.storageMb)} of storage in total` : "no storage cap",
    `${p.analyticsDays > 0 ? p.analyticsDays : 90} days of analytics history`,
  ].filter(Boolean);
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
    ...shown.map((p) => `- ${p.name} (${p.state === "soon" ? "coming soon" : "on sale"}, ${priceLabel(p)}): ${p.note.replace(/[.\s]+$/, "")}. Card: ${planFeatures(p).join("; ")}. Limits: ${planLimits(p).join("; ")}.`),
  ].filter(Boolean).join("\n");
}
