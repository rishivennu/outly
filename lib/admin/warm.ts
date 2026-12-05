/**
 * R1378: which script files the admin pages need beyond what the console has already loaded, from Next's own
 * app-build-manifest ({ pages: { "/admin/(panel)/users/page": ["static/chunks/..."] } }). Pure, so it is unit
 * tested. The tab bar's destinations come first; the paths are encoded per segment exactly as Next requests them
 * (so "[id]" becomes "%5Bid%5D"), otherwise the browser would cache them under an address nothing asks for.
 */
const PANEL = "/admin/(panel)/";
const FIRST = ["page", "users/page", "blog/page", "tickets/page", "live-assist/page"].map((p) => PANEL + p);

export function warmList(pages: Record<string, string[] | undefined>, max = 200): string[] {
  const loaded = new Set([...(pages["/layout"] ?? []), ...(pages[`${PANEL}layout`] ?? []), ...(pages[`${PANEL}template`] ?? [])]);
  const keys = Object.keys(pages).filter((k) => k.startsWith(PANEL) && k.endsWith("/page"));
  const rank = (k: string) => (FIRST.includes(k) ? FIRST.indexOf(k) : FIRST.length);
  keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keys)
    for (const f of pages[k] ?? []) {
      if (!f.endsWith(".js") || loaded.has(f) || seen.has(f)) continue;
      seen.add(f);
      out.push(`/_next/${f.split("/").map(encodeURIComponent).join("/")}`);
    }
  return out.slice(0, max);
}
