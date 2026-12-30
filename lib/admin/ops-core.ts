/** R1623: when an operational alert is worth an admin's attention. Pure. */
const num = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);
export const OPS = {
  /** Failed destinations on one platform in an hour. */
  failures: 4,
  rateLimits: 5,
  /** Different creators refused on one platform in an hour. */
  signIns: 3,
  /** Plan sizes; the defaults are the free tiers of the providers in use. */
  filesGb: () => num(process.env.OPS_FILES_LIMIT_GB, 10),
  databaseMb: () => num(process.env.OPS_DB_LIMIT_MB, 500),
};
export const dbIsPostgres = () => /^postgres/.test(process.env.DATABASE_URL ?? "");
/** The highest step reached: 80, 90 or 95 percent. */
export const overLimit = (used: number, limit: number) => (limit > 0 ? ([95, 90, 80].find((s) => used >= (limit * s) / 100) ?? null) : null) as 80 | 90 | 95 | null;
export function tally(rows: { platform: string; userId: string }[]) {
  const by = new Map<string, { count: number; users: Set<string> }>();
  for (const r of rows) {
    const t = by.get(r.platform) ?? { count: 0, users: new Set<string>() };
    t.count++;
    t.users.add(r.userId);
    by.set(r.platform, t);
  }
  return [...by].map(([p, t]) => [p, { count: t.count, people: t.users.size }] as const);
}
