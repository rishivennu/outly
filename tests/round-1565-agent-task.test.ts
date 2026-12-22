/**
 * R1565 Agent 2.0: a chat message read into a Turn (intent-core) and merged into the open task (task-core).
 * Pure: no database. Now = Tue 22 Dec 2026 10:00 in Asia/Kolkata, week starts Monday.
 */
import { describe, expect, test } from "bun:test";
import { EMPTY, parseTurn, turnFromModel, IntentModel, type Entities } from "../lib/agent/intent-core";
import { decide, missingOf, mergeEntities, scopeLabel, opOf, riskOf, statusesFor, materiallyChanged, readEntities, doneText, previewText, moveLabel, type TaskCtx, type OpenTask, type LastOp } from "../lib/agent/task-core";

const O = { tz: "Asia/Kolkata", now: new Date("2026-12-22T04:30:00.000Z") };
const CTA = "Try it free at outlly.com";
const NONE: TaskCtx = { open: null, lastOp: null, lastList: null };
const turn = (s: string) => parseTurn(s, O);
const go = (s: string, ctx: TaskCtx = NONE) => decide(turn(s), ctx, s);
const ents = (p: Partial<Entities>): Entities => ({ ...EMPTY, ...p });
const open = (e: Partial<Entities>, status: OpenTask["status"] = "awaiting_clarification"): TaskCtx => ({ open: { id: "t1", status, entities: ents(e), operationId: null }, lastOp: null, lastList: null });
const lastOp = (e: Partial<Entities>, more: Partial<LastOp> = {}): LastOp => ({ id: "op1", entities: ents(e), status: "completed", undoable: true, hasFailed: false, unfinished: false, ...more });
const started = (s: string, ctx: TaskCtx = NONE) => {
  const d = go(s, ctx);
  if (d.do !== "start" && d.do !== "update") throw new Error(`expected a task, got ${d.do} for: ${s}`);
  return d;
};

describe("the sentence that used to fail", () => {
  for (const s of [`Add "${CTA}" in captions of all scheduled posts of this week.`, `add ${CTA} to the captions of all scheduled posts this week`, `Append “${CTA}” to every scheduled post's caption this week`]) {
    test(s, () => {
      const d = started(s);
      expect(d.do).toBe("start");
      expect(d.entities.action).toBe("append_caption");
      expect(d.entities.statuses).toEqual(["scheduled"]);
      expect(d.entities.text).toBe(CTA);
      // Mon 21 Dec 00:00 IST to Mon 28 Dec 00:00 IST, as UTC.
      expect(d.entities.range?.from).toBe("2026-12-20T18:30:00.000Z");
      expect(d.entities.range?.to).toBe("2026-12-27T18:30:00.000Z");
      expect(d.entities.range?.label).toContain("This week");
      expect(missingOf(d.entities)).toBeNull();
      expect(opOf(d.entities)).toEqual({ kind: "append", text: CTA });
    });
  }
  test("it is never handed to the content planner", () => {
    expect(turn(`Add "${CTA}" in captions of all scheduled posts of this week.`).kind).toBe("request");
    expect(go("Create a post about our new pricing").do).toBe("pass");
    expect(go("Write me a caption for this video").do).toBe("pass");
  });
});

describe("clarification, then a short answer merges into the SAME task", () => {
  test("Add this CTA to all scheduled posts. -> which dates? -> This week.", () => {
    const first = started("Add this CTA to all scheduled posts.");
    expect(first.entities.action).toBe("append_caption");
    // No earlier operation: the text is asked for first, then the dates.
    expect(missingOf(first.entities)?.key).toBe("text");
    const withText = started(`"${CTA}"`, open(first.entities));
    expect(withText.do).toBe("update");
    expect(withText.entities.text).toBe(CTA);
    const ask = missingOf(withText.entities)!;
    expect(ask.key).toBe("scope");
    expect(ask.chips).toContain("This week");
    const done = started("This week.", open(withText.entities));
    expect(done.do).toBe("update");
    expect(done.entities.action).toBe("append_caption");
    expect(done.entities.text).toBe(CTA);
    expect(done.entities.statuses).toEqual(["scheduled"]);
    expect(done.entities.range?.label).toContain("This week");
    expect(missingOf(done.entities)).toBeNull();
  });
  test("with an earlier operation, 'this CTA' is that operation's text", () => {
    const ctx: TaskCtx = { open: null, lastOp: lastOp({ action: "append_caption", text: CTA, statuses: ["scheduled"] }), lastList: null };
    const d = started("Add this CTA to all scheduled posts.", ctx);
    expect(d.entities.text).toBe(CTA);
    expect(missingOf(d.entities)?.key).toBe("scope");
  });
  test("an unquoted answer to 'what text?' is the text", () => {
    const d = started("Try it free at outlly.com", open({ action: "append_caption", statuses: ["scheduled"] }));
    expect(d.entities.text).toBe("Try it free at outlly.com");
    const long = started("Book your demo this week at outlly.com", open({ action: "append_caption", statuses: ["scheduled"] }));
    expect(long.entities.text).toBe("Book your demo this week at outlly.com");
    expect(long.entities.range).toBeNull();
  });
});

describe("the spec's follow-ups, each against an open task", () => {
  const base = { action: "append_caption" as const, text: CTA, statuses: ["scheduled" as const] };
  const ctx = open(base);
  test("This week / Tomorrow", () => {
    expect(started("This week", ctx).entities.range?.label).toContain("This week");
    const t = started("Tomorrow", ctx).entities.range!;
    expect(t.from).toBe("2026-12-22T18:30:00.000Z");
    expect(t.to).toBe("2026-12-23T18:30:00.000Z");
  });
  test("All accounts clears a platform pick; Instagram only sets one", () => {
    const ig = started("Instagram only", ctx);
    expect(ig.entities.platforms).toEqual(["instagram"]);
    expect(ig.entities.text).toBe(CTA);
    expect(started("All accounts", open({ ...base, platforms: ["instagram"] })).entities.platforms).toBeNull();
  });
  test("The first five", () => {
    const d = started("The first five", ctx);
    expect(d.entities.limit).toBe(5);
    expect(missingOf(d.entities)).toBeNull();
  });
  test("The remaining ones / Same caption use the last operation", () => {
    const c: TaskCtx = { open: null, lastOp: lastOp({ ...base, range: { from: "a", to: "b", label: "This week" } }), lastList: null };
    const rem = started("The remaining ones", c);
    expect(rem.do).toBe("start");
    expect(rem.entities.action).toBe("append_caption");
    expect(rem.entities.text).toBe(CTA);
    expect(rem.entities.excludeOperationId).toBe("op1");
    expect(rem.entities.allDates).toBe(true);
    expect(rem.entities.statuses).toEqual(["scheduled"]);
    const same = started("Same caption", c);
    expect(same.entities.text).toBe(CTA);
    expect(missingOf(same.entities)?.key).toBe("scope");
    const full = started("Add the same CTA to the remaining posts.", c);
    expect(full.entities).toMatchObject({ action: "append_caption", text: CTA, excludeOperationId: "op1" });
    expect(missingOf(full.entities)).toBeNull();
  });
  test("Yes / No / Continue / Cancel", () => {
    const waiting = open({ ...base, allDates: true }, "awaiting_approval");
    expect(go("Yes", waiting).do).toBe("approve");
    expect(go("yes, go ahead", waiting).do).toBe("approve");
    expect(go("No", waiting).do).toBe("reject");
    expect(go("Cancel", waiting).do).toBe("cancel");
    expect(go("Cancel that operation.", waiting).do).toBe("cancel");
    expect(go("Continue", open(base, "paused")).do).toBe("continue");
    expect(go("Continue the previous task.", open(base, "paused")).do).toBe("continue");
    // Nothing open: a bare yes is not ours.
    expect(go("Yes").do).toBe("pass");
    expect(go("Cancel").do).toBe("say");
    expect(go("Continue").do).toBe("say");
  });
  test("'No' while a question is open returns to the open objective", () => {
    const d = go("No", ctx);
    expect(d.do).toBe("reask");
    const y = go("Yes", ctx);
    expect(y.do).toBe("reask");
  });
  test("No, only Instagram. corrects the scope and keeps the task", () => {
    const d = started("No, only Instagram.", open({ ...base, allDates: true, platforms: ["youtube"] }, "awaiting_approval"));
    expect(d.do).toBe("update");
    expect(d.entities.platforms).toEqual(["instagram"]);
    expect(d.entities.text).toBe(CTA);
  });
  test("Undo that / Try again / show changes", () => {
    const c: TaskCtx = { open: null, lastOp: lastOp(base), lastList: null };
    expect(go("Undo that", c)).toEqual({ do: "undo", platforms: null });
    expect(go("Undo the caption changes you just made.", c).do).toBe("undo");
    expect(go("Undo changes to Instagram posts only", c)).toEqual({ do: "undo", platforms: ["instagram"] });
    expect(go("Undo that").do).toBe("say");
    expect(go("Undo that", { ...c, lastOp: lastOp(base, { undoable: false }) }).do).toBe("say");
    expect(go("Try again", { ...c, lastOp: lastOp(base, { hasFailed: true }) }).do).toBe("retry");
    expect(go("Try again", c).do).toBe("say");
    expect(go("Show me which posts were updated.", c).do).toBe("show_changes");
    expect(go("Show me which posts were updated.").do).toBe("say");
  });
  test("Not those posts asks which ones instead", () => {
    const d = started("Not those posts", open({ ...base, range: { from: "a", to: "b", label: "This week" }, platforms: ["instagram"] }, "awaiting_approval"));
    expect(d.do).toBe("update");
    expect(d.entities.range).toBeNull();
    expect(d.entities.platforms).toBeNull();
    expect(d.entities.text).toBe(CTA);
    expect(missingOf(d.entities)?.key).toBe("scope");
  });
  test("Change it to 8 PM", () => {
    const move = open({ action: "reschedule", statuses: ["scheduled"], range: { from: "a", to: "b", label: "Friday" }, toTime: { h: 19, min: 0 } }, "awaiting_approval");
    const d = started("Change it to 8 PM", move);
    expect(d.do).toBe("update");
    expect(d.entities.toTime).toMatchObject({ h: 20, min: 0 });
    expect(d.entities.range?.label).toBe("Friday");
    // After a finished operation: a new move of the posts it touched.
    const after = started("Change it to 8 PM", { open: null, lastOp: lastOp(base), lastList: null });
    expect(after.do).toBe("start");
    expect(after.entities).toMatchObject({ action: "reschedule", fromOperationId: "op1" });
    expect(after.entities.toTime).toMatchObject({ h: 20 });
    expect(go("Change it to 8 PM").do).toBe("pass");
  });
  test("a bare hour asks morning or evening, and the answer settles it", () => {
    const d = started("Move tomorrow's posts to 8");
    const ask = missingOf(d.entities);
    if (d.entities.toTime?.ambiguous) {
      expect(ask?.key).toBe("ampm");
      expect(ask?.chips).toEqual(["8 AM", "8 PM"]);
      const pm = started("PM", open(d.entities));
      expect(pm.entities.toTime).toEqual({ h: 20, min: 0 });
      const chip = started("8 PM", open(d.entities));
      expect(chip.entities.toTime).toMatchObject({ h: 20, min: 0 });
      expect(missingOf(chip.entities)).toBeNull();
    } else {
      expect(ask?.key).toBe("to");
    }
  });
  test("a list can be narrowed by a follow-up", () => {
    const c: TaskCtx = { open: null, lastOp: null, lastList: ents({ action: "list", statuses: ["scheduled"] }) };
    const d = started("Instagram only", c);
    expect(d.do).toBe("start");
    expect(d.entities).toMatchObject({ action: "list", statuses: ["scheduled"], platforms: ["instagram"] });
    expect(go("Instagram only").do).toBe("pass");
  });
});

describe("requests", () => {
  test("a new request while a task is open starts a new task", () => {
    const d = go("Add #Outlly to tomorrow's Instagram posts.", open({ action: "append_caption", text: CTA }));
    expect(d.do).toBe("start");
    if (d.do === "start") expect(d.entities).toMatchObject({ action: "add_hashtags", tags: ["#Outlly"], platforms: ["instagram"], text: null });
  });
  test("Remove the CTA from my YouTube posts only", () => {
    const c: TaskCtx = { open: null, lastOp: lastOp({ action: "append_caption", text: CTA }), lastList: null };
    const d = started("Remove the CTA from my YouTube posts only.", c);
    expect(d.entities).toMatchObject({ action: "remove_caption", text: CTA, platforms: ["youtube"] });
    expect(missingOf(d.entities)).toBeNull();
    expect(opOf(d.entities)).toEqual({ kind: "remove", text: CTA });
    // With nothing to refer to, it asks for the text.
    expect(missingOf(started("Remove the CTA from my YouTube posts only.").entities)?.key).toBe("text");
  });
  test("Move all Friday posts to Saturday at 8 PM", () => {
    const d = started("Move all Friday posts to Saturday at 8 PM.");
    expect(d.entities.action).toBe("reschedule");
    expect(d.entities.toDay).toMatchObject({ y: 2026, m: 12, d: 26 });
    expect(d.entities.toTime).toMatchObject({ h: 20, min: 0 });
    expect(d.entities.range?.from).toBe("2026-12-24T18:30:00.000Z");
    expect(missingOf(d.entities)).toBeNull();
    expect(moveLabel(d.entities)).toContain("8:00 PM");
  });
  test("Change the next five scheduled posts to 7 PM", () => {
    const d = started("Change the next five scheduled posts to 7 PM.");
    expect(d.entities).toMatchObject({ action: "reschedule", limit: 5, statuses: ["scheduled"] });
    expect(d.entities.toTime).toMatchObject({ h: 19 });
    expect(d.entities.toDay).toBeNull();
    expect(missingOf(d.entities)).toBeNull();
  });
  test("reading and retrying", () => {
    const l = started("Show all failed posts from last week.");
    expect(l.entities).toMatchObject({ action: "list", statuses: ["failed"] });
    expect(l.entities.range?.label).toContain("Last week");
    expect(missingOf(l.entities)).toBeNull();
    const r = started("Retry eligible failed publishing jobs.");
    expect(r.entities).toMatchObject({ action: "retry_failed", statuses: ["failed"] });
    expect(missingOf(r.entities)).toBeNull();
    expect(riskOf("retry_failed")).toBe("high");
    const g = started("Generate captions for all scheduled posts with missing captions.");
    expect(g.entities).toMatchObject({ action: "generate_captions", missingCaption: true, statuses: ["scheduled"] });
  });
  test("analytics and replies are not ours", () => {
    expect(go("Find my best-performing video from last month and schedule a similar post next week.").do).toBe("pass");
    expect(go("Reply to my comments").do).toBe("pass");
    expect(go("How did my posts do this week?").do).toBe("pass");
  });
});

describe("small pieces", () => {
  test("merge: a range replaces all dates and back", () => {
    const a = mergeEntities(ents({ allDates: true }), { range: { from: "a", to: "b", label: "x" } });
    expect(a.allDates).toBe(false);
    const b = mergeEntities(a, { allDates: true });
    expect(b.range).toBeNull();
    expect(mergeEntities(ents({ platforms: ["x"] }), { platforms: [] }).platforms).toBeNull();
  });
  test("default statuses and risk", () => {
    expect(statusesFor(ents({ action: "append_caption" }))).toEqual(["scheduled", "draft"]);
    expect(statusesFor(ents({ action: "reschedule" }))).toEqual(["scheduled"]);
    expect(statusesFor(ents({ action: "append_caption", statuses: ["draft"] }))).toEqual(["draft"]);
    expect(riskOf("append_caption", 500)).toBe("reversible");
    expect(riskOf("unschedule", 3)).toBe("reversible");
    expect(riskOf("unschedule", 40)).toBe("high");
    expect(riskOf("list")).toBe("read");
  });
  test("scope label says what will be touched", () => {
    const l = scopeLabel(ents({ action: "append_caption", statuses: ["scheduled"], range: { from: "a", to: "b", label: "This week (Mon 21 Dec to Sun 27 Dec 2026)" }, platforms: ["instagram", "youtube"] }));
    expect(l).toBe("Scheduled posts · This week (Mon 21 Dec to Sun 27 Dec 2026) · Instagram and YouTube");
    expect(scopeLabel(ents({ action: "reschedule", limit: 5 }))).toBe("The first 5 scheduled posts");
  });
  test("a changed scope or text is material; a re-read of the same is not", () => {
    const a = ents({ action: "append_caption", text: CTA, allDates: true });
    expect(materiallyChanged(a, readEntities(JSON.parse(JSON.stringify(a))))).toBe(false);
    expect(materiallyChanged(a, { ...a, platforms: ["instagram"] })).toBe(true);
    expect(materiallyChanged(a, { ...a, text: "Other" })).toBe(true);
    expect(readEntities(null)).toEqual(EMPTY);
    expect(readEntities({ action: "list", junk: 1 })).toMatchObject({ action: "list", limit: null });
  });
  test("what the agent says carries counts and never '0 of 0'", () => {
    expect(previewText("Add the text", "Scheduled posts · This week", 0, 0)).toContain("found none");
    expect(previewText("Add the text", "Scheduled posts · This week", 7, 6)).toContain("7 posts");
    const d = doneText("Add the text", { matched: 7, total: 7, changed: 6, already: 1, skipped: 0, failed: 0, flagged: 0 });
    expect(d).toContain("6 posts updated");
    expect(d).toContain("1 already had it");
    expect(d).not.toMatch(/0 of 0/);
    expect(doneText("x", { matched: 0, total: 0, changed: 0, already: 0, skipped: 0, failed: 0, flagged: 0 })).toContain("Nothing needed changing");
  });
});

describe("a model's answer goes through the same rules", () => {
  test("words in, bounds out; never a date or an id from the model", () => {
    const m = IntentModel.parse({ kind: "request", action: "append_caption", text: CTA, statuses: ["scheduled"], dateWords: "this week", postIds: ["abc"], from: "2020-01-01" });
    expect((m as Record<string, unknown>).postIds).toBeUndefined();
    const t = turnFromModel(m, O);
    expect(t.kind).toBe("request");
    if (t.kind === "request") {
      expect(t.entities.range?.from).toBe("2026-12-20T18:30:00.000Z");
      expect(t.entities.text).toBe(CTA);
    }
    expect(turnFromModel(IntentModel.parse({ kind: "other" }), O).kind).toBe("none");
    expect(turnFromModel(IntentModel.parse({ kind: "followup", platforms: ["instagram"] }), O)).toMatchObject({ kind: "patch", patch: { platforms: ["instagram"] } });
    expect(IntentModel.safeParse({ kind: "request", action: "delete_everything" }).success).toBe(false);
  });
});
