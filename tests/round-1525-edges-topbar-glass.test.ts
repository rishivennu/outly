/**
 * R1525: desktop pages start on one left edge, and the phone top bar (the installed app's header) is see-through.
 * Create's editor and Inbox drop their own desktop padding (32px and 24px) for the studio gutter, so at 1440 they
 * start at the frame edge every framed page uses (147px beside the rail, not 136 and 128). Inbox is the frame itself.
 * Dark, the top bar wears the rail's glass (R1524) once the page scrolls under it, and the status strip matches it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const ws = read("components/create/CreateWorkspace.tsx");
const inbox = read("components/inbox/InboxView.tsx");
const css = read("app/globals.css");
const glass = css.slice(css.indexOf("/* R1525: dark, the phone top bar"), css.indexOf('html[data-rail="open"] .rail {'));

describe("R1525 one desktop left edge", () => {
  test("Create's editor keeps the studio gutter at every width (no lg:px-8)", () => {
    expect(ws).toContain("px-[var(--frame-gutter)] pb-4 pt-2");
    expect(ws).toContain("motion-reduce:transition-none sm:pt-3 lg:pb-16 lg:pt-5");
    expect(ws).not.toContain("sm:pt-3 lg:px-8 lg:pb-16");
  });
  test("Inbox is on the page frame (gutter and max width), with no desktop padding of its own", () => {
    expect(inbox).toContain('<div className="page-frame flex flex-col gap-3 pt-3 lg:h-[calc(100dvh-var(--dtop-h,0px))] lg:min-h-[560px] lg:pb-5 lg:pt-5 ');
    expect(inbox).not.toContain("lg:min-h-[560px] lg:px-6");
  });
});

describe("R1525 the phone top bar wears the rail glass (dark)", () => {
  test("lifted: the rail's tint over its blur, a hairline under it; solid where blur is missing", () => {
    expect(glass.length).toBeGreaterThan(200);
    expect(glass).toContain("html.dark .mtop[data-lifted] { background-color: hsl(var(--glass-solid)); box-shadow: inset 0 -1px 0 hsl(var(--glass-border)); }");
    expect(glass).toContain("  html.dark .mtop[data-lifted] { background-color: hsl(var(--glass-bg)); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(1.5); backdrop-filter: blur(var(--glass-blur)) saturate(1.5); }");
    // the same recipe as the rail
    expect(css).toContain("html.dark .rail { background: hsl(var(--glass-bg)); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(1.5); backdrop-filter: blur(var(--glass-blur)) saturate(1.5); }");
    // the base rule (light) is still the page colour
    expect(css).toContain(".mtop[data-lifted] { background-color: hsl(var(--background)); }");
  });
  test("the fade under the bar goes in dark; it faded from a solid colour", () => {
    expect(glass).toContain("html.dark .mtop::after { display: none; }");
  });
  test("the status strip is one pane with the bar: hidden while the bar is down, the same glass once it folds; not in the Android app", () => {
    expect(glass).toContain("html.dark:not([data-app]):has(.mtop:not([data-folded])) .sa-band { visibility: hidden; }");
    expect(glass).toContain("  html.dark:not([data-app]):has(.mtop) .sa-band { background: hsl(var(--glass-bg)); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(1.5);");
    for (const line of glass.split("\n").filter((l) => l.includes(".sa-band {"))) expect(line).toContain(":not([data-app])");
  });
  test("less transparency and more contrast get the solid bar and strip back", () => {
    const reduced = glass.slice(glass.indexOf("@media (prefers-reduced-transparency: reduce) {"));
    expect(reduced).toContain("html.dark .mtop[data-lifted] { background-color: hsl(var(--background)); -webkit-backdrop-filter: none; backdrop-filter: none; }");
    expect(reduced).toContain("html.dark:not([data-app]):has(.mtop) .sa-band { background: hsl(var(--background)); -webkit-backdrop-filter: none; backdrop-filter: none; }");
    expect(glass).toContain('html.dark[data-contrast="more"] .mtop[data-lifted] { background-color: hsl(var(--background)); box-shadow: 0 1px 0 hsl(var(--border)); -webkit-backdrop-filter: none; backdrop-filter: none; }');
    expect(glass).toContain('html.dark[data-contrast="more"]:not([data-app]):has(.mtop) .sa-band { background: hsl(var(--background));');
  });
  test("the badge ring is on the unread badge only, not on the bell icon's wrapper", () => {
    expect(css).toContain('.mtop-btn > span.absolute[aria-hidden="true"] { top: 5px; right: 3px; height: 17px; min-width: 17px; font-size: 10px; box-shadow: 0 0 0 2px hsl(var(--background)); }');
    expect(css).not.toContain('.mtop-btn > span[aria-hidden="true"] {');
    expect(read("components/shell/NoticesBell.tsx")).toContain('<span aria-hidden="true" className="absolute right-1.5 top-1.5 grid');
  });
  test("sits before the 1100 liquid-glass layer and moves nothing", () => {
    expect(css.indexOf("/* R1525: dark, the phone top bar")).toBeLessThan(css.indexOf("/* ---------- 1100: Liquid glass"));
    expect(glass).not.toMatch(/transform|translate|transition/);
  });
});
