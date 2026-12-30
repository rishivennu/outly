/**
 * R1502: three Content Vault and rail fixes.
 * 1. The account switcher keeps every account on screen. R1624: it is the studio's one profiles bar, whose rules are
 *    lib/accounts-bar-core.ts; the vault's pick stays null for every account.
 * 2. A vault item opens in the centred post window (PostModal, wide), not the side panel.
 * 3. The rail's logo sits on a solid black disc with the lime rocket in both themes.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Platform } from "../lib/domain";
import { tapAdd, tapOnly, tapPlatform } from "../lib/accounts-bar-core";
import { pickLabel, type PickAccount } from "../lib/vault/view";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const acct = (id: string, platform: Platform, over: Partial<PickAccount> = {}): PickAccount => ({ id, platform, username: id, displayName: null, state: "connected", mock: false, importable: true, note: "", sync: null, ...over });
const ACCTS = [acct("ig1", "instagram", { displayName: "Studio" }), acct("ig2", "instagram"), acct("yt", "youtube"), acct("li", "linkedin")];

describe("the vault's accounts in the profiles bar", () => {
  test("a platform is every account on it; one platform only is every account", () => {
    expect(tapPlatform([], "instagram", ACCTS)).toEqual(["ig1", "ig2"]);
    expect(tapPlatform(["ig1", "ig2"], "instagram", ACCTS)).toEqual([]);
    expect(tapPlatform([], "instagram", ACCTS.slice(0, 2))).toEqual([]);
  });

  test("a tap shows only that account and again shows every one; adding every account is every one too", () => {
    expect(tapOnly([], "yt", ACCTS)).toEqual(["yt"]);
    expect(tapOnly(["yt"], "yt", ACCTS)).toEqual([]);
    expect(tapAdd(["yt"], "ig1", ACCTS)).toEqual(["ig1", "yt"]);
    expect(tapAdd(["ig1", "yt"], "yt", ACCTS)).toEqual(["ig1"]);
    expect(tapAdd(["ig1", "ig2", "yt"], "li", ACCTS)).toEqual([]);
    // The page's own count line still names the pick.
    expect(pickLabel(["ig1"], ACCTS)).toBe("Studio");
  });
});

describe("the switcher is the profiles bar", () => {
  const sw = read("components/content/vault/AccountSwitcher.tsx");
  const main = read("components/content/vault/ContentVault.tsx");

  test("no picker of its own, and no pick is null, the vault's word for every account", () => {
    for (const s of ["@radix-ui/react-popover", "Sheet", 'type="checkbox"', "<button"]) expect(sw).not.toContain(s);
    expect(sw).toContain('import { ProfilesBar } from "@/components/accounts/ProfilesBar";');
    expect(sw).toContain("onPick={(next) => onPick(next.length ? next : null)}");
    expect(sw).toContain('label="Profiles in the vault"');
  });

  test("accounts that were disconnected or removed stay and say so; an ended sign-in has its Reconnect", () => {
    expect(sw).toContain("issue: b.issue ?? (a.mock ? null : stateWord(a))");
    expect(sw).toContain('reconnectItems(rows, "/content/vault",');
    expect(main).toContain('<div className="mt-5">\n        <AccountSwitcher accounts={accounts} pick={pick} onPick={setPick} />\n      </div>');
    expect(main).not.toContain("Show all accounts");
  });
});

describe("the item opens in the centred window", () => {
  const det = read("components/content/vault/VaultDetail.tsx");
  const modal = read("components/posts/PostModal.tsx");

  test("PostModal, wide, with the item's kind as its icon and its status beside the title", () => {
    expect(det).not.toContain("Sheet");
    expect(det).toContain('import { PostModal } from "@/components/posts/PostModal";');
    expect(det).toContain('width="lg"');
    expect(det).toContain("icon={<Icon />}");
    expect(det).toContain("badge={status ? <VaultBadge label={status.label} tone={status.tone} /> : undefined}");
    expect(modal).toContain('width === "lg" ? "sm:max-w-[880px]" : "sm:max-w-[720px]"');
    expect(modal).toContain("fixed inset-0 flex items-center justify-center");
  });

  test("two columns from 768px: picture and facts left, actions and history right", () => {
    expect(det).toContain('className="grid gap-6 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] md:items-start md:gap-8"');
    const about = det.indexOf("data-vault-detail-about");
    const actions = det.indexOf("data-vault-detail-actions");
    expect(about).toBeGreaterThan(0);
    expect(actions).toBeGreaterThan(about);
    for (const id of ['id="vault-download"', 'id="vault-republish"', 'aria-labelledby="vault-history-h"', "I own this content"]) expect(det.indexOf(id)).toBeGreaterThan(actions);
    expect(det.indexOf('aria-label="About this item"')).toBeLessThan(actions);
  });

  test("the date reads once, with its year and time", () => {
    const main = read("components/content/vault/ContentVault.tsx");
    expect(main).toContain('const stamp = useCallback((iso: string) => fmt(iso, tz, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }), [tz]);');
    expect(main).toContain("day={day} time={stamp} />");
    expect(det).toContain("{DATE_WORD[item.dateKind]} {time(item.date)}");
  });

  test("closing keeps what is on screen while the window fades out", () => {
    expect(det).toContain("    if (!itemKey) return;\n    setDetail(null);");
    expect(det).toContain("    setRepError(null);\n    void load(itemKey);\n");
  });
});

describe("rail logo", () => {
  // R1524 replaced the black disc with the bare rocket on the glass (tests/round-1524-rail-glass.test.ts).
  test("the rail logo keeps its 44px slot", () => {
    const css = read("app/globals.css");
    const disc = css.match(/\n\.rail-disc \{[^}]*\}/)?.[0] ?? "";
    expect(disc).toContain("width: 44px; height: 44px;");
    expect(disc).toContain("background: transparent;");
  });
});
