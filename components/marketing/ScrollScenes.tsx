"use client";
import { useEffect } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { MOTION_OK } from "@/lib/motion/gsap";
import { rowsIn } from "@/lib/motion/reveal";
import { whenLenis } from "./SmoothScroll";
import { GSAP_EASE, sec as secs } from "@/lib/motion/tokens";
import { stackPanels, type PanelHold } from "@/lib/motion/panels";
import { hscroll } from "@/lib/motion/hscroll";
import { stackCards, type CardStack } from "@/lib/motion/stack";

gsap.registerPlugin(ScrollTrigger);

/**
 * Landing scenes (10-22 cinematic pass), mounted once at the end of the page.
 *
 * Entrances belong to the one reveal engine (lib/motion/reveal.ts, via <Reveal>). This file only adds the
 * moments that need the scroll position itself:
 *   1. Hero leave: copy lifts away, the glow sinks, the hand of cards deals itself out.
 *   2. Route line draws itself across.
 *   3. How it works (lg): the section pins and the three steps light up in turn as the rail fills.
 *   4. Demo (lg): the section pins and scrolling walks through the four beats; past it, the clock takes over.
 *   5. Comparison: opening a group (or Expand all) brings its rows in, in threes; opening a row deals its cards.
 *   6. Final call to action: the side walls close in on the phone and the tiles settle, once.
 *   9. Pinned panels (1181, user 11-17, the GSAP "pinned panels with overscroll" demo; phones too since 1183): each
 *      section group is a full-screen sheet; when one ends it stays put and the next slides up over it while it sinks
 *      away (lib/motion/panels.ts). How it works and Demo then hold their sheet on screen while their steps play
 *      (the hold replaces their own pin: ScrollTrigger cannot nest pins).
 *  10. Horizontal galleries (1183, user 11-17, the GSAP "horizontal scrolling gallery" demo): What you get, Try it and
 *      Pricing (R1196) hold their sheet while the scroll drives the card row sideways (lib/motion/hscroll.ts), then sink like the rest.
 *  11. Card stacks (R1397, phones): Why Outlly, How it works and Growth engine deal their cards into a pile on the page's
 *      own scroll (sticky, lib/motion/stack.ts); each covered card eases back, time-based.
 *   8. Parallax (1064): decorative layers marked data-parallax="px" drift against the scroll, a few dozen px at
 *      most. The one scroll-linked effect left (parallax is position by definition), smoothed so it never jerks.
 *      Below lg, How it works fills a thin line along each step once it comes up.
 *
 * 1119: everything else is time-based. Scroll only decides WHEN a move starts (the hero lifts away once it is a
 * fifth scrolled, the pinned steps light one by one); each move then plays at its token pace (lib/motion/tokens),
 * so a fast flick never fast-forwards it.
 *   7. Section motion (10-23): every section below the hero settles into place as it comes up, each in its own
 *      way (headings drift in behind their content, grids rise, columns arrive one after another). Time-based:
 *      it plays at the same calm pace however fast the page is scrolled.
 *
 * Scene 7 never touches an element the reveal engine tweens (its wrappers, their staggered children,
 * bento tiles, comparison groups) or one LandingFx/MotionFx writes to; they move a parent or an inner child
 * instead, so the two transforms compose instead of fighting.
 *
 * Pins only happen when the section fits the window, so nothing is ever cut off. Reduced motion: none of it
 * runs (gsap.matchMedia on MOTION_OK); every section is then just its plain, readable layout.
 * Transforms and opacity only; no layout properties are animated.
 */
const MOVES = ["scroll", "wheel", "touchstart", "pointerdown", "keydown"] as const; // the visitor moved: build now
const FONT_WAIT = 3000; // ms; a font slower than this no longer holds the scroll scenes back
const EASE = GSAP_EASE.out; // 1119: the token ease-out (lib/motion/tokens.ts)

// Elements another engine already moves: the reveal engine (wrappers other than section heads, which it never
// moves), bento tiles and comparison groups, and the cursor/hero effects in MotionFx and LandingFx.
const BUSY = "[data-reveal]:not(.rv-head),.bx-tile,details,.flick,.pop-in,.hf-in,.hf-cta,.hf-aura,.hf-slot,.lt-half,.lt-track,[data-parallax],[data-hscroll],.hs-item";
const free = (list: Array<Element | null | undefined>) =>
  list.filter((el): el is HTMLElement => el instanceof HTMLElement && !el.matches(BUSY) && !el.parentElement?.matches("[data-stagger]"));

export function ScrollScenes() {
  useEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    const mm = gsap.matchMedia();

    // Built when the main thread is free (or within 700ms), so it does not lengthen the hydration task. The pins run
    // on the window's own scroll, which Lenis drives (R1262), so they need not wait for it. When it may start: below.
    const build = () => mm.add({ motion: MOTION_OK, wide: "(min-width: 768px)", lg: "(min-width: 1024px)" }, (ctx) => {
      const { motion, wide, lg } = ctx.conditions as { motion: boolean; wide: boolean; lg: boolean };
      if (!motion) return;
      const k = wide ? 1 : 0.55; // travel scale on phones
      const out = GSAP_EASE.out;
      const fits = (el: HTMLElement) => el.offsetHeight <= innerHeight - 96; // leave room for the floating nav
      // Teardown for the non-GSAP side effects below (inline styles, attributes, listeners, events). Runs when this
      // media set reverts. (ctx.add(fn) would run fn right away, not on revert.)
      const undo: Array<() => void> = [];
      // 9. The panel stack: holds are collected by scenes 3, 4 and 10, the stack is built right after them. Phones too
      //    (1183): their scroll stays native (no Lenis on touch), the pins run on it.
      const panels = Array.from(main.querySelectorAll<HTMLElement>(".lp-panel"));
      const stack = panels.length > 1;
      const holds = new Map<HTMLElement, PanelHold>();
      const panelOf = (el: HTMLElement) => el.closest<HTMLElement>(".lp-panel");

      // 1. Hero leave.
      const hero = main.querySelector<HTMLElement>("section[aria-labelledby=hero-title]");
      if (hero) {
        // Time-based leave: plays forward once the hero is a fifth scrolled away, back (a little quicker) on return.
        const tl = gsap.timeline({ paused: true, defaults: { ease: out, duration: secs("section") } });
        const copy = hero.querySelector(":scope > div.relative.flex");
        const fan = hero.querySelector(":scope > div.relative:not(.flex)");
        const glow = hero.querySelector(":scope > .hf-glow");
        if (copy) tl.to(copy, { y: -110 * k, opacity: 0.35 }, 0);
        if (fan) tl.to(fan, { y: -40 * k, scale: 0.97 }, 0);
        if (glow) tl.to(glow, { y: 140 * k }, 0);
        // One progress value drives each card slot's own translate/rotate (plain properties, so the CSS entrance on
        // transform is untouched and no inherited variable restyles the cards' children).
        const slots = Array.from(hero.querySelectorAll<HTMLElement>(".hf-slot"));
        const mid = (slots.length - 1) / 2;
        const deal = { p: 0 };
        let lastP = -1;
        const dealOut = () => {
          const p = Math.round(deal.p * 400) / 400;
          if (p === lastP) return;
          lastP = p;
          slots.forEach((s, i) => {
            const o = i - mid;
            s.style.translate = p ? `${(o * 46 * k * p).toFixed(1)}px ${((o ? Math.abs(o) * 18 : -22) * k * p).toFixed(1)}px` : "";
            s.style.rotate = p ? `${(o * 5 * p).toFixed(2)}deg` : "";
          });
        };
        // Half the old full spread: the deal now lands while the fan is still on screen, and the outer cards must stay
        // inside its clipped frame.
        tl.fromTo(deal, { p: 0 }, { p: 0.5, onUpdate: dealOut }, 0);
        ScrollTrigger.create({
          trigger: hero,
          start: "20% top",
          onEnter: () => void tl.timeScale(1).play(),
          onLeaveBack: () => void tl.timeScale(1.4).reverse(),
        });
        undo.push(() => slots.forEach((s) => { s.style.translate = ""; s.style.rotate = ""; }));
      }

      // 2. Route line.
      // Lines drawn once on enter (route line, the phone step lines). Each starts at scaleX 0, so a failsafe
      // finishes any whose trigger has not fired although it is already above its start line (a mis-measure after
      // a pin refresh): a decorative line must never stay missing.
      const lines: gsap.core.Tween[] = [];
      const draw = (el: Element, start: string) =>
        lines.push(gsap.fromTo(el, { scaleX: 0, transformOrigin: "0% 50%" }, { scaleX: 1, ease: out, duration: secs("section"), scrollTrigger: { trigger: el, start, once: true } }));
      for (const r of Array.from(main.querySelectorAll("[data-route] svg"))) draw(r, "top 85%");

      // 3. How it works: pinned sequence.
      const how = main.querySelector<HTMLElement>("#how");
      const steps = how ? Array.from(how.querySelectorAll<HTMLElement>(".how-step")) : [];
      const fill = how?.querySelector<HTMLElement>(".how-fill");
      const nodes = how ? Array.from(how.querySelectorAll<HTMLElement>(".how-node")) : [];
      // Pin the inner container, not the section: the section's own padding (~190px) would push a 900px screen over the fit limit.
      const howBox = how?.firstElementChild instanceof HTMLElement ? how.firstElementChild : how;
      if (lg && how && howBox && fill && steps.length === 3 && fits(howBox)) {
        const light = (n: number) => {
          nodes.forEach((d, i) => d.toggleAttribute("data-on", i <= n));
          steps.forEach((s, i) => s.toggleAttribute("data-on", i <= n));
        };
        const rail = fill.parentElement;
        rail?.setAttribute("data-live", "");
        // A waiting step dims only its decorative row (number + icon); its title and text stay at full contrast,
        // since a deep link or anchor can land here at progress 0 with all three steps on screen. The text gets
        // a small lift instead. Never the li itself: it is opaque over the grid's hairline background.
        const deco = (li: HTMLElement) => Array.from(li.querySelectorAll<HTMLElement>(":scope > div > :first-child"));
        const text = (li: HTMLElement) => Array.from(li.querySelectorAll<HTMLElement>(":scope > div > :not(:first-child)"));
        const [d2, d3, t2, t3] = [deco(steps[1]), deco(steps[2]), text(steps[1]), text(steps[2])];
        gsap.set([...d2, ...d3], { opacity: 0.3 });
        gsap.set(fill, { scaleX: 1 / 3, transformOrigin: "0% 50%" });
        light(0);
        let at = 0;
        // The pin still spans the scroll, but the steps no longer follow it: crossing a third of the pin plays the
        // next step to its end at the section pace (and back the same way), so scroll speed never sets the pace.
        const tl = gsap.timeline({ paused: true, defaults: { ease: "none" } });
        let go: gsap.core.Tween | undefined;
        const to = (n: number) => {
          go?.kill();
          go = tl.tweenTo(n, { duration: secs("section"), ease: out });
        };
        const step = (p: number) => {
          const n = Math.min(2, Math.floor(p * 2.4 + 0.25));
          if (n !== at) {
            light((at = n));
            to(n);
          }
        };
        const sheet = stack ? panelOf(how) : null;
        if (sheet) holds.set(sheet, { screens: 1.3, onHold: step }); // the sheet holds while the steps light
        else
          ScrollTrigger.create({
            trigger: howBox,
            start: "center center",
            end: () => `+=${Math.round(innerHeight * 1.3)}`,
            pin: true,
            anticipatePin: 1,
            invalidateOnRefresh: true,
            onUpdate: (st) => step(st.progress),
          });
        // Step n is fully lit at time n; the late steps leave a short hold before the page moves on.
        tl.to(fill, { scaleX: 2 / 3, duration: 1 }, 0)
          .fromTo(d2, { opacity: 0.3, y: 14 }, { opacity: 1, y: 0, duration: 0.6 }, 0.4)
          .fromTo(t2, { y: 10 }, { y: 0, duration: 0.55, stagger: 0.05 }, 0.4)
          .to(fill, { scaleX: 1, duration: 1 }, 1)
          .fromTo(d3, { opacity: 0.3, y: 14 }, { opacity: 1, y: 0, duration: 0.6 }, 1.4)
          .fromTo(t3, { y: 10 }, { y: 0, duration: 0.55, stagger: 0.05 }, 1.4);
        undo.push(() => {
          go?.kill();
          rail?.removeAttribute("data-live");
          nodes.forEach((d) => d.removeAttribute("data-on"));
          steps.forEach((s) => s.removeAttribute("data-on"));
        });
      }

      // 4. Demo: scroll walks the four beats.
      const demo = main.querySelector<HTMLElement>("#demo");
      const stage = demo?.querySelector<HTMLElement>(".demo-stage");
      if (lg && demo && stage) {
        let beat = -1;
        let active = false;
        const send = () => stage.dispatchEvent(new CustomEvent("demo:scrub", { detail: { beat: Math.max(0, beat), active } }));
        const pin = fits(demo);
        const sheet = stack && pin ? panelOf(demo) : null;
        const walk = (p: number, on: boolean) => {
          const b = Math.min(3, Math.floor(p * 4));
          if (on !== active) {
            active = on;
            beat = b;
            send();
          } else if (b !== beat) {
            beat = b;
            if (active) send();
          }
        };
        if (sheet) holds.set(sheet, { screens: 1.6, onHold: walk }); // the sheet holds while the four beats play
        else ScrollTrigger.create({
          trigger: demo,
          start: pin ? "center center" : "top 55%",
          end: pin ? () => `+=${Math.round(innerHeight * 1.6)}` : "bottom 45%",
          pin,
          anticipatePin: pin ? 1 : 0,
          invalidateOnRefresh: true,
          onToggle: (st) => {
            active = st.isActive;
            send();
          },
          onUpdate: (st) => {
            const b = Math.min(3, Math.floor(st.progress * 4));
            if (b !== beat) {
              beat = b;
              if (active) send();
            }
          },
        });
        undo.push(() => {
          active = false;
          send();
        });
      }

      // 10. Horizontal galleries. A gallery in a pinned sheet rides that sheet's hold (pins cannot nest); one in a sheet
      //     that never pins (the last, a flow sheet, no stack) pins its own section, after the stack, in page order.
      const pinned = new Set(stack ? panels.slice(0, -1).filter((p) => p.dataset.panel !== "flow") : []);
      const ownPins: Array<() => void> = [];
      const still: HTMLElement[] = []; // galleries whose cards all fit: nothing to drive
      for (const el of Array.from(main.querySelectorAll<HTMLElement>("[data-hscroll]"))) {
        const g = hscroll(el);
        if (!g) continue;
        undo.push(g.kill);
        const sheet = panelOf(el);
        const k = g.screens();
        if (k < 0.05) {
          still.push(el); // every card already fits
          continue;
        }
        if (sheet && pinned.has(sheet) && !holds.has(sheet)) holds.set(sheet, { screens: k, onHold: g.drive, bind: g.bind });
        else ownPins.push(g.pin);
      }

      // 11. Card stacks (R1397, user 12-05): on phones the cards of Why Outlly, How it works and Growth engine had no
      //     scroll motion of their own. Each now sticks under the header and the next slides up over it, on the page's
      //     own scroll (lib/motion/stack.ts); a covered card eases back, time-based. Only where the cards are one column
      //     and fit the screen. Built before the panel stack, which measures the room a list adds to its sheet.
      const cardStacks: CardStack[] = [];
      if (!wide) {
        for (const [listSel, itemSel] of [["#why-outlly .usp-grid", ".usp-card"], ["#how ol", ".how-step"], ["#growth .ge-scrolly > ul", ".ge-item"]]) {
          const list = main.querySelector<HTMLElement>(listSel);
          if (!list) continue;
          const sheet = panelOf(list);
          const items = Array.from(list.children).filter((c): c is HTMLElement => c instanceof HTMLElement && c.matches(itemSel));
          const s = stackCards(list, items, sheet && pinned.has(sheet) ? sheet : null);
          if (!s) continue;
          cardStacks.push(s);
          undo.push(s.kill);
        }
      }

      // 9. Pinned panels, in page order, after the holds above and before every entrance below.
      if (stack) undo.push(stackPanels(panels, holds));
      ownPins.forEach((pin) => pin());
      cardStacks.forEach((s) => s.arm({ duration: secs("section"), ease: EASE }));

      // 8. Parallax: the one scroll-linked effect (it IS the scroll position, both ways), smoothed by a short lag
      //    so a flick glides instead of jerking. Decorative only; nothing readable depends on where it is.
      //    The small-screen step line is time-based: it fills once, at the section pace, as its step comes up.
      for (const el of Array.from(main.querySelectorAll<HTMLElement>("[data-parallax]"))) {
        const n = (parseFloat(el.dataset.parallax ?? "") || 0) * k;
        if (!n) continue;
        gsap.fromTo(el, { y: -n }, { y: n, ease: "none", scrollTrigger: { trigger: el.parentElement ?? el, start: "top bottom", end: "bottom top", scrub: 0.6, invalidateOnRefresh: true } });
      }
      if (!lg) {
        for (const bar of Array.from(main.querySelectorAll<HTMLElement>("#how .how-bar"))) draw(bar, "top 80%");
      }
      const late = window.setTimeout(() => {
        for (const t of lines) {
          const el = t.targets()[0] as Element | undefined;
          if (el && t.progress() === 0 && !t.isActive() && el.getBoundingClientRect().top < innerHeight * 0.8) t.scrollTrigger?.kill(), t.play();
        }
      }, 4000);
      undo.push(() => clearTimeout(late));

      // 7. Section motion. Created after the pins above, so every start and end already counts their pin spacing.
      // Time-based, not scrubbed: a scene starts when its section comes into view and always plays at the same
      // calm pace, however fast the visitor scrolls (a fast flick no longer fast-forwards it). Once per visit.
      // Sections already scrolled past at load (deep link, reload) settle straight away. Transforms only.
      // Phones get shorter travel and nothing sideways.
      // 1119: section token pace (600ms), a touch longer on wide screens where the travel is longer.
      const DUR = secs("section") + (wide ? 0.1 : 0);
      const enter = (targets: Array<Element | null | undefined>, trigger: Element, from: gsap.TweenVars, start = "top 88%", stagger = 0, delay = 0) => {
        const list = free(targets);
        if (!list.length) return;
        // The tween's own trigger (not a separate onEnter): it also plays when the section is already in view or
        // scrolled past by the time this runs (a fast scroll during load), so nothing is left waiting off its rest.
        gsap.fromTo(list, from, {
          x: 0, y: 0, scale: 1, duration: DUR, ease: EASE, stagger, delay,
          scrollTrigger: { trigger, start, once: true, toggleActions: "play none none none" },
        });
      };
      const sec = (sel: string) => main.querySelector<HTMLElement>(sel);
      const q = (root: ParentNode | null, sel: string) => (root ? Array.from(root.querySelectorAll(sel)) : []);

      // a. Section heads drift in a little behind their section, for a layer of depth. The head wrapper moves as a
      //    block (the reveal engine only sets data-shown on it), so the title never slides over its own body text.
      //    In two-column sections the whole copy column moves instead (scene d, f).
      for (const id of ["#why-outlly", "#how", "#features", "#growth", "#compare", "#pricing"]) {
        const s = sec(id);
        if (s) enter(q(s, ".rv-head").slice(0, 1), s, { y: 48 * k }, "top 88%");
      }

      // b. "Publishes to": the ticker eases up to full size.
      const lt = main.querySelector<HTMLElement>("section.lt");
      if (lt) enter(q(lt, ".lt-viewport"), lt, { y: 28 * k, scale: 0.96 }, "top 88%");

      // c. How it works: the board rises into place (done well before the pin above takes it).
      const howS = sec("#how");
      if (howS) enter(q(howS, ".how-rail, ol"), howS, { y: 64 * k, scale: 0.97 }, "top 88%", 0.04);

      // d. Features (1183): its cards are a horizontal gallery (scene 10), which brings each one in as it arrives.

      // d2. Why Outlly (R1180): the five cards rise once, together. Nothing else moves in this section.
      const usp = sec("#why-outlly");
      if (usp) enter([usp.querySelector(".usp-grid")], usp, { y: 40 * k }, "top 88%");

      // e. Demo: the whole player comes forward like a screen. On lg it is done before the section pins.
      const demoS = sec("#demo");
      if (demoS) enter([demoS.firstElementChild], demoS, { y: 80 * k, scale: 0.93 }, "top 88%");

      // f. Why Outlly: the copy column rises; each point slides in from the right, one after another (beside the
      //    copy on lg; stacked on smaller screens they rise instead). The section clips sideways overflow.
      const why = sec("#why");
      if (why) {
        enter(q(why, ".rv-head").map((h) => h.parentElement), why, { y: 44 * k }, "top 88%");
        enter(q(why, "ul.divide-y > li"), why, lg ? { x: 70 } : { y: 28 * k }, "top 75%", 0.1);
      }

      // g. Platforms: the head lifts; on lg the bento columns move at different speeds, the middle one furthest.
      //    (Below lg the columns are display: contents and cannot move; the tiles' own reveal carries it.)
      const plat = sec("#platforms");
      if (plat) {
        enter(q(plat, ".bx-head > div"), plat, { y: 40 * k }, "top 88%", 0.06);
        if (lg) q(plat, ".bx > .bx-col").forEach((c, i) => enter([c], plat, { y: i % 2 ? 110 : 44 }, "top 70%", 0, i * 0.08));
      }

      // h. Comparison: the table rises (no scale: its header row is sticky and should stay crisp).
      const cmpS = sec("#compare");
      if (cmpS) enter(q(cmpS, "[data-cmp]"), cmpS, { y: 70 * k }, "top 88%");

      // i. Pricing (R1196): the plans are a gallery (scene 10), which brings each card in as it arrives. Only when every
      //    plan fits (nothing to drive) do they rise the old way: the middle of three leads, else each on its own.
      const pri = sec("#pricing");
      if (pri && still.some((g) => pri.contains(g))) {
        const cards = q(pri, "ul > li > article");
        if (wide && cards.length === 3) cards.forEach((c, i) => enter([c], pri, { y: i === 1 ? 30 : 80 }, "top 70%", 0, i === 1 ? 0 : 0.14));
        else cards.forEach((c) => enter([c], c, { y: 30 * k }, "top 92%"));
      }

      // j. FAQ: the question side rises, the answers a beat behind it.
      const faq = sec("#faq");
      if (faq) {
        const grid = faq.firstElementChild;
        enter([grid?.firstElementChild], faq, { y: 40 * k }, "top 88%");
        enter(q(faq, "[data-reveal]:not(.rv-head) > *").slice(0, 1), faq, { y: 80 * k }, "top 80%", 0, 0.15);
      }

      // k. Final call to action: the card swells to full size as it comes up (its walls and phone are scene 6).
      const cta = sec("section[aria-labelledby=cta-title]");
      if (cta) enter(q(cta, ".ap-canvas").slice(0, 1), cta, { y: 60 * k, scale: 0.94 }, "top 88%");

      // 5. Comparison: groups and rows opened by the visitor.
      const cmp = main.querySelector<HTMLElement>("[data-cmp]");
      if (cmp) {
        const onToggle = (e: Event) => {
          const d = e.target;
          if (!(d instanceof HTMLDetailsElement) || !d.open) return;
          if (d.matches("[data-cmp-group]")) rowsIn(d);
          else {
            const notes = Array.from(d.querySelectorAll<HTMLElement>(".cmp-note"));
            if (notes.length) gsap.fromTo(notes, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: secs("section"), ease: EASE, stagger: 0.05, clearProps: "opacity,transform" });
          }
        };
        cmp.addEventListener("toggle", onToggle, true); // toggle does not bubble; capture still sees it
        undo.push(() => cmp.removeEventListener("toggle", onToggle, true));
      }

      // R1576: one full re-measure now that every trigger exists, before the browser paints the build. Triggers made
      // after load each measure the page as it is when they are made (the hold room, later pins and the sheets below
      // not settled yet), so the first frame after the build showed two sheets pinned over the hero until the next
      // refresh put them back: a 1.0 layout shift on phones (Search Console's CLS, lab 1.02 on 12-24). Sorted first,
      // so pins refresh in page order.
      ScrollTrigger.sort();
      ScrollTrigger.refresh();

      // 6. Final call to action. R1637: in a turn of its own. It is the last thing on the page and the phone in it is
      //    costly to measure, so it no longer adds to the one long task above. ctx.add runs it inside this media set,
      //    so it is undone with the rest. Every pin above is settled by then, so its start needs no second re-measure.
      const finale = window.setTimeout(() => ctx.add(() => {
        const fc = main.querySelector<HTMLElement>("section[aria-labelledby=cta-title] .fc-stage");
        if (fc) {
          const [l, phone, r] = Array.from(fc.children) as HTMLElement[];
          const tiles = Array.from(fc.querySelectorAll<HTMLElement>(".fc-tile"));
          const tl = gsap.timeline({ paused: true, defaults: { ease: EASE, duration: secs("section") + 0.1, clearProps: "opacity,transform" } });
          if (wide && l && r) {
            tl.fromTo(l, { x: -90 }, { x: 0 }, 0).fromTo(r, { x: 90 }, { x: 0 }, 0);
          }
          if (phone) tl.fromTo(phone, { y: 110 * k }, { y: 0 }, 0.1);
          if (tiles.length) tl.fromTo(tiles, { opacity: 0, y: 44 }, { opacity: 1, y: 0, duration: secs("section"), stagger: { each: 0.06, from: "edges" } }, 0.2);
          ScrollTrigger.create({ trigger: fc, start: "top 88%", once: true, onEnter: () => tl.play() });
        }
      }), 60);
      undo.push(() => clearTimeout(finale));

      // Accordions, images and fonts change the page height after load: re-measure, at most once a frame. A height change
      // of 2px or less is skipped (R1466): a refresh can move the page by a pixel itself (rounded pins and room), and
      // refreshing for that pixel fed an endless re-measure on phones. Compared with the size at the last re-measure, so
      // small changes that add up still get one. R1576: that is the size just measured, so the observer's first call
      // (it always fires once on observe) does not run the whole refresh again.
      let raf = 0;
      let seenW = main.offsetWidth;
      let seenH = main.offsetHeight;
      const ro = new ResizeObserver(() => {
        const w = main.offsetWidth;
        const h = main.offsetHeight;
        if (w === seenW && Math.abs(h - seenH) <= 2) return;
        seenW = w;
        seenH = h;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => ScrollTrigger.refresh());
      });
      ro.observe(main);

      // Lenis moves the page from its own frame loop: update the triggers right there, once (the single
      // ScrollTrigger <-> Lenis sync; nothing uses scrollerProxy or normalizeScroll). Re-measure once it is attached:
      // Lenis may land after these triggers were built, and html.lenis changes the page height rules.
      let unhook = () => {};
      const stopWaiting = whenLenis((l) => {
        unhook = l.on("scroll", ScrollTrigger.update);
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => ScrollTrigger.refresh());
      });
      return () => {
        undo.forEach((f) => f());
        ro.disconnect();
        cancelAnimationFrame(raf);
        stopWaiting();
        unhook();
      };
    });

    // R1637: not before the text has its final font and is on screen. The build is one long task; run sooner, the headline
    // repaint the font asks for had to wait behind it, and a phone showed the finished hero seconds late (LCP 4 to 7 s
    // where the text was ready at 2). A visitor who moves first (or arrives at an anchor, or further down) gets it at once.
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    const queue = () => void build();
    let id = 0;
    let open = true;
    const shut = () => {
      open = false;
      MOVES.forEach((t) => window.removeEventListener(t, go));
    };
    function go() {
      if (!open) return;
      shut();
      id = w.requestIdleCallback ? w.requestIdleCallback(queue, { timeout: 700 }) : window.setTimeout(queue, 1);
    }
    MOVES.forEach((t) => window.addEventListener(t, go, { passive: true }));
    const wait = window.setTimeout(go, FONT_WAIT);
    if (window.scrollY > 0 || window.location.hash) go();
    else void document.fonts?.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(go)));
    return () => {
      shut();
      window.clearTimeout(wait);
      if (w.cancelIdleCallback) w.cancelIdleCallback(id);
      else window.clearTimeout(id);
      mm.revert();
    };
  }, []);
  return null;
}
