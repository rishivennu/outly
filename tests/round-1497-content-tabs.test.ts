/**
 * R1497: Posts, Media Library and Content Vault are three tabs under the heading of each Content page, instead of
 * two small links under the Content header and a back link on the other two. Real links with aria-current, the
 * same band and bar on every tab (and in their loaders), Repeats while its switch is on, and the vault tab reopens
 * the view you left.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { activeContentTab, CONTENT_TABS, contentTabs, VAULT_VIEW, vaultViewHref } from "../lib/content-tabs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1497 which tab a page is", () => {
  test("three tabs in order, Repeats only with its switch on", () => {
    expect(contentTabs(false).map((t) => [t.id, t.label, t.href])).toEqual([
      ["posts", "Posts", "/content"],
      ["library", "Media Library", "/content/library"],
      ["vault", "Content Vault", "/content/vault"],
    ]);
    expect(contentTabs(true).map((t) => t.id)).toEqual(["posts", "library", "vault", "repeats"]);
    expect(CONTENT_TABS.find((t) => t.id === "repeats")?.href).toBe("/content/repeats");
  });
  test("a path and anything under it, Posts only for /content itself", () => {
    const cases: [string | null | undefined, string | null][] = [
      ["/content", "posts"],
      ["/content/", "posts"],
      ["/content?filter=draft", "posts"],
      ["/content/library", "library"],
      ["/content/library/", "library"],
      ["/content/vault", "vault"],
      ["/content/vault?item=abc&filter=imported", "vault"],
      ["/content/vault/anything", "vault"],
      ["/content/repeats", "repeats"],
      ["/content/vaulted", null],
      ["/contents", null],
      ["/home", null],
      ["/", null],
      ["", null],
      [null, null],
      [undefined, null],
    ];
    for (const [p, want] of cases) expect([p, activeContentTab(p)]).toEqual([p, want]);
  });
});

describe("R1497 the vault tab reopens the view you left", () => {
  test("keeps the list's own parameters, never an open item or a page offset", () => {
    expect(vaultViewHref("filter=imported&accounts=a1,b2&item=xyz&offset=48")).toBe("/content/vault?filter=imported&accounts=a1%2Cb2");
    expect(vaultViewHref("?sort=performance&q=launch+day&platform=youtube&from=2026-01-01&to=2026-02-01")).toBe("/content/vault?sort=performance&q=launch+day&platform=youtube&from=2026-01-01&to=2026-02-01");
    expect(vaultViewHref("item=only")).toBeNull();
    expect(vaultViewHref("evil=1&next=https://example.com")).toBeNull();
  });
  test("anything else is the plain link", () => {
    for (const v of ["", null, undefined, 42, { filter: "x" }, ["filter=x"], "filter=" + "x".repeat(2000)]) expect(vaultViewHref(v)).toBeNull();
    expect(vaultViewHref(`q=${"y".repeat(500)}`)).toBe(`/content/vault?q=${"y".repeat(300)}`);
    expect(vaultViewHref("filter=imported")?.startsWith("/content/vault?")).toBe(true);
  });
  test("the vault writes it and the tab reads it, under one key, after hydration", () => {
    expect(VAULT_VIEW).toBe("content-vault");
    const vault = read("components/content/vault/ContentVault.tsx");
    expect(vault).toContain("const mem = tabKey(who, VAULT_VIEW);");
    expect(vault).toContain("if (mem) writeTab(mem, key);");
    const tabs = read("components/content/ContentTabs.tsx");
    expect(tabs).toContain("vaultViewHref(readTab(key))");
    expect(tabs).toContain("const [vault, setVault] = useState<string | null>(null);");
  });
});

describe("R1497 the tab bar", () => {
  const tabs = read("components/content/ContentTabs.tsx");
  test("real links in a labelled nav, the open one marked for screen readers", () => {
    expect(tabs).toContain('<nav aria-label="Content sections" data-content-tabs');
    expect(tabs).toContain('aria-current={on ? "page" : undefined}');
    expect(tabs).toContain("<Link");
    expect(tabs).toContain("const active = activeContentTab(pathname);");
    expect(tabs).not.toContain('role="tab"');
  });
  test("lime with deep green ink when open, 44px targets, a focus ring, sideways scroll on a phone", () => {
    expect(tabs).toContain("bg-[#B5FF00] text-[#173A24]");
    expect(tabs).toContain("h-11");
    expect(tabs).toContain("focus-visible:outline-2");
    expect(tabs).toContain("scrollbar-none flex w-full gap-1 overflow-x-auto");
    expect(tabs).toContain("motion-reduce:transition-none");
    // The ring stays inside the track's padding, so the sideways scroll never clips it; the open tab is scrolled into view.
    expect(tabs).toContain("focus-visible:outline-offset-0");
    expect(tabs).toContain(`useEffect(() => reveal(track.current, track.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? null), [active, tabs.length]);`);
    expect(tabs).toContain("onFocus={(e) => reveal(track.current, e.currentTarget)}");
    expect(tabs).toContain("if (!track || !tab || track.scrollWidth <= track.clientWidth) return;");
  });
  test("the deep green reads on the lime at well over 4.5:1", () => {
    const lum = (hex: string) => {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (lum("B5FF00") + 0.05) / (lum("173A24") + 0.05);
    expect(ratio).toBeGreaterThan(10);
  });
  test("drawn still in a loader: the same bar, hidden from screen readers and not clickable", () => {
    const still = tabs.slice(tabs.indexOf("if (still)"), tabs.indexOf('<nav aria-label="Content sections"'));
    expect(still).toContain('aria-hidden="true"');
    expect(still).toContain("<span key={t.id}");
    expect(still).not.toContain("<Link");
  });
  test("right under the heading, on one band shared by every tab", () => {
    const band = tabs.slice(tabs.indexOf("export function ContentHeader"));
    expect(band.indexOf("<h1 ")).toBeGreaterThan(-1);
    expect(band.indexOf("<ContentTabs ")).toBeGreaterThan(band.indexOf("</h1>"));
    expect(band.indexOf("{children}")).toBeGreaterThan(band.indexOf("<ContentTabs "));
  });
});

describe("R1497 every Content page opens on the tabs", () => {
  test("Posts, Media Library (both states), Content Vault and Repeats use the shared band", () => {
    const posts = read("components/content/ContentLibrary.tsx");
    // R1504: the page's lines come in as `lede` (between the heading and the tabs).
    expect(posts).toContain('<ContentHeader\n        eyebrow="Content"\n        title="Everything you\'ve made."\n        lede={');
    const lib = read("components/content/MediaLibrary.tsx");
    expect(lib).toContain('<ContentHeader\n          eyebrow="Media library"\n          title="Not on this plan yet."\n          lede={');
    expect(lib).toContain('<ContentHeader\n        eyebrow="Media library"\n        title="Every file, ready to use again."\n        lede={');
    expect(read("components/content/vault/ContentVault.tsx")).toContain('<ContentHeader\n        eyebrow="Content Vault"\n        title="Everything you posted, in one place."\n        lede={');
    expect(read("components/recycle/RepeatsView.tsx")).toContain('<ContentHeader\n        eyebrow="Content"\n        title="Repeats"\n        lede={');
  });
  test("the old links are gone: no small links under the Content header, no back links", () => {
    const posts = read("components/content/ContentLibrary.tsx");
    for (const s of ["data-library-link", "data-vault-link", "data-repeats-link", "Open the media library", 'href="/content/library"', 'href="/content/vault"']) expect([s, posts.includes(s)]).toEqual([s, false]);
    for (const f of ["components/content/MediaLibrary.tsx", "components/content/vault/ContentVault.tsx"]) {
      const s = read(f);
      expect([f, s.includes("ArrowLeft"), s.includes('<Link href="/content" ')]).toEqual([f, false, false]);
    }
  });
  test("Make something new, the status filter, search and sync stay on Posts", () => {
    const posts = read("components/content/ContentLibrary.tsx");
    for (const s of ["Make something new", 'aria-label="Filter by status"', "Search your content", "<CardWall"]) expect([s, posts.includes(s)]).toEqual([s, true]);
    expect(posts.indexOf("</ContentHeader>")).toBeLessThan(posts.indexOf('aria-label="Filter by status"'));
  });
  test("each loader draws the tabs where the page will", () => {
    for (const f of ["app/(studio)/content/loading.tsx", "app/(studio)/content/library/loading.tsx", "app/(studio)/content/vault/loading.tsx"]) {
      const s = read(f);
      expect([f, s.includes('tabs={<ContentTabs still className="mt-4" />}'), s.includes('shape="grid"')]).toEqual([f, true, true]);
    }
    const sk = read("components/shared/RouteSkeleton.tsx");
    expect(sk).toContain("<Shape shape={shape} tabs={tabs} longTitle={longTitle} />");
    // The two pages whose title wraps on a phone say so, so their loader draws the second line.
    for (const f of ["app/(studio)/content/library/loading.tsx", "app/(studio)/content/vault/loading.tsx"]) expect(read(f), f).toContain(" longTitle />");
    expect(read("app/(studio)/content/loading.tsx")).not.toContain("longTitle");
    expect(read("components/content/ContentTabs.tsx")).toContain('<ContentTabs className="relative mt-4" />');
  });
  test("the routes and their pages are the ones that were there: no second copy of either library", () => {
    expect(read("app/(studio)/content/library/page.tsx")).toContain("<MediaLibrary initial={view} blocked={blocked} />");
    expect(read("app/(studio)/content/vault/page.tsx")).toMatch(/<ContentVault\s+initial=\{list\}/);
    expect(read("components/shell/CommandPalette.tsx")).toContain('href: "/content/library"');
  });
});
