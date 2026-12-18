/**
 * R1523: the phone Create page lines up with the rest of the studio.
 * Start over sits in the step row (no row of its own), the editor and the top bar share the studio gutter
 * (--frame-gutter, the same one Home, Content and Analytics use), and on Step 1 with no video yet the action bar
 * stays in the page flow below the drop zone instead of floating over it. Saved drafts come after the bar.
 * Inbox uses the same gutter, so every screen's left edge is the same x. The tab bar's hover pill only follows
 * a real mouse: a phone's sticky :hover after a tap kept it on the wrong tab.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const ws = read("components/create/CreateWorkspace.tsx");
const steps = read("components/create/StepProgress.tsx");
const bar = read("components/create/ActionBar.tsx");
const card = read("components/create/UploadCard.tsx");
const nav = read("components/shell/Nav.tsx");
const css = read("app/globals.css");
const inbox = read("components/inbox/InboxView.tsx");
const msgs = read("components/inbox/MessagesView.tsx");
const list = read("components/inbox/InboxList.tsx");
const thread = read("components/inbox/messages/ThreadRow.tsx");

describe("R1523 Create phone layout", () => {
  test("Start over rides in the phone step row; md and up keep it above the heading", () => {
    expect(ws).toContain("phoneTrailing={stepOne ? startOverBtn(true) : undefined}");
    expect(ws).toContain('<div className="-mt-1 mb-1 hidden justify-end md:flex">{railStatus}</div>');
    expect(steps).toContain("phoneTrailing?: React.ReactNode;");
    expect(steps).toContain('phoneTrailing ? "w-4" : "w-5"');
    // a tight copy: 44px target, icon only under 375px with its name kept for screen readers
    expect(ws).toContain('tight && "-mr-2 min-w-11 shrink-0"');
    expect(ws).toContain('<span className={cn(tight && "max-[374px]:sr-only")}>Start over</span>');
  });
  test("once a video is in, the sync line and View drafts stay reachable on phones", () => {
    const i = ws.indexOf("{hasMedia && (\n                  <div className=\"-mt-1 mb-1 flex flex-wrap items-center justify-end gap-x-1 md:hidden\">");
    expect(i).toBeGreaterThan(0);
    const block = ws.slice(i, ws.indexOf("</div>", i));
    expect(block).toContain("{syncLine}");
    expect(block).toContain("{viewDrafts}");
  });
  test("the editor and the top bar sit on the studio gutter", () => {
    expect(ws).toContain("px-[var(--frame-gutter)] pb-4 pt-2");
    expect(ws).toContain("motion-reduce:transition-none sm:pt-3 lg:pb-16 lg:pt-5"); // no sm:px-6 / lg:px-8 (R1525): the gutter at every width
    expect(nav).toContain("pl-[calc(var(--frame-gutter)-4px)] pr-[calc(var(--frame-gutter)-12px)]");
    expect(nav).not.toContain("pl-3 pr-1.5 min-[400px]:pl-4 min-[400px]:pr-2.5");
  });
  test("Step 1 before a video: the bar is in the flow below the drop zone; later steps keep the sticky bar", () => {
    expect(ws).toContain("flow={stepOne && !hasMedia}");
    expect(bar).toContain('flow ? "relative" : [stick, "max-lg:[html:has(&)]:scroll-pb-[calc(var(--sa-b)+210px)]"]');
    expect(bar).toContain('const stick = cn("sticky bottom-[var(--sa-float)] [html[data-app]_&]:bottom-[calc(var(--sa-b)+12px)] lg:bottom-4", DOCK_BAR_LIFT);');
  });
  test("with the bar in the flow, the Pip button still floats from its own sticky holder (one button, one ref)", () => {
    expect(bar).toContain('<div className={cn("z-30 mt-[70px] h-0 xl:hidden", stick)}>');
    expect(bar).toContain('<div className="absolute bottom-0 right-1">{pip}</div>');
    expect(bar).toContain('{pip && !flow && <div className="absolute bottom-full right-1 mb-2.5 xl:hidden">{pip}</div>}');
    expect(bar).toContain('pip && (flow ? "mt-2.5 xl:mt-6" : "max-xl:mt-[70px]")');
  });
  test("saved drafts come after the action bar, so Continue follows the drop zone", () => {
    const barAt = ws.indexOf("<ActionBar");
    const drafts = ws.indexOf("<SavedDrafts key={adopted}");
    expect(barAt).toBeGreaterThan(0);
    expect(drafts).toBeGreaterThan(barAt);
    expect(ws).toContain("{stepOne && !hasMedia && !initialPost && !restoreLocal && deviceReady && <SavedDrafts");
  });
  test("the drop zone is roomier on small phones without a fixed height", () => {
    expect(card).toContain('compact ? "px-4 py-6 sm:px-6" : "px-4 py-6 sm:px-8 sm:py-10"');
    expect(card).toContain('compact ? "mt-4" : "mt-4 sm:mt-5"');
  });
});

describe("R1523 one gutter, one tab highlight", () => {
  test("Inbox comments and messages use the studio gutter on phones and tablets", () => {
    expect(inbox).toContain('<div className="page-frame flex flex-col gap-3 pt-3 lg:h-'); // R1525: the frame itself
    for (const f of [inbox, msgs]) {
      expect(f).toContain('<div className="-mx-[var(--frame-gutter)] min-h-0 flex-1 lg:mx-0 lg:grid');
      expect(f).toContain('<div className="px-[var(--frame-gutter)] pb-2 lg:px-3 lg:pt-3">');
      expect(f).not.toContain("sm:-mx-6");
    }
    expect(list).toContain("border-b border-border/70 px-[var(--frame-gutter)] py-3 text-left transition-colors lg:px-4");
    expect(thread).toContain("py-3 pl-[var(--frame-gutter)] pr-1 text-left lg:pl-4");
  });
  test("the tab bar hover pill needs a fine pointer (touch taps leave a sticky :hover)", () => {
    expect(css).toContain("@media (hover: hover) and (pointer: fine) {\n  .mtab:has(.mtab-item:nth-of-type(1):hover) .mtab-ind { translate: 0 0; }");
    expect(css).not.toContain("@media (hover: hover) {\n  .mtab:has(");
    expect(css).toContain("@media (hover: hover) and (pointer: fine) { .mtab-item:not([aria-current]):hover { color: hsl(var(--foreground)); } }");
    expect(css).not.toContain("@media (hover: hover) { .mtab-item");
    // the admin tab bar's hover pill too
    expect(css).toContain("@media (hover: hover) and (pointer: fine) {\n  .mtab.admin-tabbar:has(> button.mtab-item:hover) .mtab-ind {");
  });
});
