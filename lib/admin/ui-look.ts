/**
 * R1522: Liquid Glass in the admin console. Each admin picks Classic or Liquid Glass for themselves on My account;
 * the pick is a cookie on /admin (the server layout reads it, so the first paint already knows) mirrored in
 * localStorage, like the console design (lib/admin/design.ts). It is separate from the creators' Studio style and
 * from Admin > Dashboard style > Liquid Glass, which only decides what creators are offered. Server-safe.
 */
import type { UiStyle } from "@/lib/ui-style";

export const ADMIN_UI_COOKIE = "outly-admin-ui";
export const ADMIN_UI_KEY = "admin:ui";
export const ADMIN_UI_AGE = 60 * 60 * 24 * 365;
/** Tabs of the same admin follow each other's pick; the studio's own channel ("outlly:ui") is left alone. */
export const ADMIN_UI_CHANNEL = "outlly:admin-ui";

export const readAdminUi = (v: string | null | undefined): UiStyle => (v === "glass" ? "glass" : "classic");

/** The Set-Cookie value the console writes when the admin picks (path-scoped to the console). */
export const adminUiCookie = (s: UiStyle) => `${ADMIN_UI_COOKIE}=${s}; Path=/admin; Max-Age=${ADMIN_UI_AGE}; SameSite=Lax`;
