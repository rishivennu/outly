/*
 * R1377: avatar faces. The 40 illustrated faces are the default avatar and the only choice in the picker, on the
 * site and in the Android app (3.14.0).
 *
 * What is held here:
 *  1. Values: "face:NN" for 01 to 40 and nothing else. The default face comes from the same hash as the app
 *     (the numbers below are pinned in the app's FacesTest too), so one person sees one face everywhere.
 *  2. Order: a photo wins, then a saved face, then an orb saved before this round, otherwise the default face.
 *  3. The profile API takes a face, or an orb (older versions of the app still send orbs), never a typed address.
 *  4. Every avatar slot draws the face; the pointer avatar uses the picture too.
 *  5. The 40 pictures exist, are WebP and small, and are cached like brand art. The picker offers faces only and
 *     carries the credit the pack's licence (CC BY 4.0) asks for.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FaceArt, OrbAvatar } from "../components/brand/OrbAvatar";
import {
  FACE_CHANGE, FACE_COUNT, FACE_CREDIT, FACE_LICENCE_URL, FACE_SOURCE_URL, avatarNote, defaultFace, describeAvatar, faceNumber, faceSrc, faceValue,
  isAvatarValue, isFaceValue, resolveAvatar,
} from "../lib/avatar";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const UPLOAD = "/api/u/img/avatar-cm1abcdefghij-0123456789abcdef";

describe("face values", () => {
  test("two digits, 01 to 40, and nothing else", () => {
    expect(FACE_COUNT).toBe(40);
    expect(faceValue(1)).toBe("face:01");
    expect(faceValue(40)).toBe("face:40");
    expect(faceSrc(7)).toBe("/avatars/face-07.webp");
    for (let n = 1; n <= FACE_COUNT; n++) {
      expect(isFaceValue(faceValue(n))).toBe(true);
      expect(faceNumber(faceValue(n))).toBe(n);
    }
    for (const bad of ["face:00", "face:41", "face:99", "face:1", "face:001", "Face:01", " face:01", "face:01 ", "face:0a", "face:", "orb:mint:joy", "", null, undefined, 7])
      expect(isFaceValue(bad)).toBe(false);
  });

  test("the default face is the app's: same hash, same numbers", () => {
    expect(defaultFace("")).toBe(19);
    expect(defaultFace("outlly")).toBe(19);
    expect(defaultFace("creator@example.com")).toBe(23);
    expect(defaultFace("  Creator@Example.com ")).toBe(23);
    expect(defaultFace("u_123")).toBe(20);
    expect(defaultFace("na\u00efve@example.com")).toBe(34);
    expect(defaultFace("x")).toBe(16);
    expect(Array.from({ length: 12 }, (_, i) => defaultFace(`user${i}@example.com`))).toEqual([40, 13, 38, 27, 12, 17, 2, 7, 24, 29, 19, 22]);
  });

  test("defaults spread over all 40 faces", () => {
    const seen = new Set(Array.from({ length: 4000 }, (_, i) => defaultFace(`user${i}@example.com`)));
    expect(seen.size).toBe(FACE_COUNT);
    expect(Math.min(...seen)).toBe(1);
    expect(Math.max(...seen)).toBe(FACE_COUNT);
  });
});

describe("what shows", () => {
  test("a photo wins, then a face, then a saved orb, otherwise the default face", () => {
    expect(resolveAvatar("https://cdn.example.com/me.jpg", "x")).toEqual({ photo: "https://cdn.example.com/me.jpg" });
    expect(resolveAvatar(UPLOAD, "x")).toEqual({ photo: UPLOAD });
    expect(resolveAvatar("face:07", "x")).toEqual({ face: 7 });
    expect(resolveAvatar("orb:sky:calm", "x")).toEqual({ orb: { color: "sky", face: "calm" } });
    expect(resolveAvatar(null, "x")).toEqual({ face: 16 });
    expect(resolveAvatar(undefined, "creator@example.com")).toEqual({ face: 23 });
  });

  test("junk falls back to the default face", () => {
    for (const junk of ["", "face:00", "face:41", "orb:mint:nope", "javascript:alert(1)", "http://insecure.example/me.png", "data:image/png;base64,AAAA", "/avatars/face-01.webp"])
      expect(resolveAvatar(junk, "x")).toEqual({ face: 16 });
  });

  test("the picker's words match the app", () => {
    expect(describeAvatar({ face: 7 })).toBe("Face 7 of 40");
    expect(describeAvatar({ photo: UPLOAD })).toBe("Your photo");
    expect(describeAvatar({ orb: { color: "sky", face: "calm" } })).toBe("Your orb");
    const base = "Pick a face. It shows in the sidebar and on your support tickets.";
    expect(avatarNote({ face: 7 })).toBe(base);
    expect(avatarNote({ photo: UPLOAD })).toBe(`${base} Choosing one replaces your photo.`);
    expect(avatarNote({ orb: { color: "sky", face: "calm" } })).toBe(`${base} Choosing one replaces your orb, and the orb can't be picked again.`);
  });

  test("every avatar slot draws the face, and a saved orb is still drawn", () => {
    const face = renderToStaticMarkup(createElement(OrbAvatar, { avatar: "face:07", seed: "x", size: 36 }));
    expect(face).toContain('src="/avatars/face-07.webp"');
    expect(face).toContain('alt=""');
    expect(face).toContain('decoding="async"');
    expect(face).not.toContain("<svg");
    expect(renderToStaticMarkup(createElement(OrbAvatar, { avatar: null, seed: "x" }))).toContain('src="/avatars/face-16.webp"');
    expect(renderToStaticMarkup(createElement(OrbAvatar, { avatar: "face:07", seed: "x", label: "Asha's picture" }))).toContain("alt=\"Asha&#x27;s picture\"");
    const orb = renderToStaticMarkup(createElement(OrbAvatar, { avatar: "orb:sky:calm", seed: "x" }));
    expect(orb).toContain("<svg");
    expect(orb).not.toContain("/avatars/");
    const photo = renderToStaticMarkup(createElement(OrbAvatar, { avatar: UPLOAD, seed: "x" }));
    expect(photo).toContain(`src="${UPLOAD}"`);
    const cell = renderToStaticMarkup(createElement(FaceArt, { face: 40, size: 64, fill: true, lazy: true }));
    expect(cell).toContain('src="/avatars/face-40.webp"');
    expect(cell).toContain('loading="lazy"');
    expect(cell).not.toContain("style=");
  });

  test("the pointer avatar uses the face picture, and only a saved orb is drawn as SVG", () => {
    const cursor = read("components/shell/AvatarCursor.tsx");
    expect(cursor).toContain('"face" in r ? faceSrc(r.face)');
    expect(cursor).toContain("faceSrc(defaultFace(seed))");
    expect(cursor).toContain("{orb && <OrbArt orb={orb} size={24} />}");
    expect(cursor).not.toContain("defaultOrb");
  });
});

describe("saving", () => {
  test("the profile API takes a face or an orb, never an address", () => {
    expect(isAvatarValue("face:12")).toBe(true);
    expect(isAvatarValue("orb:mint:joy")).toBe(true);
    for (const bad of ["face:41", "orb:mint:nope", "https://cdn.example.com/me.jpg", UPLOAD, "/avatars/face-01.webp", "", null, 3]) expect(isAvatarValue(bad)).toBe(false);
    const api = read("app/api/settings/profile/route.ts");
    expect(api).toContain('avatar: z.string().refine(isAvatarValue, "Pick one of the faces").nullable().optional(),');
    expect(api).not.toContain("isOrbValue");
  });

  test("the picker offers faces only and saves a face value", () => {
    const picker = read("components/settings/AvatarPicker.tsx");
    expect(picker).toContain('json: { avatar: faceValue(next) }');
    expect(picker).not.toContain("disabled");
    expect(picker).toContain('type="radio" name="av-face"');
    expect(picker).toContain("Array.from({ length: FACE_COUNT }");
    for (const gone of ["orbValue", "ORB_COLORS", "ORB_FACES", "av-color", "OrbArt"]) expect(picker).not.toContain(gone);
  });
});

describe("one person, one face", () => {
  test("your own default face is seeded with your email on every screen, as in the app", () => {
    const flow = read("components/onboarding/OnboardingFlow.tsx");
    expect(flow).toContain("seed={user.email}");
    expect(flow).not.toContain("seed={user.id}");
    expect(read("components/settings/AvatarPicker.tsx")).toContain("resolveAvatar(user.avatar, user.email)");
    expect(read("components/profile/CreatorProfileCard.tsx")).toContain("seed={user.email}");
    expect(read("components/shell/AppChrome.tsx")).toContain("seed={user.workspace?.me.email ?? user.email}");
    expect(defaultFace("  Creator@Example.com ")).toBe(defaultFace("creator@example.com"));
  });

  test("the picker follows a picture changed elsewhere, and quick picks save in order with the newest winning", () => {
    const picker = read("components/settings/AvatarPicker.tsx");
    expect(picker).toContain("}, [user.avatar, user.email]);");
    expect(picker).toContain("if (busy.current) return;");
    expect(picker).toContain("while (wanted.current !== null) {");
    expect(picker).toContain("confirmed.current = { face: next };");
    expect(picker).toContain("setNow(confirmed.current);");
    expect(picker).not.toContain("const prev = now;");
  });
});

describe("the pictures and the credit", () => {
  test("40 small WebP files, numbered 01 to 40", () => {
    const names = readdirSync("public/avatars").sort();
    expect(names).toEqual(Array.from({ length: FACE_COUNT }, (_, i) => `face-${String(i + 1).padStart(2, "0")}.webp`));
    for (const name of names) {
      const path = `public/avatars/${name}`;
      const head = readFileSync(path).subarray(0, 12);
      expect(head.subarray(0, 4).toString("latin1")).toBe("RIFF");
      expect(head.subarray(8, 12).toString("latin1")).toBe("WEBP");
      const size = statSync(path).size;
      expect(size).toBeGreaterThan(2_000);
      expect(size).toBeLessThan(20_000);
    }
  });

  test("they are cached like brand art, skip the page pipeline and stay out of server functions", async () => {
    const cfg = (await import("../next.config.mjs")).default;
    const rules = await cfg.headers();
    const rule = rules.find((r: { source: string }) => r.source === "/avatars/:path*");
    expect(rule?.headers).toContainEqual({ key: "Cache-Control", value: "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800" });
    expect(cfg.outputFileTracingExcludes["*"]).toContain("./public/avatars/**");
    expect(read("middleware.ts")).toMatch(/\(\?:svg\|png\|jpg\|gif\|webp\|/);
  });

  test("the credit the licence asks for is on the picker: the maker, the licence and what changed", () => {
    expect(FACE_CREDIT).toBe("Avatars by AppLaunchpad, CC BY 4.0. Background colour added.");
    expect(FACE_CHANGE).toBe("Background colour added.");
    expect(FACE_SOURCE_URL).toBe("https://www.figma.com/community/file/1426690116666851399");
    expect(FACE_LICENCE_URL).toBe("https://creativecommons.org/licenses/by/4.0/");
    const picker = read("components/settings/AvatarPicker.tsx");
    expect(picker).toContain("href={FACE_SOURCE_URL}");
    expect(picker).toContain("href={FACE_LICENCE_URL}");
    expect(picker).toMatch(/Avatars by\{" "\}\s*<a [^>]*>AppLaunchpad<\/a>,\{" "\}\s*<a [^>]*>CC BY 4\.0<\/a>\. \{FACE_CHANGE\}/);
  });

  test("the picker grid always fills its rows, and the old orb styles are gone", () => {
    const css = read("app/globals.css");
    expect(css).toContain(".av-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));");
    for (const cols of [5, 8, 10]) {
      expect(css).toContain(`.av-grid { grid-template-columns: repeat(${cols}, minmax(0, 1fr)); }`);
      expect(FACE_COUNT % cols).toBe(0);
    }
    expect(FACE_COUNT % 4).toBe(0);
    expect(css).not.toContain(".av-face");
  });

  test("no other company's product name in the avatar code", () => {
    const word = new RegExp(["mem", "oji"].join(""), "i");
    for (const f of ["lib/avatar.ts", "components/brand/OrbAvatar.tsx", "components/settings/AvatarPicker.tsx", "components/shell/AvatarCursor.tsx"]) expect(read(f)).not.toMatch(word);
    for (const name of readdirSync("public/avatars")) expect(name).not.toMatch(word);
  });
});
