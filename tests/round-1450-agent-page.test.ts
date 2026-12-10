/*
 * R1450: the public Outlly Agent page (/features/agent).
 *
 * What is held here:
 *  1. The guided demo is a pure state machine: it stops at the approval step by itself, nothing after that step
 *     runs without an approval, and the furthest it ever goes is a label that says "(demo)".
 *  2. Nothing in the page's own files can reach a network: no fetch, no server action, no form post, no API path.
 *  3. The page is honest: sample data is labelled, the limits the agent has today are said out loud, and flagged
 *     messages never carry a draft reply.
 *  4. It is a real public page: in the page list (so sitemap, llms.txt and the share picture pick it up), open to a
 *     signed-out visitor, with a title, a description and questions of its own.
 *  5. The writing rules: no long dashes, the brief's twelve steps, four levels, eight modules and three examples.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import {
  AGENT_FAQ,
  AGENT_PAGE,
  AUTONOMY,
  AUTONOMY_NOTES,
  AUTONOMY_ROWS,
  COMMENTS,
  DEMO_PLATFORMS,
  DEMO_STEPS,
  FACETS,
  FINAL,
  HERO,
  INBOX,
  INSIGHTS,
  MODULES,
  PREVIEWS,
  PRIORITY,
  PUBLISH_LABEL,
  SCENARIOS,
  SECTIONS,
  STATUS_LABEL,
  USE_CASES,
  atGate,
  demoReducer,
  detailOf,
  finished,
  gateOf,
  initialDemo,
  progressOf,
  publishOf,
  running,
  statusOf,
  stepsOf,
  type DemoEvent,
  type DemoState,
  type ScenarioId,
} from "../lib/marketing/agent-page";
import { pageMeta } from "../lib/marketing/meta";
import { FEATURE_PAGES } from "../lib/marketing/product-pages";
import { PUBLIC_PAGES, pageByOgKey, pageByPath, pagesIn } from "../lib/marketing/page-registry";

const read = (p: string) => readFileSync(p, "utf8");
const DIR = "components/agentpage";
const LW = "components/ui/lightswind";
const PLAN = "components/ui/agent-plan.tsx";
const PAGE_FILES = [...readdirSync(DIR).map((f) => `${DIR}/${f}`), ...readdirSync(LW).map((f) => `${LW}/${f}`), PLAN, "lib/marketing/agent-page.ts", "app/(marketing)/features/agent/page.tsx"];
const run = (s: DemoState, ...events: DemoEvent[]) => events.reduce(demoReducer, s);
const ticks = (n: number): DemoEvent[] => Array.from({ length: n }, () => ({ type: "tick" }) as DemoEvent);
const IDS: ScenarioId[] = ["main", "creator", "business", "agency"];

describe("R1450 the guided demo is a state machine that stops for approval", () => {
  test("nothing happens until the instruction is sent", () => {
    const s = initialDemo();
    expect(s).toEqual({ scenario: "main", started: false, cursor: 0, decision: null });
    expect(running(s)).toBe(false);
    expect(run(s, ...ticks(5))).toEqual(s);
    expect(run(s, { type: "approve" })).toEqual(s);
    expect(progressOf(s)).toBe(0);
    for (let i = 0; i < stepsOf(s).length; i++) expect(statusOf(s, i)).toBe("waiting");
    for (const p of DEMO_PLATFORMS) expect(publishOf(s, p.id)).toBe("none");
  });

  for (const id of IDS) {
    test(`${id}: runs to the approval step and stops there by itself`, () => {
      const start = run(initialDemo(id), { type: "send" });
      const gate = gateOf(start);
      expect(gate).toBeGreaterThan(0);
      expect(stepsOf(start)[gate]).toBe("approval");
      // Far more ticks than there are steps: the run still stands at the approval step.
      const s = run(start, ...ticks(40));
      expect(s.cursor).toBe(gate);
      expect(atGate(s)).toBe(true);
      expect(running(s)).toBe(false);
      expect(s.decision).toBeNull();
      expect(statusOf(s, gate)).toBe("approval");
      for (let i = 0; i < gate; i++) expect(statusOf(s, i)).toBe("done");
      for (let i = gate + 1; i < stepsOf(s).length; i++) expect(statusOf(s, i)).toBe("waiting");
      for (const p of DEMO_PLATFORMS) expect(publishOf(s, p.id)).toBe("ready");
    });

    test(`${id}: only an approval lets the rest run, and it ends at a demo label`, () => {
      const gateState = run(initialDemo(id), { type: "send" }, ...ticks(40));
      const s = run(gateState, { type: "approve" }, ...ticks(40));
      expect(finished(s)).toBe(true);
      expect(running(s)).toBe(false);
      expect(progressOf(s)).toBe(100);
      for (const p of DEMO_PLATFORMS) expect(publishOf(s, p.id)).toBe("scheduled");
      expect(PUBLISH_LABEL.scheduled).toContain("(demo)");
      const last = stepsOf(s).length - 1;
      // A run that includes engagement ends on "needs your attention", with what was left for the creator.
      if (stepsOf(s)[last] === "engage") {
        expect(statusOf(s, last)).toBe("attention");
        expect(detailOf(s, last)).toBe(SCENARIOS[id].outcome);
      } else expect(statusOf(s, last)).toBe("done");
    });
  }

  test("an approval before the approval step does nothing", () => {
    const s = run(initialDemo(), { type: "send" }, ...ticks(3));
    expect(run(s, { type: "approve" })).toEqual(s);
    expect(run(s, { type: "reject" })).toEqual(s);
    expect(run(s, { type: "later" })).toEqual(s);
  });

  test("a rejection schedules nothing and skips what follows", () => {
    const s = run(initialDemo(), { type: "skip" }, { type: "reject" }, ...ticks(20));
    const gate = gateOf(s);
    expect(s.cursor).toBe(gate);
    expect(statusOf(s, gate)).toBe("attention");
    expect(detailOf(s, gate)).toContain("Nothing was scheduled");
    for (let i = gate + 1; i < stepsOf(s).length; i++) expect(statusOf(s, i)).toBe("skipped");
    for (const p of DEMO_PLATFORMS) expect(publishOf(s, p.id)).toBe("rejected");
    expect(finished(s)).toBe(false);
    // The visitor may change their mind.
    expect(finished(run(s, { type: "approve" }, ...ticks(20)))).toBe(true);
  });

  test("schedule later saves drafts and sets no time", () => {
    const s = run(initialDemo(), { type: "skip" }, { type: "later" }, ...ticks(20));
    expect(s.cursor).toBe(gateOf(s));
    expect(running(s)).toBe(false);
    for (const p of DEMO_PLATFORMS) expect(publishOf(s, p.id)).toBe("draft");
    expect(detailOf(s, stepsOf(s).indexOf("schedule"))).toContain("Nothing is scheduled");
  });

  test("skip, reset and choosing another instruction", () => {
    const s = run(initialDemo(), { type: "skip" });
    expect(atGate(s)).toBe(true);
    expect(run(s, { type: "skip" })).toEqual(s);
    expect(run(s, { type: "approve" }, { type: "reset" })).toEqual(initialDemo("main"));
    expect(run(s, { type: "scenario", id: "agency" })).toEqual(initialDemo("agency"));
    const started = run(s, { type: "scenario", id: "business", start: true });
    expect(started).toEqual({ scenario: "business", started: true, cursor: 0, decision: null });
    expect(running(started)).toBe(true);
    // Sending twice does not restart a run in hand.
    expect(run(started, ...ticks(2), { type: "send" }).cursor).toBe(2);
  });

  test("the reducer never returns anything but the four fields", () => {
    let s = initialDemo();
    const all: DemoEvent[] = [{ type: "send" }, { type: "tick" }, { type: "skip" }, { type: "later" }, { type: "reject" }, { type: "approve" }, { type: "tick" }, { type: "reset" }];
    for (const e of all) {
      s = demoReducer(s, e);
      expect(Object.keys(s).sort()).toEqual(["cursor", "decision", "scenario", "started"]);
    }
  });
});

describe("R1450 nothing on the page can reach a network", () => {
  const BANNED: [string, RegExp][] = [
    ["fetch", /\bfetch\s*\(/],
    ["axios", /\baxios\b/],
    ["XMLHttpRequest", /XMLHttpRequest/],
    ["sendBeacon", /sendBeacon/],
    ["WebSocket", /\bWebSocket\b|\bEventSource\b/],
    ["server action", /["']use server["']/],
    ["API path", /["'`]\/api\//],
    ["form post", /<form\b|method=["']post["']/i],
    ["server code", /@\/lib\/(db|prisma|agent|publish|inbox|social)\b/],
  ];
  for (const f of PAGE_FILES) {
    test(`${f} has no request in it`, () => {
      const src = read(f);
      for (const [name, re] of BANNED) expect({ file: f, name, hit: re.test(src) }).toEqual({ file: f, name, hit: false });
    });
  }

  test("the page's own files import only display code and data", () => {
    for (const f of PAGE_FILES.filter((x) => /\.tsx?$/.test(x))) {
      const from = [...read(f).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      for (const m of from) {
        const ok = m.startsWith("./") || ["react", "next", "next/link", "framer-motion", "lucide-react", "gsap", "gsap/ScrollTrigger", "@gsap/react"].includes(m) || /^@\/(components\/(agentpage|blog\/JsonLd|brand|marketing|partners|shared|ui)|lib\/(marketing|motion|utils|site-url))\b/.test(m);
        expect({ file: f, import: m, ok }).toEqual({ file: f, import: m, ok: true });
      }
    }
  });

  test("no new dependency came with the borrowed effects", () => {
    const pkg = read("package.json");
    for (const dep of ['"ogl"', '"three"', '"lightswind"', '"@react-three/fiber"']) expect(pkg).not.toContain(dep);
    // The four effects say where the idea came from, and the shader is plain WebGL.
    expect(read(`${LW}/ShaderBackdrop.tsx`)).toContain("getContext(");
    expect(read(`${LW}/ShaderBackdrop.tsx`)).toMatch(/lightswind/i);
  });

  test("the task marks in the demo come from 21st.dev's Agent Plan, and say so", () => {
    const plan = read(PLAN);
    expect(plan).toContain("21st.dev");
    expect(plan).toContain("Agent Plan");
    expect(plan).toContain("export function PlanStatusIcon");
    expect(plan).toContain("export function PlanStatusPop");
    // One markup for every visitor: reduced motion changes a duration, not what the server and the client render.
    expect(plan).not.toMatch(/initial=\{still/);
    expect(plan).not.toMatch(/animate=\{still/);
    expect(plan).toContain("duration: still ? 0 : 0.2");
    const demo = read(`${DIR}/LiveDemo.tsx`);
    expect(demo).toContain('from "@/components/ui/agent-plan"');
    expect(demo).toContain("<PlanStatusIcon status={st}");
    expect(demo).toContain("<PlanStatusPop status={st}");
  });
});

describe("R1450 the hero is a carriage window the visitor flies through", () => {
  const hero = read(`${DIR}/Hero.tsx`);
  const css = read(`${DIR}/agent.module.css`);

  test("the window, its neighbours and the seats are drawn, not a photo", () => {
    for (const part of ["sky", "wall", "seats", "copy", "land"]) expect(hero).toContain(`data-hero="${part}"`);
    expect(hero).toContain('fillRule="evenodd"'); // the wall is one shape with the windows cut out of it
    expect(hero).not.toMatch(/<img\b|next\/image|\.(png|jpe?g|webp|avif)["'`]/);
    expect(hero).toContain("<ShaderBackdrop drive={drive} />");
  });

  test("the flight follows the scroll without pinning, and reduced motion gets a still window", () => {
    expect(hero).toContain("const FLIGHT = `${MOTION_OK} and (min-height: 521px)`");
    expect(hero).toContain('const STILL = "(prefers-reduced-motion: reduce), (max-height: 520px)"');
    expect(hero).toContain("gsap.matchMedia()");
    expect(hero).toMatch(/scrollTrigger: \{ trigger: el, start: "top top", end: "bottom bottom", scrub: 0\.6/);
    expect(hero).not.toMatch(/\bpin:\s*true|pinSpacing|ScrollSmoother/); // the stage is CSS sticky; the site scrolls with Lenis
    expect((hero.match(/setArrived\(true\)/g) ?? []).length).toBe(2); // once when the flight lands, once for the still page
    expect(css).toContain("@media (prefers-reduced-motion: reduce), (max-height: 520px)");
    // The motion test's list of files that may scrub names this one, with the reason.
    expect(read("tests/round-1119-motion.test.ts")).toContain('"components/agentpage/Hero.tsx"');
  });

  test("the headline and the two ways on are in the window, and the console waits for the landing", () => {
    expect(hero).toContain('id="agent-h1"');
    expect(hero).toContain('<a href="#demo" onClick={glideClick("demo")}');
    expect(hero).toContain("<Console armed={arrived} />");
    expect(hero).toContain("const on = seen && armed;");
    expect(hero).toMatch(/<Tag className="ml-auto">Demo<\/Tag>/);
  });

  test("the page closes on the same window", () => {
    const fin = read(`${DIR}/Final.tsx`);
    expect(fin).toContain("<ShaderBackdrop band={0.21} day={1} />");
    for (const c of ["s.final", "s.finalRivets", "s.finalGlass", "s.finalNote"]) expect(fin).toContain(c);
    for (const c of [".final {", ".finalRivets", ".finalGlass", ".finalNote"]) expect(css).toContain(c);
    // The pricing note is one link, big enough for a thumb.
    expect(fin).toMatch(/<Link href="\/pricing" className=\{cn\("mt-6", s\.finalNote\)\}>/);
    expect(css).toMatch(/\.finalNote \{[^}]*min-height: 44px/);
  });
});

describe("R1450 every section and card arrives on scroll (GSAP, played once)", () => {
  const fx = read(`${DIR}/ScrollFx.tsx`);
  // The code without its comments (they explain the rules, so they name the things the code must not do).
  const code = fx.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const css = read(`${DIR}/agent.module.css`);
  const kinds = [...(fx.match(/FX_KINDS = \[([^\]]+)\]/)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]);
  const SECTION_FILES = ["parts", "LiveDemo", "Engagement", "Autonomy", "Memory", "Orchestration", "UseCases", "Final"].map((f) => `${DIR}/${f}.tsx`);

  test("one choreography file, mounted once inside the page root", () => {
    const page = read(`${DIR}/AgentPage.tsx`);
    expect(page).toContain('import { ScrollFx } from "./ScrollFx";');
    expect((page.match(/<ScrollFx \/>/g) ?? []).length).toBe(1);
    expect(page).not.toContain('"use client"');
    expect(fx).toContain("ref.current?.parentElement");
  });

  test("time-based and played once: scroll starts an entrance, it never scrubs, nothing pins", () => {
    expect(fx).toContain("gsap.matchMedia()");
    expect(fx).toContain("mm.add(MOTION_OK, () => enter(root, simple()))");
    expect(fx).toContain("ScrollTrigger.create({ trigger: el, start: `top ${START * 100}%`, once: true, onEnter: () => play(el) })");
    expect(code).not.toMatch(/scrub|\bpin:|pinSpacing|ScrollSmoother/);
    expect(code).not.toMatch(/["'](back|elastic|bounce)\./);
    expect(fx).toContain("const OUT = GSAP_EASE.out;");
    // Every piece is cleared when it lands, and a killed entrance leaves the content plainly visible.
    expect(fx).toContain('const CLEAR = "opacity,visibility,transform,transformOrigin,clipPath,transition";');
    expect(fx).toContain("tl.fromTo(list, from, { clearProps: CLEAR, ...to }, at)");
    expect(fx).toContain("if (list.length) gsap.set(list, { clearProps: CLEAR });");
    // Only opacity, transform and clip-path move on the way in.
    expect(code).not.toMatch(/\b(width|height|top|left|filter|strokeDashoffset|backgroundColor|boxShadow)\s*:/);
  });

  test("nothing stays hidden: a CSS hold with a failsafe, a sweep when scrolling stops, triggers measured again", () => {
    expect(css).toMatch(/:global\(html\.js\) \.page:not\(\[data-fx-on\]\) \[data-fx\] \{\s*opacity: 0;\s*animation: fxFailsafe 0s linear 2\.5s forwards;/);
    expect(fx).toContain('root.setAttribute("data-fx-on", "")');
    expect(fx).toContain('ScrollTrigger.addEventListener("scrollEnd", settled)');
    expect(fx).toContain('ScrollTrigger.removeEventListener("scrollEnd", settled)');
    expect(fx).toMatch(/const settled = \(\) => \{\s*remeasure\(\);\s*sweep\(\);/);
    // A refresh puts the scroll position back: never while the page moves, or a phone's native smooth scroll
    // (Try Demo, Lenis off on touch) stops half way. It waits for scrollEnd instead.
    expect(fx).toMatch(/if \(!stale \|\| !waiting\.size \|\| ScrollTrigger\.isScrolling\(\)\) return;\s*stale = false;\s*ScrollTrigger\.refresh\(\);/);
    expect(fx.match(/ScrollTrigger\.refresh\(/g)?.length).toBe(1);
    // Review R1450: a throw while starting shows the page, the end of the page plays what is left, and a control
    // reached by keyboard brings its block in at once.
    expect(fx).toMatch(/try \{\s*return arrive\(root, lite\);\s*\} catch \{\s*gsap\.set\(all\(root, "\[data-fx\]"\), \{ clearProps: "opacity" \}\);/);
    expect(fx).toContain("const end = window.scrollY + vh >= document.documentElement.scrollHeight - 2;");
    expect(fx).toContain("if (end || el.getBoundingClientRect().top < vh * START) play(el);");
    expect(fx).toContain('root.addEventListener("focusin", onFocus)');
    expect(fx).toContain('root.removeEventListener("focusin", onFocus)');
    // The old reveal hold on the memory bars is gone with the reveal wrappers.
    expect(css).not.toContain("[data-reveal]:not([data-shown]) .barFill");
  });

  test("every block names a kind the choreography knows, and the old reveal wrappers are gone", () => {
    expect(kinds.length).toBeGreaterThanOrEqual(10);
    const used = new Set<string>();
    for (const f of SECTION_FILES) {
      const src = read(f);
      expect({ file: f, reveal: /<Reveal\b|components\/marketing\/Reveal/.test(src) }).toEqual({ file: f, reveal: false });
      for (const m of src.matchAll(/data-fx="(\w+)"/g)) used.add(m[1]);
    }
    for (const k of used) expect({ kind: k, known: kinds.includes(k) }).toEqual({ kind: k, known: true });
    for (const k of kinds) expect({ kind: k, used: used.has(k) }).toEqual({ kind: k, used: true });
    // The FAQ no longer brings its own reveal (two engines would move the same rows).
    expect(read(`${DIR}/Final.tsx`)).toContain("<FAQ items={FAQ_ITEMS} />");
  });

  test("headline words rise out of masks, and the heading text is unchanged", () => {
    const parts = read(`${DIR}/parts.tsx`);
    expect(parts).toContain('<div className={s.head} data-fx="head">');
    expect(parts).toContain('{title.split(" ").map((w, i) => (');
    expect(parts).toContain("<span className={s.word}>");
    expect(css).toMatch(/\.word \{[^}]*overflow: hidden;/);
    expect(fx).toContain("yPercent: 118");
  });

  test("framer-motion and GSAP never move the same element, and the hub modules keep their centring", () => {
    // Containers and neighbours only: the motion pieces inside are framer's.
    expect(code).not.toMatch(/\[class\*=|motion\.|data-framer/);
    expect(fx).toContain('m.style.translate = "none";');
    expect(fx).toContain('onComplete: () => m.style.removeProperty("translate")');
    expect(fx).toContain('mods.forEach((m) => m.style.removeProperty("translate"));');
    expect(fx).toMatch(/xPercent: -50, yPercent: -50, x: 0, y: 0/);
  });

  test("phones get a short lift and fade, reduced motion gets nothing, a fine pointer gets the card light", () => {
    expect(fx).toContain("if (lite) light(kind, el, go);");
    expect(fx).toContain('mm.add("(hover: hover) and (pointer: fine)", () => glow(root))');
    expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\) \{\s*\.card::after \{/);
    expect(css).toContain(".card[data-lit]::after");
    // data-spot is the site's own spotlight (globals.css); this page's light has its own name.
    expect(fx).not.toContain("data-spot");
  });
});

describe("R1450 the page is honest about what is a demo and what is not built", () => {
  test("every sample thing carries a label", () => {
    const demo = read(`${DIR}/LiveDemo.tsx`);
    expect(demo).toContain("A guided demonstration with sample data");
    expect(demo).toContain("not connected to any social account");
    expect(demo).toMatch(/<Tag>Sample data<\/Tag>/);
    const eng = read(`${DIR}/Engagement.tsx`);
    expect((eng.match(/<Tag>Sample data<\/Tag>/g) ?? []).length).toBe(3);
    expect(eng).toContain("Approved in this demo. Nothing was sent.");
    expect(eng).toContain("Nothing is sent from this page.");
    const mem = read(`${DIR}/Memory.tsx`);
    expect(mem).toContain("<Tag>Example profile</Tag>");
    expect(mem).toContain("MEMORY.exampleTag");
    expect(read(`${DIR}/Hero.tsx`)).toContain("Approved in this demo. Nothing was published.");
  });

  test("the limits the agent has today are said, not hidden", () => {
    expect(SCENARIOS.main.outcome).toContain("cannot reply to Facebook comments");
    expect(SCENARIOS.agency.limit).toContain("one workspace at a time");
    const faq = AGENT_FAQ.map((f) => `${f.q} ${f.a}`).join(" ");
    expect(faq).toContain("Publishing always waits for your approval");
    expect(faq).toContain("Replying to Facebook comments is not supported yet");
    expect(faq).toContain("planned, not built");
    expect(faq).toContain("nothing is published and no message is sent");
    expect(AUTONOMY_NOTES.join(" ")).toContain("cannot do anything a platform's API does not allow");
    expect(AUTONOMY.every((a) => a.who[2] !== "agent")).toBe(true); // publishing is never the agent's alone
    expect(MODULES.filter((m) => m.state !== "today").map((m) => m.id).sort()).toEqual(["comments", "inbox", "intelligence", "publishing"]);
  });

  test("a flagged message never carries a draft, and every other one does", () => {
    for (const m of INBOX) {
      expect(!!m.draft).toBe(!m.flag);
      expect(!!m.priority).toBe(!!m.flag);
    }
    expect(PRIORITY.map((m) => m.priority)).toEqual(["Collaboration opportunity", "Customer complaint", "Urgent customer question"]);
    expect(INBOX.map((m) => m.kind)).toEqual(expect.arrayContaining(["Sales enquiry", "Collaboration", "General question"]));
  });

  test("no plan name, price or allowance on the page: /pricing says those", () => {
    const words = PAGE_FILES.map(read).join("\n");
    expect(words).not.toMatch(/\b(INR|Rs\.?|USD)\s?\d|₹|\$\d/);
    expect(words).not.toMatch(/\b(Starter|Studio|Pro Manager)\b/);
    expect(read(`${DIR}/Final.tsx`)).toContain('href="/pricing"');
  });
});

describe("R1450 a real public page", () => {
  const row = pageByPath(AGENT_PAGE.path);

  test("it is in the page list as a core page, and the eight feature pages are untouched", () => {
    expect(AGENT_PAGE.path).toBe("/features/agent");
    expect(row).toBeDefined();
    expect(row!.group).toBe("core");
    expect(row!.label).toBe("Outlly Agent");
    expect(row!.schema).toEqual(expect.arrayContaining(["Organization", "WebSite", "WebPage", "FAQPage", "BreadcrumbList"]));
    expect(pageByOgKey("features-agent")).toBe(row);
    expect(PUBLIC_PAGES[0].path).toBe("/");
    expect(pagesIn("feature").map((p) => p.path)).toEqual(FEATURE_PAGES.map((p) => `/features/${p.slug}`));
    expect(FEATURE_PAGES.some((p) => p.slug === "agent")).toBe(false);
  });

  test("a signed-out visitor can open it, and the signed-in agent stays where it was", () => {
    const mw = read("middleware.ts");
    const list = (name: string) => mw.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`))![1];
    expect(list("OPEN_PREFIX")).toContain('"/features/"');
    expect(list("WAITLIST_PREFIX")).toContain('"/features/"');
    expect(list("OPEN")).not.toContain('"/agent"');
    expect(AGENT_PAGE.app).toBe("/agent");
  });

  test("title, description and share card", () => {
    const m = pageMeta({ title: AGENT_PAGE.title, description: AGENT_PAGE.description, path: AGENT_PAGE.path, keywords: AGENT_PAGE.keywords, modified: AGENT_PAGE.updated, absoluteTitle: true });
    expect(m.title).toEqual({ absolute: "Outlly Agent: Your AI Social Media Workflow Agent" });
    expect(AGENT_PAGE.title.length).toBeLessThanOrEqual(60);
    expect(AGENT_PAGE.description.length).toBeGreaterThanOrEqual(120);
    expect(AGENT_PAGE.description.length).toBeLessThanOrEqual(180);
    expect(m.alternates?.canonical).toBe("/features/agent");
    expect((m.openGraph as { images: { url: string }[] }).images[0].url).toBe("/og/features-agent.png");
    expect(AGENT_PAGE.card.length).toBeLessThanOrEqual(64);
    expect(AGENT_PAGE.note.length).toBeLessThanOrEqual(121);
    expect(AGENT_PAGE.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("the route file carries the metadata and the three kinds of structured data", () => {
    const page = read("app/(marketing)/features/agent/page.tsx");
    expect(page).toContain("pageMeta(");
    for (const fn of ["webPageJsonLd(", "breadcrumbJsonLd(", "faqJsonLd("]) expect(page).toContain(fn);
    expect(page).not.toContain("use client");
    // A server file may take components from client files, never values.
    expect(page).not.toMatch(/from "@\/components\/agentpage\/(demo-store|Hero|LiveDemo)"/);
    const shell = read(`${DIR}/AgentPage.tsx`);
    expect(shell).not.toContain("use client");
    expect(shell).toContain('cn("dark", classic.classic, s.page)');
    for (const part of ["AgentHero", "SectionBar", "LiveDemo", "Engagement", "Autonomy", "Memory", "Orchestration", "UseCases", "AgentFaq", "FinalCta"]) expect(shell).toContain(`<${part} />`);
  });

  test("one h1, and every section the bar links to exists once", () => {
    const all = readdirSync(DIR).filter((f) => f.endsWith(".tsx")).map((f) => read(`${DIR}/${f}`)).join("\n");
    expect((all.match(/<h1\b/g) ?? []).length).toBe(1);
    for (const sec of SECTIONS) expect((all.match(new RegExp(`<section id="${sec.id}"`, "g")) ?? []).length).toBe(1);
    expect(SECTIONS.map((x) => x.id)).toEqual(["demo", "engagement", "control", "memory", "workflow", "examples"]);
    expect(read(`${DIR}/SectionBar.tsx`)).toContain('aria-label="On this page"');
  });

  test("the calls to action go to routes that exist", () => {
    const hero = read(`${DIR}/Hero.tsx`);
    const fin = read(`${DIR}/Final.tsx`);
    for (const src of [hero, fin]) {
      expect(src).toContain("<SignupCta next={AGENT_PAGE.app}");
      expect(src).toContain("href={AGENT_PAGE.app}");
      expect(src).toContain('href="#demo"');
    }
    expect(HERO.primary).toBe("Meet Your Agent");
    expect(HERO.secondary).toBe("See How It Works");
    expect(FINAL.primary).toBe("Start with Outlly");
    expect(FINAL.secondary).toBe("Explore the Agent");
    const all = PAGE_FILES.map(read).join("\n");
    expect(all).not.toMatch(/href=["'](#|javascript:)["']/);
    expect(all).not.toMatch(/href=["']\/(signup|register|login)["']/); // sign-up is the site's one SignupCta
  });
});

describe("R1450 the brief, as data", () => {
  test("the twelve steps, in order, and five statuses a visitor can read", () => {
    expect(DEMO_STEPS.map((d) => d.label)).toEqual([
      "Understanding your instruction",
      "Analysing the uploaded video",
      "Identifying the topic and key moments",
      "Generating platform-specific captions",
      "Preparing Instagram content",
      "Preparing YouTube content",
      "Preparing Facebook content",
      "Checking publishing requirements",
      "Waiting for your approval",
      "Scheduling approved content",
      "Monitoring engagement",
      "Reviewing comments and inbox messages",
    ]);
    expect(STATUS_LABEL).toMatchObject({ waiting: "Waiting", progress: "In progress", done: "Completed", attention: "Needs your attention", approval: "Awaiting approval" });
    expect(SCENARIOS.main.instruction).toBe(
      "Prepare this video for Instagram, YouTube and Facebook. Create suitable captions, schedule it for tomorrow, and monitor the engagement. Also help me manage the comments and inbox.",
    );
    for (const id of IDS) expect(stepsOf({ scenario: id })).toContain("approval");
  });

  test("three previews for every sample video, each with a caption and hashtags", () => {
    expect(DEMO_PLATFORMS.map((p) => p.format)).toEqual(["Instagram Reel", "YouTube Short", "Facebook Reel"]);
    for (const id of IDS) {
      for (const p of DEMO_PLATFORMS) {
        const pv = PREVIEWS[SCENARIOS[id].thumb][p.id];
        expect(pv.caption.length).toBeGreaterThan(20);
        expect(pv.hashtags.length).toBeGreaterThanOrEqual(2);
        for (const h of pv.hashtags) expect(h).toMatch(/^#[a-z0-9]+$/i);
      }
    }
  });

  test("comments, levels, memory, modules and examples", () => {
    expect(COMMENTS.map((c) => c.text)).toEqual(["Where can I find this product?", "Can you make a part 2?", "This was really helpful!", "What camera do you use?"]);
    for (const c of COMMENTS) expect(c.reply.length).toBeGreaterThan(10);
    expect(AUTONOMY.map((a) => a.name)).toEqual(["Assist", "Prepare", "Execute with approval", "Controlled automation"]);
    for (const a of AUTONOMY) expect(a.who.length).toBe(AUTONOMY_ROWS.length);
    expect(FACETS.map((f) => f.label)).toEqual(["Preferred content tone", "Audience interests", "Successful content formats", "Posting preferences", "Platform-specific performance", "Frequently used hashtags"]);
    expect(INSIGHTS.map((i) => i.text)).toEqual(expect.arrayContaining(["Your audience has responded better to curiosity-led hooks in your recent content.", "Your Instagram audience engages more with shorter captions."]));
    expect(MODULES.map((m) => m.name)).toEqual(["Content Analysis", "Caption Generation", "Platform Adaptation", "Publishing", "Comments", "Inbox", "Analytics", "Personal Intelligence"]);
    expect(USE_CASES.map((u) => SCENARIOS[u.id].who)).toEqual(["The Creator", "The Small Business", "The Agency"]);
    expect(HERO.message).toBe("One instruction. One intelligent agent. Your entire content workflow in motion.");
    expect(AGENT_FAQ.length).toBe(6);
    expect(new Set(AGENT_FAQ.map((f) => f.id)).size).toBe(6);
  });

  test("no long dashes anywhere a visitor reads, and the motion has an off switch", () => {
    for (const f of PAGE_FILES) expect({ file: f, dash: /[\u2013\u2014]/.test(read(f)) }).toEqual({ file: f, dash: false });
    const css = read(`${DIR}/agent.module.css`);
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain('[data-live="0"]');
    expect(read(`${LW}/lightswind.module.css`)).toContain("prefers-reduced-motion");
    expect(read(`${LW}/ShaderBackdrop.tsx`)).toMatch(/reduced\(\)|prefers-reduced-motion/);
    expect(read("app/globals.css")).not.toContain("agentpage");
  });
});
