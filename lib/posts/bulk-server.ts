import { fmtHandle } from "@/lib/handle";
import "server-only";
import type { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { FORMAT_LABEL, isImageMime, isPdfMime, supportsFormat, TEXT_WHERE } from "../formats";
import { PLATFORM_META, type Platform } from "../domain";
import type { BulkFormat, bulkScheduleSchema } from "../validation";
import { accountForTarget, connectedAccounts, launchPost, ownedMedia, ownedPost, postView, type PostView } from "../services";
import { postUsage } from "../billing/entitlements";
import { getBestTimes } from "../schedule/best-time-server";
import { spreadSlots } from "../schedule/spread";
import { BULK_MAX, BULK_POSTS_MAX, accountRounds, bulkTargets, newBatchId } from "./bulk";
import { requestScope } from "../profiles";
import { inScope, pickAccount } from "../profiles-core";
import { bookingIssues, throwGuard } from "./guard-server";
import { lineageAfterCreate } from "../intelligence/lineage";
import { assertPlatformsOpen } from "../social/switch";
import { BULK_UNCERTAIN } from "./bulk-submit";
import { assertCommit, destinationKeys, planSchedule, preferredTimes, readSchedulePrefs, releaseHold, verifyScheduled, wantedTimes, withScheduleLock, type PlanView } from "../schedule/calendar-server";
import { frequencyOf, rulesOf, type Frequency, type HM } from "../schedule/calendar-core";
import type { Civil } from "../agent/dates-core";
import { parseMeta, serializeMeta } from "../../components/create/story-meta";
import { knownLanguage, saveLanguage } from "../captions/multilingual";
import type { Detection } from "../captions/multilingual-core";

/** R1602: a batch's detection onto the file, unless the file's language is already known (a creator's pick, a probe, a transcript). */
async function keepLanguage(userId: string, mediaId: string, det: Detection) {
  if (await knownLanguage(userId, mediaId)) return;
  await saveLanguage(userId, mediaId, det, "");
}

/**
 * Suggested times for a batch, R1589: from the shared calendar service. Every booked post, post going out and
 * reservation on the workspace's calendar uses up its day (8 AM and 10 PM on one date are one day), and the new
 * posts go in order onto the next days with room under the rhythm (the creator's posting limit, else one a day),
 * at their chosen time or best hours. `calendar` is the full preview (conflicts, days, summary) for the screens;
 * `slots` stays as it was for older apps. R1601: nothing moves by itself any more: `wanted` is the batch's own rhythm
 * from its first day (what the creator asked for) and `asked` those times checked on the calendar as they are, so a
 * busy day is a choice in the conflict dialog (adjust times, find free days, keep, customize), never a silent move.
 */
export async function planBatch(userId: string, platforms: Platform[], count: number, tz: string, o: { accountIds?: string[]; freq?: Frequency | null; time?: HM | null; start?: Civil | null } = {}) {
  const n = Math.min(BULK_MAX, Math.max(1, Math.floor(count) || 1));
  const scope = await requestScope(userId);
  const [best, usage, prefs, accounts] = await Promise.all([getBestTimes(userId, platforms, tz), postUsage(userId), readSchedulePrefs(userId), destinationKeys(userId, { platforms, accountIds: o.accountIds, scope })]);
  const freq = o.freq !== undefined ? o.freq : prefs.limit;
  const items = Array.from({ length: n }, (_, i) => ({ id: String(i + 1) }));
  const times = preferredTimes(o.time ?? prefs.time, best.peakHours);
  const base = { ownerId: userId, tz, scope, accounts, freq, limitScope: prefs.scope, times, start: o.start ?? null, interval: prefs.intervalMin, platforms };
  const now = new Date();
  const want = wantedTimes(items, { ...base, now });
  const wanted = items.map((it) => want.get(it.id)?.toISOString() ?? null);
  const [calendar, asked]: PlanView[] = await Promise.all([
    planSchedule({ ...base, now, items, policy: "find" }),
    planSchedule({ ...base, now, items: items.map((it) => ({ ...it, at: want.get(it.id) ?? null })), policy: "keep", rules: rulesOf({ ...prefs, limit: freq }) }),
  ]);
  const slots = calendar.slots.map((s) => s.at);
  // Only past a year of full days: the rest gets the old spread so a batch always has a time for every post.
  if (slots.length < n) slots.push(...spreadSlots({ count: n - slots.length, peakHours: best.peakHours, tz, taken: slots, now: new Date(slots[slots.length - 1] ?? Date.now()) }));
  return { slots, wanted, asked, peakHours: best.peakHours, source: best.source, reason: best.reason, left: Number.isFinite(usage.left) ? usage.left : null, planName: usage.planName, period: usage.postPeriod, calendar, prefs };
}

/** How a batch names its posts in messages ("Photo 2: ..."). */
const NOUN: Record<BulkFormat, string> = { video: "Video", photo: "Photo", text: "Post" };

/**
 * Book a batch. Everything that can be checked up front is (connections, plan, ownership, times), so a batch
 * either books whole or not at all for those reasons. A post that still trips on launch stays a draft and is
 * reported by index; the rest go ahead. A batch is one kind of post: videos (the default), single photos, or
 * text posts, each held to the same format rules as one post made in Create.
 */
export async function bookBatch(userId: string, body: z.infer<typeof bulkScheduleSchema>, actor: { role?: string | null; timezone?: string | null } = {}) {
  // Scheduling a batch IS publishing, so the same rule as /api/posts/[id]/launch applies (1037): editors can't.
  if (actor.role === "editor") throw new HttpError(403, "Editors can't publish. Send a review link, or ask the owner or a manager to launch it.", "ROLE");
  const accounts = await connectedAccounts(userId);
  // 1037: named accounts become rounds (one post per video per round). Without them it's the old behaviour:
  // one post per video to each platform's default account.
  let rounds: { platform: Platform; accountId: string | null }[][];
  const scope = await requestScope(userId);
  if (body.accountIds?.length) {
    const picked = body.accountIds.map((id) => accounts.all.find((a) => a.id === id));
    const bad = picked.findIndex((a) => !a || !inScope(scope, a.id));
    if (bad >= 0) throw new HttpError(403, "One of those accounts isn't one you can post to here.", "ROLE");
    const off = picked.find((a) => a!.status !== "connected");
    if (off) throw new HttpError(409, `${fmtHandle(off.username)} on ${PLATFORM_META[off.platform as Platform]?.name ?? off.platform} needs reconnecting first.`, "NOT_CONNECTED");
    rounds = accountRounds(picked.map((a) => ({ id: a!.id, platform: a!.platform as Platform }))).map((r) => r.map((a) => ({ platform: a.platform, accountId: a.id })));
  } else {
    const platforms = [...new Set(body.platforms)];
    // A member limited to some accounts is checked against theirs (launch pins the same one through pickAccount).
    const missing = platforms.find((p) => (scope ? pickAccount(p, null, accounts.all, scope) : accounts.get(p))?.status !== "connected");
    if (missing) throw new HttpError(409, `${PLATFORM_META[missing].name} needs you to connect it first.`, "NOT_CONNECTED");
    rounds = [platforms.map((platform) => ({ platform, accountId: null }))];
  }
  const format: BulkFormat = body.format ?? "video";
  const noun = NOUN[format];
  // A photo or text batch only goes where that kind of post can (no YouTube or TikTok; text not to Instagram).
  const wrongPlace = rounds.flat().find((r) => !supportsFormat(r.platform, format));
  if (wrongPlace) {
    const name = PLATFORM_META[wrongPlace.platform].name;
    throw new HttpError(400, format === "text" ? `${name} needs a photo or a video. ${TEXT_WHERE}` : `${name} can't take a ${FORMAT_LABEL[format].toLowerCase()} from Outlly yet. Switch it off for this batch.`, "FORMAT_UNSUPPORTED");
  }
  await assertPlatformsOpen(userId, rounds.flat().map((r) => r.platform));
  // R1601: one item split into one post per place (separate times) is still ONE post for the plan and the batch size.
  const total = body.items.length * rounds.length;
  if (total > BULK_POSTS_MAX) throw new HttpError(400, `That's ${total} posts in one go (${body.items.length} x ${rounds.length} accounts). A batch is up to ${BULK_POSTS_MAX}: pick fewer accounts or split the videos.`);
  // R1558: every post of the booking carries the batch, so Calendar and Content can find and manage it together.
  const batchId = body.batch?.id ?? newBatchId();
  const batchName = body.batch?.name?.trim() || null;

  const usage = await postUsage(userId);
  const per = usage.postPeriod === "week" ? "this week" : "this month";
  if (Number.isFinite(usage.left) && usage.left < total)
    throw new HttpError(
      402,
      usage.left === 0
        ? `You've used all ${usage.postLimit} posts on ${usage.planName} ${per}. Upgrade to post more, or ${usage.postPeriod === "week" ? "wait until Monday" : "wait until the 1st"}.`
        : `${usage.planName} has ${usage.left} post${usage.left === 1 ? "" : "s"} left ${per} and this batch is ${total}. Pick fewer, or upgrade to post more.`,
      "PLAN_LIMIT",
      { feature: "posts", upgrade: "/billing" },
    );

  const units = bookingUnits(body, rounds);
  const soon = Date.now() + 60_000;
  for (const u of units) if (u.at.getTime() < soon) throw new HttpError(400, `${noun} ${u.index + 1}: pick a time at least a minute from now.`);
  const owned = await Promise.all(
    body.items.map(async (it, i) => {
      if (format === "text") return null;
      if (!it.mediaId) throw new HttpError(400, `${noun} ${i + 1}: add the ${noun.toLowerCase()} first.`);
      return ownedMedia(userId, it.mediaId).catch((e) => {
        throw e instanceof HttpError && e.status === 404 && format === "photo" ? new HttpError(404, `We couldn't find photo ${i + 1}.`) : e;
      });
    }),
  );
  owned.forEach((m, i) => {
    if (!m) return;
    // 1131: a video batch is videos. A photo here would become a video post that fails at upload.
    if (format === "video" && isImageMime(m.mimeType)) throw new HttpError(400, `Video ${i + 1} is a photo. Post photos as a photo batch, or from Create as a carousel or Story.`);
    if (format === "photo" && isPdfMime(m.mimeType)) throw new HttpError(400, `Photo ${i + 1} is a PDF. Post it from Create, as a LinkedIn document.`);
    if (format === "photo" && !isImageMime(m.mimeType)) throw new HttpError(400, `Photo ${i + 1} is a video. Videos go in a video batch.`);
  });
  const exact = format !== "video";

  // R1589: how the batch was placed (the preview and the creator's conflict choice). An older app that doesn't say is
  // held to the creator's own posting limit only, and only when one is set.
  const prefs = await readSchedulePrefs(userId);
  const placement = body.schedule ?? null;
  const freq: Frequency | null = placement ? frequencyOf(placement.frequency) : prefs.limit;
  const onCalendar = !!placement || !!prefs.limit;
  const tz = actor.timezone || (await db.user.findUnique({ where: { id: userId }, select: { timezone: true } }))?.timezone || "UTC";

  // R1589: from the first check to the last write, one scheduling change per workspace at a time, so two tabs, the
  // Agent or a Clipper series can't book the same free day in between.
  return withScheduleLock(userId, async () => {
    // Phase 2: the same booking checks as one post (same media on the same account within 10 minutes, platform
    // rules, Instagram's publishing cap counting the rest of the batch), before anything is created.
    const batch: { accountId: string; at: Date }[] = [];
    /** R1589: every destination an item goes to at one time (all rounds): one content item on the calendar. */
    const placedAt = new Map<string, { id: string; at: Date; accounts: string[]; title: string | null; platforms: string[] }>();
    // R1425: same words near a post already booked on that account: worth a look, never a block.
    const warnings: { index: number; message: string }[] = [];
    for (const u of units) {
      const it = body.items[u.index]!;
      const media = owned[u.index];
      const copy = bulkTargets(it, u.round.map((r) => r.platform), { exact });
      const targets = u.round.map((r, i) => ({ ...copy[i], platform: r.platform, account: accountForTarget({ platform: r.platform, socialAccountId: r.accountId }, accounts.all, scope) }));
      const r = await bookingIssues({ userId, postId: null, mediaId: it.mediaId ?? null, media, format, ...(format === "photo" && media ? { slides: [media] } : {}), at: u.at, targets, alsoBooked: batch });
      throwGuard(r, `${noun} ${u.index + 1}: `);
      for (const w of r.warnings) if (!warnings.some((x) => x.index === u.index && x.message === w.message)) warnings.push({ index: u.index, message: w.message });
      for (const t of targets) if (t.account) batch.push({ accountId: t.account.id, at: u.at });
      const key = `${u.index}|${u.at.getTime()}`;
      const same = [...placedAt.values()].filter((p) => p.id.split(".")[0] === String(u.index + 1)).length;
      const p = placedAt.get(key) ?? { id: same ? `${u.index + 1}.${same + 1}` : String(u.index + 1), at: u.at, accounts: [], title: it.title ?? null, platforms: [] };
      for (const t of targets) p.accounts.push(t.account?.id ?? `platform:${t.platform}`);
      p.platforms.push(...u.round.map((x) => x.platform));
      placedAt.set(key, p);
    }

    // R1589: the calendar read again inside the lock, right before the first write. A day that filled up since the
    // preview (or an unconfirmed conflict) is a 409 calendar_conflict with a fresh plan, and nothing is written.
    // R1601: "times" is checked by the time rules it was planned with; the creator's own gap applies to every policy.
    const placed = [...placedAt.values()].map((p) => ({ ...p, accounts: [...new Set(p.accounts)], platforms: [...new Set(p.platforms)] }));
    const policy = placement?.policy ?? "keep";
    const check = onCalendar
      ? await assertCommit({ ownerId: userId, tz, scope, items: placed, accounts: [], freq, limitScope: placement?.scope ?? prefs.scope, times: [], policy, confirmed: placement?.confirmedDays ?? [], excludeHold: placement?.holdId ?? null, rules: policy === "times" ? rulesOf({ ...prefs, limit: freq }) : null, interval: prefs.intervalMin })
      : null;

    const posts: PostView[] = [];
    const failed: { index: number; postId: string; message: string }[] = [];
    const booked: { index: number; postId: string; at: Date }[] = [];
    // From here on posts are being written: whatever goes wrong may leave part of the batch booked, so it is never
    // answered as a plain refusal (a 4xx the planner reads as "nothing was booked").
    try {
      for (const { index, round, at, group } of units) {
        const it = body.items[index]!;
        {
          const pin = new Map(round.map((r) => [r.platform, r.accountId]));
          const mediaId = format === "text" ? null : it.mediaId!;
          const meta = format === "video" && it.storyMeta ? parseMeta(it.storyMeta) : null;
          // R1602: the language this batch heard goes on the file too, so every other surface finds it (never over a known one).
          if (meta?.ml?.det && mediaId) await keepLanguage(userId, mediaId, meta.ml.det).catch((e) => console.error("[bulk] language", e));
          const post = await db.post.create({
            data: {
              userId,
              mediaId,
              format,
              title: it.title?.trim() || null,
              batchId,
              batchName,
              splitGroup: group,
              // R1557: what the assistant saw in the video, so the post opens in Create with its story, as one made there.
              ...(format === "video" && it.story?.trim() ? { story: it.story.trim() } : {}),
              // R1602: the caption in this video's languages and each place's choice, read back and saved clean.
              ...(meta ? { storyMeta: serializeMeta(meta, it.story?.trim() ?? "") } : {}),
              targets: { create: bulkTargets(it, round.map((r) => r.platform), { exact }).map((t) => ({ ...t, socialAccountId: pin.get(t.platform) ?? null })) },
              // 1131: a photo post's one slide is its main image, as Create saves it.
              ...(format === "photo" ? { items: { create: [{ mediaId: mediaId!, position: 0 }] } } : {}),
            },
          });
          // R1234: every booked post gets its Content Memory item.
          await lineageAfterCreate(userId, post.id);
          try {
            await launchPost(userId, post.id, "schedule", at, "realistic");
            booked.push({ index, postId: post.id, at });
          } catch (e) {
            failed.push({ index, postId: post.id, message: e instanceof HttpError ? e.message : "Something got in the way. It's saved as a draft." });
          }
          posts.push(await postView(await ownedPost(userId, post.id)));
        }
      }
    } catch (e) {
      console.error("[bulk] after first write", e instanceof Error ? e.message : e);
      throw new HttpError(500, "Part of this batch may already be booked. Check the Calendar before booking any of it again.", BULK_UNCERTAIN);
    }
    // R1589: booked means the row says scheduled at that time AND its publishing job is waiting, checked here.
    const v = await verifyScheduled(userId, booked);
    for (const p of v.problems) {
      const b = booked.find((x) => x.postId === p.postId)!;
      if (!failed.some((f) => f.postId === p.postId)) failed.push({ index: b.index, postId: p.postId, message: p.message });
    }
    await releaseHold(userId, placement?.holdId);
    return { posts, failed, warnings, batchId, verified: v.verified.length, conflicts: check?.conflicts.items.length ?? 0, conflictDays: check?.conflicts.days.map((d) => d.day) ?? [], split: new Set(units.map((u) => u.group).filter(Boolean)).size };
  });
}

type Round = { platform: Platform; accountId: string | null }[];
export type BookingUnit = { index: number; round: Round; at: Date; group: string | null };

/**
 * R1601: the posts a booking makes, in order. One per item per round (the same time everywhere), or with
 * schedule.timing "separate" one per place of a round when its places have different times: those parts share a
 * group id (Post.splitGroup), so plan limits, Calendar and Content treat them as the one item they are.
 */
export function bookingUnits(body: Pick<z.infer<typeof bulkScheduleSchema>, "items" | "schedule">, rounds: readonly Round[], newGroup: () => string = newBatchId): BookingUnit[] {
  const separate = body.schedule?.timing === "separate";
  const out: BookingUnit[] = [];
  body.items.forEach((it, index) => {
    const base = new Date(it.scheduledAt);
    for (const round of rounds) {
      const own = (p: Platform) => {
        const t = separate ? it.times?.find((x) => x.platform === p) : undefined;
        return t ? new Date(t.scheduledAt) : base;
      };
      const ats = round.map((r) => own(r.platform));
      if (round.length < 2 || ats.every((a) => a.getTime() === ats[0]!.getTime())) {
        out.push({ index, round: [...round], at: ats[0] ?? base, group: null });
        continue;
      }
      const group = newGroup();
      round.forEach((r, i) => out.push({ index, round: [r], at: ats[i]!, group }));
    }
  });
  return out;
}
