/**
 * R1497: the Content section's destinations, drawn as one tab bar under each page's heading (components/content/
 * ContentTabs): Posts, Media Library and Content Vault, plus Repeats while automatic reposting is switched on.
 * Plain data and functions, so the rules are tested without a browser.
 */
export type ContentTabId = "posts" | "library" | "vault" | "repeats";
export type ContentTab = { id: ContentTabId; label: string; href: string };

export const CONTENT_TABS: readonly ContentTab[] = [
  { id: "posts", label: "Posts", href: "/content" },
  { id: "library", label: "Media Library", href: "/content/library" },
  { id: "vault", label: "Content Vault", href: "/content/vault" },
  { id: "repeats", label: "Repeats", href: "/content/repeats" },
];

/** The tabs to show. Repeats only while its switch is on: with it off the page is a 404. */
export const contentTabs = (repeats: boolean) => CONTENT_TABS.filter((t) => t.id !== "repeats" || repeats);

/** The tab a path belongs to: a section's page or anything under it, Posts for /content itself, null elsewhere. */
export function activeContentTab(pathname: string | null | undefined): ContentTabId | null {
  const p = (pathname ?? "").split(/[?#]/)[0].replace(/\/+$/, "");
  if (p === "/content") return "posts";
  for (const t of CONTENT_TABS) if (t.id !== "posts" && (p === t.href || p.startsWith(`${t.href}/`))) return t.id;
  return null;
}

/** The vault keeps the view you left under this tab-memory key (lib/client/tab-state), per account and profile. */
export const VAULT_VIEW = "content-vault";
const VAULT_KEYS = ["filter", "sort", "q", "accounts", "platform", "from", "to"] as const;

/**
 * The Content Vault link that reopens the view you left: its filters, sort, search and accounts (what
 * lib/vault/view listParams writes), never an open item or a page offset. Null = the plain link.
 */
export function vaultViewHref(saved: unknown): string | null {
  if (typeof saved !== "string" || !saved || saved.length > 1500) return null;
  const from = new URLSearchParams(saved.replace(/^\?/, ""));
  const out = new URLSearchParams();
  for (const k of VAULT_KEYS) {
    const v = from.get(k);
    if (v) out.set(k, v.slice(0, 300));
  }
  const s = out.toString();
  return s ? `/content/vault?${s}` : null;
}
