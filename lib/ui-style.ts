/**
 * R1501: Liquid Glass, an opt-in look for the studio. "classic" is Outlly as it is, and stays the default for
 * everyone; "glass" draws the studio's buttons, segmented controls, switches and toasts in liquid glass
 * (components/liquid-glass, MIT, WebGL2). None of the glass code downloads until a person turns it on: every glass
 * piece is a lazy chunk (components/glass/lazy.tsx). The admin can stop offering it (Admin > Dashboard style >
 * Liquid Glass), which also puts everyone who had it back on classic.
 */
import type { UiPrefs } from "./nav-config";

export const UI_STYLES = ["classic", "glass"] as const;
export type UiStyle = (typeof UI_STYLES)[number];
export const isUiStyle = (v: unknown): v is UiStyle => typeof v === "string" && (UI_STYLES as readonly string[]).includes(v);

export interface GlassConfig {
  /** People may turn Liquid Glass on in Settings > Personalization. Off: nobody gets it, whatever they picked. */
  offer: boolean;
  /** The one-time "Try Liquid Glass" card for people still on classic. */
  intro: boolean;
}
export const GLASS_DEFAULT: GlassConfig = { offer: true, intro: true };

export function normalizeGlass(c: Partial<GlassConfig> | null | undefined): GlassConfig {
  return {
    offer: typeof c?.offer === "boolean" ? c.offer : GLASS_DEFAULT.offer,
    intro: typeof c?.intro === "boolean" ? c.intro : GLASS_DEFAULT.intro,
  };
}

/** Bump when the glass changes enough to deserve a fresh "Try Liquid Glass" card. */
export const GLASS_INTRO_VERSION = 1;
export type GlassIntroState = "dismissed" | "tried";
/** How a pick was made, for the analytics event only. */
export const GLASS_SOURCES = ["settings", "intro"] as const;
export type GlassSource = (typeof GLASS_SOURCES)[number];

/** What this person sees: their own pick, only while the admin offers the glass. Classic otherwise. */
export function resolveUi(cfg: GlassConfig, saved: UiStyle | null | undefined): UiStyle {
  return cfg.offer && saved === "glass" ? "glass" : "classic";
}

/**
 * Whether this person should meet the glass: it is offered, the card is on, they are on classic, they have never
 * tried the glass, and they have not answered this version's card.
 */
export function glassIntroEligible(o: { cfg: GlassConfig; prefs: UiPrefs }): boolean {
  if (!o.cfg.offer || !o.cfg.intro) return false;
  if (o.prefs.ui === "glass" || o.prefs.glassTried) return false;
  return o.prefs.glassIntro?.v !== GLASS_INTRO_VERSION;
}

/** The studio's glass state for one request (lib/ui-style-server.ts), handed to UiStyleProvider. */
export interface UiState {
  style: UiStyle;
  /** Whether the admin offers the glass at all. */
  offer: boolean;
  /** Whether this person should meet it (GlassIntro). */
  intro: boolean;
}
export const UI_STATE_CLASSIC: UiState = { style: "classic", offer: false, intro: false };
