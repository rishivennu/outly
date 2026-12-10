"use client";
/**
 * R1450: the strip of in-page sections along the foot of the screen (the reference page's tab bar). It is a plain
 * list of links to this page's own sections: the one being read is lime and underlined, and says so to a screen
 * reader with aria-current. It stays away while the hero's window is on screen (the headline is in that window), so
 * the carriage is never covered; a desktop then shows it from the console onward, a phone from the first section.
 * It leaves once the closing call to action is reached.
 */
import { useEffect, useRef, useState } from "react";
import { SECTIONS } from "@/lib/marketing/agent-page";
import { reduced } from "@/lib/motion/prefs";
import { glideClick } from "./demo-store";
import s from "./agent.module.css";

type Where = "top" | "hero" | "in" | "below";

export function SectionBar() {
  const [active, setActive] = useState<string | null>(null);
  const [where, setWhere] = useState<Where>("top");
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const els = SECTIONS.map((x) => document.getElementById(x.id)).filter((el): el is HTMLElement => !!el);
    const h1 = document.getElementById("agent-h1");
    if (!els.length || typeof IntersectionObserver === "undefined") return;
    const on = new Set<string>();
    let headline = true;
    const settle = () => {
      const cur = SECTIONS.find((x) => on.has(x.id))?.id ?? null;
      setActive(cur);
      if (cur) return setWhere("in");
      // No section under the reading line: either above the first one or past the last.
      if (els[0].getBoundingClientRect().top > window.innerHeight * 0.45) return setWhere(headline ? "top" : "hero");
      setWhere("below");
    };
    // A thin line a little above the middle of the screen: the section crossing it is the one being read.
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) on.add(e.target.id);
        else on.delete(e.target.id);
      }
      settle();
    }, { rootMargin: "-45% 0px -54% 0px" });
    els.forEach((el) => io.observe(el));
    const top = new IntersectionObserver(([e]) => {
      headline = e.isIntersecting;
      settle();
    });
    if (h1) top.observe(h1);
    return () => {
      io.disconnect();
      top.disconnect();
    };
  }, []);

  // Keep the current link in view inside the bar (it scrolls sideways on a phone).
  useEffect(() => {
    const box = scroller.current;
    const link = active ? box?.querySelector<HTMLElement>(`[data-id="${active}"]`) : null;
    if (!box || !link) return;
    box.scrollTo({ left: link.offsetLeft - (box.clientWidth - link.offsetWidth) / 2, behavior: reduced() ? "auto" : "smooth" });
  }, [active]);

  return (
    <nav className={s.bar} aria-label="On this page" data-off={where === "below" || where === "top" ? "" : undefined} data-hero={where === "hero" ? "" : undefined}>
      <div ref={scroller} className={s.barScroll}>
        {SECTIONS.map((x) => (
          <a key={x.id} href={`#${x.id}`} data-id={x.id} className={s.barLink} aria-current={active === x.id ? "true" : undefined} onClick={glideClick(x.id)}>
            {x.label}
          </a>
        ))}
      </div>
    </nav>
  );
}
