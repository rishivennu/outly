import { z } from "zod";
import { CURRENCIES } from "../billing/money";
import { PERKS } from "../billing/plan-rules";
import { CYCLE_ANCHORS, QUOTA_POLICIES } from "../storage/quota-core";

export const PlanInput = z.object({
  name: z.string().trim().min(1, "Give the plan a name").max(40),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,30}$/, "Slug: 2-30 lowercase letters, numbers or dashes").optional(),
  priceMinor: z.number().int().min(0, "Price can't be negative").max(100_000_000),
  currency: z.enum(CURRENCIES),
  interval: z.enum(["month", "year"]),
  note: z.string().trim().max(80).default(""),
  features: z.array(z.string().trim().min(1).max(90)).max(12, "Keep it to 12 features or fewer"),
  state: z.enum(["available", "soon", "hidden"]),
  highlight: z.boolean(),
  sortOrder: z.number().int().min(0).max(99),
  /** Exact prices in other currencies, minor units. Missing currencies are converted from priceMinor. */
  prices: z.partialRecord(z.enum(CURRENCIES), z.number().int().min(1, "Local prices must be above zero").max(100_000_000)).default({}),
  /** Yearly price in the plan currency, minor units. 0 = monthly x (12 - free months). */
  yearlyMinor: z.number().int().min(0, "Yearly price can't be negative").max(1_000_000_000).default(0),
  postLimit: z.number().int().min(0).max(100_000).default(0),
  aiCaptions: z.boolean().default(true),
  seats: z.number().int().min(0).max(50).default(0),
  /** Window the post limit counts over. */
  postPeriod: z.enum(["week", "month"]).default("month"),
  /** Largest upload per file in MB; 0 = the server maximum. */
  maxUploadMb: z.number().int().min(0).max(5000).default(0),
  /** Inbox replies per week; 0 = unlimited. */
  replyLimit: z.number().int().min(0).max(100_000).default(0),
  /** Videos per month that can get AI captions; 0 = unlimited. */
  captionVideos: z.number().int().min(0).max(10_000).default(0),
  /** Burn captions into the video file. */
  burnCaptions: z.boolean().default(true),
  /** Connected accounts in total, several per platform (1037). 0 = one per platform. */
  accountLimit: z.number().int().min(0).max(50).default(0),
  /** Total storage for every file, MB (1052). 0 = no cap. Optional so an older editor never wipes it. */
  storageMb: z.number().int().min(0).max(10_000_000).optional(),
  // 1096. All optional, so an older editor (or a partial PATCH) never resets them.
  /** Exact yearly prices in other currencies, minor units. */
  yearlyPrices: z.partialRecord(z.enum(CURRENCIES), z.number().int().min(1, "Yearly local prices must be above zero").max(1_000_000_000)).optional(),
  /** Different platforms connected at once; 0 = all. */
  platformLimit: z.number().int().min(0).max(10).optional(),
  /** Accounts (brands) per platform; 0 = older rules. */
  brandLimit: z.number().int().min(0).max(50).optional(),
  /** Posts to X per month; 0 = no cap, -1 = no X on this plan (1112). */
  xPostLimit: z.number().int().min(-1).max(100_000).optional(),
  /** 1112. AI requests per month; 0 = no monthly cap. */
  aiMonthly: z.number().int().min(0).max(1_000_000).optional(),
  /** 1112. AI requests per UTC day; 0 = the server default. */
  aiDaily: z.number().int().min(0).max(10_000).optional(),
  /** Days of analytics history; 0 = 90. */
  analyticsDays: z.number().int().min(0).max(730).optional(),
  /** Fair-use line for unlimited posts (alert only); 0 = off. */
  fairUsePosts: z.number().int().min(0).max(100_000).optional(),
  /** Perks on the plan; null = every perk. */
  perks: z.array(z.enum(PERKS)).max(PERKS.length).nullable().optional(),
  // R1209 (lib/storage/quota.ts). Optional, so an older editor never resets them.
  /** Upload allowance per cycle, MB. null = the server default (2048 MB), 0 = no monthly cap. */
  uploadMonthlyMb: z.number().int().min(0, "The monthly upload allowance can't be negative").max(10_000_000).nullable().optional(),
  /** auto = Free counts monthly uploads, paid plans count kept storage. */
  quotaPolicy: z.enum(QUOTA_POLICIES).optional(),
  /** When the monthly allowance starts again. */
  cycleAnchor: z.enum(CYCLE_ANCHORS).optional(),
  /** R1366. Source minutes a month the server Clipper renders; 0 = not in this plan. */
  clipMinutes: z.number().int().min(0, "Clip minutes can't be negative").max(100_000).optional(),
  /** R1410. Agent workflows a month; 0 = the agent is not on this plan. */
  agentRuns: z.number().int().min(0, "Agent workflows can't be negative").max(100_000).optional(),
  /** R1410. Automatic agent replies a month; 0 = no automatic replies. */
  agentReplies: z.number().int().min(0, "Agent replies can't be negative").max(100_000).optional(),
  /** R1562. The Editor's tallest export: 720, 1080, 1440 or 2160 (4K); 0 = the plan's default. */
  editorExportP: z.union([z.literal(0), z.literal(720), z.literal(1080), z.literal(1440), z.literal(2160)], { error: "Pick 720p, 1080p, 1440p or 4K" }).optional(),
  editorMinutes: z.number().int().min(0, "Editor minutes can't be negative").max(100_000).optional(),
});

export const FaqInput = z.object({
  category: z.enum(["Payments", "Account", "Publishing", "Technical"]),
  question: z.string().trim().min(5, "Question is too short").max(200),
  answer: z.string().trim().min(10, "Answer is too short").max(2000),
  published: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(50),
});
