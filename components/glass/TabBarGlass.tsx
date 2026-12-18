"use client";
import { useEffect, useState } from "react";
import type { GlassOptics } from "@/components/liquid-glass/glass-layer";
import { useGlass } from "./UiStyleProvider";
import { GlassLayerSlot } from "./lazy";

/** Where the bar keeps its solid CSS pill even on Liquid Glass (as .mtab does for its CSS glass in globals.css). */
const QUIET = "(prefers-reduced-transparency: reduce), (forced-colors: active)";

/**
 * R1522: whether the phone tab bar (.mtab: the studio's MobileNav, the admin's AdminTabBar, the installed app's bar)
 * draws the kit's liquid glass. Liquid Glass on (useGlass), and not where the person asked for less transparency,
 * forced colours or more contrast (html[data-contrast="more"]): there the bar stays the solid pill.
 */
export function useBarGlass(): boolean {
  const glass = useGlass();
  // Read at once in the browser (useGlass is false until after hydration), so a quiet setting never flashes the glass.
  const [quiet, setQuiet] = useState(() => typeof window !== "undefined" && (window.matchMedia(QUIET).matches || document.documentElement.dataset.contrast === "more"));
  useEffect(() => {
    if (!glass) return;
    const mq = window.matchMedia(QUIET);
    const root = document.documentElement;
    const read = () => setQuiet(mq.matches || root.dataset.contrast === "more");
    read();
    mq.addEventListener("change", read);
    const mo = new MutationObserver(read);
    mo.observe(root, { attributes: true, attributeFilter: ["data-contrast"] });
    return () => {
      mq.removeEventListener("change", read);
      mo.disconnect();
    };
  }, [glass]);
  return glass && !quiet;
}

/** Light glass on a light page, ink glass (the bar's own --mtab-bg) on a dark one. Frosted, so icons read over any page. */
const OPTICS: GlassOptics = { dark: { tint: 0.62, tintColor: "#1b1b1e" } };

/**
 * The bar's glass: clear glass that bends and frosts the page scrolling under it. Still under the finger (no swell,
 * no pull): the bar's own slide (useSlideTabs) and lime pill (.mtab-ind) keep working on top of it. First child of
 * the bar, which carries data-glass-host.
 */
export function TabBarGlass() {
  return <GlassLayerSlot material="clear" tint={0.5} blur={16} swell={false} optics={OPTICS} />;
}
