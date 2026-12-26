import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// R1400: the phone menu lists Intelligence and Profile Review, after Content, on the web and in the Android app.
const APP = join(import.meta.dir, "../../../outlly-compose/app/src/main/java/com/outlly/app/ui/shell/AppMoreSheet.kt");

describe("R1400 phone menu lists Intelligence", () => {
  test("web drawer: Content, Intelligence, Profile Review, Approvals, for owners and teammates", async () => {
    const { drawerItems } = await import("../components/shell/MobileDrawer");
    for (const teammate of [false, true]) {
      const hrefs = drawerItems(teammate).map((i) => i.href);
      // R1587: the Clipper comes first now; the R1400 order follows it.
      expect(hrefs.slice(0, 5)).toEqual(["/clipper", "/content", "/intelligence", "/profile-review", "/approvals"]);
    }
    const labels = drawerItems(false).map((i) => i.label);
    expect(labels).toContain("Intelligence");
    expect(labels).toContain("Profile Review");
  });
  test.skipIf(!existsSync(APP))("app drawer has the same rows in the same order", () => {
    const kt = readFileSync(APP, "utf8");
    const rows = ['DrawerItem(Content(), "Content"', 'DrawerItem(Intelligence(), "Intelligence", Lucide.Sparkles)', 'DrawerItem(ProfileReview, "Profile Review", Lucide.Activity)', 'DrawerItem(Approvals, "Approvals"'];
    let at = -1;
    for (const r of rows) {
      const i = kt.indexOf(r);
      expect(i).toBeGreaterThan(at);
      at = i;
    }
  });
});
