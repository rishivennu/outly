import "server-only";
import { SUPPORT_EMAIL } from "@/lib/support";
import type { IntelBlock, WeeklyStats } from "../reports/weekly-core";
import { compact } from "../reports/weekly-core";
import { db } from "../db";
import { env } from "../env";
import { getConfig, type EmailConfig } from "../settings";
import { isOptedOut, listFor, unsubPageUrl, unsubPostUrl, type List } from "./unsubscribe";
import { htmlToText } from "./text";

export { htmlToText } from "./text";

export interface Mail {
  to: string;
  subject: string;
  html: string;
  /** Plain-text part. Built from `html` when left out, so no email ever goes out HTML-only. */
  text?: string;
  kind: "invoice" | "ticket_opened" | "ticket_reply" | "test" | "subscription" | "maintenance" | "weekly_report" | "team_invite" | "referral" | "waitlist" | "notice" | "nudge" | "winback" | "growth" | "otp" | "security" | "store" | "beta" | "founding" | "pip_transcript" | "announcement" | "watchdog" | "partner" | "workshop" | "costs";
  attachments?: { filename: string; content: Buffer }[];
  /** Secrets (a sign-in code) masked in the Outbox copy once a real provider has delivered the email. */
  redact?: string[];
  /** Personal content (a Pip transcript, 1126): the Outbox keeps only the subject once it really went out, never the body. */
  private?: boolean;
  /** Resend Idempotency-Key (1142): a retry after a timeout can't send the same campaign email twice. */
  idempotencyKey?: string;
}

/**
 * Sends through whichever provider the admin picked. Mock writes to EmailLog (the admin Outbox)
 * and never leaves the server. A provider failure is logged and returned, never thrown, so a
 * payment or ticket is never rolled back because an email bounced.
 */
export async function sendEmail(m: Mail, cfgOverride?: EmailConfig): Promise<{ ok: boolean; status: string; error?: string; id: string; providerId?: string; code?: number }> {
  const cfg = cfgOverride ?? (await getConfig("email"));
  const list = listFor(m.kind);
  // Marketing to someone who pressed Unsubscribe: don't send, but leave a row so the Outbox explains the gap.
  if (list && (await isOptedOut(m.to, m.kind))) {
    const row = await db.emailLog.create({ data: { to: m.to, subject: m.subject, html: "", kind: m.kind, provider: cfg.provider, status: "skipped", error: `Unsubscribed from ${list === "weekly" ? "the weekly report" : "marketing email"}` } });
    return { ok: true, status: "skipped", id: row.id };
  }
  const biz = (await getConfig("payments").catch(() => null))?.business;
  m = { ...m, html: withAddress(withUnsubscribe(m.html, m.to, list), biz?.name ?? "Outlly", biz?.address ?? "") };
  let status = "mocked";
  let error: string | undefined;
  let providerId: string | undefined;
  let code: number | undefined;
  if (cfg.provider === "resend") {
    if (!cfg.resend.apiKey) {
      status = "failed";
      error = "Resend is selected but no API key is saved.";
    } else {
      try {
        const r = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${cfg.resend.apiKey}`, "content-type": "application/json", ...(m.idempotencyKey ? { "idempotency-key": m.idempotencyKey.slice(0, 256) } : {}) },
          body: JSON.stringify({
            from: senderFor(m.kind, cfg),
            to: [m.to],
            subject: m.subject,
            html: m.html,
            text: m.text ?? htmlToText(m.html),
            reply_to: cfg.replyTo.trim() || SUPPORT_EMAIL, // R1306: empty = the support queue, never the sending subdomain
            headers: list ? unsubscribeHeaders(m.to, list) : undefined,
            attachments: m.attachments?.map((a) => ({ filename: a.filename, content: a.content.toString("base64") })),
          }),
          signal: AbortSignal.timeout(12_000),
        });
        code = r.status;
        if (r.ok) {
          status = "sent";
          // Resend's id for this email: delivery webhooks (bounced, delivered) refer to it.
          providerId = ((await r.json().catch(() => ({}))) as { id?: string }).id || undefined;
          // R1314: one sent email into the cost ledger at the Resend unit price on file (estimate; never blocks the send).
          await import("../costs/ledger").then((l) => l.recordUsage({ provider: "resend", sku: "resend:email", units: 1, category: "email", feature: "email", ref: providerId ? `resend:${providerId}` : undefined, meta: { kind: m.kind } })).catch(() => {});
        } else {
          status = "failed";
          const j = await r.json().catch(() => ({}));
          error = `Resend ${r.status}: ${(j as any).message ?? r.statusText}`;
        }
      } catch (e) {
        status = "failed";
        error = `Could not reach Resend (${(e as Error).name}).`;
      }
    }
  }
  // Mock mode in dev keeps the code readable (the Outbox is the only inbox there); real sends, and anything
  // at all in production, never store it.
  const keep = status === "mocked" && env.NODE_ENV !== "production";
  const logged = keep ? m.html : m.private ? "" : (m.redact ?? []).reduce((h, x) => (x ? h.split(x).join("&bull;".repeat(x.length)) : h), m.html);
  const row = await db.emailLog.create({
    data: { to: m.to, subject: keep ? m.subject : (m.redact ?? []).reduce((t, x) => (x ? t.split(x).join("*".repeat(x.length)) : t), m.subject), html: logged, kind: m.kind, provider: cfg.provider, status, error },
  });
  return { ok: status !== "failed", status, error, id: row.id, providerId, code };
}

/** Marketing kinds go out from the news. sender when one is set; account email always from `from`. */
export function senderFor(kind: Mail["kind"], cfg: Pick<EmailConfig, "from" | "marketingFrom">): string {
  return listFor(kind) ? cfg.marketingFrom?.trim() || cfg.from : cfg.from;
}

/** RFC 8058 one-click unsubscribe. Gmail and Yahoo require both headers from bulk senders since 2024. */
export function unsubscribeHeaders(to: string, list: List): Record<string, string> {
  return { "List-Unsubscribe": `<${unsubPostUrl(to, list)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

const UNSUB_MARK = "<!--outlly:unsub-->";
/** Filled at send time with the business name and postal address (Admin > Integrations > Business). CAN-SPAM wants it on marketing mail. */
const ADDRESS_MARK = "<!--outlly:address-->";

export function withAddress(html: string, name: string, address: string): string {
  const line = [name, address].map((x) => x.trim()).filter(Boolean).join(", ");
  return html.split(ADDRESS_MARK).join(line ? `<div style="padding-top:4px;font-family:${BODY}">${esc(line)}</div>` : "");
}
/** Fills the footer's slot: an Unsubscribe link on marketing email, nothing on account email. */
export function withUnsubscribe(html: string, to: string, list: List | null): string {
  if (!html.includes(UNSUB_MARK)) return html;
  const line = list
    ? `<div style="padding-top:8px;font-family:${BODY}">${list === "weekly" ? "Don't want the weekly report?" : "Don't want emails like this?"} <a href="${unsubPageUrl(to, list)}" style="color:${C.muted};font-family:${BODY};text-decoration:underline">Unsubscribe</a></div>`
    : "";
  return html.split(UNSUB_MARK).join(line);
}

// ------------------------------------------------------------- templates (inline styles + tables: email clients)
const appUrl = () => (process.env.APP_URL ?? "").replace(/\/$/, "");
/** Gmail and Outlook strip web fonts, so every inline style repeats the fallback stack. */
const DISPLAY = "'Bricolage Grotesque','Segoe UI',Helvetica,Arial,sans-serif";
const BODY = "'DM Sans',Helvetica,Arial,sans-serif";
/** Self-hosted (1058): opening an email must not hand the reader's IP to Google (Munich court, 2022). */
const fontCss = () => `${appUrl()}/brand/email/fonts/fonts.css`;

/**
 * R1405 "Daily cast", after the user's reference (a lime card over a photo, bold caps title, a sky band of white stat
 * cards), in Outlly's own colours: electric lime on ink, violet and lavender as support, and the Open Peeps cast from
 * the site (components/ui/art/peeps) in place of photos. An ink band with a dot grid and the app's own lockup (rocket +
 * outlly, logo-dark.png / logo-light.png, drawn from components/brand/Logo.tsx proportions) runs behind the top of a rounded
 * lime card; the card holds the cast member's scene (a PNG in public/brand/email/daily, made by
 * scripts/peeps/email-art.py), the kicker, the title in ink caps and the lead. Detail cards sit on a lavender cloud
 * band under a lime-swash heading; the button is an ink pill with a lime label. Every text/fill pair is at least
 * 4.5:1. Outlook drops background images, radii and shadows: it gets a solid ink hero and lavender, square corners and the same
 * ink outlines, which still reads. Older art (retro/, hero-*.png) stays on the site for emails already in inboxes.
 */
const C = {
  page: "#e9ecf1", // cool grey behind the email
  card: "#ffffff", // the email itself
  ink: "#131720", // titles, outlines, the button (17.8:1 on white, 13.6:1 on lime)
  text: "#2a303c", // body copy (13.4:1)
  muted: "#515967", // small print (7.1:1 on white, 5.7:1 on lavender)
  rule: "#d9dde3", // dashed rules
  lime: "#aef50a", // the hero card, the button label, the swash (Outlly --lime)
  violet: "#5720b6", // eyebrows (9.2:1 on white, 6.9:1 on lime, 7.4:1 on lavender)
  edge: "#7d3eea", // Outlly --accent: decorative edges only
  lavender: "#ece2fd", // the detail band (Outlly --lavender)
  paper: "#fbfaf6",
  white: "#ffffff",
};

/** Hero moods: the card colour and the cast member shown when a template names none. */
type Hero = "lime" | "cream" | "white";
const HERO: Record<Hero, { card: string; art: Art }> = {
  lime: { card: C.lime, art: "cheers" }, // good news and invitations
  cream: { card: C.lime, art: "creator" }, // quieter account notices
  white: { card: C.lavender, art: "reviewing" }, // security changes: no celebration
};
/** The cast (components/ui/art/peeps), one scene each in public/brand/email/daily/peep-<name>.png (1040x600). */
type Art = "creator" | "growing" | "established" | "relax" | "cheers" | "reviewing" | "question" | "approved" | "working" | "ended" | "numbers";
const art = (f: string) => `${appUrl()}/brand/email/daily/${f}`;

/** Platform ids arrive lower-case ("youtube"); emails show the brand spelling. Unknown ids pass through escaped. */
const PLATFORM: Record<string, string> = { instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", x: "X", linkedin: "LinkedIn", facebook: "Facebook", threads: "Threads", bluesky: "Bluesky", telegram: "Telegram" };
const platformName = (id: string) => PLATFORM[id.toLowerCase()] ?? esc(id);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Detail cards on the lavender band: ink outline, soft shadow. `fg` colours the big figures, `sub` the captions. */
type Tone = "lime" | "cream" | "white" | "ink" | "forest";
const TONE: Record<Tone, { bg: string; fg: string; sub: string }> = {
  ink: { bg: C.ink, fg: C.lime, sub: "#c9cfdb" }, // the lead figure: lime on ink (13.6:1, caption 11.5:1)
  forest: { bg: C.lime, fg: C.ink, sub: "#2d3a12" }, // the second figure: ink on lime (caption 9.2:1)
  white: { bg: C.white, fg: C.ink, sub: C.muted }, // receipts and lists
  lime: { bg: C.lime, fg: C.ink, sub: "#2d3a12" },
  cream: { bg: C.paper, fg: C.ink, sub: C.muted }, // warm white (6.8:1)
};

/** Vertical gap between cards. */
const gap = (h = 12) => `<tr><td height="${h}" style="height:${h}px;line-height:${h}px;font-size:0">&nbsp;</td></tr>`;

const face = (tone: Tone, inner: string, pad: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${TONE[tone].bg}" style="background:${TONE[tone].bg};border:2px solid ${C.ink};border-radius:20px;padding:${pad};text-align:center;box-shadow:0 10px 22px -14px rgba(19,23,32,0.55)">${inner}</td></tr></table>`;

/** One card, as a full-width row. */
const tile = (tone: Tone, inner: string, pad = "24px 26px") => `<tr><td style="padding:0">${face(tone, inner, pad)}</td></tr>`;

/** Two cards side by side (they stack on phones). `w` is the left card's share in percent. */
const pair = (a: { tone: Tone; html: string }, b: { tone: Tone; html: string }, w = 50) =>
  `<tr><td style="padding:0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td class="stack" width="${w - 2}%" valign="top" style="width:${w - 2}%">${face(a.tone, a.html, "22px 16px")}</td>
<td class="stack-gap" width="4%" style="width:4%;font-size:0;line-height:0">&nbsp;</td>
<td class="stack" width="${98 - w}%" valign="top" style="width:${98 - w}%">${face(b.tone, b.html, "22px 16px")}</td>
</tr></table></td></tr>`;

/** Small label at the top of a card ("By platform", "Best performer"). */
const chip = (label: string, tone: Tone = "white") =>
  `<span style="display:inline-block;border:1.5px solid ${TONE[tone].sub};border-radius:999px;padding:4px 11px;font-family:${BODY};font-size:12px;font-weight:bold;line-height:1.2;letter-spacing:0.6px;text-transform:uppercase;color:${TONE[tone].sub}">${label}</span>`;

/** A big display figure with its caption, for stat cards. */
const stat = (value: string, label: string, tone: Tone, size = 46) =>
  `<div style="font-family:${DISPLAY};font-size:${size}px;line-height:1;font-weight:800;letter-spacing:-1.2px;color:${TONE[tone].fg}">${value}</div>
<div style="padding-top:8px;font-family:${BODY};font-size:13px;line-height:1.4;font-weight:bold;color:${TONE[tone].sub}">${label}</div>`;

const footLink = (path: string, label: string) => `<a href="${appUrl()}${path}" style="color:${C.ink};font-family:${BODY};text-decoration:none">${label}</a>`;

const footer = (store = false) => `<tr><td class="gutter" style="padding:40px 40px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="2" style="height:0;border-top:2px dashed ${C.rule};font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>
<tr><td class="gutter" style="padding:22px 40px 0;font-family:${BODY};font-size:14px;line-height:1.6;font-weight:bold;color:${C.ink}">Questions? Just reply. A real person from the team reads every one, or visit the <a href="${appUrl()}/help" style="color:${C.ink};font-family:${BODY};text-decoration:underline">Help centre</a>.</td></tr>
<tr><td class="gutter" style="padding:22px 40px 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td class="foot-l" valign="bottom" align="left"><a href="${appUrl()}/" style="text-decoration:none"><img class="wm" src="${art("logo-light.png")}" width="164" height="48" alt="Outlly" style="display:block;width:164px;height:auto;border:0;font-family:${DISPLAY};font-size:30px;font-weight:800;color:${C.ink}"></a></td>
<td class="foot-r" valign="bottom" align="right" style="text-align:right;font-family:${BODY};font-size:13px;line-height:2;font-weight:bold">${footLink("/help", "Help centre")}<br>${footLink("/privacy", "Privacy")} &nbsp;&middot;&nbsp; ${footLink("/terms", "Terms")}${store ? `<br>${footLink("/store/recover", "Find my purchase")}` : `<br>${footLink("/settings", "Settings")}`}</td>
</tr></table>
</td></tr>
<tr><td class="gutter" style="padding:18px 40px 32px;font-family:${BODY};font-size:12px;line-height:1.7;color:${C.muted}">
<div style="font-family:${BODY}">${store ? "You are receiving this because you bought a digital product from the Outlly Store." : "Create once. Publish everywhere. You are receiving this because you have an Outlly account."}</div>
${UNSUB_MARK}
<div style="padding-top:4px;font-family:${BODY}">&copy; ${new Date().getFullYear()} Outlly</div>
${ADDRESS_MARK}
</td></tr>`;

interface WrapOpts {
  /** Inbox preview line; defaults to the title. */
  preheader?: string;
  /** The eyebrow above the title, e.g. "Billing". */
  kicker?: string;
  /** Hero mood. Lime for good news and invitations, cream for quieter account notices, white for security. */
  tone?: Hero;
  /** The cast member in the card. Defaults to the mood's. */
  art?: Art;
  /** One line under the title, inside the card. */
  lead?: string;
  /** Detail card rows (stats, receipts), on the lavender band between the card and the message. */
  tiles?: string;
  /** The swash heading over the detail cards. */
  tilesTitle?: string;
  /** R1594 a store buyer has no Outlly account: the footer says why they got it and links to purchase recovery. */
  store?: boolean;
}

/**
 * Shared chrome for every email: the ink band with the Outlly chip, the lime card (scene, kicker, caps title, lead),
 * the lavender band of detail cards, the message with its button, and the footer. Tables + inline styles only.
 */
const wrap = (title: string, body: string, o: WrapOpts = {}) => {
  const h = HERO[o.tone ?? "lime"];
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${title}</title>
<link rel="stylesheet" href="${fontCss()}">
<style>
@import url('${fontCss()}');
body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table{border-collapse:separate}
img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}
a{color:${C.ink}}
@media only screen and (max-width:600px){
.hero{padding:18px 14px 0!important}
.card{padding:12px 12px 26px!important;border-radius:24px!important}
.card-copy{padding-left:10px!important;padding-right:10px!important}
.gutter{padding-left:22px!important;padding-right:22px!important}
.band{padding:28px 16px 30px!important;background-size:600px auto!important}
.h1{font-size:27px!important}
.stack{display:block!important;width:100%!important;box-sizing:border-box}
.stack-gap{display:block!important;width:100%!important;height:12px!important}
.wm{width:140px!important;height:auto!important}
.foot-l{display:block!important;width:100%!important}
.foot-r{display:block!important;width:100%!important;text-align:left!important;padding-top:14px!important}
}
</style>
</head>
<body style="margin:0;padding:0;background:${C.page};font-family:${BODY};font-size:16px;line-height:1.6;color:${C.text}">
<span style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;max-height:0;max-width:0;overflow:hidden;mso-hide:all">${o.preheader ?? title}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background:${C.page}"><tr><td align="center" style="padding:24px 10px 36px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.card}" style="width:100%;max-width:600px;background:${C.card};border-radius:26px">
<tr><td class="hero" bgcolor="${C.ink}" style="background-color:${C.ink};background-image:url('${art("band.png")}');background-size:600px 1200px;background-repeat:repeat-x;background-position:50% 0;border-radius:26px 26px 0 0;padding:22px 28px 0">
<a href="${appUrl()}/" style="text-decoration:none"><img class="logo" src="${art("logo-dark.png")}" width="116" height="34" alt="Outlly" style="display:block;width:116px;height:auto;border:0;font-family:${DISPLAY};font-size:22px;font-weight:bold;color:${C.white}"></a>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px"><tr><td class="card" bgcolor="${h.card}" style="background:${h.card};border:2px solid ${C.ink};border-radius:30px;padding:16px 16px 32px">
<img src="${art(`peep-${o.art ?? h.art}.png`)}" width="508" height="293" alt="" style="display:block;width:100%;max-width:508px;height:auto;border:0;border-radius:20px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="card-copy" align="center" style="padding:26px 24px 0;text-align:center">
${o.kicker ? `<div style="padding-bottom:10px;font-family:${BODY};font-size:13px;font-weight:800;line-height:1.2;letter-spacing:2.4px;text-transform:uppercase;color:${C.violet}">${o.kicker}</div>` : ""}
<h1 class="h1" style="margin:0;font-family:${DISPLAY};font-size:34px;line-height:1.06;font-weight:800;letter-spacing:-0.4px;text-transform:uppercase;color:${C.ink};text-align:center">${title}</h1>
${o.lead ? `<p style="margin:14px 0 0;font-family:${BODY};font-size:16px;line-height:1.55;font-weight:bold;color:${C.ink};text-align:center">${o.lead}</p>` : ""}
</td></tr></table>
</td></tr></table>
</td></tr>
${o.tiles ? `<tr><td height="30" style="height:30px;line-height:30px;font-size:0">&nbsp;</td></tr>
<tr><td class="band" bgcolor="${C.lavender}" style="background-color:${C.lavender};background-image:url('${art("sky.png")}');background-size:100% auto;background-repeat:no-repeat;background-position:50% 0;padding:32px 40px 34px">
<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto 22px"><tr><td align="center" style="background-image:url('${art("swash.png")}');background-size:100% 14px;background-repeat:no-repeat;background-position:50% 100%;padding:0 8px 7px;font-family:${DISPLAY};font-size:24px;line-height:1.2;font-weight:800;letter-spacing:-0.4px;color:${C.ink};text-align:center">${o.tilesTitle ?? "At a glance"}</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${o.tiles}</table>
</td></tr>` : ""}
<tr><td class="gutter" style="padding:30px 40px 0;font-family:${BODY};color:${C.text}">${body}</td></tr>
${footer(!!o.store)}
</table></td></tr></table></body></html>`;
  return html;
};

const p = (s: string) => `<p style="margin:0 0 16px;font-family:${BODY};font-size:16px;line-height:1.6;color:${C.text}">${s}</p>`;
const small = (s: string) => `<p style="margin:16px 0 0;text-align:center;font-family:${BODY};font-size:12px;line-height:1.6;color:${C.muted}">${s}</p>`;
/** Bulletproof: the padding lives on the td, so clients that drop anchor padding still show a full button. Ink pill, lime caps label, a soft lime glow. */
const btn = (href: string, label: string) =>
  `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:28px auto 8px"><tr><td align="center" bgcolor="${C.ink}" style="background:${C.ink};border-radius:999px;padding:17px 36px;box-shadow:0 12px 24px -10px rgba(120,190,6,0.85)">
<a href="${href}" style="display:inline-block;font-family:${DISPLAY};font-size:15px;font-weight:800;line-height:1;letter-spacing:1.2px;text-transform:uppercase;color:${C.lime};text-decoration:none">${label}</a></td></tr></table>`;

/** "Label  value" rows inside a detail card. */
const rows = (items: [string, string][], tone: Tone = "white") =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items
    .map(
      ([k, v], i) =>
        `<tr><td align="left" style="padding:9px 0;${i ? `border-top:1.5px dashed ${C.rule};` : ""}text-align:left;font-family:${BODY};font-size:14px;color:${TONE[tone].sub}">${k}</td><td align="right" style="padding:9px 0;${i ? `border-top:1.5px dashed ${C.rule};` : ""}text-align:right;font-family:${BODY};font-size:14px;font-weight:bold;color:${TONE[tone].fg}">${v}</td></tr>`,
    )
    .join("")}</table>`;

/** R1243: the weekly email's Content Intelligence tiles. Every string is escaped: titles can carry post text. */
const intelTiles = (b: IntelBlock) => {
  const head = `${chip("Content Intelligence", "cream")}<p style="margin:14px 0 0;font-family:${DISPLAY};font-size:22px;line-height:1.25;font-weight:bold;letter-spacing:-0.5px;color:${TONE.cream.fg}">${esc(b.headline)}</p><p style="margin:6px 0 0;font-family:${BODY};font-size:13px;line-height:1.5;color:${TONE.cream.sub}">${esc(b.sub)}</p>${
    b.note ? `<p style="margin:12px 0 0;font-family:${BODY};font-size:14px;line-height:1.5;color:${TONE.cream.fg}">${esc(b.note)}</p>` : ""
  }`;
  const item = (i: IntelBlock["sections"][number]["items"][number], first: boolean) =>
    `<div style="padding:12px 0;${first ? "" : `border-top:1.5px dashed ${C.rule};`}text-align:left"><div style="font-family:${BODY};font-size:15px;line-height:1.4;font-weight:bold;color:${TONE.white.fg}">${
      i.href ? `<a href="${esc(i.href)}" style="color:${TONE.white.fg};font-family:${BODY}">${esc(i.title)}</a>` : esc(i.title)
    }</div><div style="padding-top:4px;font-family:${BODY};font-size:13px;line-height:1.5;color:${TONE.white.sub}">${esc(i.detail)}</div></div>`;
  const sections = b.sections.map((s) => `${gap()}${tile("white", `${chip(esc(s.label), "white")}<div style="height:6px;line-height:6px;font-size:0">&nbsp;</div>${s.items.map((i, n) => item(i, n === 0)).join("")}`, "22px 26px")}`).join("");
  const caveats = b.caveats.length
    ? `<tr><td style="padding:12px 4px 0;font-family:${BODY};font-size:12px;line-height:1.6;color:${C.muted};text-align:left">${b.caveats.map(esc).join("<br>")}<br><a href="${esc(b.url)}" style="color:${C.muted};font-family:${BODY}">Open Content Intelligence</a></td></tr>`
    : "";
  return `${tile("cream", head, "22px 26px")}${sections}${caveats}`;
};

/**
 * A Pip message for the transcript email: escaped, then Pip's light markdown (**bold**, [label](link), "- " lists)
 * turned back into plain HTML. Links only to https or Outlly's own pages; anything else stays as text.
 */
const transcriptText = (text: string) =>
  esc(text.trim())
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]\n]{1,120})\]\(((?:https:\/\/|\/)[^\s)]{0,400})\)/g, (_m, label: string, href: string) => `<a href="${href.startsWith("/") ? appUrl() + href : href}" style="color:${C.ink};font-family:${BODY};text-decoration:underline">${label}</a>`)
    .replace(/^[-*] /gm, "&bull; ")
    .replace(/\n/g, "<br>");

export type SecurityChange = "on" | "off" | "codes" | "phone" | "phone-off" | "claimed";

export const templates = {
  /**
   * R1594 Digital Products Store delivery: the product, the amount and the order reference, the PDF attached when it
   * is small enough, and a button to the buyer's private download page (the link itself never expires the file: the
   * page signs a short-lived storage link on every download).
   */
  storeDelivery: (o: { name: string; product: string; amount: string; ref: string; url: string; attached: boolean; supportEmail: string; kind: "purchase" | "resend" | "recovery" | "new_link"; days: number }) =>
    wrap(
      o.kind === "purchase" ? "Your purchase is ready!" : o.kind === "new_link" ? "Your new download link" : "Your purchase, again",
      `${p(`Hi ${esc(o.name || "there")},`)}${p(
        o.kind === "purchase"
          ? "Thank you for your purchase. Your payment has been successfully confirmed."
          : o.kind === "new_link"
            ? "Here is a fresh link to your purchase. Any link we sent before has stopped working."
            : "Here is your purchase again, as you asked.",
      )}${p(o.attached ? "Your PDF is attached to this email. You can also download it using the secure link below:" : "Download your PDF using the secure link below:")}${btn(o.url, "Download your PDF")}${p(
        `If you have any questions or face any issues, please contact our support team at <a href="mailto:${esc(o.supportEmail)}" style="color:${C.ink};font-family:${BODY};text-decoration:underline">${esc(o.supportEmail)}</a> with your order reference.`,
      )}${p(`Thank you,<br><b>Team Outlly</b><br><a href="${appUrl()}/store" style="color:${C.ink};font-family:${BODY};text-decoration:underline">outlly.com</a>`)}${small(
        `This download link works for ${o.days} days. After that, get a new one any time at outlly.com/store/recover with the email you bought with. It is a one-time payment: nothing renews.`,
      )}`,
      {
        kicker: "Outlly Store",
        art: "approved",
        store: true,
        tilesTitle: "Your order",
        preheader: `${esc(o.product)}, order ${esc(o.ref)}`,
        tiles: tile("white", rows([["Product", esc(o.product)], ["Amount paid", esc(o.amount)], ["Order reference", esc(o.ref)]])),
      },
    ),
  /** R1309 workshop seat confirmed: the when, the Meet link (when the calendar is connected) and an Add to calendar button. */
  workshopConfirmed: (o: { name: string; title: string; day: string; time: string; dur: string; host: string; meetUrl: string; url: string; calendarUrl: string }) =>
    wrap(
      "You're in!",
      `${p(`Hi ${esc(o.name)}, your seat for <b>${esc(o.title)}</b> is saved${o.host ? ` (with ${esc(o.host)})` : ""}. ${o.meetUrl ? "The Google Meet link is below and in the calendar invite." : "The join link lands here and on the workshop page before we start."}`)}${
        o.meetUrl ? btn(o.meetUrl, "Open the Meet link") : btn(o.url, "Open the workshop page")
      }${p(`<a href="${esc(o.calendarUrl)}" style="color:${C.ink};font-family:${BODY};text-decoration:underline">Add to Google Calendar</a> &nbsp;&middot;&nbsp; the attached .ics works for Apple Calendar and Outlook.`)}${small("We'll send one reminder 24 hours before. Can't make it? Open the workshop page and give the seat back.")}`,
      {
        kicker: "Workshop",
        tone: "lime",
        tilesTitle: "Save the date",
        preheader: `${esc(o.day)} · ${esc(o.time)}`,
        tiles: pair({ tone: "ink", html: stat(esc(o.day), "date", "ink", 24) }, { tone: "forest", html: stat(esc(o.time), `time · ${esc(o.dur)}`, "forest", 22) }),
      },
    ),
  workshopChanged: (o: { name: string; title: string; change: "rescheduled" | "cancelled"; day: string; time: string; url: string; meetUrl: string }) =>
    wrap(
      o.change === "cancelled" ? "Workshop cancelled" : "New time",
      `${p(
        o.change === "cancelled"
          ? `Hi ${esc(o.name)}, <b>${esc(o.title)}</b> is cancelled. Sorry about that: if we run it again you'll see it on the workshops page first.`
          : `Hi ${esc(o.name)}, <b>${esc(o.title)}</b> moved to <b>${esc(o.day)}, ${esc(o.time)}</b>. Your seat is still yours${o.meetUrl ? " and the Meet link is unchanged" : ""}; the attached .ics updates your calendar.`,
      )}${btn(o.url, o.change === "cancelled" ? "See other workshops" : "Open the workshop page")}`,
      { kicker: "Workshop", tone: "cream", art: o.change === "cancelled" ? "ended" : "reviewing", preheader: o.change === "cancelled" ? "Cancelled" : `${esc(o.day)} · ${esc(o.time)}` },
    ),
  workshopReminder: (o: { name: string; title: string; day: string; time: string; url: string; meetUrl: string }) =>
    wrap(
      "See you tomorrow",
      `${p(`Hi ${esc(o.name)}, <b>${esc(o.title)}</b> is tomorrow, ${esc(o.day)} at ${esc(o.time)}.`)}${o.meetUrl ? btn(o.meetUrl, "Open the Meet link") : btn(o.url, "Open the workshop page")}${small("Bring a question. The replay goes up on the workshop page afterwards.")}`,
      { kicker: "Workshop", tone: "lime", art: "growing", preheader: `${esc(o.day)} · ${esc(o.time)}` },
    ),
  invoice: (o: { name: string; number: string; amount: string; plan: string; url: string }) =>
    wrap(
      "Payment received. Thank you!",
      `${p(`Hi ${esc(o.name)}, thanks for backing Outlly. Your invoice is attached and always available in Billing.`)}${btn(o.url, "View invoice")}`,
      {
        kicker: "Billing",
        art: "approved",
        tilesTitle: "Your receipt",
        preheader: `Invoice ${esc(o.number)} for ${esc(o.plan)}`,
        tiles: pair(
          { tone: "ink", html: stat(esc(o.amount), "paid in full", "ink") },
          { tone: "white", html: rows([["Invoice", esc(o.number)], ["Plan", esc(o.plan)]]) },
          46,
        ),
      },
    ),
  ticketOpened: (o: { name: string; ref: string; subject: string; url: string }) =>
    wrap(
      "We're on it",
      `${p(`Hi ${esc(o.name || "there")}, our assistant couldn't fully solve ${o.subject ? `<b>"${esc(o.subject)}"</b>` : "your question"}, so a person from our team will pick it up. We put it at the front of the queue.`)}${p("Reply to this email to add details or screenshots.")}${btn(o.url, "Open help centre")}`,
      {
        kicker: "Support",
        art: "working",
        tilesTitle: "Your ticket",
        preheader: `Ticket ${esc(o.ref)}: a person from our team will pick it up`,
        tiles: pair({ tone: "ink", html: stat(esc(o.ref), "your ticket number", "ink", 40) }, { tone: "forest", html: stat("Next", "in the queue for a person", "forest", 40) }),
      },
    ),
  ticketReply: (o: { name: string; ref: string; body: string; status: string }) =>
    wrap(
      `Update on ticket ${esc(o.ref)}`,
      `${p(`Hi ${esc(o.name || "there")},`)}<div style="font-family:${BODY};font-size:16px;line-height:1.6;color:${C.text};background:${C.paper};border:2px solid ${C.ink};border-left:6px solid ${C.edge};border-radius:16px;padding:16px 18px;text-align:left;white-space:pre-wrap">${esc(o.body)}</div>${small(`Status: ${esc(o.status)}. Reply to this email to keep the conversation going.`)}`,
      { kicker: "Support", tone: "cream", art: "growing" },
    ),
  /**
   * The Pip chat someone resolved (1126). Each message is a full-width block (no side-by-side columns, so it
   * reads the same on a phone), labelled "You" or "Pip" with its time, and told apart by colour AND label:
   * yours on lavender with a violet edge, Pip's on white with an ink edge. Only the words that were on screen.
   */
  // R1184: "agent" = a support specialist (first name only), "status" = a plain line like "Pip is back".
  pipTranscript: (o: { name: string; ref: string; subject: string; date: string; tz: string; messages: { who: "you" | "pip" | "agent" | "status"; name?: string; time: string; text: string }[]; earlier: number; url: string }) => {
    const human = o.messages.some((m) => m.who === "agent");
    const block = (m: (typeof o.messages)[number]) => {
      if (m.who === "status")
        return `<p style="margin:0 0 14px;font-family:${BODY};font-size:13px;line-height:1.5;color:${C.muted};text-align:center"><i>${esc(m.text)}</i> &nbsp;&middot;&nbsp; ${esc(m.time)}</p>`;
      const you = m.who === "you";
      const edge = you ? C.edge : C.ink;
      const label = you ? "You" : m.who === "agent" ? `${esc(m.name || "Outlly")}, Outlly support` : "Pip";
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px"><tr><td style="padding:0 0 6px;font-family:${BODY};font-size:13px;line-height:1.4;color:${C.muted};text-align:left"><b style="color:${C.ink};font-family:${BODY}">${label}</b> &nbsp;&middot;&nbsp; ${esc(m.time)}</td></tr>
<tr><td bgcolor="${you ? C.lavender : C.white}" style="background:${you ? C.lavender : C.white};border:2px solid ${C.ink};border-left:6px solid ${edge};border-radius:14px;padding:12px 16px;font-family:${BODY};font-size:15px;line-height:1.6;color:${C.text};text-align:left;word-break:break-word">${transcriptText(m.text)}</td></tr></table>`;
    };
    return wrap(
      "Your support conversation",
      `${p(`Hi ${esc(o.name || "there")}, here is the full conversation you had with ${human ? "Pip and our support team" : "Pip, the Outlly support assistant"}. Times are shown in ${esc(o.tz)}.`)}${o.earlier ? p(`<i>${o.earlier} earlier message${o.earlier === 1 ? " is" : "s are"} not shown here.</i>`) : ""}${o.messages.map(block).join("")}${small("This conversation is marked as resolved. Need more help? Open Pip and choose Reopen Conversation, or reply to this email.")}${btn(o.url, "Get more help")}`,
      {
        kicker: "Support",
        tone: "cream",
        tilesTitle: "Conversation details",
        preheader: `Transcript of ${esc(o.ref)}: ${esc(o.subject)}`.slice(0, 140),
        tiles: tile("white", rows([["Date", esc(o.date)], ["Conversation ID", esc(o.ref)], ["Subject", esc(o.subject)], ["Status", "Resolved"]]), "16px 22px"),
      },
    );
  },
  refund: (o: { name: string; amount: string; number: string; creditNote?: string }) =>
    wrap(
      "Your refund is on its way",
      p(`Hi ${esc(o.name)}, we sent the money back to your original payment method. Banks usually show it within 5 to 7 working days. Your paid plan has ended; your work stays safe on the free plan.${o.creditNote ? " The credit note for your records is attached." : ""}`),
      {
        kicker: "Billing",
        tone: "cream",
        art: "relax",
        tilesTitle: "Your refund",
        tiles: pair({ tone: "ink", html: stat(esc(o.amount), "refunded", "ink") }, { tone: "white", html: rows([["Invoice", esc(o.number)], ...(o.creditNote ? [["Credit note", esc(o.creditNote)] as [string, string]] : []), ["Arrives", "5 to 7 days"]]) }, 46),
      },
    ),
  /** 1096: before the plan ends (no auto-renew) or before the automatic charge (auto-renew on). */
  renewalReminder: (o: { name: string; plan: string; date: string; amount: string; autoRenew: boolean; url: string }) =>
    wrap(
      o.autoRenew ? "Your plan renews soon" : "Your plan ends soon",
      `${p(
        o.autoRenew
          ? `Hi ${esc(o.name)}, ${esc(o.plan)} renews automatically on ${esc(o.date)} and we'll charge ${esc(o.amount)} to the card or UPI mandate you set up. Nothing to do. Want to stop it? Turn off auto-renew in Billing before then.`
          : `Hi ${esc(o.name)}, ${esc(o.plan)} is paid up to ${esc(o.date)}. Renew before then to keep your limits, or turn on auto-renew so you never have to think about it. If you don't, you move to the free plan and your work stays safe.`,
      )}${btn(o.url, o.autoRenew ? "Manage billing" : "Renew now")}`,
      {
        kicker: "Billing",
        tone: "cream",
        art: "numbers",
        tilesTitle: o.autoRenew ? "Next payment" : "Before it ends",
        tiles: pair({ tone: "white", html: stat(esc(o.date), o.autoRenew ? "next charge" : `${esc(o.plan)} ends`, "white", 30) }, { tone: "ink", html: stat(esc(o.amount), o.autoRenew ? "will be charged" : "to renew", "ink", 30) }, 58),
      },
    ),
  canceled: (o: { name: string; plan: string; until: string; url: string }) =>
    wrap(
      "Your plan won't renew",
      `${p(`Hi ${esc(o.name)}, nothing changes until then, and after that you move to the free plan. Changed your mind? Resume any time before then.`)}${btn(o.url, "Manage billing")}`,
      {
        kicker: "Billing",
        tone: "cream",
        art: "ended",
        tilesTitle: "What happens next",
        tiles: pair({ tone: "white", html: stat(esc(o.until), `${esc(o.plan)} stays active until`, "white", 30) }, { tone: "forest", html: stat("Free", "your plan after that", "forest", 30) }, 58),
      },
    ),
  waitlistInvite: (o: { url: string; name?: string | null }) =>
    wrap(
      "You're in",
      `${p(`${o.name ? `Hi ${esc(o.name)}, your` : "Your"} spot on the Outlly waitlist came up. Your account is ready to create: upload one video, and Outlly drafts and sends it to Instagram, YouTube, X, Threads, Facebook and LinkedIn.`)}${btn(o.url, "Create your account")}${small("Use this email address when you sign up. The invite does not expire.")}`,
      {
        kicker: "Waitlist",
        tilesTitle: "How it works",
        lead: "Your Outlly invite is here.",
        tiles: pair({ tone: "ink", html: stat("1", "video to upload", "ink", 52) }, { tone: "forest", html: stat("7", "platforms it can reach", "forest", 52) }),
      },
    ),
  backOnline: (o: { url: string }) =>
    wrap("We're back online", `${p("Maintenance is done and Outlly is running again. Thanks for waiting. Everything you scheduled is safe and will go out as planned.")}${btn(o.url, "Open Outlly")}`, { kicker: "Status", art: "relax" }),
  weeklyReport: (o: { name: string; stats: WeeklyStats; url: string; settingsUrl: string; intel?: IntelBlock | null }) => {
    const s = o.stats;
    const lead = s.published ? `Hi ${esc(o.name)}, here's how last week went.` : undefined;
    const tiles = s.published
      ? `${pair(
          { tone: "ink", html: stat(String(s.published), "posts out", "ink", 64) },
          { tone: "white", html: `${stat(compact(s.views), "views", "white", 34)}<div style="height:16px;line-height:16px;font-size:0">&nbsp;</div>${stat(compact(s.likes + s.comments), "likes + comments", "white", 34)}` },
          42,
        )}${
          s.byPlatform.length
            ? `${gap()}${tile("white", `${chip("By platform", "white")}<div style="height:12px;line-height:12px;font-size:0">&nbsp;</div>${rows(s.byPlatform.map((pl) => [platformName(pl.platform), `${pl.posts} post${pl.posts === 1 ? "" : "s"} &middot; ${compact(pl.views)} views`]))}`, "24px 28px")}`
            : ""
        }${
          s.top
            ? `${gap()}${tile("forest", `${chip("Best performer", "forest")}<p style="margin:14px 0 0;font-family:${DISPLAY};font-size:24px;line-height:1.2;font-weight:bold;letter-spacing:-0.6px;color:${TONE.forest.fg}">${esc(s.top.title)}</p><p style="margin:6px 0 0;font-family:${BODY};font-size:14px;color:${TONE.forest.sub}">${platformName(s.top.platform)} &middot; ${compact(s.top.views)} views</p>`, "24px 28px")}`
            : ""
        }`
      : undefined;
    const body = s.published
      ? p(s.upcoming ? `${s.upcoming} post${s.upcoming === 1 ? " is" : "s are"} scheduled for this week.` : "Nothing is scheduled for this week yet. One clip keeps the streak going.")
      : p(`Hi ${esc(o.name)}, nothing went out last week. One clip is enough to keep your audience warm, and it takes about two minutes here.`);
    return wrap(
      s.published ? "Your week on Outlly" : "A quiet week",
      `${body}${btn(o.url, s.published ? "See full analytics" : "Post something")}${small(`You get this because your Outlly account has scheduled or published posts and the weekly report is on. <a href="${o.settingsUrl}" style="color:${C.muted};font-family:${BODY}">Turn it off in Settings</a> or unsubscribe below.`)}`,
      {
        kicker: "Weekly report",
        tone: s.published ? "lime" : "cream",
        art: s.published ? "numbers" : "relax",
        tilesTitle: s.published ? "Last week in numbers" : "Worth a look",
        lead,
        // R1243: the intelligence block sits under the week's own numbers, so a quiet week still gets it.
        tiles: o.intel ? `${tiles ? `${tiles}${gap(16)}` : ""}${intelTiles(o.intel)}` : tiles,
        preheader: s.published ? `${s.published} post${s.published === 1 ? "" : "s"} and ${compact(s.views)} views last week` : undefined,
      },
    );
  },
  teamInvite: (o: { owner: string; role: string; url: string }) =>
    wrap(
      `${esc(o.owner)} invited you to their workspace`,
      `${p("You'll see their videos, drafts and schedule, and work on posts together. Sign in or create an account with this email address to accept.")}${btn(o.url, "Accept invite")}${small("The link works for 14 days. Not expecting this? Ignore it and nothing happens.")}`,
      {
        kicker: "Team",
        art: "established",
        tilesTitle: "Your invite",
        preheader: `${esc(o.owner)} invited you to their Outlly workspace`,
        tiles: pair({ tone: "ink", html: stat(esc(o.role), "your role", "ink", 34) }, { tone: "white", html: stat("14 days", "to accept the invite", "white", 34) }),
      },
    ),
  /** An early member's one-time code for a free stretch of a paid plan. */
  betaCode: (o: { name: string; code: string; plan: string; months: number; url: string }) =>
    wrap(
      "You're one of our first members",
      `${p(`Hi ${esc(o.name)}, thank you for joining Outlly early. As one of the first members you get ${o.months} months of ${esc(o.plan)}, free. Enter this code in Billing to switch it on:`)}${p(`<strong style="font-size:22px;letter-spacing:2px">${esc(o.code)}</strong>`)}${btn(o.url, "Redeem in Billing")}${small("The code works once, on this account. There's nothing to pay and nothing renews when it ends.")}`,
      {
        kicker: "Early member",
        art: "approved",
        tilesTitle: "Your gift",
        preheader: `${o.months} months of ${esc(o.plan)} on us`,
        tiles: pair({ tone: "ink", html: stat(`${o.months} months`, `of ${esc(o.plan)}, free`, "ink", 38) }, { tone: "forest", html: stat("1 use", "this code, this account", "forest", 28) }),
      },
    ),
  /** 1036: a seat was claimed. The stamp is the brand sticker, hosted on the site. */
  foundingWelcome: (o: { name: string; no: number; pct: number; url: string; stamp: string }) =>
    wrap(
      `You're founding member #${o.no}`,
      `<img src="${esc(o.stamp)}" width="120" height="119" alt="Outlly founding member stamp" style="display:block;width:120px;height:auto;margin:0 auto 14px;border:0">${p(`Hi ${esc(o.name)}, thank you for backing Outlly this early. Your seat is number ${o.no}, and it's yours for good.`)}${p(`Every paid plan costs you ${o.pct}% less, for as long as you keep your account. It's already applied: the prices you see in Billing are your prices.`)}${btn(o.url, "See your founding prices")}${small("Your founding stamp shows on your Home and Billing pages.")}`,
      {
        kicker: "Founding member",
        tone: "lime",
        tilesTitle: "Your seat",
        preheader: `Seat #${o.no} is yours, with ${o.pct}% off for life`,
        tiles: pair({ tone: "ink", html: stat(`#${o.no}`, "your founding seat", "ink", 44) }, { tone: "forest", html: stat(`${o.pct}% off`, "every paid plan, for life", "forest", 34) }),
      },
    ),
  /** 1036: one tap proves the inbox, then the seat is claimed (if one is still open). */
  foundingVerify: (o: { name: string; url: string; left: number; pct: number; stamp: string }) =>
    wrap(
      "Claim your founding seat",
      `<img src="${esc(o.stamp)}" width="96" height="95" alt="" style="display:block;width:96px;height:auto;margin:0 auto 14px;border:0">${p(`Hi ${esc(o.name)}, thanks for subscribing. A founding seat is waiting for you: ${o.pct}% off every paid plan, for life. We give seats only to confirmed Gmail inboxes, so one person gets one seat. Tap below to confirm this address is yours:`)}${btn(o.url, "Confirm and claim my seat")}${small(`The link works for 7 days. Seats go in the order they're claimed, and ${o.left} ${o.left === 1 ? "is" : "are"} left right now. Didn't sign up for Outlly? Ignore this and nothing happens.`)}`,
      {
        kicker: "Founding member",
        art: "established",
        tilesTitle: "Your seat",
        preheader: `Confirm your Gmail to lock in ${o.pct}% off for life`,
        tiles: pair({ tone: "ink", html: stat(`${o.left}`, `founding seat${o.left === 1 ? "" : "s"} left`, "ink", 44) }, { tone: "forest", html: stat(`${o.pct}% off`, "for life", "forest", 34) }),
      },
    ),
  /** R1539: the plain "confirm your email" link an admin sends from the customer page. */
  confirmEmail: (o: { name: string; url: string }) =>
    wrap(
      "Confirm your email address",
      `${p(`Hi ${esc(o.name)}, please confirm this is the right email for your Outlly account. One tap does it:`)}${btn(o.url, "Confirm my email")}${small("The link works once, for 7 days. Didn't sign up for Outlly? Ignore this and nothing happens.")}`,
      { kicker: "Your account", tone: "lime", art: "creator", preheader: "One tap to confirm your Outlly email" },
    ),
  /** Refer & Earn (1066): the sharer earned a free month because a friend they invited made a first payment. */
  referralReward: (o: { name: string; friend: string; plan: string; length: string; starts: string; until: string; url: string }) =>
    wrap(
      `You earned ${esc(o.length)} of ${esc(o.plan)} free`,
      `${p(`Hi ${esc(o.name)}, ${esc(o.friend)} joined Outlly with your invite link and just made their first payment. Thank you for sharing! Your free ${esc(o.length)} of ${esc(o.plan)} is confirmed.`)}${p("If you are on a paid plan, it starts when your current paid period ends, so you never lose a day.")}${btn(o.url, "Invite another friend")}`,
      {
        kicker: "Refer & Earn",
        art: "cheers",
        tilesTitle: "Your reward",
        preheader: `${esc(o.friend)} became a paying customer, so ${esc(o.length)} of ${esc(o.plan)} is yours`,
        tiles: pair({ tone: "ink", html: stat(esc(o.starts), "starts", "ink", 28) }, { tone: "forest", html: stat(esc(o.until), "free until", "forest", 28) }),
      },
    ),
  /** Something broke that the creator has to fix: a failed post, an account that signed out. */
  notice: (o: { name: string; title: string; body: string; url: string; action: string; tone?: "danger" | "warn" | "info" }) =>
    wrap(
      esc(o.title),
      `${p(`Hi ${esc(o.name)}, ${esc(o.body)}`)}${btn(o.url, esc(o.action))}${small("You get this email because it needs you. Everything else waits in the notices on your Home page.")}`,
      { kicker: o.tone === "danger" ? "Needs you" : "Heads up", tone: o.tone === "info" ? "lime" : "cream", art: o.tone === "info" ? "creator" : "question", preheader: esc(o.body).slice(0, 110) },
    ),
  nudge: (o: { name: string; done: number; goal: number; streak: number; url: string; settingsUrl: string }) =>
    wrap(
      `${o.goal - o.done} more to hit your goal`,
      `${p(`Hi ${esc(o.name)}, you set a goal of ${o.goal} post${o.goal === 1 ? "" : "s"} a week and ${o.done ? `${o.done} ${o.done === 1 ? "is" : "are"} out so far` : "none are out yet"}. There's still the weekend. One clip takes about two minutes here.`)}${btn(o.url, "Create a post")}${small(`Change or turn off your weekly goal on <a href="${o.settingsUrl}" style="color:${C.muted};font-family:${BODY}">your Home page</a>.`)}`,
      {
        kicker: "Weekly goal",
        tone: "cream",
        art: "growing",
        tilesTitle: "This week",
        tiles: pair({ tone: "ink", html: stat(`${o.done}/${o.goal}`, "posts this week", "ink", 52) }, { tone: "forest", html: stat(o.streak ? `${o.streak} wk` : "Start", o.streak ? "streak to keep" : "a streak this week", "forest", 38) }),
      },
    ),
  winback: (o: { name: string; lastPost: string | null; url: string; note?: string | null }) =>
    wrap(
      "Your studio misses you",
      `${p(`Hi ${esc(o.name)}, ${o.lastPost ? `your last post went out ${esc(o.lastPost)}.` : "it's been a while."} Everything you made is still here, captions and drafts included.`)}${o.note ? p(esc(o.note)) : ""}${p("Pick one old clip, give it a fresh caption, and send it out again. It takes about two minutes.")}${btn(o.url, "Open Outlly")}`,
      { kicker: "We saved your spot", tone: "lime", art: "ended" },
    ),
  /** Plain one-to-one note from the team (Growth page). Body is plain text; blank lines become paragraphs. */
  /** 1142: the one-time note to everyone already on the waitlist (lib/campaigns.ts). The copy is the brief's, word for word. */
  waitlistUpdate: () =>
    wrap(
      "Waitlist update",
      `${p("Hey there!")}${p("First of all, thank you for joining the Outlly waitlist!")}${p("We&#39;re working hard to build a better space for creators to plan their content, manage their social platforms, schedule posts and understand their growth &mdash; all in one place.")}${p("We&#39;ve also been improving our waitlist experience to make sure everything is smoother and more transparent.")}${p(`<strong style="color:${C.ink}">Your waitlist registration is safe, and you&#39;re still on the list.</strong>`)}${p("We&#39;re excited to have you as part of the early Outlly community.")}${p("Stay tuned. Something exciting is coming!")}${p("Your content deserves to be everywhere.")}${p(`&mdash; Team Outlly<br>Website: <a href="https://outlly.com" style="color:${C.ink};font-weight:600">https://outlly.com</a>`)}`,
      { kicker: "Waitlist", art: "working", preheader: "Your waitlist registration is safe, and you're still on the list." },
    ),
  growth: (o: { subject: string; body: string; url: string; cta: string }) =>
    wrap(esc(o.subject), `${o.body.split(/\n{2,}/).map((para) => p(esc(para).replace(/\n/g, "<br>"))).join("")}${btn(o.url, esc(o.cta))}`, { kicker: "From the Outlly team", tone: "cream", art: "growing" }),
  /** Sign-in code. The digits sit in their own tile, spaced for reading aloud, and lead the subject line. */
  otp: (o: { name: string | null; code: string; minutes: number; reset?: boolean; kind?: "signin" | "reset" | "signup" | "link" }) => {
    const k = o.kind ?? (o.reset ? "reset" : "signin");
    const hi = o.name ? `Hi ${esc(o.name)}, here` : "Here";
    const T = {
      reset: {
        title: "Reset your password",
        body: `${p(`${hi} is the code to choose a new Outlly password. It works once, for the next ${o.minutes} minutes.`)}${p("If you didn't ask for it, you can ignore this email: your password stays as it is.")}`,
        page: "the Outlly reset page",
        kicker: "Password",
        pre: "Outlly password reset code",
      },
      // 1060 review: the address already has an account and someone is adding a WhatsApp number to it. Say exactly
      // that (and never use the requester's name), so the code can't be talked out of the owner as a sign-in code.
      link: {
        title: "Adding WhatsApp to your account",
        body: `${p(`Someone is adding a WhatsApp number to the Outlly account for this email, so it can be used to sign in. This code finishes it. It works once, for the next ${o.minutes} minutes.`)}${p("<b>If that wasn't you, ignore this email.</b> Without the code nothing changes, and your account stays as it is.")}`,
        page: "the Outlly sign-up page you started on",
        kicker: "Account",
        pre: "code to add WhatsApp to your Outlly account",
      },
      signup: {
        title: "Confirm your email",
        body: `${p(`${hi} is the code to confirm this email for your new Outlly account. It works once, for the next ${o.minutes} minutes.`)}${p("If you didn't ask for it, you can ignore this email. Nothing is made without the code.")}`,
        page: "the Outlly sign-up page",
        kicker: "Sign up",
        pre: "code to confirm your email for Outlly",
      },
      signin: {
        title: "Your sign-in code",
        body: `${p(`${hi} is the code to sign in to Outlly. It works once, for the next ${o.minutes} minutes.`)}${p("If you didn't ask for it, you can ignore this email. Nobody can sign in without the code, and it never leaves this message.")}`,
        page: "the Outlly sign-in page",
        kicker: "Sign in",
        pre: "Outlly sign-in code",
      },
    }[k];
    return wrap(T.title, `${T.body}${small(`Outlly will never ask you to read this code out on a call or type it anywhere except ${T.page}.`)}`, {
      kicker: T.kicker,
      tone: "cream",
      tilesTitle: "Your code",
      preheader: `${o.code} is your ${T.pre}`,
      tiles: tile("ink", `<div style="font-family:${BODY};font-size:13px;color:${TONE.ink.sub}">Your code</div><div style="padding-top:6px;font-family:${DISPLAY};font-size:46px;line-height:1.05;font-weight:bold;letter-spacing:10px;color:${TONE.ink.fg}">${esc(o.code)}</div>`),
    });
  },
  securitySubject: (change: SecurityChange) =>
    change === "on" ? "Two-step sign-in is on" : change === "off" ? "Two-step sign-in was turned off" : change === "phone" ? "A WhatsApp number was added" : change === "phone-off" ? "Your WhatsApp number was removed" : change === "claimed" ? "We secured your Outlly account" : "New recovery codes were made",
  /** Sent after any change to two-step sign-in, so the owner hears about it even if it wasn't them. */
  security: (o: { name: string | null; change: SecurityChange; url: string; at: Date }) => {
    const what =
      o.change === "on"
        ? "Two-step sign-in is now on for your Outlly account. Signing in will ask for a code from your authenticator app."
        : o.change === "off"
          ? "Two-step sign-in was turned off for your Outlly account. Signing in now needs only your password or an email code."
          : o.change === "phone"
            ? "A WhatsApp number was added to your Outlly account. It can now get sign-in codes."
            : o.change === "phone-off"
              ? "The WhatsApp number on your Outlly account was removed. It no longer gets sign-in codes."
              : o.change === "claimed"
                ? "You just proved this email address is yours for the first time on this Outlly account. To keep it safe, we removed the password, API keys and other signed-in devices that were set up before the address was proven. If you use a password, set a new one with Forgot password."
                : "A new set of recovery codes was made for your Outlly account. The old ones no longer work.";
    const when = o.at.toUTCString().replace("GMT", "UTC");
    return wrap(
      esc(templates.securitySubject(o.change)),
      `${p(`${o.name ? `Hi ${esc(o.name)}, ` : ""}${esc(what)}`)}${p(`This happened on ${esc(when)}.`)}${p("If this was you, there's nothing to do. If it wasn't, change your password now and check your security settings.")}${btn(o.url, "Review security settings")}`,
      { kicker: "Security", tone: o.change === "off" || o.change === "phone-off" ? "white" : "cream", art: "reviewing" },
    );
  },
  test: (provider: string) => wrap("Your email setup works", p(`This test was sent from the Outlly admin through <b>${esc(provider)}</b>.`), { kicker: "Admin", tone: "cream", art: "working" }),
};
