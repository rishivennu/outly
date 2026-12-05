/**
 * R1380: Live Support became two screens. With no chat open it is the overview (compact counts, who is online,
 * the switches, Reports, the queue with its filters); opening a chat makes the conversation the screen: a one row
 * header, the messages, a minimal composer with quick replies, and everything else in one menu, a details panel
 * (wide desk) or drawer, and on a phone a full screen of its own with Back to conversations.
 *
 * - Quick replies: Outlly's own templates word for word (greetings, general, troubleshooting, follow-up, waiting,
 *   resolution, closing), customer variables, inserting at the caret without ever sending, and the team's own
 *   templates stored on the server (one Setting row, compare and swap) so they survive a refresh.
 * - End conversation: a closing message can be picked, edited and sent from the dialog; only the dialog's own
 *   confirm resolves, and the resolve records which closing message went out (or that none did).
 */
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

const root = join(import.meta.dir, "..");
const read = (f: string) => readFileSync(join(root, f), "utf8").replace(/\r\n/g, "\n");

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
const g = globalThis as unknown as { __r1380Admin?: import("../lib/admin/auth").AdminSession | null };
const realAuth = require("../lib/admin/auth");
mock.module("../lib/admin/auth", () => ({ ...realAuth, getAdmin: async () => g.__r1380Admin ?? null }));

const { db } = await import("../lib/db");
const core = await import("../lib/support/quick-replies-core");
const qr = await import("../lib/support/quick-replies");
const live = await import("../lib/support/live");
const repliesRoute = await import("../app/api/admin/live-assist/replies/route");
const chatRoute = await import("../app/api/admin/live-assist/[id]/route");
type AdminSession = import("../lib/admin/auth").AdminSession;

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const users: string[] = [];
const admins: string[] = [];
const mkAdmin = async (name: string, role = "support") => {
  const row = await db.adminUser.create({ data: { login: `r1380-${role}-${tag()}`, name, role, passwordHash: `x-${tag()}` } });
  admins.push(row.id);
  return { id: row.id, name: row.name, login: row.login, role: row.role } as AdminSession;
};
const mkUser = async (name: string) => {
  const email = `r1380-${tag()}@test.dev`;
  const u = await db.user.create({ data: { name, email, passwordHash: "x", emailVerifiedAt: new Date(), emailVerifiedFor: email } });
  users.push(u.id);
  return u;
};
const H = { "content-type": "application/json", origin: "http://localhost", host: "localhost" };
type Handler = (req: NextRequest, ctx: never) => Promise<Response>;
const POST = (h: Handler, path: string, body: unknown, params: Record<string, string> = {}) => h(new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body), headers: H }), { params } as never);
const GET = (h: Handler, path: string) => h(new NextRequest(`http://localhost${path}`, { method: "GET", headers: H }), { params: {} } as never);

afterAll(async () => {
  delete g.__r1380Admin;
  await db.setting.deleteMany({ where: { key: core.QR_STORE_KEY } });
  await db.auditLog.deleteMany({ where: { actor: { startsWith: "r1380-" } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.adminUser.deleteMany({ where: { id: { in: admins } } });
});

describe("R1380 Outlly's own templates", () => {
  const by = (id: string) => core.DEFAULT_REPLIES.find((r) => r.id === id)!;
  test("the greetings are the brief's words, with the customer's name as a variable", () => {
    expect(by("qr-greet-friendly").text).toBe("Hi {{customer_name}}! Thanks for reaching out to Outlly. I'm here to help. Could you tell me a little more about what you're experiencing?");
    expect(by("qr-greet-simple").text).toBe("Hello {{customer_name}}! Thanks for contacting us. How can I help you today?");
    expect(by("qr-greet-explained").text).toBe("Hi {{customer_name}}! I've reviewed your message and I'm looking into this for you. I'll help you get it sorted.");
    expect(by("qr-greet-delayed").text).toBe("Hi {{customer_name}}! Thanks for your patience. I'm here now and will help you with this.");
    expect(core.DEFAULT_REPLIES.filter((r) => r.category === "greetings").map((r) => r.title)).toEqual(["Friendly", "Simple", "Already explained the issue", "Delayed response"]);
  });
  test("the quick replies cover every category, with the brief's examples", () => {
    expect([...core.QR_CATEGORIES]).toEqual(["greetings", "general", "troubleshooting", "followup", "waiting", "resolution", "closing"]);
    for (const c of core.QR_CATEGORIES) expect({ c, n: core.DEFAULT_REPLIES.filter((r) => r.category === c).length > 0 }).toEqual({ c, n: true });
    const texts = core.DEFAULT_REPLIES.map((r) => r.text);
    for (const t of [
      "Could you share a screenshot or a short recording of the issue so I can understand it better?",
      "I'm checking this with the relevant team. Please give me a little time.",
      "Could you confirm which device and browser you're using?",
      "Please let me know once you've tried this. I'll be happy to help with the next step.",
      "Just checking in to see whether the issue is resolved on your end.",
      "Great! I'm glad we could get this sorted. Please let me know if you need anything else.",
      "I'll pass this to the relevant team for a closer look and follow up with you.",
    ])
      expect(texts).toContain(t);
  });
  test("the closing messages are the brief's five", () => {
    expect(core.DEFAULT_REPLIES.filter((r) => r.category === "closing").map((r) => [r.title, r.text])).toEqual([
      ["Friendly closing", "Thanks for contacting Outlly! I'm glad I could help. Have a great day!"],
      ["Issue resolved", "Your issue has been resolved. Thanks for your patience and for choosing Outlly!"],
      ["Further assistance", "Is there anything else I can help you with before we close this conversation?"],
      ["Follow-up required", "I've shared this with the relevant team. We'll follow up with you as soon as we have an update."],
      ["Customer inactive", "We haven't heard back from you, so we'll close this conversation for now. You can contact us again whenever you need help."],
    ]);
  });
  test("no template or label uses an en or em dash", () => {
    const all = JSON.stringify([core.DEFAULT_REPLIES, core.QR_CATEGORY_LABEL, core.QR_VARIABLES]);
    expect(/[\u2013\u2014]/.test(all)).toBe(false);
  });
});

describe("R1380 variables and inserting", () => {
  test("the customer's first name, a nameless customer is 'there', unknown variables stay visible", () => {
    const v = core.templateVars({ customerName: "  Priya   Sharma ", customerEmail: "p@x.dev", planName: "Creator", agentName: "Sam Rao" });
    expect(v).toEqual({ customer_name: "Priya", customer_full_name: "Priya Sharma", customer_email: "p@x.dev", plan_name: "Creator", agent_name: "Sam" });
    expect(core.fillTemplate("Hi {{customer_name}}! I'm {{ AGENT_NAME }}. {{order_id}}", v)).toBe("Hi Priya! I'm Sam. {{order_id}}");
    const anon = core.templateVars({});
    expect(core.fillTemplate("Hi {{customer_name}}!", anon)).toBe("Hi there!");
    expect(anon.plan_name).toBe("Free");
    expect(anon.agent_name).toBe("the Outlly team");
  });
  test("an empty composer takes the template; otherwise it goes in at the caret with one separator", () => {
    expect(core.insertAt("", "Hello!")).toEqual({ text: "Hello!", caret: 6 });
    expect(core.insertAt("   ", "Hello!")).toEqual({ text: "Hello!", caret: 6 });
    expect(core.insertAt("Thanks.", "Next step?")).toEqual({ text: "Thanks. Next step?", caret: 18 });
    expect(core.insertAt("Thanks", "Next")).toEqual({ text: "Thanks\nNext", caret: 11 });
    // A selection is replaced, and the caret lands right after the inserted words.
    const r = core.insertAt("Hi OLD there", "NEW", 3, 6);
    expect(r).toEqual({ text: "Hi NEW there", caret: 6 });
    expect(core.insertAt("ab", "X", 1, 1)).toEqual({ text: "a\nX b", caret: 3 });
  });
  test("the greeting offered first follows the chat: a long wait, an explained issue, or the friendly one", () => {
    expect(core.suggestGreeting({ waitMs: 6 * 60_000, customerWords: ["hi"] })).toBe("qr-greet-delayed");
    expect(core.suggestGreeting({ waitMs: 30_000, customerWords: ["My Instagram post failed to publish twice this morning"] })).toBe("qr-greet-explained");
    expect(core.suggestGreeting({ waitMs: null, customerWords: ["hello"] })).toBe("qr-greet-friendly");
  });
});

describe("R1380 the team's templates", () => {
  test("a broken stored row never breaks the defaults; bad rows are dropped, dashes are plain", () => {
    expect(core.parseStore("{nope")).toEqual(core.EMPTY_STORE);
    const s = core.parseStore(
      JSON.stringify({
        custom: [
          { id: "qr-c-ok1", category: "followup", title: "Ping \u2014 again", text: "Still there?" },
          { id: "BAD ID", category: "followup", title: "x", text: "y" },
          { id: "qr-c-ok1", category: "followup", title: "dup", text: "dup" },
          { id: "qr-greet-friendly", category: "greetings", title: "steals a builtin id", text: "no" },
          { id: "qr-c-nocat", category: "sales", title: "x", text: "y" },
        ],
        edits: { "qr-greet-simple": { title: "Simple", text: "Hey {{customer_name}}!" }, "qr-c-ok1": { title: "x", text: "y" } },
      }),
    );
    expect(s.custom.map((r) => [r.id, r.title])).toEqual([["qr-c-ok1", "Ping - again"]]);
    expect(Object.keys(s.edits)).toEqual(["qr-greet-simple"]);
    const list = core.mergeReplies(s);
    expect(list.find((r) => r.id === "qr-greet-simple")).toMatchObject({ text: "Hey {{customer_name}}!", builtin: true, edited: true });
    expect(list.filter((r) => r.builtin).length).toBe(core.DEFAULT_REPLIES.length);
  });
  test("add, edit, reword Outlly's, reset, delete; Outlly's own can never be deleted", () => {
    let s = core.EMPTY_STORE;
    const a = core.applyOp(s, { op: "save", category: "waiting", title: "Logs", text: "Could you send the error text, {{customer_name}}?" }, "Sam");
    expect(a.id).toMatch(/^qr-c-[a-z0-9]+$/);
    s = a.store;
    s = core.applyOp(s, { op: "save", id: a.id, category: "followup", title: "Logs please", text: "Any luck with the error text?" }, "Sam").store;
    expect(s.custom[0]).toMatchObject({ id: a.id, category: "followup", title: "Logs please", by: "Sam" });
    s = core.applyOp(s, { op: "save", id: "qr-close-friendly", category: "closing", title: "Friendly closing", text: "Thanks! Have a lovely day." }, "Sam").store;
    expect(s.edits["qr-close-friendly"].text).toBe("Thanks! Have a lovely day.");
    // Saving Outlly's exact words is a reset.
    const base = core.DEFAULT_REPLIES.find((r) => r.id === "qr-close-friendly")!;
    expect(core.applyOp(s, { op: "save", id: base.id, category: "closing", title: base.title, text: base.text }, "Sam").store.edits[base.id]).toBeUndefined();
    s = core.applyOp(s, { op: "reset", id: "qr-close-friendly" }, "Sam").store;
    expect(s.edits["qr-close-friendly"]).toBeUndefined();
    expect(() => core.applyOp(s, { op: "delete", id: "qr-greet-friendly" }, "Sam")).toThrow(/stay available/);
    s = core.applyOp(s, { op: "delete", id: a.id }, "Sam").store;
    expect(s.custom).toEqual([]);
    expect(() => core.applyOp(s, { op: "delete", id: a.id }, "Sam")).toThrow(/already deleted/);
    expect(() => core.applyOp(s, { op: "save", category: "nope", title: "x", text: "y" }, "Sam")).toThrow(/category/);
    expect(() => core.applyOp(s, { op: "save", category: "general", title: "", text: "y" }, "Sam")).toThrow(/name/);
    expect(() => core.applyOp(s, { op: "save", category: "general", title: "x".repeat(61), text: "y" }, "Sam")).toThrow(/60/);
  });
  test("search by name or words within a category", () => {
    const list = core.mergeReplies(core.EMPTY_STORE);
    expect(core.findReplies(list, "browser").map((r) => r.id)).toEqual(["qr-tr-device"]);
    expect(core.findReplies(list, "", "closing").length).toBe(5);
    expect(core.findReplies(list, "outlly", "greetings").map((r) => r.id)).toEqual(["qr-greet-friendly"]);
  });

  test("stored on the server: a refresh (a fresh read) still has them, and two saves at once both land", async () => {
    const A = await mkAdmin("Priya Raman");
    const B = await mkAdmin("Arjun Mehta");
    await db.setting.deleteMany({ where: { key: core.QR_STORE_KEY } });
    expect((await qr.quickReplies()).length).toBe(core.DEFAULT_REPLIES.length);
    const one = await qr.changeQuickReplies(A, { op: "save", category: "general", title: "Billing link", text: "You can see every invoice under Settings, Billing." });
    expect(one.replies.find((r) => r.id === one.id)).toMatchObject({ builtin: false, by: "Priya Raman", category: "general" });
    const again = await qr.quickReplies();
    expect(again.find((r) => r.id === one.id)?.title).toBe("Billing link");
    // Two specialists saving at the same moment: compare and swap retries, so neither save undoes the other.
    const [x, y] = await Promise.all([
      qr.changeQuickReplies(A, { op: "save", category: "followup", title: "Ping A", text: "Any news?" }),
      qr.changeQuickReplies(B, { op: "save", category: "followup", title: "Ping B", text: "Still with me?" }),
    ]);
    const after = await qr.quickReplies();
    expect(after.some((r) => r.id === x.id)).toBe(true);
    expect(after.some((r) => r.id === y.id)).toBe(true);
    await qr.changeQuickReplies(B, { op: "delete", id: one.id });
    expect((await qr.quickReplies()).some((r) => r.id === one.id)).toBe(false);
    const audit = await db.auditLog.findMany({ where: { actor: { in: [A.login, B.login] }, targetType: "live_reply" }, select: { action: true } });
    expect(audit.map((r) => r.action).sort()).toEqual(["live.reply_delete", "live.reply_save", "live.reply_save", "live.reply_save"]);
    // A broken row still gives the console Outlly's templates.
    await db.setting.update({ where: { key: core.QR_STORE_KEY }, data: { value: "{broken" } });
    expect((await qr.quickReplies()).length).toBe(core.DEFAULT_REPLIES.length);
    await db.setting.deleteMany({ where: { key: core.QR_STORE_KEY } });
  });

  test("the route: Live Support admins only, the whole new list back, a clear error otherwise", async () => {
    g.__r1380Admin = null;
    expect((await GET(repliesRoute.GET as Handler, "/api/admin/live-assist/replies")).status).toBe(401);
    g.__r1380Admin = await mkAdmin("Sam Support");
    const list = await GET(repliesRoute.GET as Handler, "/api/admin/live-assist/replies");
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    expect(((await list.json()) as { replies: unknown[] }).replies.length).toBe(core.DEFAULT_REPLIES.length);
    const saved = await POST(repliesRoute.POST as Handler, "/api/admin/live-assist/replies", { op: "save", category: "resolution", title: "Fixed", text: "That's fixed now, {{customer_name}}." });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { id: string; replies: { id: string }[] };
    expect(body.replies.some((r) => r.id === body.id)).toBe(true);
    const bad = await POST(repliesRoute.POST as Handler, "/api/admin/live-assist/replies", { op: "delete", id: "qr-greet-friendly" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "QUICK_REPLY" });
    await db.setting.deleteMany({ where: { key: core.QR_STORE_KEY } });
  });
});

describe("R1380 End conversation", () => {
  test("resolving records which closing message went out, or that none did; resolve still needs the confirm", async () => {
    const S = await mkAdmin("Riya Sen");
    g.__r1380Admin = S;
    const u1 = await mkUser("Kiran Rao");
    const r1 = await live.requestHuman(u1.id, { message: "My scheduled post did not go out" });
    const sid1 = r1.session!.id;
    await live.accept(S, sid1);
    await live.agentSend(S, sid1, { text: "Thanks for contacting Outlly! I'm glad I could help. Have a great day!" });
    // Picking a closing template sends nothing and resolves nothing: only the confirm does.
    expect((await db.supportSession.findUniqueOrThrow({ where: { id: sid1 } })).status).toBe("active");
    const noConfirm = await POST(chatRoute.POST as Handler, `/api/admin/live-assist/${sid1}`, { action: "resolve", closing: "Friendly closing" }, { id: sid1 });
    expect(noConfirm.status).toBe(400);
    const ok = await POST(chatRoute.POST as Handler, `/api/admin/live-assist/${sid1}`, { action: "resolve", confirm: true, closing: "Friendly closing" }, { id: sid1 });
    expect(ok.status).toBe(200);
    const s1 = await db.supportSession.findUniqueOrThrow({ where: { id: sid1 } });
    expect(s1.status).toBe("resolved");
    expect(s1.endedAt).toBeInstanceOf(Date);
    expect(s1.endedBy).toBe(S.id);
    const log1 = await db.supportAssignment.findFirstOrThrow({ where: { sessionId: sid1, action: "resolve" } });
    expect(log1.note).toBe("Closing message: Friendly closing");
    const conv = await db.pipConversation.findUniqueOrThrow({ where: { id: s1.conversationId }, select: { resolvedAt: true } });
    expect(conv.resolvedAt).toBeInstanceOf(Date);

    const u2 = await mkUser("Asha Iyer");
    const r2 = await live.requestHuman(u2.id, { message: "hello" });
    const sid2 = r2.session!.id;
    await live.accept(S, sid2);
    const ok2 = await POST(chatRoute.POST as Handler, `/api/admin/live-assist/${sid2}`, { action: "resolve", confirm: true, closing: "none" }, { id: sid2 });
    expect(ok2.status).toBe(200);
    expect((await db.supportAssignment.findFirstOrThrow({ where: { sessionId: sid2, action: "resolve" } })).note).toBe("No closing message sent");
    const long = await POST(chatRoute.POST as Handler, `/api/admin/live-assist/${sid2}`, { action: "resolve", confirm: true, closing: "x".repeat(81) }, { id: sid2 });
    expect(long.status).toBe(400);
    // Without the field it behaves as before (an older console, or the API).
    const u3 = await mkUser("Dev Patel");
    const sid3 = (await live.requestHuman(u3.id, { message: "hi" })).session!.id;
    await live.resolve(S, sid3);
    expect((await db.supportAssignment.findFirstOrThrow({ where: { sessionId: sid3, action: "resolve" } })).note ?? "").toBe("");
    g.__r1380Admin = null;
  });
});

describe("R1380 the console", () => {
  const la = read("components/admin/liveassist/LiveAssistConsole.tsx");
  const rep = read("components/admin/liveassist/replies.tsx");
  const menu = read("components/admin/liveassist/menu.tsx");
  const css = read("app/globals.css");

  test("two screens: the overview's counts, Reports and alert switches step aside once a chat is open", () => {
    expect(la).toContain("{!sel && (\n          <div className=\"la-stats");
    expect(la).toContain("{reports && !sel && <Reports");
    expect(la).toMatch(/\{!sel && \(\n\s+<>\n\s+\{perm === "default" && \(/);
    // Reports are not even fetched beside an open chat.
    expect(la).toContain('if (reports && !sel) p.set("analytics", String(days));');
    // Availability and sound stay in reach beside the chat, with the way back to everything.
    expect(la).toContain("All conversations");
    expect(la).toContain('{q?.away ? "Away" : "Available"}');
  });

  test("the filters fold (open on a desk overview, folded beside a chat and on a phone), and say how many are set", () => {
    expect(la).toContain("const showFilters = filtersOpen ?? (!sel && desk);");
    // R1381 moved the button into FiltersButton (icon only beside an open chat).
    expect(la).toContain("<FiltersButton open={showFilters} narrowed={narrowed} compact={!!sel} onClick={() => setFiltersOpen(!showFilters)} />");
    expect(la).toContain('aria-expanded={open} aria-controls="la-filters"');
    expect(la).toContain('<div id="la-filters"');
    expect(la).toContain('const narrowed = (filter !== "open" ? 1 : 0)');
  });

  test("a desk: the list beside a chat resizes (drag or keys, kept per browser) and folds away", () => {
    expect(la).toContain('const PREFS_KEY = "outlly:admin:live-layout";');
    expect(la).toContain('role="separator"\n            aria-orientation="vertical"');
    expect(la).toContain("aria-valuenow={prefs.q}");
    expect(la).toMatch(/e\.key === "ArrowLeft" \? prefs\.q - step : e\.key === "ArrowRight" \? prefs\.q \+ step/);
    expect(la).toContain("e.currentTarget.setPointerCapture(e.pointerId);");
    expect(la).toContain('aria-label="Hide the conversation list"');
    expect(la).toContain('aria-label="Show the conversation list"');
    expect(la).toContain("style={sel && desk && !listOff ? { width: prefs.q } : undefined}");
    // Beside an open chat on a desk the page title steps out of view (still read out) and the workspace takes its room.
    expect(la).toContain('<div data-la-root="" data-open={sel ? "" : undefined} className="flex flex-col gap-3">');
    expect(la).toContain('sel ? "lg:h-[calc(100dvh-9rem)]"');
    expect(css).toContain("header:has(+ [data-la-root][data-open]) { position: absolute; width: 1px; height: 1px;");
    // Join and Take over put no toast over the composer: the chat line and the focus say it.
    expect(la).toContain('const r = await act({ action: "accept" });');
    expect(la).toContain('const r = await act({ action: "takeover" });');
  });

  test("a desk never squeezes the chat: the list keeps under 38% and folds while details need the room", () => {
    expect(la).toContain("const SIDE_W = 340;");
    expect(la).toContain("const CHAT_MIN = 520;");
    expect(la).toContain("const crowded = sidePanel && wsW > 0 && wsW < Math.min(prefs.q, wsW * 0.38) + SIDE_W + CHAT_MIN + 24;");
    expect(la).toContain("const listOff = hideQ || crowded;");
    expect(la).toContain("onClick={() => setPrefs(crowded ? { hideQ: false, side: false } : { hideQ: false })}");
    expect(la).toContain("<div ref={wsRef} className=");
    expect(la).toContain("w-[340px] shrink-0");
  });

  test("a phone: the chat is its own full screen with Back to conversations, and system back works", () => {
    expect(la).toContain('sel ? "max-lg:fixed max-lg:inset-0 max-lg:z-[var(--admin-z-drawer)] max-lg:rounded-none" : "hidden lg:flex"');
    expect(la).toContain('aria-label="Back to conversations"');
    expect(la).toContain("window.history.pushState({ ...window.history.state, laChat: true }");
    expect(la).toContain('if (!selRef.current || new URL(window.location.href).searchParams.get("s")) return;');
    // The keyboard never covers the composer, and the page under the chat does not scroll.
    expect(la).toContain("setVp(keys > 80 ? { top: Math.round(vv.offsetTop), h: Math.round(vv.height) } : null);");
    expect(la).toContain("style={phoneChat && vp ? { top: vp.top, height: vp.h, bottom: \"auto\" } : undefined}");
    // The list and the chat are never both on a phone screen.
    expect(la).toContain('sel ? (listOff ? "hidden" : "hidden lg:flex lg:w-[320px] lg:max-w-[38%]") : "lg:w-[min(44%,28rem)]"');
  });

  test("the header is who and where the chat stands, End conversation, details and one menu", () => {
    const header = la.slice(la.indexOf("{/* One row: who this is"), la.indexOf("</header>"));
    expect(header).toContain("<StatusBadge status={s.status} label={statusWord(s.status)} size=\"sm\"");
    expect(header).toContain('{s.priority !== "normal" && (');
    expect(header).toContain('aria-label="End conversation"');
    expect(header).toContain("<ChatMenu");
    expect(header).not.toContain("<select");
    expect(header).not.toContain("Join conversation");
    // Priority, category, transfer and Return to Pip moved into the menu, calling the same server actions.
    expect(menu).toContain('aria-label="More actions"');
    expect(menu).toContain("Return to Pip");
    expect(menu).toMatch(/aria-pressed=\{p\.priority === k\}/);
    expect(la).toContain('onReturn={canManage ? () => void act({ action: "return" }, "Handed back to Pip. The customer was told.") : null}');
    expect(la).toContain('void act({ action: s.status === "active" ? "transfer" : "assign", to }');
  });

  test("details are a panel only while asked for on a wide desk, a drawer anywhere else", () => {
    expect(la).toContain("const [p, setP] = useState<Prefs>({ q: Q_DEF, hideQ: false, side: false });");
    expect(la).toContain("const sidePanel = sideOn && wideDesk;");
    expect(la).toContain("{sidePanel && d && (");
    expect(la).toMatch(/if \(wideDesk\) setPrefs\(\{ side: !prefs\.side \}\);\n\s+else if \(drawer\) closeDrawer\(\);\n\s+else openDrawer\(\);/);
    for (const w of ["Joined", "Last seen", "Time zone", "Plan and platforms", "Notes, visible only to the team", "This chat"]) expect(la).toContain(w);
  });

  test("messages: grouped by sender, a time on every bubble, new ones rise in, history does not", () => {
    expect(la).toContain("first={i === 0 || !sameGroup(msgs[i - 1], m) || dayOf(m.at) !== dayOf(msgs[i - 1].at)}");
    expect(la).toContain("fresh={!oldKeys.current.has(m.key) && painted.current}");
    expect(la).toContain("if (!painted.current) oldKeys.current = new Set(msgs.map((m) => m.key));");
    expect(la).toContain('className="float-right ml-2.5 mt-1.5 text-[10.5px] leading-none tabular-nums opacity-60"');
    expect(la).toContain("rounded-full bg-secondary/50 px-3 py-1 text-center text-[11.5px] text-muted-foreground");
    expect(css).toContain("@keyframes la-in { from { opacity: 0; transform: translateY(6px); }");
    // Motion lives before the 1100 glass layer: everything after that marker is pinned motion-free (round-1100).
    expect(css.indexOf("/* end R1380 */")).toBeGreaterThan(css.indexOf("/* R1380 Live Support."));
    expect(css.indexOf("/* end R1380 */")).toBeLessThan(css.indexOf("/* ---------- 1100: Liquid glass on every studio card"));
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n\s+\.la-in, \.la-pop\[data-state="open"\] \{ animation: none; \}/);
  });

  test("the composer: Quick replies, the growing line, Send; inserting a template never sends it", () => {
    const at = la.indexOf("{mineActive ? (\n                  <form");
    expect(at).toBeGreaterThan(-1);
    const form = la.slice(at, la.indexOf("</form>", at));
    expect(form.indexOf("<QuickRepliesButton")).toBeGreaterThan(-1);
    expect(form.indexOf("<QuickRepliesButton")).toBeLessThan(form.indexOf("<textarea"));
    expect(form).toContain("onInsert={insertQuick}");
    const insert = la.slice(la.indexOf("const insertQuick = "), la.indexOf("const since = "));
    expect(insert).not.toMatch(/\bsend\(/);
    expect(insert).toContain("insertAt(text, t, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length)");
    // A greeting fills an empty composer or swaps the untouched one; words the specialist typed are kept.
    expect(insert).toContain("if (text.trim() && text !== lastGreet.current) return insertQuick(t);");
    expect(la).toContain("const greetOn = !!s && mineActive && !greetOff.has(s.id) && !msgs.some((m) => m.role === \"agent\" && Date.parse(m.at) >= since);");
    expect(la).toContain("<GreetingStrip vars={vars} suggested={suggested} onPick={pickGreeting}");
    // Join, Take over and Reopen sit where the composer will be.
    const foot = la.slice(la.indexOf("<footer"), la.indexOf("</footer>"));
    expect(foot).toContain("Join conversation");
    expect(foot).toContain("Take over");
    expect(foot).toContain("Reopen");
  });

  test("the picker is a popover on a desk and a bottom sheet on a phone, and hands focus back to the composer", () => {
    expect(rep).toContain('aria-label="Quick replies"');
    expect(rep).toContain("<Popover.Root open={open} onOpenChange={setOpen}>");
    expect(rep).toContain('<Sheet open={open} onOpenChange={setOpen} title="Quick replies" className="h-[78dvh]" onCloseAutoFocus={keepFocus}>');
    expect(rep).toContain("onCloseAutoFocus={keepFocus}");
    expect(rep).toContain("data-qr-search");
    // Portalled out of .admin-root, so they carry .admin-layer to read the admin's z scale.
    expect(rep).toContain('className="admin-layer la-pop z-[var(--admin-z-popover)]');
    expect(menu).toContain('className="admin-layer la-pop la-scroll z-[var(--admin-z-popover)]');
    expect(read("components/shared/Sheet.tsx")).toContain("onCloseAutoFocus={onCloseAutoFocus}");
  });

  test("End conversation: closing messages to pick and edit, Send on its own, Resolve only on confirm", () => {
    expect(la).toContain('title="End this conversation?"');
    expect(la).toContain("extra={<ClosingMessage vars={vars} text={closeText} setText={setCloseText} from={closeFrom} setFrom={setCloseFrom} sent={closeSent} canSend={mineActive} onSend={sendClosing} />}");
    expect(la).toContain('act({ action: "resolve", confirm: true, closing: closeSent ?? "none" }');
    const closing = la.slice(la.indexOf("const sendClosing = "), la.indexOf("const sendClosing = ") + 600);
    expect(closing).not.toContain('"resolve"');
    expect(closing).toContain("if (await send(undefined, t)) {");
    expect(closing).toContain('const label = tpl && fillTemplate(tpl.text, vars).trim() === t ? tpl.title : "Own message";');
    // A closing message sent from the dialog leaves the composer's draft alone.
    expect(la).toContain("const body = (retry ? retry.text : (own ?? text)).trim();");
    expect(la).toMatch(/if \(own == null\) \{\n\s+setText\(""\);\n\s+drafts\.current\.delete\(id\);/);
    const cm = rep.slice(rep.indexOf("export function ClosingMessage"), rep.indexOf("const SAMPLE"));
    expect(cm).toContain("Send message");
    // The dialog's own copy may say "resolve"; it never calls the resolve action itself.
    expect(cm).not.toMatch(/action: "resolve"|\bact\(/);
  });

  test("templates can be managed from the overview and from any chat, and the manager is mounted once", () => {
    expect(la.match(/<QuickReplyManager /g)?.length).toBe(1);
    expect(la.match(/setManage\(true\)/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(rep).toContain("export function QuickReplyManager");
    expect(rep).toContain("Delete this template for the whole team?");
    expect(read("lib/support/quick-replies.ts")).toContain("updateMany({ where: { key: QR_STORE_KEY, value: raw }");
  });

  test("the touched files keep the house rules", () => {
    const files = ["components/admin/liveassist/LiveAssistConsole.tsx", "components/admin/liveassist/replies.tsx", "components/admin/liveassist/menu.tsx", "lib/support/quick-replies-core.ts", "lib/support/quick-replies.ts", "app/api/admin/live-assist/replies/route.ts"];
    for (const f of files) {
      const s = read(f);
      expect({ f, dash: /[\u2013\u2014]/.test(s) }).toEqual({ f, dash: false });
      expect({ f, thick: /\bborder-2\b(?! border-background)|ring-2 ring-(lime|foreground)(?!\S*focus)/.test(s) }).toEqual({ f, thick: false });
      for (const m of s.matchAll(/animate-(spin|bounce)/g)) expect({ f, reduce: s.slice(m.index!, m.index! + 120).includes("motion-reduce:animate-none") }).toEqual({ f, reduce: true });
    }
    expect(read("components/admin/liveassist/menu.tsx")).not.toContain('"use client";\nimport { useRef, useState } from "react";\nimport Link from "next/link";\nimport * as Popover from "@radix-ui/react-popover";\nimport { ArrowUpRight, MessageSquareText, MoreHorizontal, PanelRight');
  });
});
