/**
 * R1502: three Content Vault and rail fixes.
 * 1. The account switcher is pills, all on screen at once: platforms on top (All accounts, then one per platform),
 *    that platform's profiles under them. A platform pill shows its accounts; a profile pill narrows to that one and
 *    more taps add or take one away; the last one off goes back to the whole platform.
 * 2. A vault item opens in the centred post window (PostModal, wide), not the side panel.
 * 3. The rail's logo sits on a solid black disc with the lime rocket in both themes.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Platform } from "../lib/domain";
import { pickLabel, scopeIds, scopeOf, tapPlatform, tapProfile, tickerWord, wholeScope, type PickAccount } from "../lib/vault/view";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const acct = (id: string, platform: Platform, over: Partial<PickAccount> = {}): PickAccount => ({ id, platform, username: id, displayName: null, state: "connected", mock: false, importable: true, note: "", sync: null, ...over });
const ACCTS = [acct("ig1", "instagram", { displayName: "Studio" }), acct("ig2", "instagram"), acct("yt", "youtube"), acct("li", "linkedin")];

describe("ticker rules", () => {
  test("a platform pill shows every account on it; All shows every account", () => {
    expect(scopeIds("instagram", ACCTS)).toEqual(["ig1", "ig2"]);
    expect(scopeIds(null, ACCTS)).toEqual(["ig1", "ig2", "yt", "li"]);
    expect(tapPlatform("instagram", ACCTS)).toEqual(["ig1", "ig2"]);
    expect(tapPlatform("youtube", ACCTS)).toEqual(["yt"]);
    expect(tapPlatform(null, ACCTS)).toBeNull();
    // One platform only: its pill is every account, so the pick stays "all".
    const solo = [acct("a", "instagram"), acct("b", "instagram")];
    expect(tapPlatform("instagram", solo)).toBeNull();
  });

  test("from the whole view a profile pill shows only that one; more taps add or take one away", () => {
    let p = tapProfile(null, null, "yt", ACCTS);
    expect(p).toEqual(["yt"]);
    p = tapProfile(p, null, "ig1", ACCTS);
    expect(p).toEqual(["ig1", "yt"]);
    p = tapProfile(p, null, "yt", ACCTS);
    expect(p).toEqual(["ig1"]);
    // The last one off goes back to every account.
    expect(tapProfile(p, null, "ig1", ACCTS)).toBeNull();
    // Picking every profile one by one is All again.
    expect(tapProfile(["ig1", "ig2", "yt"], null, "li", ACCTS)).toBeNull();
  });

  test("inside a platform pill: one profile, then back to the whole platform", () => {
    const ig = tapPlatform("instagram", ACCTS);
    expect(wholeScope(ig, "instagram", ACCTS)).toBe(true);
    const one = tapProfile(ig, "instagram", "ig2", ACCTS);
    expect(one).toEqual(["ig2"]);
    expect(wholeScope(one, "instagram", ACCTS)).toBe(false);
    expect(tapProfile(one, "instagram", "ig2", ACCTS)).toEqual(["ig1", "ig2"]);
    // Picking both by hand is the whole platform again: no profile pill pressed.
    const both = tapProfile(one, "instagram", "ig1", ACCTS);
    expect(both).toEqual(["ig1", "ig2"]);
    expect(wholeScope(both, "instagram", ACCTS)).toBe(true);
  });

  test("a link's pick opens on the right platform pill", () => {
    expect(scopeOf(null, ACCTS)).toBeNull();
    expect(scopeOf([], ACCTS)).toBeNull();
    expect(scopeOf(["ig1", "ig2"], ACCTS)).toBe("instagram");
    expect(scopeOf(["ig2"], ACCTS)).toBe("instagram");
    expect(scopeOf(["ig1", "yt"], ACCTS)).toBeNull();
    expect(scopeOf(["a"], [acct("a", "instagram"), acct("b", "instagram")])).toBeNull();
  });

  test("the status line says how many accounts are showing", () => {
    expect(tickerWord(null, null, ACCTS)).toBe("Showing all 4 accounts");
    expect(tickerWord(["ig1", "ig2"], "instagram", ACCTS)).toBe("Showing all 2 Instagram accounts");
    expect(tickerWord(["yt"], "youtube", ACCTS)).toBe("Showing your YouTube account");
    expect(tickerWord(["ig2"], "instagram", ACCTS)).toBe("Showing 1 of 2 Instagram accounts");
    expect(tickerWord(["ig1", "yt"], null, ACCTS)).toBe("Showing 2 of 4 accounts");
    // The page's own count line still names the pick.
    expect(pickLabel(["ig1"], ACCTS)).toBe("Studio");
  });
});

describe("the switcher is pills", () => {
  const sw = read("components/content/vault/AccountSwitcher.tsx");
  const main = read("components/content/vault/ContentVault.tsx");

  test("no dropdown, no sheet, no checkboxes: buttons that say when they are on", () => {
    expect(sw).not.toContain("@radix-ui/react-popover");
    expect(sw).not.toContain("Sheet");
    expect(sw).not.toContain('type="checkbox"');
    expect(sw.match(/aria-pressed=\{/g)?.length).toBe(3);
    expect(sw).toContain('const PILL = cn("inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full text-sm transition-colors", FOCUS);');
  });

  test("platforms on top, that platform's profiles under them; one platform is a single row", () => {
    expect(sw).toContain('<div role="group" aria-label="Platforms" className={ROW}>');
    expect(sw).toContain('const shown = sc ? accounts.filter((a) => a.platform === sc) : groups.flatMap((g) => g.accounts);');
    expect(sw).toContain("{groups.length < 2 && allPill}");
    expect(sw).toContain("if (accounts.length < 2) return null;");
    expect(sw).toContain("onClick={() => onPick(tapProfile(pick, sc, a.id, accounts))}");
    // Each profile pill is named in full for a screen reader, with its platform and any state word.
    expect(sw).toContain("aria-label={`${nm}, ${handleOf(a)} on ${PLATFORM_META[a.platform].name}${word ? `, ${word}` : \"\"}`}");
    expect(sw).toMatch(/<p role="status" aria-live="polite"[^>]*>\n\s+\{tickerWord\(pick, sc, accounts\)\}/);
  });

  test("a pick from outside that leaves the platform that is on moves the pills with it", () => {
    expect(sw).toContain("(fits(scope) ? scope : scopeOf(pick, accounts))");
  });

  test("Clear filters from the page resets the pills to All", () => {
    expect(sw).toContain("if (!pick || !pick.length) setScope(null);");
    expect(main).toContain('<div className="mt-8">\n        <AccountSwitcher accounts={accounts} pick={pick} onPick={setPick} />\n      </div>');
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
  test("a solid black disc and the lime rocket in both themes", () => {
    const rail = read("components/shell/PulseRail.tsx");
    const css = read("app/globals.css");
    expect(rail).toContain('<span className="rail-disc">\n                  <OutllyLogoIcon size={22} tone="dark" />');
    const disc = css.match(/\n\.rail-disc \{[^}]*\}/)?.[0] ?? "";
    expect(disc).toContain("background: #000;");
    expect(disc).not.toContain("var(--foreground)");
    expect(css).toMatch(/\n\.rail-logo:hover \.rail-disc \{ box-shadow: [^}]*\}/);
    expect(css).not.toMatch(/\.rail-logo:hover \.rail-disc \{ background/);
  });
});
