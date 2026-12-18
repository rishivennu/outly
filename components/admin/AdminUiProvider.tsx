"use client";
import { UiStyleProvider } from "@/components/glass/UiStyleProvider";
import { ADMIN_UI_CHANNEL, ADMIN_UI_KEY, adminUiCookie } from "@/lib/admin/ui-look";
import type { UiStyle } from "@/lib/ui-style";

/** Saving is local: the cookie the layout reads and its localStorage twin. Nothing to refuse, so it never throws. */
async function save(style: UiStyle): Promise<UiStyle> {
  document.cookie = adminUiCookie(style) + (location.protocol === "https:" ? "; Secure" : "");
  try {
    localStorage.setItem(ADMIN_UI_KEY, style);
  } catch {}
  return style;
}

/**
 * R1522: the studio's UiStyleProvider around the whole console, so the shared Button, Switch, AnimatedTabs and the
 * phone tab bar draw liquid glass here exactly as they do in the studio once the admin picks it. Classic stays the
 * default and renders byte for byte as before; none of the glass code downloads on classic.
 */
export function AdminUiProvider({ style, children }: { style: UiStyle; children: React.ReactNode }) {
  return (
    <UiStyleProvider initial={{ style, offer: true, intro: false }} save={save} channel={ADMIN_UI_CHANNEL}>
      {children}
    </UiStyleProvider>
  );
}
