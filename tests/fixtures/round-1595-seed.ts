/**
 * R1595: the E2E seed. Fake names only. One owner (U1) with five accounts in every state the resolver knows, more
 * scheduled posts than one page, every caption placeholder, a multi-destination post half published, a destination
 * with no account, and a second owner (U2) whose rows must never show up.
 */
import type { PrismaClient } from "@prisma/client";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const CAPTION_FIXTURES = [
  { name: "null", caption: null, state: "missing_null" },
  { name: "empty", caption: "", state: "empty" },
  { name: "spaces", caption: "   ", state: "whitespace" },
  { name: "filename", caption: "IMG_2041.mp4", state: "placeholder_filename" },
  { name: "series", caption: "Part 1 of 10", state: "placeholder_series" },
  { name: "title", caption: "Morning chai routine", state: "placeholder_title" },
  { name: "valid", caption: "Three things I learned shooting at sunrise this week.", state: "ok" },
] as const;

export type Seed = Awaited<ReturnType<typeof seedR1595>>;

export async function seedR1595(db: PrismaClient, encrypt: (s: string) => string, o: { now?: Date; aiDaily?: number } = {}) {
  const now = o.now ?? new Date();
  const t = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const owner = async (n: string) => {
    const user = await db.user.create({ data: { name: `${n}${t}`, email: `r1595-${n.toLowerCase()}-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
    const plan = await db.plan.create({ data: { slug: `r1595-${n.toLowerCase()}-${t}`, name: "Agent e2e", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 50, agentReplies: 5, aiDaily: o.aiDaily ?? 100 } });
    await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(now.getTime() + 30 * DAY), autoRenew: false } });
    return user;
  };
  const u1 = await owner("U1");
  const u2 = await owner("U2");
  const account = (userId: string, platform: string, username: string, status = "connected") =>
    db.socialAccount.create({ data: { userId, platform, platformUserId: `mock-${platform}-${username}-${t}`, username, accessToken: encrypt("tok"), status } });
  const acc = {
    brandMain: await account(u1.id, "instagram", "brand_main"),
    curious: await account(u1.id, "instagram", "brightpixel_studio"),
    juzt: await account(u1.id, "instagram", "juzt_x", "disconnected"),
    secondIg: await account(u1.id, "instagram", "second_ig"),
    brandYt: await account(u1.id, "youtube", "brand_yt"),
    u2Ig: await account(u2.id, "instagram", "other_brand"),
  };
  // R1595: the agent may use these three; brightpixel_studio is connected but not granted.
  const granted = [acc.brandMain.id, acc.secondIg.id, acc.brandYt.id];
  await db.agentSettings.create({ data: { ownerId: u1.id, permissions: JSON.stringify({ accounts: granted }) } });

  let seq = 0;
  type Dest = { platform: "instagram" | "youtube"; accountId: string | null; caption?: string | null; description?: string | null; title?: string | null; platformStatus?: string };
  const post = async (userId: string, at: Date, dests: Dest[], p: { title?: string | null; story?: string | null; file?: string } = {}) => {
    const n = ++seq;
    const media = await db.media.create({ data: { userId, originalFilename: p.file ?? `clip-${n}.mp4`, storageKey: `r1595/${t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
    const row = await db.post.create({ data: { userId, mediaId: media.id, status: "scheduled", format: "video", title: p.title ?? null, story: p.story ?? `A short story about clip ${n}.`, scheduledAt: at } });
    const targets = [];
    for (const d of dests) {
      targets.push(
        await db.postTarget.create({
          data: { postId: row.id, platform: d.platform, socialAccountId: d.accountId, caption: d.caption === undefined ? `Caption ${n} with real words.` : d.caption, description: d.description ?? null, title: d.title ?? null, hashtags: "#one", platformStatus: d.platformStatus ?? "pending" },
        }),
      );
    }
    return { post: row, targets };
  };
  const at = (i: number) => new Date(now.getTime() + DAY + i * HOUR);

  const curious = [];
  for (let i = 0; i < 45; i++) curious.push(await post(u1.id, at(i), [{ platform: "instagram", accountId: acc.curious.id }]));
  const captions = [];
  for (const [i, f] of CAPTION_FIXTURES.entries()) {
    captions.push({ ...f, ...(await post(u1.id, at(100 + i), [{ platform: "instagram", accountId: acc.brandMain.id, caption: f.caption }], { title: "Morning chai routine", file: f.name === "filename" ? "IMG_2041.mp4" : undefined })) });
  }
  const brandRest = [];
  for (let i = 0; i < 5; i++) brandRest.push(await post(u1.id, at(110 + i), [{ platform: "instagram", accountId: acc.brandMain.id }]));
  const halfPublished = await post(u1.id, at(120), [
    { platform: "youtube", accountId: acc.brandYt.id, description: "Already out on YouTube.", title: "Out", platformStatus: "published" },
    { platform: "instagram", accountId: acc.brandMain.id, caption: "Still waiting on Instagram." },
  ]);
  const bothPending = await post(u1.id, at(121), [
    { platform: "youtube", accountId: acc.brandYt.id, caption: null, description: "Both still waiting.", title: "Both" },
    { platform: "instagram", accountId: acc.brandMain.id, caption: "Both still waiting." },
  ]);
  const unlinked = await post(u1.id, at(122), [{ platform: "instagram", accountId: null }]);
  const u2Posts = [];
  for (let i = 0; i < 5; i++) u2Posts.push(await post(u2.id, at(i), [{ platform: "instagram", accountId: acc.u2Ig.id, caption: null }]));

  return { now, u1, u2, acc, granted, curious, captions, brandRest, halfPublished, bothPending, unlinked, u2Posts };
}

/** R1595: a small creator for the engine cases: one Instagram and one YouTube account, posts placed by the caller. */
export async function smallCreator(db: PrismaClient, encrypt: (s: string) => string, name: string) {
  const t = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await db.user.create({ data: { name: `${name}${t}`, email: `r1595-${name.toLowerCase()}-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1595-${name.toLowerCase()}-${t}`, name: "Agent e2e", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 50, agentReplies: 5, aiDaily: 100 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const account = (platform: string, username: string) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${username}-${t}`, username, accessToken: encrypt("tok"), status: "connected" } });
  const ig = await account("instagram", `${name.toLowerCase()}_ig`);
  const yt = await account("youtube", `${name.toLowerCase()}_yt`);
  let seq = 0;
  const post = async (at: Date, o: { status?: string; caption?: string | null; only?: "instagram" | "youtube"; publishedAt?: Date } = {}) => {
    const n = ++seq;
    const status = o.status ?? "scheduled";
    const media = await db.media.create({ data: { userId: user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1595s/${t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
    const p = await db.post.create({ data: { userId: user.id, mediaId: media.id, status, format: "video", title: `Clip ${n}`, story: `What clip ${n} is about.`, scheduledAt: at, publishedAt: status === "published" ? (o.publishedAt ?? at) : null } });
    const platformStatus = status === "published" ? "published" : "pending";
    const words = o.caption === undefined ? `Words of clip ${n}.` : o.caption;
    if (o.only !== "youtube") await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: ig.id, caption: words, hashtags: "#one", platformStatus } });
    if (o.only !== "instagram") await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: yt.id, title: `Clip ${n}`, description: words, hashtags: "#one", platformStatus } });
    return p;
  };
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" };
  return { user, ig, yt, post, session, t };
}
