/*
 * R1379: a clock time printed while React hydrates the server HTML.
 *
 * The server runs in UTC and cannot know the reader's time zone. Four admin pages printed "Last refreshed 08:47 AM"
 * or "Live: updated 08:46:14 AM" into the server HTML with the server's clock; the browser's first render said
 * "02:17 PM". React treats that as a broken page: it throws the server HTML of the whole page body away and builds
 * it again in the browser (error 418), on every load of Overview, Users, Waitlist and AI Intelligence Management.
 *
 *  - components/admin/LocalTime.tsx prints a placeholder in the server HTML and in the render that hydrates it,
 *    and the reader's own time from the next render on.
 *  - RefreshButton and LiveGlobeCard print their time through it.
 *  - Every other date or time in the admin console names its time zone, so server and browser agree by design.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { LocalTime } from "../components/admin/LocalTime";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
function walk(dir: string, out: string[] = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n).replace(/\\/g, "/");
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(p)) out.push(p);
  }
  return out;
}

describe("R1379: clock times never disagree with the server HTML", () => {
  test("the server HTML carries the placeholder, never a time", () => {
    const at = new Date("2026-12-05T08:47:14Z");
    expect(renderToString(createElement(LocalTime, { at }))).toBe("just now");
    expect(renderToString(createElement(LocalTime, { at, seconds: true, until: "earlier" }))).toBe("earlier");
    expect(renderToString(createElement(LocalTime, { at: new Date("nope") }))).toBe("just now");
  });

  test("LocalTime tells the hydrating render apart from one made in the browser", () => {
    const s = read("components/admin/LocalTime.tsx");
    expect(s.startsWith('"use client";')).toBe(true);
    // Server snapshot false, browser snapshot true: React hydrates with the first and re-renders with the second.
    expect(s).toContain("useSyncExternalStore(never, () => true, () => false)");
    expect(s).toContain("if (!inBrowser || Number.isNaN(at.getTime())) return <>{until}</>;");
  });

  test("RefreshButton prints its time through LocalTime, outside the announced region", () => {
    const s = read("components/admin/RefreshButton.tsx");
    expect(s).toContain('import { LocalTime } from "./LocalTime";');
    expect(s).toContain("Last refreshed <LocalTime at={last} />");
    expect(s).not.toContain("toLocaleTimeString");
    // The time swaps in once on every load. Inside the live region a screen reader would read it out each time.
    const live = s.slice(s.indexOf('<span aria-live="polite">'), s.indexOf("{!msg && ("));
    expect(live).toContain("{msg && (");
    expect(live).not.toContain("LocalTime");
  });

  test("the live globe prints its time through LocalTime; only the stale line, made in the browser, formats its own", () => {
    const s = read("components/admin/live/LiveGlobeCard.tsx");
    expect(s).toContain('import { LocalTime } from "@/components/admin/LocalTime";');
    expect(s).toContain("<>Live: updated <LocalTime at={updated} seconds /> ");
    expect(s.split("hhmmss(updated)").length - 1).toBe(1);
    expect(s).toContain("Showing figures from {hhmmss(updated)}, not live.");
  });

  test("every other date or time in the admin console names its time zone", () => {
    const own = (f: string, line: string) => f === "components/admin/LocalTime.tsx" || (f === "components/admin/live/LiveGlobeCard.tsx" && line.startsWith("const hhmmss = "));
    const bad: string[] = [];
    for (const f of [...walk("components/admin"), ...walk("app/admin")]) {
      read(f)
        .split("\n")
        .forEach((line, i) => {
          const dateCall = /toLocale(Time|Date)String\(/.test(line) || (/toLocaleString\(/.test(line) && /dateStyle|timeStyle|hour:|minute:|weekday:|month:|year:/.test(line));
          if (dateCall && !line.includes("timeZone") && !own(f, line.trim())) bad.push(`${f}:${i + 1}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
