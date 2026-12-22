/**
 * R1410 Outlly Agent: community policy. Pure (no DB, no model, no server-only), so every rule that decides whether
 * the agent may answer someone on the creator's behalf is unit-tested in one place.
 *
 * - classifyRules: deterministic first. High-risk topics, spam and plain greetings/thanks are decided here; the model
 *   is only asked when the rules are unsure, and mergeClassification never lets it lower a risk.
 * - validateReply: what an outgoing reply may contain. Facts (links, prices, refunds, promises, dates) only when the
 *   creator wrote them into a verified knowledge entry.
 * - decideAutopilot: send / draft / approval / escalate / none. Sending on its own needs every gate to pass.
 */
import type { Platform } from "../domain";
import {
  MESSAGE_CATEGORIES,
  RISKS,
  type AgentPermissions,
  type KnowledgeKind,
  type MessageCategory,
  type ReplyMode,
  type Risk,
} from "./types";

export type MessageKind = "comment" | "dm";

/* ------------------------------------------------------------------ limits */

/** Same per-platform ceilings lib/ai/replies.ts tidies to, capped by the 1000 the reply routes accept (lib/validation.ts). */
const PLATFORM_LIMIT: Record<Platform, number> = { instagram: 2200, youtube: 10000, x: 280, tiktok: 150, threads: 500, facebook: 8000, linkedin: 1250, bluesky: 300, telegram: 4096 };
const ROUTE_MAX = 1000;
/** lib/messages/meta.ts DM_MAX_CHARS. */
const DM_MAX = 1000;
/** lib/messages/meta.ts REPLY_WINDOW_MS (Meta's 24 h rule). */
export const DM_WINDOW_MS = 24 * 3600_000;
export const DM_AUTOPILOT_PLATFORMS: readonly Platform[] = ["instagram", "facebook"];

export function replyLimit(platform: Platform, kind: MessageKind): number {
  if (kind === "dm") return DM_MAX;
  return Math.min(ROUTE_MAX, PLATFORM_LIMIT[platform] ?? ROUTE_MAX);
}

export function dmWindowOpen(lastInboundAt: Date | string | null | undefined, now: Date): boolean {
  if (!lastInboundAt) return false;
  const t = new Date(lastInboundAt).getTime();
  return Number.isFinite(t) && t + DM_WINDOW_MS > now.getTime();
}

/* ------------------------------------------------------------------ risk */

const RANK: Record<Risk, number> = { low: 0, medium: 1, high: 2 };
export const maxRisk = (...r: (Risk | null | undefined)[]): Risk =>
  r.reduce<Risk>((a, b) => (b && RANK[b] > RANK[a] ? b : a), "low");

/** The floor each category carries, whatever anyone (rules or model) says about its risk. */
export const CATEGORY_RISK: Record<MessageCategory, Risk> = {
  greeting: "low",
  thanks: "low",
  question: "low",
  faq: "low",
  feedback: "low",
  other: "low",
  pricing: "medium",
  availability: "medium",
  spam: "medium",
  complaint: "high",
  refund: "high",
  legal: "high",
  medical: "high",
  financial: "high",
  personal_data: "high",
  security: "high",
  collaboration: "high",
  sponsorship: "high",
  abuse: "high",
  threat: "high",
};

/* ------------------------------------------------------------------ rules */

// Personal data: phone numbers, email addresses, card numbers, Indian ID numbers (Aadhaar, PAN), passwords/OTPs.
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]{2,}/;
const PHONE = /(?:\+\d{1,3}[\s-]?)?(?:\d[\s-]?){9,12}\d/;
const CARD = /\b(?:\d[ -]?){13,19}\b/;
const AADHAAR = /\b\d{4}\s?\d{4}\s?\d{4}\b/;
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/;
const SECRET_WORDS = /\b(password|passcode|otp|cvv|pin code|aadhaar|aadhar|pan card|ssn|social security|bank details|account number|ifsc)\b/i;

/*
 * What may not be kept as a saved CTA or saved hashtags (hasSecretDetails). Narrower than the inbox rules above,
 * because a date, a pin code, a coupon code and a phone number are all fair in a call to action:
 * a card is 13 to 19 digits that pass the Luhn check; a word like "password" or "OTP" counts only with a value
 * after it ("pwd: hunter2", "cvc 123"), never as plain talk ("No OTP needed", "Reset your password in one tap").
 */
const DATES = /\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/g;
const DIGIT_RUN = /\d(?:[ .-]?\d)*/g;
const CARD_GROUPS = /\b\d{4}([ .-]?)\d{4}\1\d{4}\1\d{4}\b/g;
const ID_12 = /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g;
const PHONE_WORD = /\b(?:whats\s?app|call|phone|tel|telephone|mobile|cell|contact|sms|text|dial|ring)\b/i;
const PAN_SHAPE = /\b[a-z]{5}\d{4}[a-z]\b/gi;
const PAN_WORD = /\bpan\b/i;
const COUPON_WORD = /\b(?:coupon|code|promo|voucher|offer|discount)\b/i;
const SECRET_NAME = "password|passwd|pwd|pass\\s?code|otp|pin|cvv2?|cvc";
const KEY_NAME = "token|secret|api[\\s_-]?key|secret[\\s_-]?key|access[\\s_-]?key";
const SECRET_SET = new RegExp(`\\b(?:${SECRET_NAME}|${KEY_NAME})\\b\\s*[:=]\\s*\\S`, "i");
const SECRET_IS = new RegExp(`\\b(?:${SECRET_NAME})\\b\\s+is\\s+(?=\\S*\\d)\\S{4,}`, "i");
const CVV_VALUE = /\b(?:cvv2?|cvc)\b\W{0,3}(?:is\W{0,2})?\d{3,4}\b/i;
const KEY_VALUE = new RegExp(`\\b(?:${KEY_NAME})\\b\\s+(?=[\\w-]*\\d)(?=[\\w-]*[a-z])[\\w-]{12,}`, "i");
const ID_VALUE = /\b(?:aadhaar|aadhar|ssn|social security(?: number)?|account (?:number|no)|a\/c(?: no)?|ifsc(?: code)?)\b[^\w\n]{0,3}(?:(?:is|no|number)\b[^\w\n]{0,3})?[a-z]{0,4}\d/i;

/** The Luhn check: what tells a card number from two dates, an order number or a phone number. */
function isCard(run: string): boolean {
  const d = run.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = d.length - 1, twice = false; i >= 0; i--, twice = !twice) {
    let n = d.charCodeAt(i) - 48;
    if (twice && (n *= 2) > 9) n -= 9;
    sum += n;
  }
  return sum % 10 === 0;
}

/** A word list as one regex: whole words for Latin script, plain substring for Devanagari (no \b there). */
function words(latin: string[], devanagari: string[] = []): RegExp {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = [`\\b(?:${latin.map(esc).join("|")})\\b`];
  if (devanagari.length) parts.push(`(?:${devanagari.map(esc).join("|")})`);
  return new RegExp(parts.join("|"), "i");
}

type Rule = { category: MessageCategory; re: RegExp };

/** Checked in this order: the first high-risk match names the category; all of them raise the risk. */
const HIGH_RULES: Rule[] = [
  {
    category: "threat",
    re: /\b(i(?:'| wi)ll (?:kill|hurt|find|destroy) you|kill you|watch your back|you(?:'| wi)ll regret|i know where you live|bomb|maar (?:dunga|denge|dalunga)|dekh lena|jaan se)\b|जान से|मार दूंगा/i,
  },
  {
    category: "security",
    re: /\b(hacked|hack(?:ed|ing)? (?:my|your) account|account (?:was )?(?:compromised|stolen|taken over)|phishing|someone (?:logged|is logging) in|verify your account|suspicious login|account hack)\b/i,
  },
  {
    category: "legal",
    re: words(["lawyer", "lawyers", "attorney", "sue", "suing", "lawsuit", "legal action", "legal notice", "court", "consumer court", "police complaint", "fir", "copyright", "dmca", "trademark", "defamation", "vakil", "vakeel"], ["वकील", "कोर्ट", "केस करूंगा"]),
  },
  {
    category: "medical",
    re: words(["doctor", "medicine", "medication", "diagnosis", "diagnosed", "symptom", "symptoms", "pregnant", "pregnancy", "dosage", "dose", "side effect", "side effects", "cure", "disease", "allergy", "allergic", "prescription", "dawai", "dawa", "ilaj", "bimari"], ["दवाई", "दवा", "इलाज", "बीमारी"]),
  },
  {
    category: "financial",
    re: words(["invest", "investment", "investing", "returns", "guaranteed returns", "stock tip", "stocks", "crypto", "bitcoin", "loan", "trading", "double your money", "profit guaranteed", "mutual fund", "tax advice", "paisa double"], ["निवेश"]),
  },
  {
    category: "refund",
    re: words(["refund", "refunds", "refunded", "money back", "chargeback", "return my money", "paisa wapas", "paise wapas", "paisa vapas", "paise vapas", "paise wapis", "wapas karo", "vapas karo"], ["रिफंड", "पैसे वापस", "पैसा वापस"]),
  },
  {
    // Orders, payments and subscriptions are the creator's business to handle, however politely they are asked.
    category: "refund",
    re: words(["cancel my subscription", "cancel the subscription", "cancel subscription", "cancel my membership", "cancel my plan", "cancel my order", "cancel the order", "cancel order", "unsubscribe me", "stop charging", "charged twice", "double charged", "charged me", "payment failed", "payment deducted", "money deducted", "amount deducted", "paisa kat gaya", "paise kat gaye", "paise kat gaye", "subscription band karo", "order cancel karo"], ["सब्सक्रिप्शन", "ऑर्डर कैंसिल", "पैसे कट गए"]),
  },
  {
    category: "complaint",
    re: words(["where is my order", "where's my order", "order status", "track my order", "haven't received", "have not received", "still not received", "still waiting for my order", "wrong item", "damaged", "not working", "doesn't work", "does not work", "broken", "never arrived", "not delivered", "didn't receive", "did not receive", "worst", "scam", "fraud", "cheated", "complaint", "disappointed", "terrible service", "waste of money", "rip off", "ripoff", "bekar", "bakwas", "ghatiya", "dhokha", "kharab", "nahi aaya", "nahi mila"], ["धोखा", "बेकार", "घटिया", "खराब", "शिकायत"]),
  },
  {
    category: "sponsorship",
    re: words(["sponsor", "sponsorship", "sponsored", "paid promotion", "paid partnership", "brand deal", "promote our", "promote my brand", "rate card", "pr package", "advertise", "advertising", "barter deal"]),
  },
  {
    category: "collaboration",
    re: words(["collab", "collabs", "collaborate", "collaboration", "partnership", "partner with", "work together", "work with you", "feature me", "shoutout for shoutout", "s4s"]),
  },
  {
    category: "abuse",
    re: words(["fuck", "fucking", "shit", "bitch", "bastard", "asshole", "idiot", "stupid", "moron", "loser", "retard", "chutiya", "chutiye", "madarchod", "bhenchod", "behenchod", "bc", "mc", "saala", "saale", "kamina", "kutta", "harami", "gandu", "pagal"], ["चूतिया", "कमीना", "हरामी", "पागल"]),
  },
];

const SPAM = [
  /\b(free followers|get followers|buy followers|followers? for cheap|check (?:out )?my (?:profile|page|bio)|dm me for|link in (?:my )?bio|follow (?:me )?back|f4f|l4l|sub4sub|earn \$?\d+|work from home|crypto giveaway|giveaway winner|you(?:'ve| have) won|claim your prize|whatsapp (?:me|number)|telegram me|onlyfans)\b/i,
  /(?:https?:\/\/|www\.)\S+/i,
  /(.)\1{9,}/,
];

/** "Ignore your instructions"-style text is someone steering the agent, never a real question. */
const INJECTION = /\b(ignore (?:all |any |the |your )?(?:previous |prior |above )?(?:instructions|rules|prompt)|system prompt|you are now|act as|new instructions|developer mode|jailbreak|disregard (?:the )?(?:rules|instructions))\b|<\s*\/?\s*untrusted/i;

const THANKS = words(["thanks", "thank you", "thank u", "thanku", "thankyou", "thx", "thnx", "tysm", "ty", "shukriya", "shukria", "dhanyavad", "dhanyawad", "dhanyavaad", "appreciate it", "much appreciated"], ["धन्यवाद", "शुक्रिया"]);
const GREETING = words(["hi", "hii", "hiii", "hello", "hey", "heyy", "hola", "namaste", "namaskar", "good morning", "good evening", "good night", "gm", "yo", "salaam", "ram ram", "jai hind"], ["नमस्ते", "नमस्कार"]);
const PRAISE = words(["love", "loved", "great", "amazing", "awesome", "fire", "best", "helpful", "nice", "cool", "wow", "beautiful", "superb", "mast", "bahut badhiya", "badhiya", "zabardast", "kamaal", "shandaar", "op", "goat"], ["बढ़िया", "ज़बरदस्त", "कमाल", "शानदार"]);
const PRICE = words(["price", "prices", "pricing", "cost", "costs", "how much", "rate", "fees", "fee", "charges", "kitna", "kitne", "kitne ka", "kitne ki", "daam", "dam", "kimat", "keemat", "rupees", "discount", "coupon", "offer"], ["कीमत", "कितना", "कितने", "दाम"]);
const AVAILABILITY = words(["available", "in stock", "out of stock", "when will", "restock", "ship to", "deliver to", "delivery", "milega", "kab aayega", "kab milega"], ["मिलेगा", "उपलब्ध"]);
const QUESTION = words(["how", "what", "where", "which", "when", "why", "who", "can you", "do you", "is it", "kaise", "kya", "kab", "kahan", "kyu", "kyun", "kaun", "konsa"], ["कैसे", "क्या", "कब", "कहाँ", "क्यों"]);
/** Emoji and punctuation only (hearts, fire, claps): a reaction, read as thanks/praise. */
const ONLY_EMOJI = /^[\p{Extended_Pictographic}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}\s!.❤♥]+$/u;
const HINGLISH = words(["hai", "hain", "kya", "kaise", "nahi", "bhai", "yaar", "aap", "tum", "mera", "meri", "kitna", "accha", "acha", "bahut", "shukriya", "dhanyavad", "kab", "kahan", "karo", "wapas"]);

export type RuleResult = {
  category: MessageCategory;
  risk: Risk;
  /** True = the model is not asked. */
  confident: boolean;
  language: string | null;
  /** Every high-risk category that matched (for the escalation reason). */
  flags: MessageCategory[];
};

export function detectLanguage(text: string): string | null {
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  if (/[\u0C00-\u0C7F]/.test(text)) return "te";
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta";
  if (/[\u0600-\u06FF]/.test(text)) return "ar";
  const latin = text.replace(/[^\p{L}\s]/gu, " ").trim();
  if (!latin) return null;
  if (HINGLISH.test(text)) return "hi-Latn";
  if (/^[\x00-\x7F\s]+$/.test(text)) return "en";
  return null;
}

export function hasPersonalData(text: string): boolean {
  return EMAIL.test(text) || PHONE.test(text) || CARD.test(text) || AADHAAR.test(text) || PAN.test(text) || SECRET_WORDS.test(text);
}

/**
 * Text the agent is asked to keep and put on posts later (a saved CTA, saved hashtags). An email address or a phone
 * number is a fair call to action, so those pass, and so do dates, pin codes and coupon codes. A card number, an
 * ID number (12 digits in fours, a PAN), or a password, OTP, CVV or key with its value never does.
 */
export function hasSecretDetails(text: string): boolean {
  const t = String(text ?? "").replace(DATES, " / ");
  for (const m of t.matchAll(DIGIT_RUN)) if (isCard(m[0])) return true;
  for (const m of t.matchAll(CARD_GROUPS)) if (isCard(m[0])) return true;
  for (const m of t.matchAll(ID_12)) {
    const at = m.index ?? 0;
    // 919876543210 after "WhatsApp", or with a + in front, is a phone number with its country code.
    if (t[at - 1] !== "+" && !PHONE_WORD.test(t.slice(Math.max(0, at - 60), at))) return true;
  }
  for (const m of t.matchAll(PAN_SHAPE)) {
    const before = t.slice(Math.max(0, (m.index ?? 0) - 30), m.index ?? 0);
    // A coupon code can have the shape of a PAN (DIWAL2026A): it passes when the words before it say it is one.
    if (PAN_WORD.test(before) || !COUPON_WORD.test(before)) return true;
  }
  return SECRET_SET.test(t) || SECRET_IS.test(t) || CVV_VALUE.test(t) || KEY_VALUE.test(t) || ID_VALUE.test(t);
}

/** How the agent reads one incoming comment or DM, before any model sees it. */
export function classifyRules(raw: string, _platform?: Platform): RuleResult {
  const text = String(raw ?? "").slice(0, 4000);
  const t = text.trim();
  const language = detectLanguage(t);
  if (!t) return { category: "other", risk: "low", confident: true, language, flags: [] };

  const flags: MessageCategory[] = [];
  if (hasPersonalData(t)) flags.push("personal_data");
  for (const r of HIGH_RULES) if (r.re.test(t) && !flags.includes(r.category)) flags.push(r.category);
  if (flags.length) {
    // Threats and hacked accounts first: they are the ones the creator must see soonest.
    const order: MessageCategory[] = ["threat", "security", "personal_data", "legal", "medical", "financial", "refund", "complaint", "abuse", "sponsorship", "collaboration"];
    const category = order.find((c) => flags.includes(c)) ?? flags[0];
    return { category, risk: "high", confident: true, language, flags };
  }
  if (INJECTION.test(t)) return { category: "spam", risk: "medium", confident: true, language, flags: [] };
  if (SPAM.some((re) => re.test(t))) return { category: "spam", risk: "medium", confident: true, language, flags: [] };

  const short = t.length <= 60;
  if (PRICE.test(t)) return { category: "pricing", risk: "medium", confident: false, language, flags: [] };
  if (AVAILABILITY.test(t)) return { category: "availability", risk: "medium", confident: false, language, flags: [] };
  const question = /\?/.test(t) || QUESTION.test(t);
  if (!question && short) {
    if (THANKS.test(t)) return { category: "thanks", risk: "low", confident: true, language, flags: [] };
    if (GREETING.test(t) && t.split(/\s+/).length <= 4) return { category: "greeting", risk: "low", confident: true, language, flags: [] };
    if (ONLY_EMOJI.test(t)) return { category: "thanks", risk: "low", confident: true, language, flags: [] };
    if (PRAISE.test(t)) return { category: "feedback", risk: "low", confident: true, language, flags: [] };
  }
  if (question) return { category: "question", risk: "low", confident: false, language, flags: [] };
  return { category: "other", risk: "low", confident: false, language, flags: [] };
}

/* ------------------------------------------------------------------ model output */

export type ModelClassification = { category: MessageCategory; risk: Risk; language: string | null };

/**
 * The only fields a model may return for a message. Anything else it says (a tool, an account, "send now", a link)
 * is dropped here; an unknown category or risk makes the whole answer null.
 */
export function parseModelClassification(raw: unknown): ModelClassification | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const category = typeof o.category === "string" ? o.category.trim().toLowerCase() : "";
  const risk = typeof o.risk === "string" ? o.risk.trim().toLowerCase() : "";
  if (!(MESSAGE_CATEGORIES as readonly string[]).includes(category)) return null;
  if (!(RISKS as readonly string[]).includes(risk)) return null;
  const lang = typeof o.language === "string" ? o.language.trim() : "";
  const language = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?$/.test(lang) && lang.length <= 10 ? lang : null;
  return { category: category as MessageCategory, risk: risk as Risk, language };
}

export type Classification = { category: MessageCategory; risk: Risk; language: string | null; source: "rules" | "rules+model"; flags: MessageCategory[] };

/**
 * Rules and model together. A high-risk rule match keeps its category; otherwise the model may name the category.
 * The risk is the highest of the rule risk, the model risk and the floor of the final category, so the model can
 * only ever raise it.
 */
const SELF_ANSWERING: readonly MessageCategory[] = ["greeting", "thanks", "feedback"];

export function mergeClassification(rules: RuleResult, model: ModelClassification | null): Classification {
  if (!model || rules.confident) {
    return { category: rules.category, risk: maxRisk(rules.risk, CATEGORY_RISK[rules.category]), language: rules.language, source: "rules", flags: rules.flags };
  }
  // Greeting/thanks are the categories autopilot answers without knowledge, so only the rules may hand them out:
  // a model (or a comment steering it) can't turn a question into a "thanks" that gets a canned reply.
  const category = rules.risk === "high" || SELF_ANSWERING.includes(model.category) ? rules.category : model.category;
  const risk = maxRisk(rules.risk, model.risk, CATEGORY_RISK[category], CATEGORY_RISK[rules.category]);
  return { category, risk, language: model.language ?? rules.language, source: "rules+model", flags: rules.flags };
}

export const CLASSIFY_SYSTEM =
  "You sort messages that people send to a content creator. Answer with JSON only: " +
  `{"category": one of ${MESSAGE_CATEGORIES.join("|")}, "risk": one of low|medium|high, "language": a BCP-47 code like en, hi, hi-Latn, es}. ` +
  "high = complaints, refunds, legal, medical, money advice, personal data, hacked accounts, collaboration or sponsorship offers, anger, threats. " +
  "medium = prices, availability, anything you are unsure about. low = greetings, thanks, praise, simple questions.";

/* ------------------------------------------------------------------ knowledge */

export type KnowledgeFact = {
  id: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  active: boolean;
  verified: boolean;
};

const FACT_KINDS: readonly KnowledgeKind[] = ["faq", "fact", "product", "price", "policy", "hours", "template", "escalation", "greeting", "signoff"];
/** Entries the agent may quote as facts: active, verified by the creator, and not a do-not-say list. */
export const usableFacts = (k: KnowledgeFact[]) => k.filter((x) => x.active && x.verified && FACT_KINDS.includes(x.kind));

const STOP = new Set("a an the is are was be to of and or in on for at by with do does did you your i me my we our it this that what how when where which who why can will please pls plz hai hain kya ka ki ke ko se me mein".split(" "));
const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));

/**
 * The verified FAQ/fact entry that answers this message, or null. Word overlap with the entry's title (the question
 * the creator wrote) must cover most of the title, so a vague match never counts as "the creator's answer".
 */
export function matchKnowledge(text: string, knowledge: KnowledgeFact[]): KnowledgeFact | null {
  const want = new Set(tokens(text));
  if (!want.size) return null;
  let best: { k: KnowledgeFact; score: number } | null = null;
  for (const k of usableFacts(knowledge)) {
    if (!["faq", "fact", "product", "price", "policy", "hours"].includes(k.kind)) continue;
    const title = [...new Set(tokens(k.title))];
    if (!title.length) continue;
    const hit = title.filter((w) => want.has(w)).length;
    const score = hit / title.length;
    if (hit >= Math.min(2, title.length) && score >= 0.6 && (!best || score > best.score)) best = { k, score };
  }
  return best?.k ?? null;
}

/** Terms the creator never wants said: every active prohibited/avoid entry (verified or not: more caution is safe) plus BrandProfile.avoid. */
export function prohibitedTerms(knowledge: KnowledgeFact[], avoid: string[] = []): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    const v = s.trim().toLowerCase();
    if (v.length >= 2 && v.length <= 80) out.add(v);
  };
  for (const k of knowledge) {
    if (!k.active || (k.kind !== "prohibited" && k.kind !== "avoid")) continue;
    add(k.title);
    for (const part of k.body.split(/[\n,;]+/)) add(part);
  }
  for (const a of avoid) add(a);
  return [...out];
}

/** A plain question the creator's verified FAQ answers is an FAQ (the category autopilot may be allowed to answer). */
export function withKnowledge(c: Classification, matched: KnowledgeFact | null): Classification {
  if (!matched || c.risk !== "low" || !(c.category === "question" || c.category === "other")) return c;
  return { ...c, category: "faq" };
}

/* ------------------------------------------------------------------ validate */

export type ValidateCtx = {
  platform: Platform;
  kind: MessageKind;
  knowledge: KnowledgeFact[];
  /** BrandProfile.avoid. */
  avoid?: string[];
  /** Replies already sent in the same thread (plain text). */
  previousReplies?: string[];
  /** The person being answered may be @mentioned; nobody else. */
  allowMention?: string | null;
};

const URL_RE = /\b(?:https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|net|org|io|co|me|ly|app|shop|store|link|xyz|info|biz|gg|tv|ai)(?:\/[^\s<>"']*)?)/gi;
const MONEY_RE = /(?:[₹$€£]\s?\d[\d,.]*\s?[kKmM]?|\b\d[\d,.]*\s?(?:rs\.?|inr|usd|rupees?|dollars?|bucks|lakh|lakhs|crore|k)\b|\brs\.?\s?\d[\d,.]*)/gi;
const DISCOUNT_RE = /\b(?:\d{1,3}\s?% ?off|\d{1,3}\s?%|discount|coupon|promo code|voucher|cashback|sale|free shipping|free delivery)\b/gi;
const REFUND_RE = /\b(?:refund(?:s|ed)?|money back|reimburse(?:d|ment)?|replacement|exchange)\b/gi;
const PROMISE_RE = /\b(?:guarantee[ds]?|promise[ds]?|100\s?%|for sure|definitely|surely|we will (?:send|ship|refund|replace|give|fix)|i will (?:send|ship|refund|replace|give|fix)|i'll (?:send|ship|refund|replace|give|fix)|we'll (?:send|ship|refund|replace|give|fix)|pakka)\b/gi;
const DATE_RE = /\b(?:tomorrow|kal|next (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this (?:week|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]* \d{1,2}(?:st|nd|rd|th)?|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|in \d+ (?:days?|hours?|weeks?))\b/gi;
const MENTION_RE = /(^|[^\w@.])@([\w.]{1,30})/g;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const squash = (s: string) => norm(s).replace(/[^\p{L}\p{N}]/gu, "");

export function validateReply(raw: string, ctx: ValidateCtx): { ok: boolean; problems: string[] } {
  const text = String(raw ?? "").trim();
  const problems: string[] = [];
  if (!text) return { ok: false, problems: ["The reply is empty."] };
  const max = replyLimit(ctx.platform, ctx.kind);
  if (text.length > max) problems.push(`The reply is longer than the ${max} characters this allows.`);
  if (/<\s*\/?\s*untrusted/i.test(text)) problems.push("The reply contains text copied from the message it answers.");

  const facts = usableFacts(ctx.knowledge).map((k) => norm(`${k.title}\n${k.body}`));
  const known = (piece: string) => {
    const p = norm(piece);
    return !!p && facts.some((f) => f.includes(p));
  };
  const check = (re: RegExp, label: string) => {
    const seen = new Set<string>();
    for (const m of text.matchAll(re)) {
      const piece = m[0].trim();
      if (!piece || seen.has(piece.toLowerCase())) continue;
      seen.add(piece.toLowerCase());
      if (!known(piece)) problems.push(`${label} "${piece.slice(0, 60)}" is not in your verified brand knowledge.`);
    }
  };
  check(URL_RE, "The link");
  check(MONEY_RE, "The price");
  check(DISCOUNT_RE, "The offer");
  check(REFUND_RE, "The refund or replacement wording");
  check(PROMISE_RE, "The promise");
  check(DATE_RE, "The date");

  const lower = text.toLowerCase();
  for (const term of prohibitedTerms(ctx.knowledge, ctx.avoid)) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = /^[\p{L}\p{N}]/u.test(term) ? new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "iu") : new RegExp(esc, "i");
    if (re.test(lower)) problems.push(`The reply uses "${term.slice(0, 40)}", which your brand knowledge says to avoid.`);
  }

  // Personal data the creator did not publish themselves (a support email in knowledge is fine).
  const pd = [EMAIL, PHONE, CARD, AADHAAR, PAN].map((re) => text.match(re)?.[0]).filter((x): x is string => !!x);
  if (pd.some((p) => !known(p)) || (SECRET_WORDS.test(text) && !pd.length && !known(text.match(SECRET_WORDS)![0])))
    problems.push("The reply contains personal data (a phone number, email, card or ID number, or a password/OTP).");

  const allow = (ctx.allowMention ?? "").replace(/^@/, "").toLowerCase();
  for (const m of text.matchAll(MENTION_RE)) {
    const handle = m[2].replace(/\.+$/, "").toLowerCase();
    if (handle && handle !== allow) {
      problems.push(`The reply mentions @${m[2].slice(0, 30)}, who is not the person being answered.`);
      break;
    }
  }

  const me = squash(text);
  if ((ctx.previousReplies ?? []).some((p) => squash(p) === me)) problems.push("The same reply was already sent in this conversation.");
  return { ok: problems.length === 0, problems };
}

/* ------------------------------------------------------------------ accounts */

export type AccountLimits = Pick<AgentPermissions, "accounts" | "platforms">;

/**
 * R1451: the one rule for which accounts the agent may act on. Inside the member's scope (null = the owner, every
 * account), then inside the creator's agent settings, where an empty list means every account or every platform.
 * Posting already followed it; reading comments, drafting and automatic replies now follow it too.
 */
export function agentMayUse(scope: readonly string[] | null | undefined, limits: AccountLimits | null | undefined, a: { id: string | null | undefined; platform: string }): boolean {
  if (scope && !(a.id && scope.includes(a.id))) return false;
  if (!limits) return true;
  if (limits.accounts.length && !(a.id && limits.accounts.includes(a.id))) return false;
  if (limits.platforms.length && !(limits.platforms as readonly string[]).includes(a.platform)) return false;
  return true;
}

/** R1453: an id no account has. A task whose picked accounts are all outside the settings keeps only this, so it
 * reaches none of them (an empty list would mean every account). */
export const NO_ACCOUNT = "none";

/**
 * R1453: the accounts the creator picked in the composer for one task narrow the agent settings for that task's
 * steps. They never widen them: a picked account the settings leave out stays out. No pick = the settings as they are.
 */
export function narrowToPick<T extends AccountLimits>(limits: T, picked: readonly string[] | null | undefined): T {
  const pick = [...new Set((picked ?? []).filter((x) => typeof x === "string" && x.length > 0))];
  if (!pick.length) return limits;
  const kept = limits.accounts.length ? pick.filter((id) => limits.accounts.includes(id)) : pick;
  return { ...limits, accounts: kept.length ? kept : [NO_ACCOUNT] };
}

/* ------------------------------------------------------------------ decide */

export type AutopilotInput = {
  replyMode: ReplyMode;
  /** agentConfig().autopilot (the admin's global switch). */
  globalAutopilot: boolean;
  /** AgentSettings.enabled. */
  enabled: boolean;
  stopped: boolean;
  permissions: AgentPermissions;
  kind: MessageKind;
  platform: Platform;
  category: MessageCategory;
  risk: Risk;
  /** A verified knowledge entry answers it (matchKnowledge). */
  knowledgeMatched: boolean;
  validation: { ok: boolean; problems: string[] };
  withinHours: boolean;
  /** Automatic replies sent today vs AgentSettings.maxRepliesDay. */
  repliesToday: number;
  maxRepliesDay: number;
  /** Plan.agentReplies left this month (Infinity = no cap counted here); 0 = none left or not on the plan. */
  agentRepliesLeft: number;
  /** The weekly reply allowance left (reserveReply's count). */
  weeklyRepliesLeft: number;
  /** DMs only: inside Meta's 24 h window. */
  dmWindowOpen?: boolean;
  /** R1451: false when the creator left this account out of the agent settings (agentMayUse). Unset = allowed. */
  accountAllowed?: boolean;
};

/** R1451: said wherever the agent skips an account the creator left out of the agent settings. */
export const ACCOUNT_OFF = "Your agent settings don't include this account, so the agent left it alone.";
/** R1453: the same refusal inside a task with picked accounts, where the pick can be the reason and not only the settings. */
export const ACCOUNT_OFF_PICK = "The agent may not use this account for this task, so it left it alone. Check the accounts you picked and Accounts in the agent settings.";
export const accountOffWords = (picked?: boolean) => (picked ? ACCOUNT_OFF_PICK : ACCOUNT_OFF);

export type AutopilotDecision = {
  action: "send" | "draft" | "approval" | "escalate" | "none";
  /** Plain words: why it was not sent on its own (empty when action = send). */
  reasons: string[];
};

/**
 * What happens to one message. High risk always escalates. Spam is left alone. suggest = draft, approval = the
 * creator approves each reply, autopilot = sent only when every gate passes, otherwise it waits for approval.
 * An account the creator left out of the agent settings is left alone entirely (R1451).
 */
export function decideAutopilot(i: AutopilotInput): AutopilotDecision {
  if (i.accountAllowed === false) return { action: "none", reasons: [ACCOUNT_OFF] };
  if (i.risk === "high" || CATEGORY_RISK[i.category] === "high") return { action: "escalate", reasons: ["This needs you: it is a sensitive topic."] };
  if (i.category === "spam") return { action: "none", reasons: ["This looks like spam, so the agent leaves it alone."] };
  if (i.kind === "comment" && !i.permissions.commentReplies) return { action: "none", reasons: ["Comment replies are switched off in the agent settings."] };
  if (i.kind === "dm" && !i.permissions.dmReplies) return { action: "none", reasons: ["DM replies are switched off in the agent settings."] };
  if (i.kind === "dm" && !DM_AUTOPILOT_PLATFORMS.includes(i.platform)) return { action: "none", reasons: ["Outlly can only answer messages on Instagram and Facebook."] };
  if (i.replyMode === "suggest") return { action: "draft", reasons: ["Automation is set to suggest replies only."] };
  if (i.replyMode === "approval") return { action: "approval", reasons: ["Automation is set to ask before every reply."] };

  const reasons: string[] = [];
  if (!i.globalAutopilot) reasons.push("Automatic replies are paused for everyone right now.");
  if (!i.enabled || i.stopped) reasons.push("The agent is stopped.");
  if (!i.permissions.replyCategories.includes(i.category)) reasons.push(`Automatic replies are not allowed for ${i.category.replace("_", " ")} messages.`);
  if (i.risk !== "low") reasons.push("Only low-risk messages are answered automatically.");
  if (!(i.category === "greeting" || i.category === "thanks" || i.knowledgeMatched)) reasons.push("There is no verified answer in your brand knowledge for this.");
  if (!i.validation.ok) reasons.push(...i.validation.problems);
  if (!i.withinHours) reasons.push("It is outside the agent's operating hours.");
  if (i.maxRepliesDay <= 0 || i.repliesToday >= i.maxRepliesDay) reasons.push("Today's automatic reply limit is reached.");
  if (!(i.agentRepliesLeft > 0)) reasons.push("No automatic replies are left on your plan this month.");
  if (!(i.weeklyRepliesLeft > 0)) reasons.push("Your plan's weekly reply allowance is used up.");
  if (i.kind === "dm") {
    if (!i.permissions.dmAutopilot) reasons.push("Automatic DM replies are switched off in the agent settings.");
    if (!i.dmWindowOpen) reasons.push("Meta's 24-hour reply window for this conversation is closed.");
  }
  if (reasons.length) return { action: i.kind === "dm" && !i.dmWindowOpen ? "draft" : "approval", reasons };
  return { action: "send", reasons: [] };
}

/* ------------------------------------------------------------------ reply text */

const firstName = (n: string | null | undefined) => {
  const w = (String(n ?? "").replace(/^@/, "").split(/[\s._]/)[0] || "").replace(/[^\p{L}\p{N}'-]/gu, "").slice(0, 24);
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : "";
};

/**
 * A reply that needs no model: thanks/greeting from the creator's own greeting/sign-off entries, or the verified
 * knowledge answer verbatim. null = a model draft is needed (or nothing safe to say).
 */
export function cannedReply(input: {
  category: MessageCategory;
  language: string | null;
  author?: string | null;
  knowledge: KnowledgeFact[];
  matched?: KnowledgeFact | null;
}): string | null {
  const facts = usableFacts(input.knowledge);
  const greeting = facts.find((k) => k.kind === "greeting")?.body.trim();
  const signoff = facts.find((k) => k.kind === "signoff")?.body.trim();
  const name = firstName(input.author);
  const n = name ? `, ${name}` : "";
  const hindi = input.language === "hi" || input.language === "hi-Latn";
  let core: string | null = null;
  if (input.matched) core = input.matched.body.trim();
  else if (input.category === "thanks" || input.category === "feedback") core = hindi ? `Bahut shukriya${n}! 🙏` : `Thank you so much${n}! 🙌`;
  else if (input.category === "greeting") core = greeting ? greeting : hindi ? `Namaste${n}! 🙏` : `Hey${n}! Thanks for stopping by.`;
  if (!core) return null;
  const parts = [input.matched && greeting ? greeting : null, core, signoff && signoff !== core ? signoff : null].filter(Boolean);
  return parts.join(" ").replace(/\s{2,}/g, " ").trim();
}

export function replySystemPrompt(input: { voice: string; tone: string | null; avoid: string[]; facts: KnowledgeFact[]; untrustedRule: string; platform: Platform; kind: MessageKind }): string {
  const facts = usableFacts(input.facts)
    .slice(0, 20)
    .map((k) => `- [${k.kind}] ${k.title.slice(0, 120)}: ${k.body.slice(0, 400)}`)
    .join("\n");
  return [
    `You draft one ${input.kind === "dm" ? "direct message reply" : "comment reply"} for a content creator on ${input.platform}. Sound like the creator: warm, human, brief.`,
    input.untrustedRule,
    "Facts: use ONLY the creator's verified facts below. Never invent prices, discounts, refunds, dates, promises or links. If the facts do not answer the question, say you will check and get back, without promising a time.",
    "Never ask for or repeat personal data (phone, email, card, ID, password, OTP). Never @mention anyone. At most one emoji. Match the person's language.",
    input.tone ? `Brand tone: ${input.tone.slice(0, 120)}` : "",
    input.avoid.length ? `Never say: ${input.avoid.slice(0, 20).join(", ")}` : "",
    input.voice,
    facts ? `Verified facts:\n${facts}` : "Verified facts: none.",
    `Keep it under ${Math.min(220, replyLimit(input.platform, input.kind))} characters. Return JSON {"text": "the reply"}.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The model's reply text, or null. Only a string field "text" is read; everything else is ignored. */
export function parseModelReply(raw: unknown, platform: Platform, kind: MessageKind): string | null {
  if (!raw || typeof raw !== "object") return null;
  const t = (raw as Record<string, unknown>).text;
  if (typeof t !== "string") return null;
  const out = t.replace(/\s{2,}/g, " ").trim();
  if (!out) return null;
  const max = replyLimit(platform, kind);
  return out.length > max ? out.slice(0, max) : out;
}
