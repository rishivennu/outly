import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { accountItems, studioItems } from "../components/shell/nav-items";
import { TAB_PAGES } from "../lib/client/tab-bar";

// R1587: the Shorts Clipper was in the sidebar but not in the phone menu or the installed app's sheet.
const src = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
const ALL = { autoReplies: true, live: true, editor: true };

describe("R1587 Clipper on phones", () => {
  test("phone menu lists the Clipper first, for owners and teammates, on every page", async () => {
    const { drawerItems } = await import("../components/shell/MobileDrawer");
    for (const teammate of [false, true]) {
      expect(drawerItems(teammate)[0]).toMatchObject({ href: "/clipper", label: "Clipper" });
      const hidden = drawerItems(teammate, true).map((i) => i.href);
      expect(hidden.indexOf("/clipper")).toBe(TAB_PAGES.length);
    }
  });
  test("every sidebar page is one tap away on a phone", async () => {
    const { drawerItems } = await import("../components/shell/MobileDrawer");
    for (const gates of [ALL, { autoReplies: false }]) {
      const phone = new Set([...TAB_PAGES, ...drawerItems(false, false, gates).map((i) => i.href), ...accountItems(false).more.map((i) => i.href)]);
      for (const m of studioItems(gates)) expect(phone.has(m.href)).toBe(true);
    }
  });
  test("the app's account sheet lists the Clipper before Content", () => {
    const s = src("components/shell/AppChrome.tsx");
    const clip = s.indexOf('{ href: "/clipper", label: "Clipper", icon: Scissors');
    expect(clip).toBeGreaterThan(-1);
    expect(clip).toBeLessThan(s.indexOf('{ href: "/content", label: "Content"'));
    expect(s).toMatch(/import \{[^}]*\bScissors\b[^}]*\} from "lucide-react"/);
  });
});
