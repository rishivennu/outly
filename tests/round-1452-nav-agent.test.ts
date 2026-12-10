/**
 * R1452: the public nav links to the Outlly Agent page (/features/agent).
 * One more item in the water pill (after Features), the same link in the phone drawer, and spacing rules for the
 * case where all eight items show (Resources and Workshops switched on), so the row still fits a 1280px screen.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NAV } from "@/components/marketing/LiquidNav";
import { AGENT_PAGE } from "@/lib/marketing/agent-page";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const nav = read("components/marketing/LiquidNav.tsx");
const css = read("app/globals.css");
const block = css.slice(css.indexOf("/* R1307 liquid nav"), css.indexOf("/* end R1307 liquid nav */"));

describe("R1452 Agent in the public nav", () => {
  test("one item, after Features, pointing at the public agent page", () => {
    const i = NAV.findIndex((n) => n.label === "Agent");
    expect(i).toBe(3);
    expect(NAV[i - 1].label).toBe("Features");
    expect(NAV[i].href).toBe(AGENT_PAGE.path);
    expect(NAV[i].href).toBe("/features/agent");
    expect(NAV.filter((n) => n.href === "/features/agent")).toHaveLength(1);
    expect(NAV).toHaveLength(8);
    // a page, not a landing section: no anchor to follow on scroll, and no admin switch hides it
    expect(NAV[i].sec).toBeUndefined();
    expect(NAV[i].gate).toBeUndefined();
    expect(NAV[i].icon).toBeTruthy();
    expect(NAV[i].fx).toBe("wave");
    expect(nav).toMatch(/import \{[^}]*\bBot\b[^}]*\} from "lucide-react";/);
    expect(nav).toContain("icon: ico(Bot)");
  });
  test("it lights up on the agent page only", () => {
    const r = NAV[3].routes!;
    expect(r.test("/features/agent")).toBe(true);
    expect(r.test("/features/agent/")).toBe(true);
    for (const p of ["/", "/features", "/features/agents", "/agent", "/help", "/contact"]) expect(r.test(p)).toBe(false);
    // no other item claims the agent page, so the active item there is Agent
    expect(NAV.filter((n) => n.routes?.test("/features/agent")).map((n) => n.label)).toEqual(["Agent"]);
  });
  test("the phone drawer and the desktop pill read the same list", () => {
    expect(nav).toContain("<LiquidNavbar items={items} active={current}");
    expect(nav).toContain("{items.map((it, i) => (");
  });
  test("the header says how many items show, and eight get their own spacing", () => {
    expect(nav).toContain("data-items={items.length}");
    expect(block).toContain("/* R1452: an eighth item (Agent).");
    expect(block).toContain('html .lnav[data-items="8"] > div { max-width: 1300px; }');
    expect(block).toContain('html .lnav[data-items="8"] .nimbus-nav .nimbus-item { padding: 0 10px; gap: 6px; font-size: 13px; }');
    expect(block).toContain("@media (min-width: 1280px) and (max-width: 1365px) {");
    expect(block).toContain('html .lnav[data-items="8"] .nimbus-nav .nimbus-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }');
    // the new rules come after the general ones they override, and seven or fewer items keep those
    expect(block.indexOf('html .lnav[data-items="8"]')).toBeGreaterThan(block.indexOf("@media (min-width: 1280px) and (max-width: 1535px) {"));
    expect(block).toContain("@media (min-width: 1280px) and (max-width: 1535px) {\n  html .lnav .nimbus-nav .nimbus-item { padding: 0 10px; gap: 6px; font-size: 13px; }\n}");
    expect(block).not.toMatch(/data-items="[0-79]"/);
  });
  test("the verbatim Nimbus file is untouched by this round", () => {
    const nimbus = read("components/ui/liquid-glass-navbar.tsx");
    expect(nimbus).not.toContain("R1452");
    expect(nimbus).not.toContain("data-items");
    expect(nimbus).not.toContain('"Agent"'); // the label lives in the wrapper (the file itself reads navigator.userAgent)
    expect(nimbus).not.toContain("/features/agent");
  });
});
