import { WELCOME_DEFAULT, type WelcomeConfig } from "./pwa-welcome";
import { SUPPORT_EMAIL } from "./support";
import "server-only";
import type { CredentialPlatform } from "./domain";
import { revalidateTag } from "next/cache";
import { REFERRAL_DEFAULT, type ReferralConfig } from "./referral-core";
import { db } from "./db";
import { LANDING_DEFAULT } from "./landing";
import { MASCOT_DEFAULT, type MascotConfig } from "./mascot/palettes";
import { FONTS_DEFAULT, type FontConfig } from "./fonts";
import { encrypt, decrypt } from "./crypto";
import { UPDATE_DEFAULT, type UpdateNotice } from "./updates";
import { PRICING_DISPLAY_DEFAULT, type PricingDisplay } from "./billing/display";
import { YOUPI_DEFAULT, type YoupiConfig } from "./billing/youpi";
import { BETA_DEFAULT, type BetaConfig } from "./beta-config";
import { FOUNDING_DEFAULT, type FoundingConfig } from "./founding-config";
import { DASHBOARD_DEFAULT, type DashboardConfig } from "./dashboard-config";
import { NAV_DEFAULT, type NavConfig } from "./nav-config";
import { GLASS_DEFAULT, type GlassConfig } from "./ui-style";
import { ROLLOUT_DEFAULT, type DeviceRollout } from "./render/rollout-core";
import { TOPUP_DEFAULT, type TopUpConfig } from "./billing/topups-core";
import { EXPERIMENTS_DEFAULT, type ExperimentsConfig } from "./billing/experiments-core";
import { INSTALL_DEFAULT, type InstallConfig } from "./pwa-core";
import { BLOG_DEFAULT, upgradeBlogDefaults, type BlogConfig } from "./blog/config";
import { SEO_DEFAULT, type SeoConfig } from "./seo/crawlers";
import { MARKETPLACE_DEFAULT, MARKETPLACE_SECRET_PATHS, type MarketplaceConfig } from "./marketplace/core"; // R1597

/**
 * Integration config lives in the DB so the admin can switch providers without a deploy.
 * Secret fields are encrypted at rest (AES-256-GCM, same key as social tokens) and are
 * never returned to the browser: the admin UI only ever sees "•••• last4".
 */
export type PaymentProvider = "mock" | "stripe" | "razorpay" | "paypal" | "youpi" | "dodo";
export type EmailProvider = "mock" | "resend";

export interface PaymentConfig {
  provider: PaymentProvider;
  mode: "test" | "live";
  stripe: { publishableKey: string; secretKey: string; webhookSecret: string };
  razorpay: { keyId: string; keySecret: string; webhookSecret: string };
  paypal: { clientId: string; clientSecret: string; webhookId: string };
  /** Self-hosted UPI gateway (YOUPI PG). */
  youpi: YoupiConfig;
  /** R1482: Dodo Payments, merchant of record (it invoices the buyer and handles the tax). */
  dodo: { apiKey: string; webhookSecret: string };
  business: { name: string; address: string; gstin: string; taxPercent: number };
}
/** Every platform, keyed the same way so the admin form and the registry stay generic. */
export const KEYED_PLATFORMS = ["instagram", "youtube", "x", "tiktok", "facebook", "threads", "linkedin"] as const;
export type KeyedPlatform = (typeof KEYED_PLATFORMS)[number];
/** `dms` (Instagram and Facebook only, 1031f): false = don't ask for the messaging permissions. Unset = on.
 * `insights` (Instagram, R1199): true = ask every creator for instagram_business_manage_insights. Unset = off.
 *   (LinkedIn, R1463): true = post numbers for everyone, members asked for r_member_postAnalytics. Unset = off.
 * `autoReplies` (Instagram only, R1455): true = keyword auto-replies open to every paid plan. Unset = off.
 * `comments` (Facebook only, R1462): true = Page comments in the inbox for everyone (asks for pages_read_user_content
 * and pages_manage_engagement at login). Unset = off.
 * `pageInsights` (Facebook only, R1481): true = ask every creator for read_insights (Page reach, impressions, Reel
 * plays). Unset = off. */
export type PlatformKeys = Record<KeyedPlatform, { clientId: string; clientSecret: string; dms?: boolean; insights?: boolean; autoReplies?: boolean; comments?: boolean; pageInsights?: boolean }>;
/** R1426/R1427: Bluesky and Telegram have no app keys, only an admin switch. Unset = off. Stored in the same "platforms" config. */
export type CredentialSwitches = Partial<Record<CredentialPlatform, { on?: boolean }>>;

export interface SiteConfig {
  maintenance: boolean;
  message: string;
  /** Free text shown on the page, e.g. "about 30 minutes". */
  eta: string;
  since: string;
  /** When maintenance should be over (ISO), set from the admin's duration picker. Drives the live countdown. "" = no countdown. */
  endsAt: string;
  /** Waitlist mode: new signups are paused, visitors join a queue, the admin invites them in. */
  waitlist: boolean;
  waitlistSince: string;
}

export interface EmailConfig {
  provider: EmailProvider;
  /** Sender for account email: sign-in codes, security alerts, invoices, support. Use the mail. subdomain. */
  from: string;
  /** Sender for marketing email (nudges, win-back, growth, weekly report), on its own subdomain so a spam
   *  complaint there can't drag sign-in codes into the junk folder. "" = use `from`. */
  marketingFrom: string;
  replyTo: string;
  /** webhookSecret (1142): the whsec_ signing secret of the Resend webhook, so delivered / bounced events can be trusted. */
  resend: { apiKey: string; webhookSecret: string };
}

/**
 * R1309 Google Calendar for workshops (lib/google/calendar.ts). The organiser (an admin) connects their Google account
 * once; the refresh token is the secret. Uses the YouTube Google OAuth client (same Google Cloud project) so there is
 * only one Google app to manage. `email` is the connected account, `calendarId` the calendar events land in.
 */
export interface CalendarConfig {
  google: { refreshToken: string; email: string; calendarId: string; connectedAt: string; scope: string };
}

/** WhatsApp sign-in codes through Meta's Cloud API (lib/whatsapp.ts). The token is a secret. */
export interface WhatsAppConfig {
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  token: string;
  /** Approved Authentication template with a copy-code button. */
  template: string;
  /** Template language code, exactly as approved ("en", "en_US"). */
  lang: string;
}

/** R1594 Digital Products Store. Live checkout uses the payments Dodo API key (same Dodo account); test mode has its own
 * key so a full sandbox purchase can run on the real site while subscriptions stay live. Each Dodo webhook endpoint has
 * its own signing secret, so the store endpoint keeps one per mode. */
export interface StoreConfig {
  enabled: boolean;
  mode: "test" | "live";
  test: { apiKey: string; webhookSecret: string };
  live: { webhookSecret: string };
  supportEmail: string;
}

const SECRET_PATHS: Record<string, string[]> = {
  payments: ["stripe.secretKey", "stripe.webhookSecret", "razorpay.keySecret", "razorpay.webhookSecret", "paypal.clientSecret", "youpi.webhookSecret", "dodo.apiKey", "dodo.webhookSecret"],
  platforms: ["instagram", "youtube", "x", "tiktok", "facebook", "threads", "linkedin"].map((p) => `${p}.clientSecret`),
  email: ["resend.apiKey", "resend.webhookSecret"],
  whatsapp: ["token"],
  calendar: ["google.refreshToken"],
  store: ["test.apiKey", "test.webhookSecret", "live.webhookSecret"],
  marketplace: MARKETPLACE_SECRET_PATHS, // R1597
};

export const DEFAULTS = {
  payments: {
    provider: "mock",
    mode: "test",
    stripe: { publishableKey: "", secretKey: "", webhookSecret: "" },
    razorpay: { keyId: "", keySecret: "", webhookSecret: "" },
    paypal: { clientId: "", clientSecret: "", webhookId: "" },
    youpi: { ...YOUPI_DEFAULT },
    dodo: { apiKey: "", webhookSecret: "" },
    business: { name: "Outlly", address: "Gowthami Enclave, G-24, opposite ESI Hospital, Cantonment, Vizianagaram, Andhra Pradesh 535003, India", gstin: "", taxPercent: 0 },
  } as PaymentConfig,
  email: { provider: "mock", from: "Outlly <hello@mail.outlly.com>", marketingFrom: "", replyTo: SUPPORT_EMAIL, resend: { apiKey: "", webhookSecret: "" } } as EmailConfig,
  whatsapp: { enabled: false, phoneNumberId: "", wabaId: "", token: "", template: "outlly_code", lang: "en" } as WhatsAppConfig,
  calendar: { google: { refreshToken: "", email: "", calendarId: "primary", connectedAt: "", scope: "" } } as CalendarConfig, // R1309 workshops
  store: { enabled: false, mode: "test", test: { apiKey: "", webhookSecret: "" }, live: { webhookSecret: "" }, supportEmail: "" } as StoreConfig, // R1594
  marketplace: MARKETPLACE_DEFAULT as MarketplaceConfig, // R1597 creator marketplace, every flag off
  site: { maintenance: false, message: "", eta: "", since: "", endsAt: "", waitlist: false, waitlistSince: "" } as SiteConfig,
  landing: LANDING_DEFAULT,
  pricing: PRICING_DISPLAY_DEFAULT as PricingDisplay,
  mascot: MASCOT_DEFAULT as MascotConfig,
  fonts: FONTS_DEFAULT as FontConfig,
  updates: UPDATE_DEFAULT as UpdateNotice,
  beta: BETA_DEFAULT as BetaConfig,
  founding: FOUNDING_DEFAULT as FoundingConfig,
  referral: REFERRAL_DEFAULT as ReferralConfig,
  dashboard: DASHBOARD_DEFAULT as DashboardConfig,
  nav: NAV_DEFAULT as NavConfig, // R1290 sidebar or dock on desktop
  glass: GLASS_DEFAULT as GlassConfig, // R1501 Liquid Glass, opt-in per person
  rendering: ROLLOUT_DEFAULT as DeviceRollout, // R1585 who is offered making videos on their own device
  topups: TOPUP_DEFAULT as TopUpConfig, // 1096
  experiments: EXPERIMENTS_DEFAULT as ExperimentsConfig, // 1096
  install: INSTALL_DEFAULT as InstallConfig, // 1099 Add to Home Screen banner
  welcome: WELCOME_DEFAULT as WelcomeConfig, // 1100 first launch from the Home Screen
  blog: BLOG_DEFAULT as BlogConfig, // R1175 Content Studio
  seo: SEO_DEFAULT as SeoConfig, // R1370 crawler switches for robots.txt
  platforms: Object.fromEntries(["instagram", "youtube", "x", "tiktok", "facebook", "threads", "linkedin"].map((p) => [p, { clientId: "", clientSecret: "" }])) as PlatformKeys as PlatformKeys & CredentialSwitches,
};
type Key = keyof typeof DEFAULTS;
type Cfg<K extends Key> = (typeof DEFAULTS)[K];

const get = (o: any, p: string) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
const set = (o: any, p: string, v: unknown) => {
  const ks = p.split(".");
  let c = o;
  for (const k of ks.slice(0, -1)) c = c[k] ??= {};
  c[ks[ks.length - 1]] = v;
};
function merge<T>(base: T, over: any): T {
  if (!over || typeof over !== "object") return base;
  const out: any = Array.isArray(base) ? [...(base as any)] : { ...base };
  for (const k of Object.keys(over)) {
    const b = (base as any)?.[k];
    out[k] = b && typeof b === "object" && !Array.isArray(b) ? merge(b, over[k]) : over[k];
  }
  return out;
}

// 15 s in-process cache: config is read on every checkout / email, written rarely.
const g = globalThis as unknown as { __cfg?: Map<string, { at: number; v: unknown }> };
const cache = (g.__cfg ??= new Map());

export async function getConfig<K extends Key>(key: K): Promise<Cfg<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15_000) return hit.v as Cfg<K>;
  return readConfig(key);
}

/**
 * Perf: straight from the database, refreshing the 15 s memory copy. The shared caches (lib/settings-cache.ts) fill
 * through this, so an instance that read a setting just before an admin saved it never re-stores the old copy.
 */
export async function readConfig<K extends Key>(key: K): Promise<Cfg<K>> {
  const row = await db.setting.findUnique({ where: { key } });
  let v: any = structuredClone(DEFAULTS[key]);
  if (row) {
    try {
      const stored = JSON.parse(row.value);
      for (const p of SECRET_PATHS[key] ?? []) {
        const enc = get(stored, p);
        if (typeof enc === "string" && enc) {
          try {
            set(stored, p, decrypt(enc));
          } catch {
            set(stored, p, ""); // key rotated: treat as unset, admin re-enters
          }
        }
      }
      v = merge(v, stored);
      // R1367: saved blog settings still holding the retired default lines get today's (lib/blog/config.ts); read only.
      if (key === "blog") v = upgradeBlogDefaults(v);
    } catch {
      /* corrupt row: fall back to defaults (mock) rather than crash checkout */
    }
  }
  cache.set(key, { at: Date.now(), v });
  return v as Cfg<K>;
}

/**
 * Saves a partial update. A secret field sent as "" or omitted keeps its current value;
 * send `null` to clear it. That way the masked form can be saved without re-typing keys.
 */
export async function saveConfig<K extends Key>(key: K, patch: any): Promise<Cfg<K>> {
  const cur: any = await getConfig(key);
  const next: any = merge(cur, patch);
  for (const p of SECRET_PATHS[key] ?? []) {
    const incoming = get(patch, p);
    if (incoming === undefined || incoming === "") set(next, p, get(cur, p) ?? "");
    else if (incoming === null) set(next, p, "");
  }
  const stored = structuredClone(next);
  for (const p of SECRET_PATHS[key] ?? []) {
    const v = get(stored, p);
    set(stored, p, v ? encrypt(String(v)) : "");
  }
  await db.setting.upsert({ where: { key }, create: { key, value: JSON.stringify(stored) }, update: { value: JSON.stringify(stored) } });
  cache.delete(key);
  expireShared(key);
  return next;
}

/** Tag on every shared cache entry built from a setting, so saving it reaches every instance at once. */
export const settingTag = (key: string) => `setting:${key}`;

function expireShared(key: string) {
  try {
    revalidateTag(settingTag(key));
  } catch {
    /* outside a Next request (tests, workers, scripts) there is no shared cache to expire */
  }
}

/** Browser-safe view: secrets become { set, last4 }. */
export function redact<K extends Key>(key: K, cfg: Cfg<K>) {
  const out: any = structuredClone(cfg);
  for (const p of SECRET_PATHS[key] ?? []) {
    const v = String(get(cfg, p) ?? "");
    set(out, p, v ? { set: true, last4: v.slice(-4) } : { set: false, last4: "" });
  }
  return out;
}
