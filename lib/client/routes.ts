/** First path segments that are the signed-in app (studio, admin, review links, the Android app bridges), not the website. */
export const APP_ROOTS = ["home", "create", "analytics", "intelligence", "clipper", "editor", "calendar", "inbox", "content", "approvals", "agent", "settings", "accounts", "billing", "support", "mascot", "profile-review", "dashboard", "admin", "review", "team", "r", "app-auth", "app-share", "maintenance", "share-target", "link-in-bio", "auto-replies", "live"] as const;

/** Is `path` (no query) inside the app rather than the marketing site? */
export function isAppPath(path: string | null | undefined) {
  const first = (path ?? "").split(/[?#]/)[0]!.split("/")[1] ?? "";
  return (APP_ROOTS as readonly string[]).includes(first);
}

/** R1457: a creator's public link-in-bio page (/@handle; /bio/<handle> is its rewrite target). It is theirs, so none of Outlly's own extras show on it. */
export function isBioPage(path: string | null | undefined) {
  const p = path ?? "";
  return p.startsWith("/@") || p.startsWith("/bio/");
}
