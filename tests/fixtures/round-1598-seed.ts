/**
 * R1598: the shape of a creator's account seen live, with made-up names. Twelve accounts on five platforms, the
 * agent allowed on only two of them, and a 10-part series booked in Create > Batch whose YouTube copies sit on an
 * account the agent may not use and whose Instagram copies are not linked to any account. The series has no story,
 * hook, analysis or transcript: its only words are "Part N of 10".
 */
import type { PrismaClient } from "@prisma/client";

const DAY = 86_400_000;

export type Seed1598 = Awaited<ReturnType<typeof seedR1598>>;

export async function seedR1598(db: PrismaClient, encrypt: (s: string) => string, o: { analysed?: boolean } = {}) {
  const t = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await db.user.create({ data: { name: `Seriesowner${t}`, email: `r1598-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1598-${t}`, name: "Agent e2e", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 50, agentReplies: 5, aiDaily: 100 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const account = (platform: string, username: string, o2: { status?: string; displayName?: string } = {}) =>
    db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${username}-${t}`, username, displayName: o2.displayName ?? null, accessToken: encrypt("tok"), status: o2.status ?? "connected" } });
  const acc = {
    igMain: await account("instagram", "cafe_daily"),
    igAllowed: await account("instagram", "cafe_reels"),
    igBts: await account("instagram", "cafe_bts"),
    igFood: await account("instagram", "cafe_food"),
    igOld: await account("instagram", "cafe_old", { status: "disconnected" }),
    ytSeries: await account("youtube", "cafetube"),
    ytAllowed: await account("youtube", "cafe_vlogs"),
    ytShorts: await account("youtube", "cafetube_shorts"),
    ytLive: await account("youtube", "cafe_live"),
    fb: await account("facebook", "fbpage-9001", { displayName: "CornerFinds" }),
    li: await account("linkedin", "li-person-77", { displayName: "Ann Q Example" }),
    x: await account("x", "cafe_on_x", { status: "needs_reconnect" }),
  };
  const allowed = [acc.igAllowed.id, acc.ytAllowed.id];
  await db.agentSettings.create({ data: { ownerId: user.id, permissions: JSON.stringify({ accounts: allowed, editCaptions: true, manageSchedules: true }) } });

  const batchId = `batch-${t}`;
  const batchName = "Series · street-food.mp4 · 10 parts";
  const series = [];
  for (let n = 1; n <= 10; n++) {
    const two = String(n).padStart(2, "0");
    const media = await db.media.create({
      data: {
        userId: user.id,
        originalFilename: `street-food-part-${two}.mp4`,
        storageKey: `r1598/${t}-${n}.mp4`,
        mimeType: "video/mp4",
        size: 10,
        status: "ready",
        analysis: o.analysed ? JSON.stringify({ story: `Part ${n}: the vendor plates dish number ${n} at the night market.`, model: "test", at: new Date().toISOString() }) : null,
      },
    });
    const post = await db.post.create({
      data: { userId: user.id, mediaId: media.id, status: "scheduled", format: "video", title: n === 2 ? "part 02, part 2 of 10" : `Part ${two}`, story: null, hook: null, scheduledAt: new Date(Date.now() + n * DAY), batchId, batchName },
    });
    const yt = await db.postTarget.create({ data: { postId: post.id, platform: "youtube", socialAccountId: acc.ytSeries.id, title: `Part ${two}`, description: `Part ${n} of 10`, caption: "", platformStatus: "pending" } });
    const ig = await db.postTarget.create({ data: { postId: post.id, platform: "instagram", socialAccountId: null, caption: `Part ${n} of 10`, platformStatus: "pending" } });
    series.push({ n, post, media, yt, ig });
  }
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" };
  return { user, acc, allowed, series, batchName, session };
}
