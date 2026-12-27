/** Client-safe: shared by the admin sidebar and the server guards. */
export type AdminRole = "super" | "finance" | "support" | "marketing";
export const ADMIN_ROLES = ["super", "finance", "support", "marketing"] as const satisfies readonly AdminRole[];
export type AdminArea = "overview" | "users" | "insights" | "payments" | "pricing" | "tickets" | "faq" | "integrations" | "outbox" | "team" | "site" | "platforms" | "retention" | "growth" | "plans" | "referrals" | "content" | "live" | "health" | "partners" | "appAnalytics" | "workshops" | "costs" | "intelligence" | "seo" | "agent" | "store";

export const ROLE_LABEL: Record<AdminRole, string> = { super: "Super admin", finance: "Finance", support: "Support", marketing: "Marketing lead" };
export const ROLE_BLURB: Record<AdminRole, string> = {
  super: "Everything, including integrations and the team.",
  finance: "Revenue, payments, invoices, pricing, plan grants and referral rewards.",
  support: "Tickets, Live Support chats, FAQ, users and the email outbox.",
  marketing: "Growth: signup funnel, lead lists, campaign links, referrals, win-back and the blog.",
};

const ACCESS: Record<AdminArea, AdminRole[]> = {
  overview: ["super", "finance", "support", "marketing"],
  users: ["super", "support", "finance"],
  insights: ["super", "support", "finance"],
  payments: ["super", "finance"],
  pricing: ["super", "finance"],
  tickets: ["super", "support"],
  faq: ["super", "support"],
  outbox: ["super", "support", "finance", "marketing"],
  integrations: ["super"],
  team: ["super"],
  site: ["super"],
  platforms: ["super"],
  retention: ["super", "support", "marketing"],
  growth: ["super", "marketing"],
  // Giving someone a paid plan is a money decision: finance and super only.
  plans: ["super", "finance"],
  referrals: ["super", "finance", "marketing"],
  partners: ["super", "marketing", "finance"], // R1282 Creator Partnerships
  // R1175 Content Studio: the blog is marketing's, and publishing stays a human approval.
  content: ["super", "marketing"],
  // R1184 Live Assist: talking to customers in real time is the support team's job (super admins can step in).
  live: ["super", "support"],
  // R1195 Watchdog: System Health is operations; support sees it too (they take the "is it down?" tickets).
  health: ["super", "support"],
  // R1308 App Analytics: downloads, active users, engagement and retention. Read-only numbers; every role may look.
  appAnalytics: ["super", "finance", "support", "marketing"],
  // R1309 Creator Hub workshops: marketing runs them, support answers the "where is my link" tickets.
  workshops: ["super", "marketing", "support"],
  // R1314 Infrastructure & Costs: what Outlly pays its providers. Money and secrets: super and finance only.
  costs: ["super", "finance"],
  // R1324 Intelligence governance: model versions, accuracy, drift and the anonymised shared baselines. Aggregates
  // only, but it is where a model gets retired or the cohort rebuilt: super admins.
  intelligence: ["super"],
  // R1370 SEO and AI search: public page checks, crawler switches and the AI visibility log. Marketing owns discovery.
  seo: ["super", "marketing"],
  // R1410 Outlly Agent: counts, failures, cost and the global switch. Support reads it (they take the "the agent
  // did not reply" tickets); only a super admin changes the switch or the limits (canChangeAgent).
  agent: ["super", "support"],
  // R1594 Digital Store: marketing runs the products and pages, finance sees sales. Refunds and the store's payment
  // settings are super and finance only (canManageStoreMoney).
  store: ["super", "finance", "marketing"],
};

export const can = (role: AdminRole | undefined | null, area: AdminArea) => !!role && ACCESS[area].includes(role);
export const canManageStoreMoney = (role: AdminRole | undefined | null) => role === "super" || role === "finance";

export const canChangeAgent = (role: AdminRole | undefined | null) => role === "super";
