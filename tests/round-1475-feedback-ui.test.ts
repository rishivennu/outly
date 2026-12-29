/** R1475: source checks for the feedback card, its API, the studio mount and Admin > Feedback. */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(p, "utf8");
const card = read("components/shell/FeedbackPrompt.tsx");
const layout = read("app/(studio)/layout.tsx");
const api = read("app/api/feedback/route.ts");
const lib = read("lib/feedback.ts");
const page = read("app/admin/(panel)/feedback/page.tsx");
const shell = read("components/admin/AdminShell.tsx");
const inventory = read("docs/feature-inventory.md");

describe("R1475 FeedbackPrompt", () => {
  test("a client card in a portal, a region and not a modal dialog", () => {
    expect(card.startsWith('"use client"')).toBe(true);
    expect(card).toContain("createPortal(");
    expect(card).toContain('role="region"');
    expect(card).not.toMatch(/\n\s+role="(dialog|alertdialog)"/);
    expect(card).not.toContain("aria-modal");
  });
  test("no focus trap and never takes focus", () => {
    expect(card).not.toMatch(/FocusTrap|focus-trap|inert/);
    expect(card).not.toMatch(/\.focus\(|autoFocus/);
  });
  test("Esc and the close button are Not now, saved through the API", () => {
    expect(card).toContain('e.key === "Escape"');
    expect(card).toContain('aria-label="Not now"');
    expect(card).toMatch(/fetch\("\/api\/feedback", \{ method: "DELETE"/);
  });
  test("waits for the page, skips Create and Clipper, onboarding and other dialogs", () => {
    expect(card).toMatch(/FIRST_WAIT = 1[5-9]_000/);
    expect(card).toContain("/^\\/(create|clipper|editor|agent)(\\/|$)/"); // R1562: the Editor is focused work too
    expect(card).toContain("dataset.onboarding");
    expect(card).toContain('[role="dialog"]');
    expect(card).toContain("outly:tour");
    expect(card).toMatch(/fetch\("\/api\/feedback", \{ cache: "no-store" \}\)/);
  });
  test("ratings and chips are labelled toggles, comment has a counter and a cap", () => {
    expect(card).toContain('aria-label={`${r.value} of 5, ${r.label}`}');
    expect(card).toContain('aria-label="Rate Outlly from 1 to 5"');
    expect(card.match(/aria-pressed=\{on\}/g)?.length).toBe(2);
    expect(card).toContain("maxLength={FEEDBACK_COMMENT_MAX}");
    expect(card).toContain("{comment.length}/{FEEDBACK_COMMENT_MAX}");
  });
  test("a failed send keeps the input and offers Retry; success says thanks and closes", () => {
    expect(card).toContain('role="alert"');
    expect(card).toContain('"Retry"');
    expect(card).toContain('setStep("sent")');
    expect(card).toContain("THANKS_FOR");
  });
  test("44px touch targets and focus rings", () => {
    expect(card).toContain("touch:h-11");
    expect(card).toContain("h-11 rounded-full bg-lime");
    expect(card).toContain("focus-visible:ring-2");
  });
  test("sits above the phone tab bar and in the desktop corner", () => {
    expect(card).toContain("bottom-[var(--sa-float)]");
    expect(card).toContain("sm:right-6");
  });
  test("no em dashes in its copy", () => {
    expect(card).not.toContain("\u2014");
  });
});

describe("R1475 studio mount", () => {
  test("owner only: decided by shouldAsk with View as and the team actor", () => {
    expect(layout).toContain('import { FeedbackPrompt } from "@/components/shell/FeedbackPrompt";');
    expect(layout).toContain("const prefs = parseUiPrefs(user.uiPrefs);");
    expect(layout).toContain("shouldAsk({ joinedAt: user.joinedAt, prefs, viewing, actor: user.actor }) && <FeedbackPrompt />");
  });
});

describe("R1475 API", () => {
  test("GET ask, POST submit or dismiss, DELETE dismiss, all behind route() with a limit", () => {
    expect(api).toContain("export const GET = route(");
    expect(api).toContain("export const POST = route(");
    expect(api).toContain("export const DELETE = route(");
    expect(api).toContain("FeedbackBody.parse(");
    expect(api).toContain("limit: [10, 60_000]");
  });
  test("upsert by person and kind; owner only", () => {
    expect(lib.startsWith('import "server-only"')).toBe(true);
    expect(lib).toContain("userId_kind");
    expect(lib).toContain(".upsert(");
    expect(lib).toContain("Only the account owner can send this feedback.");
  });
});

describe("R1475 Admin > Feedback", () => {
  test("requires an admin with the support area, is dynamic", () => {
    expect(page).toContain('await requireAdmin("tickets")');
    expect(page).toContain('export const dynamic = "force-dynamic"');
  });
  test("dates in a fixed time zone, users linked, pagination and a rating filter", () => {
    expect(page).toContain('timeZone: "Asia/Kolkata"');
    expect(page).toContain("/admin/users?q=${encodeURIComponent(x.user.email)}");
    expect(page).toContain("<Pagination");
    expect(page).toContain('param="r"');
  });
  test("nav entry in the Support group", () => {
    expect(shell).toContain('{ href: "/admin/feedback", label: "Feedback", icon: MessageSquareHeart, area: "tickets", group: "Support" }');
  });
  test("never on the marketing side", () => {
    expect(inventory).not.toMatch(/AppFeedback|day-1 feedback/i);
    const files = (readdirSync("components/marketing", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(read(join("components/marketing", f))).not.toMatch(/feedback-core|lib\/feedback"|FeedbackPrompt|appFeedback/);
  });
});
