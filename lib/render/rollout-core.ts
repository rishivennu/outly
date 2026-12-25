/**
 * R1585: who is offered making videos on their own device. The admin turns it on or off for the Editor and for
 * Shorts Clipper, and can open it to a share of studios first. Plain data and arithmetic, shared by the server (which
 * decides) and the browser (which only shows what it was told). Making videos on Outlly's servers is never affected:
 * it is the fallback this switch falls back to.
 */

export interface DeviceRollout {
  /** The Editor's export window offers "On this device". */
  editor: boolean;
  /** Shorts Clipper offers "Make on this device". */
  clipper: boolean;
  /** Share of studios that get it, 0 to 100. A studio keeps its place as the share grows. */
  percent: number;
}
export const ROLLOUT_DEFAULT: DeviceRollout = { editor: true, clipper: true, percent: 100 };
export const ROLLOUT_STEPS = [5, 10, 25, 50, 100] as const;
/** R1586: the only shares the admin can save. Turning it off is the two switches, not a share of 0. */
export const isRolloutStep = (n: unknown): n is (typeof ROLLOUT_STEPS)[number] => (ROLLOUT_STEPS as readonly unknown[]).includes(n);

export function normalizeRollout(c: Partial<DeviceRollout> | null | undefined): DeviceRollout {
  const n = typeof c?.percent === "number" && Number.isFinite(c.percent) ? Math.round(c.percent) : ROLLOUT_DEFAULT.percent;
  return {
    editor: typeof c?.editor === "boolean" ? c.editor : ROLLOUT_DEFAULT.editor,
    clipper: typeof c?.clipper === "boolean" ? c.clipper : ROLLOUT_DEFAULT.clipper,
    percent: Math.min(100, Math.max(0, n)),
  };
}

/** A studio's fixed place from 0 to 99 (FNV-1a over its id): the same on every server and every day. */
export function bucketOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % 100;
}

/** What one studio is offered. */
export type DeviceOffer = { editor: boolean; clipper: boolean };
export const OFFER_OPEN: DeviceOffer = { editor: true, clipper: true };
export const OFFER_CLOSED: DeviceOffer = { editor: false, clipper: false };

export function offerFor(cfg: DeviceRollout, studioId: string): DeviceOffer {
  const inShare = cfg.percent >= 100 || bucketOf(studioId) < cfg.percent;
  return { editor: cfg.editor && inShare, clipper: cfg.clipper && inShare };
}

/** What a response said, read safely: anything that isn't a clear "no" leaves the offer as it was. */
export function readOffer(v: unknown, was: DeviceOffer = OFFER_OPEN): DeviceOffer {
  if (!v || typeof v !== "object") return was;
  const o = v as Record<string, unknown>;
  return { editor: typeof o.editor === "boolean" ? o.editor : was.editor, clipper: typeof o.clipper === "boolean" ? o.clipper : was.clipper };
}

/** One line for the admin about what the choice means right now. */
export function rolloutLine(c: DeviceRollout): string {
  if (!c.editor && !c.clipper) return "Off. Every video is made on Outlly's servers or in the tab, as before device rendering.";
  const where = c.editor && c.clipper ? "the Editor and Shorts Clipper" : c.editor ? "the Editor" : "Shorts Clipper";
  if (c.percent <= 0) return `Switched on for ${where}, but the share is 0%, so nobody is offered it.`;
  // R1586: without it the Editor exports on the servers, and Shorts Clipper makes the clip in the tab.
  const rest = c.editor && c.clipper ? "on Outlly's servers or in the tab" : c.editor ? "on Outlly's servers" : "in the tab";
  return c.percent >= 100 ? `Offered to every studio in ${where}.` : `Offered to about ${c.percent} in 100 studios in ${where}. The rest make videos ${rest}.`;
}
