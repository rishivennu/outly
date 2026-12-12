/**
 * R1461: bring a file in from Google Drive or Dropbox. The pickers run in the browser and hand the file to the upload a
 * file from this device takes; these check the shared rules, the key gating, the CSP and the wiring.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

process.env.DROPBOX_APP_KEY = "dbx-test-key";
process.env.GOOGLE_PICKER_API_KEY = "g-api";
process.env.GOOGLE_PICKER_APP_ID = "123456";
process.env.GOOGLE_PICKER_CLIENT_ID = "";

const read = (p: string) => readFileSync(p, "utf8");
const core = await import("../lib/cloud-core");

describe("R1461 the shared rules", () => {
  test("each picker shows only what the post takes", () => {
    expect(core.driveMimes(["video"])).toBe("video/mp4,video/quicktime");
    expect(core.driveMimes(["pdf"])).toBe("application/pdf");
    expect(core.dropboxExtensions(["image", "pdf"])).toEqual([".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".pdf"]);
  });
  test("a picked file's type: Drive's word when it is one we take, else from the name", () => {
    expect(core.mimeFor("clip.MOV")).toBe("video/quicktime");
    expect(core.mimeFor("a.jpeg", "image/jpeg")).toBe("image/jpeg");
    expect(core.mimeFor("notes", "application/vnd.google-apps.document")).toBe("");
    expect(core.kindOf("deck.pdf", null, ["pdf"])).toBe("pdf");
    expect(core.kindOf("deck.pdf", null, ["video"])).toBeNull();
    expect(core.kindOf("Doc", "application/vnd.google-apps.document", ["pdf", "image", "video"])).toBeNull();
    expect(core.kindOf("x.mp4", "video/mp4", ["image", "video"])).toBe("video");
  });
  test("names are made safe", () => {
    expect(core.cleanName("../../etc/passwd")).toBe("passwd");
    expect(core.cleanName("a\u0000b\u001f.mp4")).toBe("ab.mp4");
    expect(core.cleanName("   ")).toBe("file");
    const long = core.cleanName("x".repeat(300) + ".mp4");
    expect(long.length).toBe(120);
    expect(long.endsWith(".mp4")).toBe(true);
  });
  test("only Dropbox's direct links and Drive's file API are ever fetched", () => {
    expect(core.allowedFileUrl("https://dl.dropboxusercontent.com/s/abc/clip.mp4", "dropbox")).toBe(true);
    expect(core.allowedFileUrl("http://dl.dropboxusercontent.com/s/abc/clip.mp4", "dropbox")).toBe(false);
    expect(core.allowedFileUrl("https://dl.dropboxusercontent.com.evil.example/clip.mp4", "dropbox")).toBe(false);
    expect(core.allowedFileUrl("https://user:pw@dl.dropboxusercontent.com/clip.mp4", "dropbox")).toBe(false);
    expect(core.allowedFileUrl("https://dl.dropboxusercontent.com:8443/clip.mp4", "dropbox")).toBe(false);
    expect(core.allowedFileUrl("https://www.dropbox.com/s/abc/clip.mp4?dl=0", "dropbox")).toBe(false);
    expect(core.allowedFileUrl(core.driveFileUrl("1AbC"), "drive")).toBe(true);
    expect(core.driveFileUrl("a/../b")).toBe("https://www.googleapis.com/drive/v3/files/a%2F..%2Fb?alt=media&supportsAllDrives=true");
    expect(core.allowedFileUrl("https://www.googleapis.com/upload/drive/v3/files/x", "drive")).toBe(false);
    expect(core.allowedFileUrl("https://dl.dropboxusercontent.com/x", "drive")).toBe(false);
    expect(core.allowedFileUrl("not a url", "drive")).toBe(false);
  });
  test("plain words, no dashes", () => {
    for (const s of [core.WORDS.notThatKind("a.zip"), core.WORDS.tooBig("a.mp4", 500), core.WORDS.tooBigHere("a.mp4", "drive"), core.WORDS.onlyRoom(3), core.WORDS.failed("drive"), core.WORDS.blocked("dropbox")]) expect(s).not.toMatch(/[\u2013\u2014]/);
    expect(core.WORDS.failed("dropbox")).toContain("Dropbox");
  });
  test("review: every file has a cap, never above 1 GB (a picked file is held in the tab's memory)", () => {
    expect(core.CLOUD_MAX_BYTES).toBe(1024 ** 3);
    expect(core.capFor("video")).toBe(core.CLOUD_MAX_BYTES);
    expect(core.capFor("video", { video: null })).toBe(core.CLOUD_MAX_BYTES);
    expect(core.capFor("video", { video: 5 * 1024 ** 3 })).toBe(core.CLOUD_MAX_BYTES);
    expect(core.capFor("image", { image: 40 * 1024 ** 2, video: 50 })).toBe(40 * 1024 ** 2);
    expect(core.capFor("pdf", { video: 50 })).toBe(core.CLOUD_MAX_BYTES);
  });
  test("review: a Drive file with no extension gets the one its type has", () => {
    expect(core.withExt("IMG_2041", "image/heic")).toBe("IMG_2041.heic");
    expect(core.withExt("clip", "video/quicktime")).toBe("clip.mov");
    expect(core.withExt("deck.pdf", "application/pdf")).toBe("deck.pdf");
    expect(core.withExt("notes", "")).toBe("notes");
  });
});

describe("R1461 keys", () => {
  test("each picker shows only with its keys; Drive falls back to the YouTube web client", async () => {
    const keys = await import("../lib/social/keys");
    const { cloudKeys } = await import("../lib/cloud-keys");
    keys.__setKeys({ youtube: { clientId: "yt-web-client", clientSecret: "s" } } as never);
    expect(cloudKeys()).toEqual({ dropbox: "dbx-test-key", drive: { apiKey: "g-api", clientId: "yt-web-client", appId: "123456" } });
    keys.__setKeys({} as never);
    // No client at all: Drive hides, Dropbox stays.
    const k = cloudKeys();
    expect(k.dropbox).toBe("dbx-test-key");
    expect(k.drive === null || k.drive.clientId !== "").toBe(true);
    keys.__setKeys(undefined);
  });
  test("no secret reaches the browser: only public values are read", () => {
    const src = read("lib/cloud-keys.ts");
    expect(src).not.toMatch(/clientSecret|SECRET/);
    expect(src).toContain('import "server-only"');
  });
});

describe("R1461 wiring", () => {
  test("the studio passes the keys; the CSP lets the pickers draw", () => {
    const layout = read("app/(studio)/layout.tsx");
    expect(layout).toContain("<CloudKeysProvider value={cloudKeys()}>");
    expect(layout.indexOf("</CloudKeysProvider>")).toBeLessThan(layout.indexOf("</FeaturesProvider>"));
    const csp = read("lib/csp.ts");
    expect(csp).toMatch(/frame-src[^;\n]*https:\/\/docs\.google\.com/);
    expect(csp).toMatch(/frame-src[^;\n]*https:\/\/www\.dropbox\.com/);
    expect(csp).toMatch(/frame-src[^;\n]*https:\/\/apis\.google\.com https:\/\/content\.googleapis\.com/);
    // Scripts load through 'strict-dynamic' (created by our own code); fetches go to https: already.
    expect(csp).toContain("'strict-dynamic'");
    expect(csp).toContain("connect-src 'self' https:");
  });
  test("the buttons sit beside both file pickers and hand files to the same handler", () => {
    const card = read("components/create/UploadCard.tsx");
    expect(card).toContain('<CloudButtons kinds={["video"]} multiple={!compact} room={batchMax} caps={{ video: limits?.maxBytes ?? null }} disabled={!limits && !limitsFailed} onFiles={take} />');
    const comp = read("components/create/FormatComposer.tsx");
    expect(comp).toContain('kinds={format === "document" ? ["pdf"] : format === "photo" || photosOnly ? ["image"] : ["image", "video"]}');
    expect(comp).toContain("onFiles={add} />");
    // Review: a carousel fetches only what still fits; photos and videos have the same caps as a file from here.
    expect(comp).toContain('room={format === "carousel" ? MAX_SLIDES - slides.length : 1} caps={{ pdf: MAX_DOC_BYTES, image: MAX_SOURCE_BYTES, video: MAX_MB * 1024 * 1024 }}');
  });
  test("the buttons: kit Button only, hidden without keys and in the Android app, a Cancel while fetching", () => {
    const b = read("components/cloud/CloudButtons.tsx");
    expect(b).not.toMatch(/<button[\s>]/);
    expect(b).toContain("const shown = !native && (!!keys.drive || !!keys.dropbox);");
    expect(b).toContain("if (!shown) return null;");
    expect(b).toContain("navigator.userAgent.includes(NATIVE_UA)");
    // Review: one live region that stays mounted (start and end only), the buttons as a named group.
    expect(b).toContain('<p className="sr-only" aria-live="polite">{said}</p>');
    expect(b).toContain('role="group" aria-label="Or bring it in from"');
    expect(b).toContain('<span aria-hidden="true">{pct != null');
    // Review: scripts load ahead of the press; the newest press wins; nothing runs after unmount; only what fits is fetched.
    expect(b).toContain("if (shown) warmPickers(keys);");
    expect(b).toContain("const mine = ++gen.current;");
    expect(b).toContain("if (!live.current) return;");
    expect(b).toContain("picked.files.slice(0, Math.max(1, multiple ? (room ?? picked.files.length) : 1))");
    expect(b).toContain("WORDS.notThatKind(picked.skipped[0])");
    expect(b).toContain(">Cancel</Button>");
  });
  test("the download: picked hosts only, the size cap before and during, the Drive token only to Google", () => {
    const c = read("lib/client/cloud-pick.ts");
    expect(c).toContain("if (!allowedFileUrl(f.url, f.source)) throw");
    expect(c).toContain("const cap = Math.min(opts.maxBytes && opts.maxBytes > 0 ? opts.maxBytes : CLOUD_MAX_BYTES, CLOUD_MAX_BYTES);");
    expect(c).toContain("if (f.bytes && f.bytes > cap) throw tooBig();");
    expect(c).toContain("if (total > cap) {");
    expect(c).toContain("if (seen > cap) {");
    // Review: the token lives as long as Google says, less a margin; Drive names get their extension.
    expect(c).toContain("Number(r.expires_in) * 1000");
    expect(c).toContain("const name = withExt(cleanName(d.name), mime);");
    expect(c).toContain("export function warmPickers(keys: CloudKeys)");
    expect(c).toContain('credentials: "omit"');
    expect(c).toContain('scope: DRIVE_SCOPE');
    expect(c).toContain('const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file"');
    // The token is never posted to Outlly.
    expect(c).not.toMatch(/["'`]\/api\//);
  });
  test(".env.example names the four keys", () => {
    const e = read(".env.example");
    for (const k of ["DROPBOX_APP_KEY=", "GOOGLE_PICKER_API_KEY=", "GOOGLE_PICKER_APP_ID=", "GOOGLE_PICKER_CLIENT_ID="]) expect(e).toContain(k);
  });
});
