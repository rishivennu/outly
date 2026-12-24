/**
 * R1577: the founder section on the landing page (components/marketing/Founder.tsx), its switch in Admin > Landing
 * page, its photo and its Person node. The Organization node stays without anything personal (R1373).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { LANDING_DEFAULT, LANDING_SECTIONS, hiddenAnchors, shown } from "../lib/landing";
import { FOUNDER, FOUNDER_NOTE, FOUNDER_STICKERS, founderJsonLd } from "../lib/marketing/founder";
import { siteJsonLd } from "../lib/marketing/site-jsonld";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1577 registry and wiring", () => {
  test("founder sits right after Trust, on by default, with its own anchor; the older pins stay", () => {
    const ids = LANDING_SECTIONS.map((s) => s.id);
    expect(ids.indexOf("founder")).toBe(ids.indexOf("trust") + 1);
    expect(ids.indexOf("pricing")).toBe(ids.indexOf("founder") + 1);
    expect([ids.indexOf("try"), ids.indexOf("usp"), ids.indexOf("how"), ids.indexOf("engine"), ids.indexOf("features")]).toEqual([1, 2, 3, 4, 5]);
    const f = LANDING_SECTIONS.find((s) => s.id === "founder")!;
    expect(f.anchor).toBe("founder");
    expect(f.label).toBe("Founder");
    expect(LANDING_SECTIONS.filter((s) => s.anchor === "founder").length).toBe(1);
    expect(shown(LANDING_DEFAULT, "founder")).toBe(true);
    expect(shown(null, "founder")).toBe(true);
    const off = { ...LANDING_DEFAULT, sections: { ...LANDING_DEFAULT.sections, founder: false } };
    expect(shown(off, "founder")).toBe(false);
    expect(hiddenAnchors(off)).toEqual(["founder"]);
  });

  test("the landing page renders it between Trust and Pricing, behind its switch, with the Person node", () => {
    const page = read("app/(marketing)/page.tsx");
    const trust = page.indexOf("<Panel><Trust /></Panel>");
    const founder = page.indexOf('{on("founder") && <Panel><Founder /></Panel>}');
    const pricing = page.indexOf("<Panel><Pricing");
    expect(trust).toBeGreaterThan(0);
    expect(founder).toBeGreaterThan(trust);
    expect(pricing).toBeGreaterThan(founder);
    expect(page).toContain('{on("founder") && <JsonLd data={founderJsonLd(siteUrl())} />}');
  });
});

describe("R1577 the section", () => {
  const src = read("components/marketing/Founder.tsx");

  test("is a labelled section with the photo, the name and the note", () => {
    expect(src).toContain('<section id="founder"');
    expect(src).toContain('aria-labelledby="founder-title"');
    expect(src).toContain('id="founder-title"');
    expect(src).toContain("src={FOUNDER.photo.src}");
    expect(src).toContain("alt={`${FOUNDER.name}, founder of Outlly`}");
    for (const k of ["hello", "build", "public", "signoff"]) expect(src).toContain(`FOUNDER_NOTE.${k}`);
    expect(src).toContain("{FOUNDER.rule}");
    // a server component: no client directive, so the page keeps rendering it on the server
    expect(src.startsWith('"use client"')).toBe(false);
  });

  test("outside links open in a new tab safely and say so; email is a mailto", () => {
    const blank = src.match(/target="_blank"/g) ?? [];
    expect(blank.length).toBe(2);
    expect((src.match(/rel="noopener noreferrer"/g) ?? []).length).toBe(2);
    expect(src).toContain("(opens in a new tab)");
    expect(src).toContain("href={`mailto:${FOUNDER.email}`}");
  });

  test("the photo is a small webp in public/", () => {
    const p = `public${FOUNDER.photo.src}`;
    expect(existsSync(p)).toBe(true);
    const b = readFileSync(p);
    expect(b.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(b.subarray(8, 12).toString("latin1")).toBe("WEBP");
    expect(statSync(p).size).toBeLessThan(40_000);
  });
});

describe("R1577 the copy", () => {
  const all = [...Object.values(FOUNDER_NOTE), FOUNDER.rule, ...FOUNDER_STICKERS.map((s) => s.label)].join(" ");

  test("his facts, and links that are his", () => {
    expect(FOUNDER.name).toBe("Rishi Vennu");
    expect(FOUNDER.fullName).toBe("Tejeswara Naidu Vennu");
    expect(FOUNDER.place).toBe("Vizianagaram, India");
    expect(FOUNDER.email).toBe("rishi@outlly.com");
    expect(FOUNDER.linkedin).toMatch(/^https:\/\/www\.linkedin\.com\/in\//);
    expect(FOUNDER.instagram.href).toBe("https://www.instagram.com/bizwithrishi/");
    expect(FOUNDER_NOTE.hello).toContain(FOUNDER.instagram.handle);
  });

  test("no em dashes, no promise about X or image generation", () => {
    expect(all).not.toContain("\u2014");
    expect(all).not.toMatch(/\bX\b|image generation/i);
  });
});

describe("R1577 structured data", () => {
  test("a Person tied to the Organization, with his own profiles", () => {
    const ld = founderJsonLd("https://www.outlly.com/");
    expect(ld["@type"]).toBe("Person");
    expect(ld["@id"]).toBe("https://www.outlly.com/#founder");
    expect(ld.name).toBe(FOUNDER.fullName);
    expect(ld.alternateName).toBe(FOUNDER.name);
    expect(ld.image).toBe("https://www.outlly.com/brand/founder/rishi-vennu.webp");
    expect(ld.worksFor).toEqual({ "@id": "https://www.outlly.com/#organization" });
    expect(ld.sameAs).toEqual([FOUNDER.linkedin, FOUNDER.instagram.href]);
    for (const k of ["telephone", "address", "birthDate"]) expect(k in ld).toBe(false);
  });

  test("the Organization still carries nothing personal", () => {
    const org = siteJsonLd("https://www.outlly.com/")["@graph"][0] as Record<string, unknown>;
    for (const k of ["founder", "founders", "employee"]) expect(k in org).toBe(false);
    expect(org.sameAs).not.toContain(FOUNDER.linkedin);
  });
});
