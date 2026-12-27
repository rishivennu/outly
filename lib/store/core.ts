/**
 * R1594 Digital Products Store, the client-safe half: statuses, limits, input rules, the purchase terms and the
 * standard FAQs. Pure, so the admin editor, the public page and the server all judge a product the same way.
 * Money is always an integer number of minor units (paise, cents); nothing here ever multiplies a float price.
 */
import { z } from "zod";
import { formatMoney } from "../billing/money";

export const PRODUCT_STATUSES = ["draft", "published", "unpublished", "archived"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];
export const PRODUCT_STATUS_LABEL: Record<ProductStatus, string> = { draft: "Draft", published: "Published", unpublished: "Unpublished", archived: "Archived" };

export const ORDER_STATUSES = ["pending_payment", "paid", "failed", "cancelled", "expired", "refunded", "partially_refunded", "disputed", "dispute_lost"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  pending_payment: "Pending payment",
  paid: "Paid",
  failed: "Failed",
  cancelled: "Cancelled",
  expired: "Expired",
  refunded: "Refunded",
  partially_refunded: "Partly refunded",
  disputed: "Disputed",
  dispute_lost: "Dispute lost",
};
export const FULFILLMENTS = ["pending", "queued", "sent", "failed"] as const;
export type Fulfillment = (typeof FULFILLMENTS)[number];
export const FULFILLMENT_LABEL: Record<Fulfillment, string> = { pending: "Not sent", queued: "Sending", sent: "Delivered", failed: "Delivery failed" };

/** Orders that count as a sale (money kept). A partial refund still leaves a sale. */
export const SOLD: readonly OrderStatus[] = ["paid", "partially_refunded", "disputed"];
/** Orders whose buyer may download. A dispute suspends access until the bank decides. */
export const CAN_DOWNLOAD: readonly OrderStatus[] = ["paid", "partially_refunded"];

/** Currencies Dodo Payments prices one-time products in. INR first: the store's home market. */
export const STORE_CURRENCIES = ["INR", "USD", "EUR", "GBP"] as const;
export type StoreCurrency = (typeof STORE_CURRENCIES)[number];
/** Smallest and largest price we let an admin set, per currency (minor units). Dodo refuses tiny INR charges. */
export const PRICE_BOUNDS: Record<StoreCurrency, { min: number; max: number }> = {
  INR: { min: 50_00, max: 1_00_000_00 },
  USD: { min: 1_00, max: 1_000_00 },
  EUR: { min: 1_00, max: 1_000_00 },
  GBP: { min: 1_00, max: 1_000_00 },
};

export const FILE_MAX_BYTES = 25 * 1024 * 1024; // the paid PDF; parsed in memory on a 320 MB server, so kept modest
export const ATTACH_MAX_BYTES = 8 * 1024 * 1024; // bigger files go by link only (inbox limits, base64 overhead)
export const COVER_MAX_BYTES = 5 * 1024 * 1024;
export const PREVIEW_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const PREVIEW_PAGES_MAX = 10;
export const DOWNLOADS_PER_DAY = 10; // per purchase; generous for phone + laptop + a retry, too few for sharing
export const SIGNED_URL_SECONDS = 120; // the storage link the browser is sent to after every check
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/** Paths under /store that are pages, never product slugs. */
export const RESERVED_SLUGS = ["order", "orders", "access", "recover", "terms", "download", "checkout", "api", "admin", "new", "search", "cart", "index"] as const;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
export const isSlug = (s: string) => SLUG_RE.test(s) && !s.includes("--") && !(RESERVED_SLUGS as readonly string[]).includes(s);

export function slugify(title: string): string {
  const s = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  const base = s || "product";
  return (RESERVED_SLUGS as readonly string[]).includes(base) ? `${base}-guide` : base;
}

/** What a checkout charges: the promotional price when it is set and lower, else the regular price. */
export function chargeMinor(p: { priceMinor: number; promoPriceMinor?: number | null }): number {
  const promo = p.promoPriceMinor;
  return typeof promo === "number" && Number.isInteger(promo) && promo > 0 && promo < p.priceMinor ? promo : p.priceMinor;
}
export const onPromo = (p: { priceMinor: number; promoPriceMinor?: number | null }) => chargeMinor(p) < p.priceMinor;
export const money = (minor: number, currency: string) => formatMoney(minor, currency);

export type TocSection = { title: string; page?: number | null; items: string[] };
export type Faq = { q: string; a: string };

export function parseList(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : [];
  } catch {
    return [];
  }
}
export function parseToc(raw: string | null | undefined): TocSection[] {
  try {
    const v = JSON.parse(raw || "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((s) => s && typeof s.title === "string" && s.title.trim())
      .map((s) => ({ title: String(s.title).trim(), page: Number.isInteger(s.page) && s.page > 0 ? s.page : null, items: Array.isArray(s.items) ? s.items.filter((i: unknown) => typeof i === "string" && i.trim()).map((i: string) => i.trim()) : [] }));
  } catch {
    return [];
  }
}
export function parseFaqs(raw: string | null | undefined): Faq[] {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v.filter((f) => f && typeof f.q === "string" && typeof f.a === "string" && f.q.trim() && f.a.trim()).map((f) => ({ q: f.q.trim(), a: f.a.trim() })) : [];
  } catch {
    return [];
  }
}
export function parsePages(raw: string | null | undefined): number[] {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? [...new Set(v.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b).slice(0, PREVIEW_PAGES_MAX) : [];
  } catch {
    return [];
  }
}

const line = (max: number) => z.string().trim().max(max);
const list = (items: number, max: number) => z.array(z.string().trim().min(1).max(max)).max(items);

/** Everything an admin can type about a product. Prices are minor units; the server re-checks every bound. */
export const ProductInput = z
  .object({
    title: z.string().trim().min(3, "Give the product a title.").max(120),
    slug: z.string().trim().toLowerCase().max(60).optional(),
    subtitle: line(160).default(""),
    summary: line(300).default(""),
    description: line(8000).default(""),
    headline: line(140).default(""),
    currency: z.enum(STORE_CURRENCIES).default("INR"),
    priceMinor: z.number().int(),
    promoPriceMinor: z.number().int().nullable().default(null),
    benefits: list(12, 240).default([]),
    outcomes: list(12, 240).default([]),
    audience: list(10, 240).default([]),
    problems: list(10, 240).default([]),
    toc: z
      .array(z.object({ title: z.string().trim().min(1).max(160), page: z.number().int().positive().nullable().optional(), items: list(20, 200).default([]) }))
      .max(40)
      .default([]),
    faqs: z.array(z.object({ q: z.string().trim().min(1).max(200), a: z.string().trim().min(1).max(1200) })).max(15).default([]),
    terms: line(3000).default(""),
    seoTitle: line(70).default(""),
    seoDescription: line(170).default(""),
    previewPages: z.array(z.number().int().positive()).max(PREVIEW_PAGES_MAX).default([]),
  })
  .superRefine((p, ctx) => {
    const b = PRICE_BOUNDS[p.currency];
    if (p.priceMinor < b.min || p.priceMinor > b.max)
      ctx.addIssue({ code: "custom", path: ["priceMinor"], message: `Set a price between ${money(b.min, p.currency)} and ${money(b.max, p.currency)}.` });
    if (p.promoPriceMinor !== null && (p.promoPriceMinor < b.min || p.promoPriceMinor >= p.priceMinor))
      ctx.addIssue({ code: "custom", path: ["promoPriceMinor"], message: `A promotional price is lower than the regular price and at least ${money(b.min, p.currency)}.` });
    if (p.slug && !isSlug(p.slug)) ctx.addIssue({ code: "custom", path: ["slug"], message: "Use lowercase letters, numbers and single hyphens (not a reserved word like order or terms)." });
  });
export type ProductInputT = z.infer<typeof ProductInput>;

/** What must be true before a product can go on sale. Returned as plain sentences for the editor. */
export function publishProblems(p: { title: string; summary: string; priceMinor: number; currency: string; currentVersionId: string | null; coverUrl: string; benefits: string; toc: string }): string[] {
  const out: string[] = [];
  if (!p.currentVersionId) out.push("Upload the PDF.");
  if (!p.coverUrl) out.push("Add a cover image.");
  if (!p.summary.trim()) out.push("Write a short description.");
  if (!parseList(p.benefits).length) out.push("List at least one thing the buyer gets.");
  if (!parseToc(p.toc).length) out.push("Add the table of contents.");
  const b = PRICE_BOUNDS[p.currency as StoreCurrency];
  if (!b) out.push("Pick a supported currency.");
  else if (p.priceMinor < b.min || p.priceMinor > b.max) out.push("Fix the price.");
  return out;
}

/**
 * Claims Dodo's acceptance policy and consumer law rule out for an information product. The AI draft drops any
 * line that matches; the editor shows a warning on hand-written text but never blocks it.
 */
export const RISKY_CLAIM_RE =
  /\b(guarantee[ds]?|guaranteed results?|get rich|make money (?:fast|online|while you sleep)|passive income|earn (?:up to )?(?:₹|rs\.?|inr|\$|usd)\s?\d[\d,.]*(?:k|l)?|\d+\s?(?:k|lakh|lakhs|crore)\s+(?:a|per)\s+month|overnight success|100% (?:success|results)|risk[- ]free|testimonials?|customer reviews?|rated \d(?:\.\d)? stars?)\b/i;
export const riskyClaims = (texts: string[]) => texts.filter((t) => RISKY_CLAIM_RE.test(t));

/** Tracking parameters kept on an order so sales can be credited to Instagram, YouTube, WhatsApp... */
export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ref"] as const;
export function pickUtm(input: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of UTM_KEYS) {
    const v = input?.[k];
    if (typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, 100).replace(/[^\p{L}\p{N} ._\-+/:@]/gu, "");
  }
  return out;
}
/** The traffic source an order is credited to: utm_source, else ref, else "direct". */
export const sourceOf = (utm: Record<string, string>) => (utm.utm_source || utm.ref || "direct").toLowerCase().slice(0, 40);

// ------------------------------------------------------------------ purchase terms

/** Bump the version whenever a word below changes: every order stores the version it was accepted under. */
export const STORE_POLICY_VERSION = "2026-12-27";
export const STORE_POLICY: { title: string; text: string }[] = [
  { title: "Digital product", text: "This purchase gives you access to a downloadable digital product in PDF format. No physical product will be shipped." },
  { title: "Delivery", text: "Access is provided electronically after your payment is verified, through the email address used for the purchase." },
  {
    title: "Personal-use licence",
    text: "Unless the product page says otherwise, the material is licensed for your personal use. Redistribution, resale, public uploading or commercial reproduction is not allowed.",
  },
  {
    title: "Refund policy",
    text: "Because the product is downloadable, change-of-mind refunds may be restricted once it has been delivered. This never limits your rights under applicable consumer protection law or Dodo Payments' refund rules, and refunds are always available for the problems below.",
  },
  {
    title: "Delivery issues",
    text: "If a file is missing or defective, a download does not work, you were charged twice or something else went wrong with the payment, contact support and we will fix it, resend it or refund you.",
  },
  { title: "Disclaimer", text: "Educational material is provided for information only and does not guarantee any specific result, earnings or performance." },
  {
    title: "Privacy",
    text: "Your details are used to verify the payment, deliver the product, give support and for the other lawful purposes described in our Privacy Policy. Dodo Payments processes the payment as merchant of record.",
  },
];

export const POLICY_LINKS = [
  { href: "/store/terms", label: "Store terms" },
  { href: "/store/terms#refunds", label: "Refund Policy" },
  { href: "/terms", label: "Terms and Conditions" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/contact", label: "Contact support" },
] as const;

/** The questions every product page answers, before the product's own FAQs. */
export function standardFaqs(o: { supportEmail: string; pageCount?: number | null }): Faq[] {
  return [
    {
      q: "How will I receive my PDF?",
      a: "Right after your payment is confirmed, we email the PDF to the address you enter at checkout, with a secure download button. Small files are attached to the email as well. The confirmation page also has a download button.",
    },
    { q: "Do I need an Outlly account?", a: "No. You only need an email address. There is no sign-up, password or subscription." },
    { q: "Can I access it on my phone?", a: `Yes. It is a standard PDF${o.pageCount ? ` (${o.pageCount} pages)` : ""} that opens on any phone, tablet or computer.` },
    {
      q: "What happens if I don't receive the email?",
      a: `Check your spam or promotions folder first. You can also get a new email from the order page or from "Find my purchase" on the store, or write to ${o.supportEmail} with your order reference.`,
    },
    {
      q: "What is the refund policy?",
      a: "Change-of-mind refunds may be restricted once the file is delivered, as it is a download. If the file is missing or broken, you were charged twice or the payment went wrong, we fix it or refund you. Your rights under consumer protection law always apply.",
    },
    { q: "Is this a recurring payment?", a: "No. You pay once and keep the PDF. Nothing renews and nothing is charged later." },
  ];
}

// ------------------------------------------------------------------ shapes shared by the server and the pages

export type FileView = { id: string; version: number; fileName: string; sizeBytes: number; pageCount: number; createdAt: string; current: boolean };
export type PreviewView = { id: string; kind: "pdf" | "image"; url: string; label: string; pages: number[] };

/** One product as the admin editor sees it. */
export type AdminProductView = {
  id: string;
  slug: string;
  status: ProductStatus;
  title: string;
  subtitle: string;
  summary: string;
  description: string;
  headline: string;
  currency: StoreCurrency;
  priceMinor: number;
  promoPriceMinor: number | null;
  benefits: string[];
  outcomes: string[];
  audience: string[];
  problems: string[];
  toc: TocSection[];
  faqs: Faq[];
  terms: string;
  seoTitle: string;
  seoDescription: string;
  coverUrl: string;
  previewPages: number[];
  file: FileView | null;
  versions: FileView[];
  previews: PreviewView[];
  dodoError: string;
  dodoSyncedAt: string | null;
  url: string;
  publishedAt: string | null;
  updatedAt: string;
  notReady: string[];
  sales: number;
  revenueMinor: number;
};

/** One product as a visitor sees it. Nothing here can lead to the paid file. */
export type PublicProductView = {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  headline: string;
  summary: string;
  paragraphs: string[];
  currency: StoreCurrency;
  priceMinor: number;
  chargeMinor: number;
  onPromo: boolean;
  benefits: string[];
  outcomes: string[];
  audience: string[];
  problems: string[];
  toc: TocSection[];
  faqs: Faq[];
  terms: string;
  coverUrl: string;
  pageCount: number;
  sizeBytes: number;
  previews: PreviewView[];
  seoTitle: string;
  seoDescription: string;
  updatedAt: string;
  url: string;
};

export const fmtSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Why a download link sent the buyer back (app/api/store/download, ?e=), in words for the page. */
export const DOWNLOAD_ERRORS: Record<string, string> = {
  EXPIRED: "This download link has expired. Get a fresh one below with the email you bought with.",
  NOT_FOUND: "This link was replaced by a newer one, or isn't complete. Use the newest email, or get a fresh link below.",
  LIMIT: `This purchase was downloaded ${DOWNLOADS_PER_DAY} times in the last 24 hours. Please try again later, or contact support.`,
  NO_ACCESS: "This purchase no longer includes download access. Contact support with your order reference.",
  STORAGE_DOWN: "Downloads are briefly unavailable. Please try again in a few minutes.",
  FILE_MISSING: "We couldn't fetch your file just now. Our team has been told and will email you.",
  RATE_LIMITED: "Too many tries in a short time. Wait a minute and try again.",
};
export const downloadError = (code: string | null | undefined) => (code ? DOWNLOAD_ERRORS[code] ?? "The download didn't start. Please try again, or contact support." : "");
