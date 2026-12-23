/** Team roles. Pure, so the rules are unit-tested and readable in one place. */
export const TEAM_ROLES = ["editor", "manager"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
export type WorkspaceRole = "owner" | TeamRole;

export const WS_COOKIE = "ol_ws";

export const ROLE_INFO: Record<TeamRole, { label: string; blurb: string }> = {
  editor: { label: "Editor", blurb: "Uploads videos and writes drafts. Can't publish; sends a review link or asks a manager." },
  manager: { label: "Manager", blurb: "Everything an editor does, plus publishing and scheduling." },
};

/** Paths members never reach in someone else's workspace: money, connected accounts, the owner's profile, the team itself. */
const OWNER_ONLY = ["/api/billing", "/api/settings", "/api/accounts", "/api/team/members"];
/** Always open: moving between workspaces and leaving must work from inside one. Changing your own password too (R1294). */
const ALWAYS = ["/api/team/switch", "/api/team/accept", "/api/team/leave", "/api/auth", "/api/settings/password"];

/** R1520: percent-decoded, repeated slashes folded, no trailing slash. A path that won't decode stays as it came. */
export function normalPath(p: string) {
  let s = p;
  try {
    s = decodeURIComponent(p);
  } catch {
    /* keep */
  }
  s = s.replace(/\/{2,}/g, "/");
  return s.length > 1 ? s.replace(/\/+$/, "") : s;
}

/** null = allowed; otherwise the human reason it isn't. */
export function memberBlock(role: WorkspaceRole, method: string, raw: string): string | null {
  if (role === "owner") return null;
  // R1520: compare the decoded path, so /api/%73ettings or //api/billing can't slip past a prefix written in plain text.
  const path = normalPath(raw);
  if (ALWAYS.some((p) => path === p || path.startsWith(p + "/"))) return null;
  if (OWNER_ONLY.some((p) => path === p || path.startsWith(p + "/"))) return "Only the workspace owner can change this.";
  const write = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  if (role === "editor" && write) {
    if (/^\/api\/posts\/[^/]+\/approve$/.test(path)) return "Editors can't approve posts. Ask the owner or a manager.";
    if (/^\/api\/posts\/[^/]+\/launch$/.test(path)) return "Editors can't publish. Send a review link, or ask the owner or a manager to launch it.";
    if (/^\/api\/posts\/[^/]+$/.test(path) && method.toUpperCase() === "DELETE") return "Editors can't delete posts.";
    if (/^\/api\/targets\/[^/]+\/remove$/.test(path)) return "Editors can't take posts down from a platform. Ask the owner or a manager.";
    // Retry re-publishes the post to the platform, so it is a launch under another name.
    if (/^\/api\/targets\/[^/]+\/retry$/.test(path)) return "Editors can't publish. Send a review link, or ask the owner or a manager to retry it.";
    // Comment replies speak for the brand in public, the same as a direct message does in private (1031).
    if (path === "/api/inbox/reply") return "Editors can't reply from the Inbox. Ask the owner or a manager to answer.";
    // R1520: a reply from a notification is the same reply (a DM or a public comment), sent another way.
    if (path === "/api/push/reply") return "Editors can't reply. Ask the owner or a manager to answer.";
    // R1423: hiding or deleting a comment also acts for the brand in public.
    if (path === "/api/inbox/moderate") return "Editors can't hide or delete comments. Ask the owner or a manager.";
    // Direct messages speak for the brand in private (1031): editors can read them, managers and the owner answer.
    if (/^\/api\/messages\/[^/]+$/.test(path)) return "Editors can't send direct messages. Ask the owner or a manager to reply.";
    // R1410 Outlly Agent: editors prepare, the owner and managers decide. The emergency stop stays open to everyone.
    if (/^\/api\/agent\/approvals\/[^/]+\/(approve|reject|edit|request-changes)$/.test(path)) return "Editors can't decide agent requests. Ask the owner or a manager.";
    if (path === "/api/agent/settings" || path === "/api/agent/reactivate") return "Editors can't change the agent's settings. Ask the owner or a manager.";
    // R1574: Review permissions on a blocked change grants access, the same as the settings do.
    if (/^\/api\/agent\/tasks\/[^/]+\/permissions$/.test(path)) return "Editors can't change what the agent may manage. Ask the owner or a manager.";
    if (/^\/api\/agent\/inbox\/[^/]+\/send$/.test(path)) return "Editors can't send replies. Ask the owner or a manager to answer.";
    if (path === "/api/agent/knowledge" || path.startsWith("/api/agent/knowledge/")) return "Editors can't change brand knowledge. Ask the owner or a manager.";
    // R1455: an auto-reply answers comments and sends messages for the brand, so it is the owner's or a manager's to set.
    if (path === "/api/auto-replies" || path.startsWith("/api/auto-replies/")) return "Editors can't change auto-replies. Ask the owner or a manager.";
    // R1458: editors may make short links (by hand or from Create), but changing or removing one changes where
    // already-published posts send people, so that is the owner's or a manager's.
    if (/^\/api\/links\/[^/]+$/.test(path) && path !== "/api/links/shorten") return "Editors can't change or remove short links. Ask the owner or a manager.";
    // R1447: a repeat books posts on its own, so it is a launch set up ahead of time.
    if (path === "/api/recycle" || path.startsWith("/api/recycle/")) return "Editors can't set up repeats. Ask the owner or a manager.";
  }
  return null;
}

/** Pages a member shouldn't land on in someone else's workspace. */
export const OWNER_PAGES = ["/billing", "/accounts"];
