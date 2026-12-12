import "server-only";
import { z } from "zod";
import { db } from "./db";
import { cached, invalidate } from "./cache";
import { HttpError } from "./http";

/**
 * Release 3 switches (Admin, Social platforms): Threads threads (R1446), LinkedIn PDF posts (R1445) and automatic
 * reposting (R1447). Each ships OFF and is turned on only after a real account test. Setting "release3:config".
 */
export const Release3Config = z.object({
  threadChains: z.boolean().default(false),
  linkedinPdf: z.boolean().default(false),
  recycling: z.boolean().default(false),
});
export type Release3Config = z.infer<typeof Release3Config>;
export type Release3Feature = keyof Release3Config;
const KEY = "release3:config";

export const release3 = () =>
  cached(KEY, 30_000, async (): Promise<Release3Config> => {
    const row = await db.setting.findUnique({ where: { key: KEY } }).catch(() => null);
    try {
      return Release3Config.parse(row ? JSON.parse(row.value) : {});
    } catch {
      return Release3Config.parse({});
    }
  });

export const featureOn = async (f: Release3Feature) => (await release3())[f];

/** R1445: what a creator hears while LinkedIn document posts are switched off. */
export const DOCUMENTS_OFF = "LinkedIn document posts aren't open yet.";
/** R1445: a PDF upload, a document save, booking or sending one: refused while the switch is off. */
export async function assertDocumentsOpen() {
  if (!(await featureOn("linkedinPdf"))) throw new HttpError(403, DOCUMENTS_OFF, "FEATURE_OFF");
}

export async function saveRelease3(input: unknown) {
  const cfg = Release3Config.parse(input);
  const value = JSON.stringify(cfg);
  await db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  invalidate(KEY);
  return cfg;
}
