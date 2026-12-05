"use client";
import { useEffect } from "react";

/**
 * R1395: the landing's phone swipe rows (the growth cards, .ge-list in app/(marketing)/landing-mobile.css) scroll
 * sideways under 768px. A row that really scrolls gets a tab stop and its section's heading as its name, so a keyboard
 * can scroll it too; wider, where it is a plain grid, it gets neither. Runs with reduced motion as well (layout, not motion).
 */
export function SwipeRows() {
  useEffect(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".lp-panel .ge-list"));
    if (!rows.length) return;
    const sync = (el: HTMLElement) => {
      const label = el.closest("section")?.getAttribute("aria-labelledby");
      if (el.scrollWidth > el.clientWidth + 1) {
        el.tabIndex = 0;
        if (label) el.setAttribute("aria-labelledby", label);
      } else {
        el.removeAttribute("tabindex");
        el.removeAttribute("aria-labelledby");
      }
    };
    const ro = new ResizeObserver(() => rows.forEach(sync));
    // The row and its cards: a card that grows (fonts, images) changes the row's scroll width without resizing the row.
    rows.forEach((el) => {
      sync(el);
      ro.observe(el);
      Array.from(el.children).forEach((c) => ro.observe(c));
    });
    return () => ro.disconnect();
  }, []);
  return null;
}
