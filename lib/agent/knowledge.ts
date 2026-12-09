import "server-only";
import { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { parsePatch } from "../patch-body";
import { KNOWLEDGE_KINDS, type KnowledgeKind } from "./types";
import type { KnowledgeView } from "./views";
import type { KnowledgeFact } from "./policy-core";

/**
 * R1410 Outlly Agent: the creator's brand knowledge (FAQ answers, facts, prices, policies, words to avoid).
 * Only the creator writes it. verifiedAt is set when they save an entry as verified in the Agent page, never by a
 * model, and only verified entries count as facts the agent may quote. Delete is soft (deletedAt + inactive).
 */
export const KNOWLEDGE_MAX = 200;
export const KNOWLEDGE_PAGE = 50;

const BaseInput = z.object({
  kind: z.enum(KNOWLEDGE_KINDS),
  title: z.string().trim().min(1, "Give it a title.").max(200, "Keep the title under 200 characters."),
  body: z.string().trim().min(1, "Write the answer or the rule.").max(2000, "Keep it under 2000 characters."),
  language: z
    .string()
    .trim()
    .max(10)
    .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?$/, "Use a language code like en or hi.")
    .nullish(),
  verified: z.boolean().optional(),
  active: z.boolean().optional(),
});
export const KnowledgeInput = BaseInput;
export type KnowledgeInput = z.infer<typeof BaseInput>;

type Row = { id: string; kind: string; title: string; body: string; language: string | null; source: string; verifiedAt: Date | null; active: boolean; updatedAt: Date };

export function knowledgeView(r: Row): KnowledgeView {
  return {
    id: r.id,
    kind: (KNOWLEDGE_KINDS as readonly string[]).includes(r.kind) ? (r.kind as KnowledgeKind) : "fact",
    title: r.title,
    body: r.body,
    language: r.language,
    source: r.source,
    verified: !!r.verifiedAt,
    active: r.active,
    updatedAt: r.updatedAt.toISOString(),
  };
}

const live = (ownerId: string) => ({ ownerId, deletedAt: null });

export async function listKnowledge(ownerId: string, opts: { kind?: KnowledgeKind; take?: number } = {}): Promise<KnowledgeView[]> {
  const take = Math.min(Math.max(1, opts.take ?? KNOWLEDGE_PAGE), KNOWLEDGE_PAGE);
  const rows = await db.agentKnowledge.findMany({
    where: { ...live(ownerId), ...(opts.kind ? { kind: opts.kind } : {}) },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take,
  });
  return rows.map(knowledgeView);
}

export async function createKnowledge(ownerId: string, actorId: string, raw: unknown, now = new Date()): Promise<KnowledgeView> {
  const b = BaseInput.parse(raw);
  const n = await db.agentKnowledge.count({ where: live(ownerId) });
  if (n >= KNOWLEDGE_MAX) throw new HttpError(409, `You can keep up to ${KNOWLEDGE_MAX} entries. Delete one you no longer need first.`, "KNOWLEDGE_FULL");
  const row = await db.agentKnowledge.create({
    data: {
      ownerId,
      kind: b.kind,
      title: b.title,
      body: b.body,
      language: b.language ?? null,
      source: "creator",
      verifiedAt: b.verified ? now : null,
      active: b.active ?? true,
      createdById: actorId,
    },
  });
  return knowledgeView(row);
}

export async function updateKnowledge(ownerId: string, id: string, raw: unknown, now = new Date()): Promise<KnowledgeView> {
  const p = parsePatch(BaseInput, raw);
  const data: Record<string, unknown> = {};
  if (p.kind !== undefined) data.kind = p.kind;
  if (p.title !== undefined) data.title = p.title;
  if (p.body !== undefined) data.body = p.body;
  if (p.language !== undefined) data.language = p.language ?? null;
  if (p.active !== undefined) data.active = p.active;
  if (p.verified !== undefined) data.verifiedAt = p.verified ? now : null;
  if (!Object.keys(data).length) throw new HttpError(400, "Nothing to change.", "VALIDATION");
  const r = await db.agentKnowledge.updateMany({ where: { id, ...live(ownerId) }, data });
  if (!r.count) throw new HttpError(404, "We couldn't find that entry.", "NOT_FOUND");
  const row = await db.agentKnowledge.findFirst({ where: { id, ownerId } });
  if (!row) throw new HttpError(404, "We couldn't find that entry.", "NOT_FOUND");
  return knowledgeView(row);
}

export async function deleteKnowledge(ownerId: string, id: string, now = new Date()): Promise<void> {
  const r = await db.agentKnowledge.updateMany({ where: { id, ...live(ownerId) }, data: { deletedAt: now, active: false } });
  if (!r.count) throw new HttpError(404, "We couldn't find that entry.", "NOT_FOUND");
}

/**
 * What policy-core reads: the newest 50 verified fact entries plus up to 50 do-not-say entries (prohibited/avoid
 * always apply, verified or not), so a long FAQ list can never push a prohibited word out of the check.
 */
export async function loadFacts(ownerId: string): Promise<KnowledgeFact[]> {
  const select = { id: true, kind: true, title: true, body: true, active: true, verifiedAt: true } as const;
  const order = [{ updatedAt: "desc" as const }, { id: "desc" as const }];
  const [facts, rules] = await Promise.all([
    db.agentKnowledge.findMany({ where: { ...live(ownerId), active: true, verifiedAt: { not: null }, kind: { notIn: ["prohibited", "avoid"] } }, orderBy: order, take: KNOWLEDGE_PAGE, select }),
    db.agentKnowledge.findMany({ where: { ...live(ownerId), active: true, kind: { in: ["prohibited", "avoid"] } }, orderBy: order, take: KNOWLEDGE_PAGE, select }),
  ]);
  return [...facts, ...rules]
    .filter((r) => (KNOWLEDGE_KINDS as readonly string[]).includes(r.kind))
    .map((r) => ({ id: r.id, kind: r.kind as KnowledgeKind, title: r.title, body: r.body, active: r.active, verified: !!r.verifiedAt }));
}
