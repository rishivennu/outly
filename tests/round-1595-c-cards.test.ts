/** R1595 lane C: the pure card models behind the scheduled list, caption summary, account chips and diagnostics. */
import { describe, expect, test } from "bun:test";
import type { ResolvedAccount, Resolution, TargetRow } from "../lib/agent/contract";
import {
  accountChip,
  captionActions,
  captionBadge,
  captionHeadline,
  captionRows,
  diagnosticsRows,
  editHref,
  mergePage,
  reconnectHref,
  resolutionView,
  restrictedLines,
  scheduledRow,
  showMoreLabel,
  type CaptionCard,
  type ScheduledCard,
} from "../components/agent/task-card-core";

const label = (p: string) => ({ instagram: "Instagram", youtube: "YouTube" })[p] ?? p;
const row = (i: number, o: Partial<TargetRow> = {}): TargetRow => ({
  postId: `p${i}`,
  targetId: `t${String(i).padStart(3, "0")}`,
  platform: "instagram",
  accountId: "a1",
  handle: "brand_main",
  scheduledAt: new Date(Date.UTC(2027, 0, 1) + i * 3_600_000).toISOString(),
  status: "pending",
  title: `Post ${i}`,
  thumbnailUrl: `/api/media/m${i}/thumb`,
  contentType: "reel",
  caption: { state: "ok", field: "caption", length: 20, seriesTag: null },
  ...o,
});
const acct = (o: Partial<ResolvedAccount>): ResolvedAccount => ({ id: "a2", platform: "instagram", handle: "brightpixel_studio", state: "ready", ...o });

describe("scheduled rows", () => {
  test("a row has thumbnail, title, ISO time for the viewer's clock, platform + account, caption badge and Edit", () => {
    const v = scheduledRow(row(1), label);
    expect(v).toMatchObject({ postId: "p1", thumb: "/api/media/m1/thumb", title: "Post 1", platformLabel: "Instagram", account: "@brand_main", caption: { label: "Caption ready", missing: false }, editHref: "/create?post=p1" });
    expect(v.at).toBe(row(1).scheduledAt);
    expect(v.editLabel).toBe("Edit Post 1 on Instagram");
  });

  test("no title and no account are said, not left blank", () => {
    const v = scheduledRow(row(2, { title: "  ", handle: null, accountId: null }), label);
    expect(v.title).toBe("Untitled post");
    expect(v.account).toBe("No account linked");
  });

  test("caption badges say the state in words; YouTube says description", () => {
    expect(captionBadge({ state: "placeholder_series", field: "caption" })).toMatchObject({ label: "Only a series tag", missing: true });
    expect(captionBadge({ state: "placeholder_filename", field: "caption" }).label).toBe("File name as caption");
    expect(captionBadge({ state: "empty", field: "description" }).label).toBe("No description");
    expect(captionBadge({ state: "ok", field: "description" }).label).toBe("Description ready");
    expect(captionBadge({ state: "destination_missing", field: "description" }).label).toBe("No description for this platform");
  });

  test("Edit and Reconnect links are encoded app paths", () => {
    expect(editHref("a b")).toBe("/create?post=a%20b");
    expect(reconnectHref("instagram")).toBe("/api/accounts/instagram/connect?returnTo=%2Fagent");
  });
});

describe("pagination", () => {
  const first: ScheduledCard = { rows: Array.from({ length: 30 }, (_, i) => row(i)), total: 57, nextCursor: "c30", restricted: [], unlinked: 0 };

  test("Show more names how many are shown, and goes away on the last page", () => {
    expect(showMoreLabel(first)).toBe("Show more (30 of 57 shown)");
    const next = mergePage(first, { rows: Array.from({ length: 27 }, (_, i) => row(i + 30)), total: 57, nextCursor: null });
    expect(next.rows).toHaveLength(57);
    expect(showMoreLabel(next)).toBeNull();
  });

  test("a page never repeats a row and keeps time order", () => {
    const next = mergePage(first, { rows: [row(29), row(31), row(30)], total: 57, nextCursor: "c32" });
    expect(next.rows).toHaveLength(32);
    expect(next.rows.map((r) => r.targetId).slice(-3)).toEqual(["t029", "t030", "t031"]);
    expect(next.nextCursor).toBe("c32");
  });

  test("restricted and unlinked posts are counted out loud", () => {
    const lines = restrictedLines({ restricted: [{ accountId: "a2", handle: "brightpixel_studio", count: 45 }], unlinked: 1 });
    expect(lines[0]).toBe("45 more scheduled posts are on @brightpixel_studio, which the agent isn't allowed to use yet.");
    expect(lines[1]).toContain("1 scheduled post has no linked account");
  });
});

describe("caption summary", () => {
  const base: CaptionCard = { inspected: 10, missing: 4, generated: 4, preserved: 6, blocked: 0, failed: 0, operationId: "op1", canUndo: true };

  test("six numbers, always present, zeros included", () => {
    const rows = captionRows({ ...base, blocked: 0 });
    expect(rows.map((r) => r.key)).toEqual(["inspected", "missing", "generated", "preserved", "blocked", "failed"]);
    expect(rows.find((r) => r.key === "blocked")!.value).toBe(0);
  });

  test("actions: View captions, Open Calendar, Undo only when something was written and can be put back", () => {
    expect(captionActions(base).map((a) => a.label)).toEqual(["View captions", "Open Calendar", "Undo"]);
    expect(captionActions({ ...base, canUndo: false }).map((a) => a.id)).toEqual(["view", "calendar"]);
    expect(captionActions({ ...base, generated: 0 }).map((a) => a.id)).toEqual(["calendar"]);
  });

  test("never 'nothing to change' while posts are blocked or failed or none were inspected", () => {
    expect(captionHeadline({ ...base, generated: 0, missing: 0, preserved: 10 })).toContain("already has a caption");
    expect(captionHeadline({ ...base, generated: 0, missing: 3, blocked: 3, preserved: 7 })).toContain("3 blocked by access");
    expect(captionHeadline({ ...base, inspected: 0, missing: 0, generated: 0, preserved: 0 })).toBe("No scheduled posts match this.");
    expect(captionHeadline({ ...base, empty: "cannot_analyze" })).toContain("didn't guess");
    expect(captionHeadline(base)).toBe("Checked 10 posts, wrote 4 captions, kept 6 that already had one.");
  });
});

describe("account chips", () => {
  test("connected but not allowed: Grant Access, and never 'disconnected'", () => {
    const c = accountChip(acct({ state: "not_selected" }), label)!;
    expect(c).toMatchObject({ action: "grant_access", label: "Grant Access", href: null });
    expect(c.text).toBe("@brightpixel_studio on Instagram is connected, but the agent isn't allowed to use it yet.");
    expect(c.text).not.toMatch(/disconnect/i);
  });

  test("Select Account when the server asks for the composer pick", () => {
    expect(accountChip(acct({ state: "not_selected", action: "select_account" }), label)).toMatchObject({ label: "Select Account", href: null });
  });

  test("needs reconnect goes to that platform's connect flow; not connected goes to Accounts", () => {
    expect(accountChip(acct({ state: "needs_reconnect", platform: "youtube", handle: "brand_yt" }), label)).toMatchObject({ label: "Reconnect", href: "/api/accounts/youtube/connect?returnTo=%2Fagent" });
    expect(accountChip(acct({ state: "not_connected" }), label)).toMatchObject({ action: "connect", href: "/accounts" });
  });

  test("missing permission names what is missing; ready has no chip", () => {
    expect(accountChip(acct({ state: "missing_permission", missing: ["publish"] }), label)!.text).toContain("missing publish");
    expect(accountChip(acct({ state: "ready" }), label)).toBeNull();
  });

  test("resolution: typo note, ambiguity choices, unresolved nearest, restricted chips without duplicates", () => {
    const typo: Resolution = { status: "resolved", accounts: [acct({ matchedFrom: "brightpixl_studio" })], refs: [{ kind: "handle", text: "brightpixl_studio" }] };
    expect(resolutionView(typo, label).notes).toEqual(["Showing @brightpixel_studio (closest match to 'brightpixl_studio')."]);
    const amb: Resolution = { status: "ambiguous", accounts: [], candidates: [acct({ id: "a1", handle: "brand_main" }), acct({ id: "a4", handle: "second_ig" })], refs: [{ kind: "platform", platform: "instagram" }] };
    expect(resolutionView(amb, label).choices.map((c) => c.say)).toEqual(["On @brand_main", "On @second_ig"]);
    const none: Resolution = { status: "unresolved", accounts: [], candidates: [acct({ handle: "brand_main" })], refs: [{ kind: "handle", text: "zzz" }] };
    expect(resolutionView(none, label).notes[0]).toBe("I couldn't find that account. Closest: @brand_main.");
    const r: Resolution = { status: "resolved", accounts: [acct({ state: "not_selected" })], restricted: [acct({ state: "not_selected" }), acct({ id: "a3", handle: "juzt_x", state: "not_connected" })], refs: [{ kind: "attached" }] };
    expect(resolutionView(r, label).chips.map((c) => c.key)).toEqual(["a2:grant_access", "a3:connect"]);
    expect(resolutionView(null, label)).toEqual({ notes: [], chips: [], choices: [] });
  });
});

describe("diagnostics", () => {
  test("objective, accounts + states, filters, counts and correlation id; no caption text", () => {
    const rows = diagnosticsRows(
      { objective: "retrieve_scheduled", accounts: [acct({ state: "not_selected" })], filters: { platforms: ["instagram"], range: null }, counts: { inspected: 45, restricted: 45 }, correlationId: "cid-12345678", route: { kind: "refine", source: "rules", confidence: 0.9 } },
      label,
    );
    const by = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(by.objective).toBe("retrieve scheduled");
    expect(by.route).toBe("refine by rules (90%)");
    expect(by.accounts).toBe("@brightpixel_studio (Instagram): Not allowed for the agent");
    expect(by.filters).toBe("platforms Instagram; all upcoming");
    expect(by.counts).toBe("inspected 45, restricted 45");
    expect(by.correlation).toBe("cid-12345678");
  });

  test("R1595 review N13: a range is shown in a zone, never as a raw ISO string", () => {
    const d = { objective: "retrieve_scheduled" as const, accounts: [], filters: { range: { from: "2026-12-27T18:30:00.000Z", to: null } }, counts: {}, correlationId: null };
    const utc = Object.fromEntries(diagnosticsRows(d, label).map((r) => [r.key, r.value]));
    expect(utc.filters).toBe("from 27 Dec 2026, 18:30 UTC to any time");
    expect(utc.filters).not.toContain("T18:30:00");
    const local = Object.fromEntries(diagnosticsRows(d, label, (iso) => `local(${iso.slice(0, 10)})`).map((r) => [r.key, r.value]));
    expect(local.filters).toBe("from local(2026-12-27) to any time");
  });
});
