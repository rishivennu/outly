/*
 * R1360: the brand profiles that exist go into the home page's structured data (sameAs), so search engines can tie
 * the name "Outlly" to the site. 12-03: the LinkedIn company page was already there (its copy was brought in line
 * with docs/seo-listings.md) and the YouTube channel @outlly was created. X and Instagram are not created yet.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SOCIAL_PROFILES, siteJsonLd } from "../lib/marketing/site-jsonld";

const read = (p: string) => readFileSync(p, "utf8");

describe("R1360 brand profiles in sameAs", () => {
  test("exactly the accounts that exist, in a stable order", () => {
    expect([...SOCIAL_PROFILES]).toEqual(["https://www.linkedin.com/company/outlly", "https://www.youtube.com/@outlly"]);
  });

  test("every profile is an https URL on a known network, for the outlly handle, with no trailing slash or query", () => {
    const hosts = ["www.linkedin.com", "www.youtube.com", "x.com", "www.instagram.com"];
    for (const p of SOCIAL_PROFILES) {
      const u = new URL(p);
      expect(u.protocol).toBe("https:");
      expect(hosts).toContain(u.hostname);
      expect(u.pathname.toLowerCase()).toMatch(/\/@?outlly$/);
      expect(u.search + u.hash).toBe("");
    }
    expect(new Set(SOCIAL_PROFILES).size).toBe(SOCIAL_PROFILES.length);
  });

  test("never a personal profile", () => {
    const text = SOCIAL_PROFILES.join(" ").toLowerCase();
    for (const personal of ["bizwithrishi", "rishi_vennu", "juztrishi", "linkedin.com/in/"]) expect(text).not.toContain(personal);
  });

  test("the home page Organization carries them, and only the Organization", () => {
    const ld = siteJsonLd("https://www.outlly.com/");
    const [org, site] = ld["@graph"] as [{ sameAs?: string[] }, { sameAs?: string[] }];
    expect(org.sameAs).toEqual([...SOCIAL_PROFILES]);
    expect(site.sameAs).toBeUndefined();
    // R1367: written once by the marketing layout, for every public page
    expect(read("app/(marketing)/layout.tsx")).toContain("<JsonLd data={siteJsonLd(siteUrl())} />");
  });

  test("the listings notes say what exists and do not send anyone to a directory that will refuse the site", () => {
    const doc = read("docs/seo-listings.md");
    for (const p of SOCIAL_PROFILES) expect(doc).toContain(p);
    expect(doc).toContain("## Status");
    // SaaSHub refuses products that only have a waitlist: it waits for sign-up, like Product Hunt
    expect(doc).toMatch(/SaaSHub[^\n]*when sign-up opens/);
    expect(doc).not.toMatch(/[\u2013\u2014]/);
  });
});
