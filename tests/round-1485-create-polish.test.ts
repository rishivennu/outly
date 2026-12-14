/** R1485: Create's Everywhere step and the bars pinned over the floating dock. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");

describe("dock", () => {
  test("every bar pinned to a studio page's foot sits over the dock on desktop", () => {
    expect(src("lib/nav-config.ts")).toContain('export const DOCK_BAR_LIFT = "lg:[[data-nav=dock]_&]:bottom-[calc(max(16px,var(--sa-b))+80px)]";');
    for (const f of ["components/create/ActionBar.tsx", "components/create/BulkPostsPlanner.tsx", "components/create/BulkPlanner.tsx", "components/content/ContentLibrary.tsx"]) {
      const s = src(f);
      expect(s).toContain('import { DOCK_BAR_LIFT } from "@/lib/nav-config";');
      expect(s.match(/DOCK_BAR_LIFT/g)?.length).toBe(2); // the import and the bar's class
    }
  });
});

describe("editor", () => {
  const s = src("components/create/PlatformDeck.tsx");
  test("a group's summary shows only while folded", () => {
    expect(s).toContain(") : p.summary && !p.open ? (");
  });
  test("a caption-only group names the field once; the label stays for screen readers", () => {
    expect(s).toContain('<span className={f.title ? undefined : "sr-only"}>{f.body.label}</span> <Counter value={bodyLen} max={f.body.limit} />');
    expect(s).toContain('<span className="sr-only">Hashtags</span>');
  });
});

describe("previews", () => {
  const s = src("components/create/Previews.tsx");
  test("Instagram folds the caption into one paragraph, so no lone ellipsis line", () => {
    expect(s).toContain('const folded = caption.replace(/\\s*\\n\\s*/g, " ").trim();');
    expect(s).toContain("<Rich text={more ? caption : folded}");
    expect(s).toContain('{more ? "less" : "more"}');
    expect(s).toContain('aria-expanded={more} className="text-[12px] font-medium text-white/75"');
  });
  test("caption cards close up blank lines while folded", () => {
    const c = src("components/create/CaptionCards.tsx");
    expect(c).toContain('const shown = full ? body : body.replace(/\\n\\s*\\n/g, "\\n").trim();');
    expect(c).toContain("{shown}");
  });
  test("a profile picture that fails to load falls back to the initial", () => {
    expect(s).toContain("onError={() => setFailed(src)}");
  });
});
