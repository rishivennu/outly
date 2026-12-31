/**
 * R1628: what a task needs before it can go on: which accounts, for which one kind of work, and what fixes each. Pure.
 * Only accounts that are part of the request are ever listed.
 */
import type { AccountState, Resolution } from "./contract";
import { rewriteLabel } from "./captions/rewrite-ask-core";
import type { Entities } from "./intent-core";
import { isOpPerm, permOf, type OnceGrant, type OpPerm } from "./operations-core";
import { scopeLabel } from "./task-core";
import type { AccessAccount, AccessNeed } from "./views";

const STATE: Partial<Record<AccountState, AccessAccount["state"]>> = {
  agent_denied: "agent_denied",
  needs_reconnect: "expired",
  not_connected: "not_connected",
  missing_permission: "missing_permission",
};

const KEPT: Record<OpPerm, string[]> = {
  read: [],
  edit_captions: ["publishing dates", "media"],
  schedule: ["captions", "media"],
  publish: ["captions", "media"],
  delete: [],
  reply: ["your posts"],
};

/** The accounts a request named that can't be used yet. Accounts nobody named are not part of the request. */
export function deniedIn(r: Resolution | null | undefined, required: boolean): AccessAccount[] {
  return (r?.status === "resolved" ? r.accounts : []).flatMap((a) => {
    const state = STATE[a.state];
    return state ? [{ id: a.id, platform: a.platform, handle: a.handle, name: null, state, required }] : [];
  });
}

export const asked = (e: Entities, what: string): string => {
  if (e.action === "rewrite_captions") return rewriteLabel(e);
  if (e.action !== "list" && e.action !== "check_schedule") return what;
  const s = scopeLabel(e);
  return `Show ${s.charAt(0).toLowerCase()}${s.slice(1)}`;
};

export function needOf(e: Entities, what: string, accounts: AccessAccount[], flag: AccessNeed["flag"] = null): AccessNeed | null {
  const seen = new Set<string>();
  const list = accounts.filter((a) => !seen.has(a.id) && !!seen.add(a.id)).slice(0, 20);
  if (!list.length && !flag) return null;
  const op = permOf(e.action);
  return { op, action: e.action, what: asked(e, what), unchanged: KEPT[op], accounts: list, ...(flag ? { flag } : {}) };
}

const at = (h: string) => (/\s/.test(h) ? h : `@${h.replace(/^@+/, "")}`);
const and = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const DOES: Record<OpPerm, string> = { read: "see posts", edit_captions: "edit captions", schedule: "change posting times", publish: "send posts", delete: "delete posts", reply: "reply to comments" };

/** What the chat says while the task waits: what is missing and the one thing that moves it on. */
export function accessText(n: AccessNeed, o: { canGrant?: boolean } = {}): string {
  const names = (s: AccessAccount["state"]) => and([...new Set(n.accounts.filter((a) => a.state === s).map((a) => at(a.handle)))]);
  const op = isOpPerm(n.op) ? n.op : "read";
  const bits: string[] = [];
  const denied = names("agent_denied");
  if (denied || n.flag) {
    bits.push(`I need permission to ${DOES[op]}${denied ? ` on ${denied}` : ""} to finish this.`);
    bits.push(o.canGrant === false ? "Ask the owner or a manager to allow it on the card." : "Allow it on the card, or say yes to allow it for this task only.");
  }
  const expired = names("expired");
  if (expired) bits.push(`${expired} needs reconnecting first. Reconnect it from the card and I'll carry on.`);
  const off = names("not_connected");
  if (off) bits.push(`${off} is disconnected. Connect it from the card and I'll carry on.`);
  const missing = names("missing_permission");
  if (missing) bits.push(`${missing} is connected without the access this needs. Reconnect it from the card and accept every permission.`);
  return bits.join(" ");
}

/** Accounts the agent may be allowed to use right now, by a person who may allow it. */
export const grantable = (n: AccessNeed | null | undefined): string[] => (n?.accounts ?? []).filter((a) => a.state === "agent_denied").map((a) => a.id);
export const canGrantNow = (n: AccessNeed | null | undefined): boolean => !!n && (grantable(n).length > 0 || !!n.flag);

/** The one-time yes kept with a task (AgentTask.entities "_once"). Good for the kind of work it was given for, nothing else. */
export function readOnce(v: unknown, op: OpPerm): OnceGrant | null {
  const o = v && typeof v === "object" ? (v as { _once?: unknown })._once : null;
  if (!o || typeof o !== "object") return null;
  const g = o as { op?: unknown; accounts?: unknown; flag?: unknown };
  if (g.op !== op || !Array.isArray(g.accounts)) return null;
  const accounts = g.accounts.filter((x): x is string => typeof x === "string").slice(0, 60);
  return accounts.length || g.flag === true ? { op, accounts, ...(g.flag === true ? { flag: true } : {}) } : null;
}
