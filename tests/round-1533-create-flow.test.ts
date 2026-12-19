/**
 * R1533: Create flow fixes from the founder's walk-through.
 * Step 2: Your caption is the second card, beside the player; the subtitle cards follow it.
 * Step 3: an account that needs a reconnect is said at the top of Everywhere, with Reconnect; a new post offers the
 * accounts the last post went to (Use these / Pick others); the Approve all bar sticks while the cards scroll.
 * Step 4: the "Scheduling for" list sits in the preview card, under the words, instead of a card further down.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { accountName, LastUsedPrompt, lastUsedPlan, ReconnectNotice, reconnectList, samePlan } from "../components/create/DeckNotices";
import { APPROVE_STICK } from "../components/create/CaptionCards";
import type { Platform } from "../lib/domain";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const ws = src("components/create/CreateWorkspace.tsx");
const deck = src("components/create/PlatformDeck.tsx");
const cards = src("components/create/CaptionCards.tsx");
const launch = src("components/create/LaunchPanel.tsx");
const page = src("app/(studio)/create/page.tsx");
const notices = src("components/create/DeckNotices.tsx");

const acct = (id: string, platform: string, x: Record<string, unknown> = {}) => ({ id, platform, status: "connected", username: id, displayName: null, avatar: null, ...x });
const LIVE: Platform[] = ["instagram", "youtube", "facebook", "linkedin"];

describe("R1533 Step 3: accounts that need a reconnect", () => {
  test("the same rule Launch holds a send on: a refresh, a sign-out, no permission to post", () => {
    const pool = [acct("a", "instagram", { status: "expired" }), acct("b", "youtube", { needsReauth: true }), acct("c", "facebook", { noPublish: true }), acct("d", "linkedin")];
    const list = reconnectList(pool, LIVE, []);
    expect(list.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(list[0].reason).toBe("The connection needs a refresh.");
    expect(list[1].reason).toContain("signed Outlly out of this account");
    expect(list[2].reason).toContain("permission to post");
  });
  test("the ones this post goes to come first; a platform Outlly doesn't post to now is left out; never twice", () => {
    const pool = [acct("a", "instagram", { needsReauth: true }), acct("b", "facebook", { needsReauth: true }), acct("b", "facebook", { needsReauth: true }), acct("t", "tiktok", { needsReauth: true })];
    const list = reconnectList(pool, LIVE, ["facebook"]);
    expect(list.map((x) => [x.id, x.on])).toEqual([["b", true], ["a", false]]);
  });
  test("an account is named by its handle", () => {
    expect(accountName(acct("rishi", "instagram"))).toBe("@rishi");
    expect(accountName({ platform: "youtube", username: null, displayName: "Biz With Rishi" })).toBe("Biz With Rishi");
  });
  test("the notice names each account, with a Reconnect button each, and nothing when all is well", () => {
    const html = renderToStaticMarkup(createElement(ReconnectNotice, { list: reconnectList([acct("a", "instagram", { needsReauth: true })], LIVE, ["instagram"]), online: true, onConnect: () => {} }));
    expect(html).toContain('data-testid="deck-reconnect"');
    // R1534: one slim line per account (round-1534 test has the detail).
    expect(html).toContain('aria-label="An account to reconnect"');
    expect(html).toContain("needs reconnecting");
    expect(html).toContain("Reconnect");
    expect(html.match(/data-testid="deck-reconnect-row"/g)).toHaveLength(1);
    expect(renderToStaticMarkup(createElement(ReconnectNotice, { list: [], online: true, onConnect: () => {} }))).toBe("");
  });
  test("it sits at the top of Everywhere, above the platform cards", () => {
    expect(deck).toContain("{p.top}\n      <section id=\"deck-platforms\"");
    expect(ws).toContain("<ReconnectNotice list={fixList} online={online !== false} onConnect={(p) => void connect(p)} />");
    expect(ws).toContain("top={deckTop}");
  });
});

describe("R1533 Step 3: the last post's accounts, offered on a new post", () => {
  const pool = [acct("ig1", "instagram"), acct("ig2", "instagram"), acct("yt", "youtube"), acct("old", "facebook", { status: "expired" })];
  test("only accounts still connected here, on a platform Outlly posts to, grouped in platform order", () => {
    const plan = lastUsedPlan([{ platform: "youtube", accountId: "yt" }, { platform: "instagram", accountId: "ig2" }, { platform: "facebook", accountId: "old" }, { platform: "instagram", accountId: "gone" }, { platform: "tiktok", accountId: "tt" }], pool, LIVE);
    expect(plan).toEqual({ instagram: ["ig2"], youtube: ["yt"] });
    expect(Object.keys(plan)).toEqual(["instagram", "youtube"]);
  });
  test("nothing to ask when the post already goes to exactly those accounts", () => {
    expect(samePlan({ instagram: ["ig2", "ig1"] }, { instagram: ["ig1", "ig2"] })).toBe(true);
    expect(samePlan({ instagram: ["ig1"] }, { instagram: ["ig1"], youtube: ["yt"] })).toBe(false);
    expect(samePlan({ instagram: ["ig1"] }, { instagram: ["ig2"] })).toBe(false);
    expect(samePlan({}, {})).toBe(true);
  });
  test("the prompt lists the accounts with Use these and Pick others", () => {
    const html = renderToStaticMarkup(createElement(LastUsedPrompt, { plan: { instagram: ["ig2"], youtube: ["yt"] }, pool, onUse: () => {}, onPick: () => {} }));
    expect(html).toContain('data-testid="deck-last-used"');
    expect(html).toContain("Post to the same accounts as last time?");
    expect(html).toContain("@ig2");
    expect(html).toContain("@yt");
    expect(html).toContain("Use these");
    expect(html).toContain("Pick others");
  });
  test("asked once on the way into Everywhere, on a new post only; Use these sets exactly those accounts", () => {
    expect(ws).toContain("const lastNew = !initialPost && !restoreLocal && !missingPostId && !recId;");
    expect(ws).toContain("if (!lastNew) return setLastAsk(\"done\");");
    // Late accounts: no answer until the last plan exists, then ask unless the post already matches it.
    expect(ws).toContain("if (!lastReady) return;");
    expect(ws).toContain('setLastAsk(samePlan(lastPlan, nowPlan) ? "done" : "ask");');
    expect(ws).toContain("}, [step, lastAsk, lastReady]);");
    expect(ws).toContain("onAccounts(pl, ids);");
    expect(ws).toContain("} else if (drafts[pl].enabled) onDraft(pl, { enabled: false });");
    expect(ws).toContain('document.getElementById("deck-platforms")');
    expect(ws).toContain('(el?.querySelector<HTMLElement>("[role=group] button") ?? el)?.focus({ preventScroll: true });');
    expect(deck).toContain('<section id="deck-platforms" tabIndex={-1}');
  });
  test("the server sends the last launched video post's accounts, under the profile pick and member scope", () => {
    expect(page).toContain("const { where } = await postFilter(user);");
    expect(page).toContain('where: { userId: user.id, format: "video", launchedAt: { not: null }, AND: [where, { targets: { some: { socialAccountId: { not: null } } } }] },');
    expect(page).toContain('orderBy: { launchedAt: "desc" },');
    expect(page).toContain("const lastUsed = !post && !searchParams.post && !searchParams.local ? await lastTargets(user) : null;");
    expect(page).toContain("lastUsed={lastUsed}");
  });
});

describe("R1533 Step 3: Approve all stays in reach", () => {
  test("the count and Approve all are one sticky bar, under the step bar on phones and the window's top from 1280px", () => {
    expect(APPROVE_STICK).toBe("top-[calc(var(--sa-t,0px)+80px)] xl:top-[calc(var(--dtop-h,0px)+12px)]");
    const bar = cards.slice(cards.indexOf('data-testid="approve-bar"'), cards.indexOf("</div>", cards.indexOf('data-testid="approve-bar"')) + 6);
    expect(bar).toContain('"sticky z-20');
    expect(bar).toContain("APPROVE_STICK");
    expect(bar).toContain("toApprove.forEach((pl) => p.onDraft(pl, APPROVE))");
    expect(bar).toContain('"Approve all"');
    expect(bar).toContain('aria-live="polite"');
  });
  test("the bar sits right above the cards, after the takes", () => {
    const i = (s: string) => cards.indexOf(s);
    expect(i("Try a different take:")).toBeLessThan(i('data-testid="approve-bar"'));
    expect(i('data-testid="approve-bar"')).toBeLessThan(i("<Card key={pl} pl={pl} p={p} ready={ready(pl)} />"));
  });
});

describe("R1533 Step 2: Your caption second", () => {
  test("video, then caption, then the subtitle cards", () => {
    const step = ws.slice(ws.indexOf('data-testid="story-bento"'), ws.indexOf('{step === "everywhere" && ('));
    const at = ['data-testid="bento-video"', "<StoryComposer", "<CaptionBurner"].map((s) => step.indexOf(s));
    expect(at.every((x) => x > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(step).toContain('<SubtitleStatusCard file={storyFileBar} className="b-12" />');
  });
});

describe("R1533 Step 4: Scheduling for, in the preview card", () => {
  const preview = launch.slice(launch.indexOf('data-testid="bento-launch-preview"'), launch.indexOf('data-testid="bento-launch-when"'));
  test("the list of places and accounts is inside the first card, and its own card is gone", () => {
    expect(preview).toContain('data-testid="bento-launch-destinations"');
    expect(preview).toContain('<h4 id="launch-confirm"');
    expect(preview).toContain("{lead}");
    expect(preview).toContain('data-testid="launch-place"');
    expect(preview).toContain('data-testid="launch-row"');
    expect(preview).toContain("<FixButton");
    expect(preview).toContain("Leave it out");
    expect(launch.match(/data-testid="bento-launch-destinations"/g)).toHaveLength(1);
    expect(launch).not.toContain('aria-label="Formats"');
  });
  test("each account says its handle and whether it's ready", () => {
    expect(preview).toContain('{r.handle ?? "Not connected"}');
    expect(preview).toContain("{DEST_STATUS_LABEL[r.status]}");
    expect(preview).toContain("Not sending. {r.reason}");
  });
});

describe("R1533 house rules", () => {
  test("no dashes in the new copy", () => {
    for (const s of [notices, cards]) expect(s).not.toMatch(/[\u2013\u2014]/);
  });
});
