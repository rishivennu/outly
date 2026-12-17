/**
 * R1500: closing a dialog after a layout pill inside it remounted left the closed dialog over the page.
 *
 * framer-motion 11.18's usePresence (used by every `layout` / `layoutId` element) registers with the nearest
 * AnimatePresence and never unregisters on unmount. The date picker's selected-day pill remounts on each pick and
 * whenever the picker view closes, so the post sheet (Schedule / Reschedule, then Back) and the calendar's Schedule
 * sheet (after changing the day) never finished their exit: an invisible layer took every click and the page stayed
 * aria-hidden until a reload. PresenceBoundary keeps a dialog's content out of its exit.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement, useContext } from "react";
import { renderToString } from "react-dom/server";
import { AnimatePresence, PresenceContext, usePresence } from "framer-motion";
import { PresenceBoundary } from "../components/shared/PresenceBoundary";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1500 PresenceBoundary", () => {
  test("inside AnimatePresence, content in the boundary has no presence parent to hold open", () => {
    const seen: { outside?: unknown; inside?: unknown; presence?: unknown } = {};
    const Outside = () => ((seen.outside = useContext(PresenceContext)), null);
    const Inside = () => ((seen.inside = useContext(PresenceContext)), (seen.presence = usePresence()), null);
    renderToString(createElement(AnimatePresence, null, createElement("div", { key: "d" }, createElement(Outside), createElement(PresenceBoundary, null, createElement(Inside)))));
    expect(seen.outside).not.toBeNull(); // the bug's precondition: without the boundary a child joins the exit
    expect(seen.inside).toBeNull();
    expect(seen.presence).toEqual([true, null]); // usePresence bails out before registering anything
  });

  test("it renders its children unchanged", () => {
    expect(renderToString(createElement(PresenceBoundary, null, createElement("b", null, "hi")))).toBe("<b>hi</b>");
  });
});

describe("R1500 the containers that held clicks", () => {
  test("PostModal: body and footer sit in the boundary; a closed modal never takes a click while it fades", () => {
    const s = read("components/posts/PostModal.tsx");
    expect(s).toContain("<PresenceBoundary>{children}</PresenceBoundary>");
    expect(s).toContain("<PresenceBoundary>{footer}</PresenceBoundary>");
    expect(s.match(/data-\[state=closed\]:pointer-events-none/g)?.length).toBe(2); // scrim and full-screen wrapper
  });
  test("Sheet (the calendar's Schedule / Move sheet): children sit in the boundary, the closed scrim lets clicks through", () => {
    const s = read("components/shared/Sheet.tsx");
    expect(s).toContain("<PresenceBoundary>{children}</PresenceBoundary>");
    expect(s).toContain("backdrop-blur-[3px] data-[state=closed]:pointer-events-none");
  });
  test("ConfirmDialog, the app menu's Appearance pill and the command menu's highlight", () => {
    expect(read("components/shared/ConfirmDialog.tsx")).toContain("<PresenceBoundary>{extra}</PresenceBoundary>");
    const app = read("components/shell/AppChrome.tsx");
    expect(app.indexOf("<PresenceBoundary>")).toBeLessThan(app.indexOf('layoutId="app-seg-pill"'));
    expect(app.indexOf("</PresenceBoundary>")).toBeGreaterThan(app.indexOf('layoutId="app-seg-pill"'));
    const cmd = read("components/ui/easy/CommandMenu.tsx");
    expect(cmd.indexOf("<PresenceBoundary>")).toBeLessThan(cmd.indexOf("layoutId={`${id}-hl`}"));
    expect(cmd.indexOf("</PresenceBoundary>")).toBeGreaterThan(cmd.indexOf("layoutId={`${id}-hl`}"));
  });
  test("the boundary wraps content, never the motion elements that carry a dialog's exit", () => {
    for (const f of ["components/posts/PostModal.tsx", "components/shared/Sheet.tsx", "components/shared/ConfirmDialog.tsx"]) {
      const s = read(f);
      expect(s.indexOf("<AnimatePresence>")).toBeLessThan(s.indexOf("<Dialog.Portal forceMount>"));
      expect(s.indexOf("<PresenceBoundary>")).toBeGreaterThan(s.indexOf("<Dialog.Content"));
    }
  });
});

describe("R1500 sweep: a dialog that animates out and holds a layout pill uses the boundary", () => {
  const walk = (d: string, out: string[] = []): string[] => {
    for (const n of readdirSync(d)) {
      const p = join(d, n).replace(/\\/g, "/");
      if (statSync(p).isDirectory()) walk(p, out);
      else if (p.endsWith(".tsx")) out.push(p);
    }
    return out;
  };
  test("AnimatePresence + a force-mounted Radix portal + layoutId in one file means PresenceBoundary is there too", () => {
    const risky = [...walk("components"), ...walk("app")].filter((f) => {
      const s = read(f);
      return s.includes("<AnimatePresence") && s.includes("<Dialog.Portal forceMount") && /layoutId=/.test(s);
    });
    // AdminShell: the pill is only on the desktop sidebar; the drawer's NavList passes no layoutId (pinned below).
    const SAFE = ["components/admin/AdminShell.tsx"];
    expect(risky.sort()).toEqual(["components/admin/AdminShell.tsx", "components/shell/AppChrome.tsx", "components/ui/easy/CommandMenu.tsx"]);
    for (const f of risky.filter((f) => !SAFE.includes(f))) expect(read(f)).toContain("<PresenceBoundary>");
    const admin = read("components/admin/AdminShell.tsx");
    const drawer = admin.slice(admin.indexOf("<Dialog.Portal forceMount>"), admin.lastIndexOf("</Dialog.Portal>"));
    expect(drawer).toContain("<NavList role={admin.role} path={navPath} badges={badges} onNavigate={() => setOpen(false)} />");
    expect(drawer).not.toContain("layoutId");
  });
  test("the date picker still has its remounting pill, and both places it opens in are covered", () => {
    expect(read("components/shared/DateTimePicker.tsx")).toContain('layoutId="dtp-day-pill"');
    expect(read("components/calendar/MoveDialog.tsx")).toContain('import { Sheet } from "@/components/shared/Sheet"');
    expect(read("components/posts/PostSheet.tsx")).toContain("<PostModal");
  });
});
