import "server-only";
import { db } from "../db";
import { cached, invalidate } from "../cache";
import { FAQS, INSTAGRAM_FAQ_A, PUBLISH_FAQ_A, PUBLISH_FAQ_A_1367, PUBLISH_FAQ_A_1374, PUBLISH_FAQ_A_1469, SIZE_FAQ_A, X_FAQ_A, X_FAQ_A_1374 } from "../marketing/content";
import { CLIP_FAQ_Q, clipAnswer, sizeAnswer } from "../marketing/plan-copy";
import { copyPlans } from "../billing/plans";
import { viewingNow } from "../view-as-guard";

export const FAQ_CATEGORIES = ["Payments", "Account", "Publishing", "Technical"] as const;

/** P4: the Music and copyright note on Create links here. Ships by default; also the fallback when the row is missing. */
export const MUSIC_FAQ = {
  category: "Publishing",
  q: "Will music in my video get it muted or flagged?",
  a: "It can. Instagram and YouTube check the sound in every video against songs that labels and artists own. On Instagram a match can mute the sound, limit who sees the post, or take it down. On YouTube it can bring a copyright claim, which lets the owner block the video or earn from it. Outlly posts the sound already in your file. It can't add music or clear a song for you. Original audio is safest: your own voice, sounds you recorded, or music you made or have a licence for. If a platform mutes a post, it usually stays up without sound. On YouTube you can often remove the claimed song in YouTube Studio. Anywhere else, delete the post and send a version with audio you own. Outlly never mutes or removes anything itself.",
};

/** R1464: Billing left the sidebar's list for the account menu, so the invoice answer says where it is now. */
export const INVOICE_FAQ_A_OLD = "Open Billing from the sidebar. Every successful payment has a PDF invoice you can download any time, and a copy is emailed to you the moment the payment goes through.";
export const INVOICE_FAQ_A = "Open Billing from the account menu (press your profile picture at the bottom of the sidebar, or open the menu on a phone). Every successful payment has a PDF invoice you can download any time, and a copy is emailed to you the moment the payment goes through.";
const EXTRA: { category: string; q: string; a: string }[] = [
  { category: "Payments", q: "Which payment methods do you accept?", a: "Cards, UPI and net banking through our payment partner. The exact options appear on the checkout screen and depend on your country." },
  { category: "Payments", q: "Where can I download my invoices?", a: INVOICE_FAQ_A },
  { category: "Payments", q: "My payment failed. Was I charged?", a: "No. A failed payment is never charged. If money left your account anyway, it is usually a temporary hold that your bank releases within 5 to 7 working days. Try again, or use a different method." },
  { category: "Payments", q: "How do I cancel my subscription?", a: "Open Billing and choose Cancel plan. You keep everything until the end of the period you paid for, then the account moves to Free. You can resume any time before that date." },
  { category: "Payments", q: "Can I get a refund?", a: "Yes. Your first payment has a 30-day money-back guarantee: open Billing and press Refund my payment, no reason needed. Your plan ends then and you move to Free, keeping your posts and media. Card, PayPal and Razorpay refunds go back at once (banks take 5 to 10 working days to show them); UPI ones are sent back by hand, usually within 2 working days. After 30 days, or for a later payment, ask our team here and a person will review it." },
  { category: "Account", q: "How do I reset my password?", a: "On the sign-in page choose Forgot password, or sign in with Google if that is how you joined. If you no longer have access to the email, contact us from this chat." },
  { category: "Account", q: "How do I change the email on my account?", a: "Email changes need a quick identity check, so ask from this chat and our team will handle it." },
  { category: "Account", q: "How do I delete my account?", a: "Open Settings and find Your data. Choose Delete account and type your account email to confirm. Your uploads, posts and connected accounts are removed and any active plan is cancelled. This can't be undone. To only stop Outlly posting somewhere, disconnect that platform in Accounts instead. You can also download a copy of your data from the same place first." },
  { category: "Technical", q: "My upload is stuck. What can I do?", a: "Check the file is MP4 or MOV and under the size limit of your plan, then retry. Big uploads resume where they left off, so a dropped connection doesn't mean starting over." },
  MUSIC_FAQ,
];

/** Short names a link can use to open one entry (/help?faq=music). Matched on the question, so an admin can edit the answer freely. */
export const FAQ_ANCHORS: Record<string, string> = { music: MUSIC_FAQ.q };

/** First run: copy the marketing FAQ plus billing/account answers into the editable table. */
/** One-time, idempotent: FAQ rows seeded before the Outly -> Outlly rename get the new name. */
async function renameBrandInFaq() {
  if (await db.setting.findUnique({ where: { key: "migrate:outlly-faq" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:outlly-faq", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  const rows = await db.faqItem.findMany({ select: { id: true, question: true, answer: true } });
  const fix = (t: string) => t.replace(/\bOutly\b/g, "Outlly");
  for (const r of rows) {
    if (fix(r.question) !== r.question || fix(r.answer) !== r.answer) await db.faqItem.update({ where: { id: r.id }, data: { question: fix(r.question), answer: fix(r.answer) } });
  }
}

/** 10-15: there is no self-serve "Delete account" button; seeded rows that still promise one get the real steps. Admin-edited rows are left alone. */
const OLD_DELETE = "Go to Settings and choose Delete account. Your uploads and posts are removed and active plans are cancelled. This can't be undone.";
async function fixDeleteAnswer() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-delete-1015" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-delete-1015", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  const answer = EXTRA.find((f) => f.q === "How do I delete my account?")?.a;
  if (answer) await db.faqItem.updateMany({ where: { answer: OLD_DELETE }, data: { answer } });
}

/** 10-16: Settings now has a self-serve Delete account (YourDataCard). The 10-15 "ask us" answer is updated; admin-edited rows are left alone. */
const OLD_DELETE_1015 = "Ask from this chat, or the contact page, using your account email. We confirm it is you, cancel any active plan, and delete your account, uploads, posts and connected accounts within 30 days. This can't be undone. To only stop Outlly posting somewhere, disconnect that platform in Accounts instead.";
async function fixDeleteAnswer1016() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-delete-1016" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-delete-1016", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  const answer = EXTRA.find((f) => f.q === "How do I delete my account?")?.a;
  if (answer) await db.faqItem.updateMany({ where: { answer: { in: [OLD_DELETE, OLD_DELETE_1015] } }, data: { answer } });
}

/** 1076: the refund answer said a person reviews every refund; the 30-day guarantee is self-serve now. Admin edits are left alone. */
const OLD_REFUND = "If you were charged by mistake or something did not work, ask our team from this chat and a person will review it. Refunds go back to the original payment method.";
async function fixRefundAnswer() {
  const answer = EXTRA.find((f) => f.q === "Can I get a refund?")?.a;
  if (answer) await db.faqItem.updateMany({ where: { answer: OLD_REFUND }, data: { answer } });
}

/**
 * R1352: the size answer was seeded with the numbers of its day (50 MB) and never followed the plan. Rows that still
 * read a shipped version get the number-free default, which listFaq() fills with the live plan. Admin edits are left alone.
 * R1353: the R1352 default claimed every plan has a storage total; rows holding it move to the corrected default too.
 */
export const OLD_SIZE_ANSWERS = [
  "Yes \u2014 50 MB per file on the free beta, which is the cap on our current storage plan. A trimmed vertical clip of a minute or two usually fits; a long 4K export will not. Larger uploads need a paid storage plan, and raising that cap is part of what the future Creator and Studio plans are for.",
  "Yes. The Free plan gives you 50 MB of storage, and one file can use all of it. A trimmed vertical clip of a minute or two usually fits; a long 4K export will not. Creator raises storage to 500 MB and Studio to 50 GB.",
  "Yes. Every plan has a size limit for one file and a storage total for everything you upload, and the pricing section shows both for each plan. Paid plans raise them.",
];
async function fixSizeAnswer() {
  await db.faqItem.updateMany({ where: { answer: { in: OLD_SIZE_ANSWERS } }, data: { answer: SIZE_FAQ_A } });
}

/**
 * R1367: three seeded answers were wrong about how an account connects. They said publishing needs "a developer app"
 * to exist and be approved (the visitor never needs one), that Instagram must be linked to a Facebook Page (Outlly
 * uses Instagram's own login), and that X depends on "the developer app you connect" (X runs through Outlly's own
 * app, on paid plans). Rows that still hold a shipped version get the corrected answer; admin edits are left alone.
 * Each answer was shipped twice: the first seed used long dashes, the later text commas.
 */
export const OLD_CONNECT_ANSWERS: readonly { old: readonly string[]; answer: string }[] = [
  {
    answer: PUBLISH_FAQ_A,
    old: [
      "It publishes through each platform's official API. For that to work, a developer app has to exist for each platform and be approved for the permissions that posting needs \u2014 which is a review process run by Meta, Google and X, not by us. Until an app is approved and your account is connected, a destination cannot be published to.",
      "It publishes through each platform's official API. For that to work, a developer app has to exist for each platform and be approved for the permissions that posting needs, which is a review process run by Meta, Google and X, not by us. Until an app is approved and your account is connected, a destination cannot be published to.",
    ],
  },
  {
    answer: INSTAGRAM_FAQ_A,
    old: [
      "A professional Instagram account \u2014 Business or Creator \u2014 linked to a Facebook Page. Meta's Content Publishing API does not publish to personal profiles, so a personal account cannot be a destination.",
      "A professional Instagram account (Business or Creator) linked to a Facebook Page. Meta's Content Publishing API does not publish to personal profiles, so a personal account cannot be a destination.",
    ],
  },
  {
    // Same facts, first seed: only the long dashes go.
    answer: FAQS.find((f) => f.q === "What happens when one platform fails?")?.a ?? "",
    old: ["Each destination is its own job. The ones that succeeded stay published, the failed one keeps its real error \u2014 expired token, rejected media, rate limit \u2014 and you can retry only that destination once the cause is fixed."],
  },
  {
    answer: X_FAQ_A,
    old: ["X's API is tiered, and video upload plus posting sits on the paid tiers. Whether X works for you depends on the access level of the developer app you connect. Rate limits on your tier apply to Outlly the same way they apply to any other client."],
  },
];
async function fixConnectAnswers() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-connect-1367" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-connect-1367", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  // No cache call here: listFaq() runs this inside its own cached read, before it reads the rows.
  for (const f of OLD_CONNECT_ANSWERS) if (f.answer) await db.faqItem.updateMany({ where: { answer: { in: [...f.old] } }, data: { answer: f.answer } });
}

/**
 * R1374: the publishing answer named only Instagram, YouTube and X. Threads, Facebook and LinkedIn are live now and
 * TikTok waits on TikTok's approval, so a row still holding the R1367 wording gets the new one, once. Rows on the
 * older wordings were already moved by fixConnectAnswers, which now writes the new answer directly.
 */
export const OLD_PLATFORM_ANSWERS: readonly { old: string; answer: string }[] = [{ old: PUBLISH_FAQ_A_1367, answer: PUBLISH_FAQ_A }];
async function fixPlatformAnswers() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-platforms-1374" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-platforms-1374", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  for (const f of OLD_PLATFORM_ANSWERS) await db.faqItem.updateMany({ where: { answer: f.old }, data: { answer: f.answer } });
}

/**
 * R1469: the R1374 publishing answer called Threads and Facebook open to everyone while Meta's review of the Outlly
 * app is still open. A row still holding that exact wording gets today's, once; an answer an admin wrote stays.
 */
export const OLD_PLATFORM_ANSWERS_1469: readonly { old: string; answer: string }[] = [{ old: PUBLISH_FAQ_A_1374, answer: PUBLISH_FAQ_A }];
async function fixPlatformAnswers1469() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-platforms-1469" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-platforms-1469", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  for (const f of OLD_PLATFORM_ANSWERS_1469) await db.faqItem.updateMany({ where: { answer: f.old }, data: { answer: f.answer } });
}

/**
 * R1599: Meta approved the Page permissions on 12-27 and the Threads app was published on 12-28, so the R1469 answer's
 * "access may be limited" is no longer true. A row still holding that exact wording gets today's, once.
 */
export const OLD_PLATFORM_ANSWERS_1599: readonly { old: string; answer: string }[] = [{ old: PUBLISH_FAQ_A_1469, answer: PUBLISH_FAQ_A }];
async function fixPlatformAnswers1599() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-platforms-1599" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-platforms-1599", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  for (const f of OLD_PLATFORM_ANSWERS_1599) await db.faqItem.updateMany({ where: { answer: f.old }, data: { answer: f.answer } });
}

/**
 * R1425: a post to X can be text alone now. A row still holding the R1374 X answer gets today's, once; an answer an
 * admin wrote stays. Rows on the older wording were moved by fixConnectAnswers, which writes today's answer directly.
 */
export const OLD_X_ANSWERS: readonly { old: string; answer: string }[] = [{ old: X_FAQ_A_1374, answer: X_FAQ_A }];
async function fixXTextAnswer() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-x-text-1425" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-x-text-1425", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  for (const f of OLD_X_ANSWERS) await db.faqItem.updateMany({ where: { answer: f.old }, data: { answer: f.answer } });
}

/** P4: tables seeded before the music entry existed get it once. If an admin deletes it later, it stays deleted. */
async function addMusicFaq() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-music-p4" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-music-p4", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  if (await db.faqItem.findFirst({ where: { question: MUSIC_FAQ.q }, select: { id: true } })) return;
  await db.faqItem.create({ data: { category: MUSIC_FAQ.category, question: MUSIC_FAQ.q, answer: MUSIC_FAQ.a, sortOrder: 200 } });
}

/** R1464: a row still holding the old invoice answer ("from the sidebar") gets today's, once; an admin's own stays. */
async function fixInvoiceAnswer() {
  if (await db.setting.findUnique({ where: { key: "migrate:faq-invoice-1464" }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key: "migrate:faq-invoice-1464", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  await db.faqItem.updateMany({ where: { answer: INVOICE_FAQ_A_OLD }, data: { answer: INVOICE_FAQ_A } });
}

export async function ensureFaq() {
  if ((await db.faqItem.count()) > 0) {
    await renameBrandInFaq();
    await fixDeleteAnswer();
    await fixRefundAnswer();
    await fixSizeAnswer();
    await fixConnectAnswers();
    await fixPlatformAnswers();
    await fixXTextAnswer();
    await fixPlatformAnswers1469();
    await fixPlatformAnswers1599();
    await addMusicFaq();
    await fixInvoiceAnswer();
    return fixDeleteAnswer1016();
  }
  // a unique-key lock row: if two processes race (parallel build workers), only one seeds
  const won = await db.setting.create({ data: { key: "seed:faq", value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  const rows = [
    ...FAQS.map((f, i) => ({ category: /upload|limit|big|export|live/i.test(f.q) ? "Technical" : "Publishing", question: f.q, answer: f.a, sortOrder: i })),
    ...EXTRA.map((f, i) => ({ category: f.category, question: f.q, answer: f.a, sortOrder: 100 + i })),
  ];
  for (const r of rows) await db.faqItem.create({ data: r });
}

export async function listFaq(opts: { all?: boolean } = {}) {
  // R1459: View as is read only, and the one-time FAQ fixes in ensureFaq() write. An admin viewing as someone reads
  // the FAQ as it is (not cached, so a normal request still runs the fixes and fills the cache).
  if (await viewingNow()) return readFaq(opts);
  // The chatbot reads the FAQ on every message; cache it so chat stays fast under load.
  return cached(opts.all ? "faq:all" : "faq:published", 30_000, async () => {
    await ensureFaq();
    return readFaq(opts);
  });
}

async function readFaq(opts: { all?: boolean }) {
  const rows = await db.faqItem.findMany({ where: opts.all ? {} : { published: true }, orderBy: [{ category: "asc" }, { sortOrder: "asc" }] });
  // R1352: readers (the help centre, Pip) get the size answer with the live plan's numbers; the admin list keeps the stored text.
  if (opts.all) return rows;
  const plans = await copyPlans();
  // R1366: the clip-minute answer is built from the plans too, and only exists while a visible plan sells clips.
  const clip = rows.some((r) => r.question === CLIP_FAQ_Q) ? "" : clipAnswer(plans);
  const at = new Date(0);
  const extra = clip ? [{ id: "plan-clip-minutes", category: "Technical", question: CLIP_FAQ_Q, answer: clip, sortOrder: 999, published: true, createdAt: at, updatedAt: at }] : [];
  if (!rows.some((r) => r.answer === SIZE_FAQ_A)) return [...rows, ...extra];
  const answer = sizeAnswer(plans);
  return [...rows.map((r) => (r.answer === SIZE_FAQ_A ? { ...r, answer } : r)), ...extra];
}

/** Call after any FAQ edit so this instance serves the change on the next request. */
export function invalidateFaq() {
  invalidate("faq:");
}
