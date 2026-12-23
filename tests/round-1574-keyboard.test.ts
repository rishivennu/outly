/**
 * R1574 the phone keyboard: one watcher for the whole app writes the visible viewport on <html> (--vvh, --vv-top,
 * --kb, data-kb), and CSS keeps the focused field and the Agent composer over the keyboard, hides the tab bar while
 * typing and lifts bottom sheets. The math is lib/keyboard-core.ts; the wiring is pinned in the source.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CLOSED, isEditable, isZoomed, keyboardState, keyboardThreshold, nextBaseline, revealDelta, sameKeyboard } from "@/lib/keyboard-core";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const phone = { innerHeight: 844, vvHeight: 844, vvTop: 0, scale: 1, baseline: 844, editable: true };

describe("keyboard state", () => {
  test("closed: nothing shrank, or it shrank too little to be a keyboard", () => {
    expect(keyboardState(phone)).toEqual({ open: false, kb: 0, vvh: 844, top: 0, focused: true });
    // An address bar or a predictive strip is under the threshold.
    expect(keyboardState({ ...phone, vvHeight: 844 - 100 }).open).toBe(false);
    expect(keyboardThreshold(844)).toBeCloseTo(151.92);
    expect(keyboardThreshold(400)).toBe(120);
  });
  test("open on iOS: the visual viewport shrinks over a full-height layout", () => {
    expect(keyboardState({ ...phone, vvHeight: 508.4 })).toEqual({ open: true, kb: 336, vvh: 508, top: 0, focused: true });
  });
  test("an iOS pan moves the visible top, and the covered part is measured from the layout's bottom", () => {
    expect(keyboardState({ ...phone, vvHeight: 508, vvTop: 120.6 })).toEqual({ open: true, kb: 215, vvh: 508, top: 121, focused: true });
  });
  test("Android resizing the layout: open, with nothing covered, so no offset is applied twice", () => {
    expect(keyboardState({ ...phone, innerHeight: 500, vvHeight: 500 })).toEqual({ open: true, kb: 0, vvh: 500, top: 0, focused: true });
  });
  test("no text field focused, or a pinch zoom, is never a keyboard", () => {
    expect(keyboardState({ ...phone, vvHeight: 500, editable: false })).toEqual({ ...CLOSED, vvh: 844 });
    expect(keyboardState({ ...phone, vvHeight: 400, scale: 2 }).open).toBe(false);
    expect(keyboardState({ ...phone, vvHeight: 400, scale: 2 }).vvh).toBe(844);
    expect(isZoomed(1.005)).toBe(false);
    expect(isZoomed(1.2)).toBe(true);
  });
  test("landscape: a smaller screen with a keyboard still counts", () => {
    const land = { innerHeight: 390, vvHeight: 190, vvTop: 0, scale: 1, baseline: 390, editable: true };
    expect(keyboardState(land)).toEqual({ open: true, kb: 200, vvh: 190, top: 0, focused: true });
    expect(keyboardState({ ...land, vvHeight: 300 }).open).toBe(false);
  });
  test("never a negative cover or height", () => {
    const s = keyboardState({ ...phone, innerHeight: 600, vvHeight: 610, vvTop: 0, baseline: 900 });
    expect(s.open).toBe(true);
    expect(s.kb).toBe(0);
    expect(keyboardState({ ...phone, vvHeight: 400, vvTop: -20 }).top).toBe(0);
  });
  test("states compare by value", () => {
    expect(sameKeyboard(keyboardState(phone), keyboardState(phone))).toBe(true);
    expect(sameKeyboard(keyboardState(phone), keyboardState({ ...phone, vvHeight: 500 }))).toBe(false);
  });
});

describe("baseline", () => {
  const s = { width: 390, innerHeight: 844, scale: 1, editable: false, stable: true };
  test("the first sample, and a new width (rotation, split screen), start over", () => {
    expect(nextBaseline(null, s)).toEqual({ w: 390, h: 844 });
    expect(nextBaseline({ w: 390, h: 844 }, { ...s, width: 844, innerHeight: 390, editable: true })).toEqual({ w: 844, h: 390 });
  });
  test("a taller layout always raises it; a shorter one only once nothing is focused and it held still", () => {
    expect(nextBaseline({ w: 390, h: 700 }, { ...s, editable: true, stable: false })).toEqual({ w: 390, h: 844 });
    const prev = { w: 390, h: 844 };
    expect(nextBaseline(prev, { ...s, innerHeight: 500, editable: true })).toBe(prev);
    expect(nextBaseline(prev, { ...s, innerHeight: 500, stable: false })).toBe(prev);
    expect(nextBaseline(prev, { ...s, innerHeight: 790 })).toEqual({ w: 390, h: 790 });
    expect(nextBaseline(prev, { ...s, innerHeight: 790, scale: 2 })).toBe(prev);
  });
});

describe("text fields", () => {
  test("inputs that type, textareas, selects and contenteditable bring up the keyboard", () => {
    expect(isEditable({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditable({ tagName: "input", type: "search" })).toBe(true);
    expect(isEditable({ tagName: "INPUT" })).toBe(true);
    expect(isEditable({ tagName: "INPUT", type: "email" })).toBe(true);
    expect(isEditable({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditable({ tagName: "SELECT" })).toBe(true);
    expect(isEditable({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });
  test("buttons, toggles, files, read-only and disabled fields do not", () => {
    for (const type of ["checkbox", "radio", "range", "button", "submit", "file", "reset", "color", "hidden"]) expect(isEditable({ tagName: "INPUT", type })).toBe(false);
    expect(isEditable({ tagName: "INPUT", type: "text", readOnly: true })).toBe(false);
    expect(isEditable({ tagName: "TEXTAREA", disabled: true })).toBe(false);
    expect(isEditable({ tagName: "BUTTON" })).toBe(false);
    expect(isEditable({ tagName: "DIV" })).toBe(false);
    expect(isEditable(null)).toBe(false);
  });
});

describe("bringing a covered field into view", () => {
  const view = { top: 100, bottom: 500 };
  test("a visible field stays put", () => {
    expect(revealDelta({ top: 200, bottom: 240 }, view)).toBe(0);
  });
  test("under the keyboard: scroll down just enough, with a margin", () => {
    expect(revealDelta({ top: 600, bottom: 640 }, view)).toBe(152);
  });
  test("above the visible top, or taller than the room: line up its top", () => {
    expect(revealDelta({ top: 40, bottom: 80 }, view)).toBe(-72);
    expect(revealDelta({ top: 300, bottom: 900 }, view)).toBe(188);
  });
  test("no room at all: leave it", () => {
    expect(revealDelta({ top: 10, bottom: 20 }, { top: 100, bottom: 110 })).toBe(0);
  });
});

describe("wiring", () => {
  const css = read("app/keyboard.css");
  test("the viewport resizes the layout on Android, also after the Home Screen zoom lock rewrites it", () => {
    expect(read("app/layout.tsx")).toContain('interactiveWidget: "resizes-content"');
    expect(read("app/layout.tsx")).toContain('import "./keyboard.css";');
    expect(read("lib/zoom-lock.ts")).toContain("interactive-widget=resizes-content");
  });
  test("one watcher, mounted once in the root", () => {
    const root = read("components/shared/RootClient.tsx");
    expect(root.split("startKeyboardWatch()").length - 1).toBe(1);
    expect(root).toContain('import { startKeyboardWatch } from "@/lib/use-mobile-keyboard";');
    const hook = read("lib/use-mobile-keyboard.ts");
    expect(hook.startsWith('"use client";')).toBe(true);
    expect(hook).toContain("useSyncExternalStore(subscribe");
    for (const v of ["--vvh", "--vv-top", "--kb"]) expect(hook).toContain(`put("${v}"`);
    expect(hook).toContain('root.setAttribute("data-kb", "open")');
    expect(hook).toContain('vv?.removeEventListener("scroll", schedule);');
    expect(hook).toContain('document.removeEventListener("focusin", onFocus);');
    expect(hook).toContain('window.matchMedia("(pointer: coarse)")');
    expect(hook).toContain('reduce ? "auto" : "smooth"');
  });
  test("the tab bar steps out and its room goes, safe area and sheets follow the keyboard", () => {
    expect(css).toContain('html[data-kb="open"] { --sa-b: 0px; }');
    expect(css).toContain('html[data-kb="open"] .mtab {');
    expect(css).toContain('html[data-kb="open"] .app-tabbar-wrap {');
    expect(css).toContain('html[data-kb="open"] #main { padding-bottom: 0; }');
    expect(css).toContain("bottom: var(--kb, 0px); max-height: calc(var(--vvh, 100dvh) - var(--sa-t) - 12px);");
    expect(css).toContain('html[data-kb="open"] .kb-fit { top: var(--vv-top, 0px); bottom: auto; height: var(--vvh, 100dvh); }');
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    // Every field 16px on any touch screen up to 1023px, portals and sheets too, so a focus never zooms the page.
    expect(read("app/globals.css")).toContain("@media (max-width: 767px), (pointer: coarse) and (max-width: 1023.98px) {\n  input:not([type=\"checkbox\"])");
    expect(read("components/shared/Sheet.tsx")).toContain('"lg-glass kb-sheet fixed');
    for (const f of ["components/shared/ConfirmDialog.tsx", "components/posts/PostModal.tsx", "components/shell/CommandPalette.tsx"]) expect(read(f)).toContain("kb-fit fixed inset-0");
  });
  test("the Agent workspace is the visible area while typing, and keeps its measured height otherwise", () => {
    expect(css).toContain('html[data-kb="open"] [data-agent-workspace] {');
    expect(css).toContain("top: var(--vv-top, 0px); left: 0; right: 0; bottom: auto;");
    const view = read("components/agent/AgentView.tsx");
    expect(view).toContain("const typing = useKeyboardOpen();");
    expect(view).toContain('["--agent-h" as string]: `${height}px`');
    expect(view).not.toContain("> 150");
    expect(read("components/agent/chat-core.ts")).not.toContain("layoutViewport");
    const composer = read("components/agent/Composer.tsx");
    expect(composer).toContain("max-h-[min(14rem,calc(var(--vvh,100dvh)*0.32))]");
    expect(composer).toContain("e.keyCode === 229");
    expect(composer).toContain("el.focus({ preventScroll: true });");
  });
});

describe("the watcher on a fake phone", () => {
  test("writes the vars and data-kb, follows the keyboard both ways, and cleans up", async () => {
    const g = globalThis as Record<string, unknown>;
    const saved = ["window", "document", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "Element"].map((k) => [k, g[k]] as const);
    const frames: (() => void)[] = [];
    const flush = () => {
      for (let i = 0; i < 100 && frames.length; i++) frames.shift()!();
    };
    const on = (bag: Record<string, Set<() => void>>) => ({
      addEventListener: (t: string, f: () => void) => (bag[t] ??= new Set()).add(f),
      removeEventListener: (t: string, f: () => void) => bag[t]?.delete(f),
    });
    const fire = (bag: Record<string, Set<() => void>>, t: string) => bag[t]?.forEach((f) => f());
    class FakeElement {
      tagName = "TEXTAREA";
      parentElement = null;
      getBoundingClientRect() {
        return { top: 700, bottom: 750 };
      }
    }
    const vvBag: Record<string, Set<() => void>> = {};
    const winBag: Record<string, Set<() => void>> = {};
    const docBag: Record<string, Set<() => void>> = {};
    const vv = { height: 844, offsetTop: 0, scale: 1, ...on(vvBag) };
    const style = new Map<string, string>();
    const attrs = new Map<string, string>();
    const doc = {
      activeElement: null as FakeElement | null,
      hidden: false,
      body: {},
      documentElement: {
        style: { setProperty: (k: string, v: string) => style.set(k, v), removeProperty: (k: string) => style.delete(k) },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
      },
      ...on(docBag),
    };
    const media = { matches: true, addEventListener() {}, removeEventListener() {} };
    g.window = { visualViewport: vv, innerHeight: 844, innerWidth: 390, matchMedia: () => media, ...on(winBag) };
    g.document = doc;
    g.requestAnimationFrame = (f: () => void) => (frames.push(f), frames.length);
    g.cancelAnimationFrame = () => {};
    g.getComputedStyle = () => ({ overflowY: "visible" });
    g.Element = FakeElement;
    try {
      const m = await import("@/lib/use-mobile-keyboard");
      const stop = m.startKeyboardWatch();
      const again = m.startKeyboardWatch();
      flush();
      expect(style.get("--vvh")).toBe("844px");
      expect(style.get("--kb")).toBe("0px");
      expect(attrs.has("data-kb")).toBe(false);
      // Focus a field and the keyboard comes up over the layout (iOS).
      doc.activeElement = new FakeElement();
      fire(docBag, "focusin");
      vv.height = 508;
      fire(vvBag, "resize");
      flush();
      expect(attrs.get("data-kb")).toBe("open");
      expect(style.get("--vvh")).toBe("508px");
      expect(style.get("--kb")).toBe("336px");
      expect(m.keyboardNow().open).toBe(true);
      // iOS pans the visible area.
      vv.offsetTop = 100;
      fire(vvBag, "scroll");
      flush();
      expect(style.get("--vv-top")).toBe("100px");
      expect(style.get("--kb")).toBe("236px");
      // Closing it puts back the full height, with no stale offset.
      doc.activeElement = null;
      fire(docBag, "focusout");
      vv.height = 844;
      vv.offsetTop = 0;
      fire(vvBag, "resize");
      flush();
      expect(attrs.has("data-kb")).toBe(false);
      expect(style.get("--vvh")).toBe("844px");
      expect(style.get("--vv-top")).toBe("0px");
      expect(style.get("--kb")).toBe("0px");
      // A desktop pointer never counts a resize as a keyboard.
      media.matches = false;
      doc.activeElement = new FakeElement();
      vv.height = 400;
      fire(vvBag, "resize");
      flush();
      expect(attrs.has("data-kb")).toBe(false);
      again();
      expect(vvBag.resize?.size).toBe(1);
      stop();
      expect(vvBag.resize?.size).toBe(0);
      expect(docBag.focusin?.size).toBe(0);
      expect(winBag.resize?.size).toBe(0);
      expect(style.size).toBe(0);
    } finally {
      for (const [k, v] of saved) g[k] = v;
    }
  });
});
