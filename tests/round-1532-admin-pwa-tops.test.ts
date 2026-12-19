import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageHead } from "../components/admin/ui";

/**
 * R1532: the admin console's tops in the Home Screen app (PWA) only, as R1530/R1531 did for the studio. The `pwa:`
 * variant (installed app, under 1024px) hides the eyebrow over every title (it repeats the menu section) and the plain
 * intro under it. A body that carries status stays: `live` on the Overview, Payments, Blog, Outreach, a user's and a
 * partner's page, and on Behavior and Email outbox only while they warn about sample data or mock mode.
 * A browser tab and the desktop are unchanged.
 */
const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const head = (p: Record<string, unknown>) => renderToStaticMarkup(createElement(PageHead, { title: "T", ...p }));

describe("R1532 PageHead in the app", () => {
  test("the eyebrow and a plain intro are app-hidden; the title and its size stay", () => {
    const h = head({ eyebrow: "Run", body: "Intro" });
    expect(h).toContain('<p class="eyebrow mb-2 text-[11px] pwa:hidden">Run</p>');
    expect(h).toMatch(/<p class="mt-1\.5 max-w-prose [^"]*sm:text-\[15px\] pwa:hidden">Intro<\/p>/);
    expect(h).toContain("text-[28px] font-[650] leading-[1.2] tracking-[-0.01em] lg:text-[30px]");
    expect(h).toContain("mb-7 pwa:mb-5");
  });
  test("a live body stays in the app; a tight console keeps its own margin", () => {
    const h = head({ body: "Gateway: Mock", live: true, tight: true });
    expect(h).toContain(">Gateway: Mock</p>");
    expect(h).not.toContain("pwa:hidden");
    expect(h).toContain("mb-4");
    expect(h).not.toContain("pwa:mb-5");
  });
});

describe("R1532 pages whose intro is status", () => {
  const P = "app/admin/(panel)/";
  test("always live: Overview, Payments, Blog, Outreach, a partner, a user's activity", () => {
    expect(read(P + "page.tsx")).toContain('title="How Outlly is doing"\n        live\n');
    expect(read(P + "payments/page.tsx")).toContain('title="Payments & invoices"\n        live\n');
    expect(read(P + "blog/page.tsx")).toContain('title="Blog"\n        live\n');
    expect(read(P + "outreach/page.tsx")).toContain('title="Outreach inbox"\n        live\n');
    expect(read(P + "partners/[id]/page.tsx")).toContain("title={app.fullName}\n        live\n");
    expect(read(P + "app-analytics/[id]/page.tsx")).toContain("body={u.email} live ");
  });
  test("live only while warning: Behavior with sample users, the outbox in mock mode", () => {
    expect(read(P + "behavior/page.tsx")).toContain("live={!!stats.sample}");
    expect(read(P + "outbox/page.tsx")).toContain('live={cfg.provider === "mock"}');
  });
  test("Users has its own header: eyebrow and intro app-hidden too", () => {
    const f = read("components/admin/users/CustomerOverview.tsx");
    expect(f).toContain('<p className="eyebrow mb-2 text-[11px] pwa:hidden">Run · Users</p>');
    expect(f).toContain('<p className="mt-2 max-w-2xl text-[14.5px] leading-relaxed text-muted-foreground pwa:hidden">{body}</p>');
  });
});
