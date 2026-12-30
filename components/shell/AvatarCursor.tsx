"use client";
import { useEffect, useRef, useState } from "react";
import { OrbArt } from "@/components/brand/OrbAvatar";
import { useUser } from "@/components/shell/UserContext";
import { defaultFace, faceSrc, resolveAvatar } from "@/lib/avatar";
import { CursorFx } from "@/components/shared/CursorFx";

/**
 * Avatar cursor (10-15): the mouse pointer becomes your avatar (photo, face or a saved orb), no arrow.
 * On clickable things the avatar gets a lime ring; text fields keep the normal text cursor, so
 * typing and selecting still feel native. Mouse and trackpad only (touch has no cursor), and the
 * system cursor comes back under forced colours. On by default; Settings > Look turns it off
 * (saved per device). 1070: while it is on, a lime ring trails the avatar (CursorFx variant="ring").
 * 1081: on clickable things it turns into an arrow with a small avatar badge, and the ring steps aside, so
 * neither ever covers the label you are about to click.
 * R1626: the drawing lives at a short blob: address, and the picture in it is cut down to 96px first. Every element
 * on the page takes its cursor from the one variable below, so with the picture written into the variable itself the
 * browser read those tens of thousands of characters again for every element of every style change: a hover anywhere
 * in the studio cost four times what it should.
 */
const KEY = "outly-avatar-cursor";
const EVT = "outly-avatar-cursor";

export function cursorEnabled() {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}
export function setCursorEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {}
  window.dispatchEvent(new Event(EVT));
}

/* Avatar only, no arrow (10-15b): a 32px round cursor, hotspot in the centre. 32px is the size every
 * browser renders anywhere on the page (bigger cursors get swapped for the system one near the edges).
 * A thin dark halo keeps it visible on white; on clickable things a lime ring appears around it. */
const SIZE = 32;
const C = SIZE / 2;
const open = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`;
const wrap = (inner: string) => `${open}<circle cx="${C}" cy="${C}" r="12.6" fill="#fff" stroke="rgba(21,19,26,.35)" stroke-width="1"/>${inner}</svg>`;

/* On clickable things (1081): the avatar used to sit centred on the pointer, right over the tab or button
 * label being clicked. Now it becomes a pointer: an arrow whose tip is the hotspot, with the avatar as a
 * small lime-ringed badge below-right of it, where a normal cursor's tail is. Everything above and left of
 * the tip stays visible, so you can read what you are about to click. */
const HOT_HX = 2;
const HOT_HY = 2;
const BADGE = 23.2; // badge centre, both axes
const ARROW = "M2 2 L2 17.2 L6.1 13.4 L8.9 19.8 L11.7 18.6 L9 12.4 L14.6 12.4 Z";
const wrapHot = (inner: string) =>
  `${open}<path d="${ARROW}" fill="#15131a" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>` +
  `<circle cx="${BADGE}" cy="${BADGE}" r="8.6" fill="#fff" stroke="rgba(21,19,26,.35)" stroke-width="1"/>` +
  inner +
  `<circle cx="${BADGE}" cy="${BADGE}" r="7.9" fill="none" stroke="#c6f432" stroke-width="1.6"/></svg>`;
const css = (url: string, hx = C, hy = C) => `url("${url}") ${hx} ${hy}, ${hx === C ? "auto" : "pointer"}`;
const drawing = (svg: string) => URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));

const PICTURE = 96; // px: the 23px avatar on the sharpest screens
/** The picture at cursor size, square, cropped to its middle. Null when the browser cannot draw this kind (an SVG). */
async function small(b: Blob): Promise<string | null> {
  try {
    const img = await createImageBitmap(b);
    const side = Math.min(img.width, img.height);
    const c = document.createElement("canvas");
    c.width = c.height = Math.min(PICTURE, side);
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, c.width, c.height);
    img.close();
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

async function photoData(src: string): Promise<string | null> {
  try {
    const r = await fetch(src, { mode: "cors", referrerPolicy: "no-referrer" });
    if (!r.ok) return null;
    const b = await r.blob();
    const cut = await small(b);
    if (cut) return cut;
    if (b.size > 400_000) return null;
    return await new Promise((ok) => {
      const fr = new FileReader();
      fr.onload = () => ok(typeof fr.result === "string" ? fr.result : null);
      fr.onerror = () => ok(null);
      fr.readAsDataURL(b);
    });
  } catch {
    return null;
  }
}

export function AvatarCursor() {
  const user = useUser();
  const seed = user.email || user.id;
  const r = resolveAvatar(user.avatar, seed);
  // R1377: a face is a picture, so it takes the photo path. Only an orb saved earlier is still drawn as SVG.
  const orb = "orb" in r ? r.orb : null;
  const fallback = faceSrc(defaultFace(seed));
  const picture = "photo" in r ? r.photo : "face" in r ? faceSrc(r.face) : null;
  const art = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);

  useEffect(() => {
    const sync = () => setOn(cursorEnabled());
    sync();
    window.addEventListener(EVT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    let urls: string[] = [];
    const clear = () => {
      root.removeAttribute("data-avatar-cursor");
      root.style.removeProperty("--avatar-cursor");
      root.style.removeProperty("--avatar-cursor-hover");
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls = [];
    };
    if (!on || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return clear;
    let dead = false;

    const orbInner = (size: number, at: number) => {
      const svg = art.current?.querySelector("svg");
      if (!svg) return "";
      const c = svg.cloneNode(true) as SVGSVGElement;
      c.removeAttribute("class");
      c.setAttribute("x", String(at));
      c.setAttribute("y", String(at));
      c.setAttribute("width", String(size));
      c.setAttribute("height", String(size));
      return new XMLSerializer().serializeToString(c);
    };
    const photoInner = (data: string, size: number, at: number) => {
      const cx = at + size / 2;
      return `<defs><clipPath id="ac"><circle cx="${cx}" cy="${cx}" r="${size / 2}"/></clipPath></defs>` +
        `<image href="${data}" xlink:href="${data}" x="${at}" y="${at}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice" clip-path="url(#ac)"/>` +
        `<circle cx="${cx}" cy="${cx}" r="${size / 2}" fill="none" stroke="#fff" stroke-width="1.6"/>`;
    };
    const apply = (normal: string, hover: string) => {
      if (dead || !normal) return;
      clear();
      urls = [drawing(wrap(normal)), drawing(wrapHot(hover))];
      root.style.setProperty("--avatar-cursor", css(urls[0]!));
      root.style.setProperty("--avatar-cursor-hover", css(urls[1]!, HOT_HX, HOT_HY));
      root.setAttribute("data-avatar-cursor", "");
    };

    const show = async (src: string) => {
      const d = await photoData(src);
      if (d) apply(photoInner(d, 23, C - 11.5), photoInner(d, 13.6, BADGE - 6.8));
      return !!d;
    };
    // the orb's own glow sits inside its 100-unit box, so it gets a little more room than a picture
    if (!picture) apply(orbInner(26, C - 13), orbInner(15, BADGE - 7.5));
    // a photo that cannot be read (blocked or gone) falls back to the person's default face, as the avatar itself does
    else void show(picture).then((ok) => (ok || picture === fallback ? ok : show(fallback)));
    return () => {
      dead = true;
      clear();
    };
  }, [on, picture, fallback, orb?.color, orb?.face]);

  return (
    <>
      <div ref={art} aria-hidden="true" style={{ position: "fixed", width: 0, height: 0, overflow: "hidden", pointerEvents: "none" }}>
        {orb && <OrbArt orb={orb} size={24} />}
      </div>
      {on && <CursorFx variant="ring" />}
    </>
  );
}

/** Settings switch for the avatar cursor. */
export function CursorToggle() {
  const [on, setOn] = useState(true);
  useEffect(() => setOn(cursorEnabled()), []);
  return (
    <div className="mt-5 flex items-center justify-between gap-4 rounded-2xl p-3 pl-4 hairline">
      <div className="min-w-0">
        <p className="text-sm font-semibold" id="ac-l">Avatar cursor</p>
        <p className="text-[13px] text-muted-foreground" id="ac-d">Your avatar follows the mouse pointer, with a lime ring trailing it. Text fields keep the normal cursor.</p>
      </div>
      <label className="flex min-h-[44px] shrink-0 cursor-pointer items-center">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          aria-labelledby="ac-l"
          aria-describedby="ac-d"
          onChange={(e) => {
            setOn(e.target.checked);
            setCursorEnabled(e.target.checked);
          }}
          className="peer sr-only"
        />
        <span aria-hidden className="relative h-7 w-12 shrink-0 rounded-full bg-muted transition-colors peer-checked:bg-lime peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 after:absolute after:left-1 after:top-1 after:h-5 after:w-5 after:rounded-full after:bg-background after:shadow after:transition-transform after:duration-300 peer-checked:after:translate-x-5" />
      </label>
    </div>
  );
}
