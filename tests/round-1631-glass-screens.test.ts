/** R1631: on phones and tablets the notification lists and the admin menu open as the studio menu's frosted screen. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const glass = read("components/shell/GlassScreen.tsx");
const burger = read("components/shell/MobileDrawer.tsx");
const notices = read("components/shell/NoticesBell.tsx");
const bell = read("components/admin/Bell.tsx");
const menu = read("components/admin/AdminMenu.tsx");
const constant = (s: string, name: string) => new RegExp(`const ${name} =\\s*"([^"]+)";`).exec(s)?.[1];

describe("R1631 one glass for every phone screen", () => {
  test("the rows are the studio menu's rows, word for word", () => {
    for (const k of ["ROW", "IDLE", "ON", "ICON"]) {
      expect(constant(burger, k)).toBeTruthy();
      expect(constant(glass, `GLASS_${k}`)).toBe(constant(burger, k)!);
    }
  });
  test("same layers, same column, empty glass closes it", () => {
    expect(glass).toContain("mdrawer-scrim fixed inset-0 lg:hidden");
    expect(glass).toContain("mdrawer fixed inset-0 flex flex-col");
    expect(glass).toContain("max-w-[520px]");
    expect(burger).toContain("max-w-[520px]");
    expect(glass.match(/data-glass=""/g)?.length).toBe(3);
    expect(glass).not.toMatch(/glass-strong|shadow-|bg-background/);
  });
});

describe("R1631 who uses it", () => {
  test("creator notifications: from the phone bars only; the desktop panel stays", () => {
    expect(notices).toContain('const glass = placement === "below";');
    expect(notices).toContain("{glass && (\n        <GlassScreen");
    expect(notices).toContain('className="notice-panel glass-strong fixed z-[70]');
    for (const f of ["components/shell/Nav.tsx", "components/shell/AppChrome.tsx"]) expect(read(f)).toContain('<NoticesBell placement="below"');
  });
  test("admin notifications: glass under 1024px, the panel from there up, never both", () => {
    expect(bell).toContain("const glass = useGlassWidth();");
    expect(bell).toContain("{open && !glass && pos && (");
    expect(bell).toContain("<GlassScreen open={open && glass}");
  });
  test("admin menu: both designs open the same one, with the pages the role may see", () => {
    expect(read("components/admin/AdminShell.tsx")).toContain('<AdminMenu design="classic"');
    expect(read("components/admin/AdminShell.tsx")).toContain("can(admin.role, n.area)");
    expect(read("components/admin/aurora/AuroraDrawer.tsx")).toContain('design="aurora"');
    expect(menu).toContain("<GlassScreen");
    expect(menu).toContain('action="/api/admin/logout" method="post"');
    for (const s of ["<ThemeToggle", "<ContrastToggle", "/admin/account"]) expect(menu).toContain(s);
  });
});
