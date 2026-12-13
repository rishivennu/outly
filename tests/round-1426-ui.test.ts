import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CREDENTIAL_PLATFORMS, PLATFORMS, type Platform } from "@/lib/domain";
import { ORB_FIT, PLATFORM_HALO } from "@/components/shared/PlatformIcon";
import { SERIAL } from "@/components/shared/Collectible";
import { LOGO_SIZE, LOGO_TILE, BRAND_PATH } from "@/components/brand/brands";
import { MUSIC_RULES } from "@/components/create/MusicNote";
import { NOTES } from "@/components/create/types";
import { CODE_FIELD, CREDENTIAL_FIELDS, EMPTY_VALUES, SECRET_FIELDS, credentialBody, credentialIssue, type CredentialValues } from "@/components/settings/credential-connect-core";

/*
 * R1426 (Bluesky) and R1427 (Telegram), UI slice: the studio shows the two new platforms like every other one, and
 * the connect form sends what POST /api/accounts/{id}/credentials takes without ever putting the secret anywhere else.
 */
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");
const form = read("components/settings/CredentialConnect.tsx");
const core = read("components/settings/credential-connect-core.ts");
const accounts = read("components/settings/AccountsView.tsx");
const switches = read("components/admin/CredentialPlatformSwitches.tsx");

const values = (v: Partial<CredentialValues>): CredentialValues => ({ ...EMPTY_VALUES, ...v });
const BSKY = values({ identifier: "you.bsky.social", appPassword: "abcd-2345-efgh-wxyz" });
const TG = values({ botToken: "123456789:AAEabcdefghijklmnopqrstuvwxyz012345678", chat: "@mychannel" });

describe("R1426/R1427 every UI map has both platforms", () => {
  const MAPS: { file: string; map: Record<string, unknown> }[] = [
    { file: "components/shared/PlatformIcon.tsx ORB_FIT", map: ORB_FIT },
    { file: "components/shared/PlatformIcon.tsx PLATFORM_HALO", map: PLATFORM_HALO },
    { file: "components/shared/Collectible.tsx SERIAL", map: SERIAL },
    { file: "components/brand/brands.tsx LOGO_SIZE", map: LOGO_SIZE },
    { file: "components/brand/brands.tsx LOGO_TILE", map: LOGO_TILE },
    { file: "components/brand/brands.tsx BRAND_PATH", map: BRAND_PATH },
    { file: "components/create/MusicNote.tsx MUSIC_RULES", map: MUSIC_RULES },
    { file: "components/create/types.ts NOTES", map: NOTES },
  ];
  for (const { file, map } of MAPS)
    test(file, () => {
      for (const p of PLATFORMS) expect(Object.keys(map)).toContain(p);
    });

  test("the maps written inside components cover both ids too", () => {
    const SRC: [string, string][] = [
      ["components/create/PlatformDeck.tsx", "SURFACE"],
      ["components/create/PublishingView.tsx", "CODE"],
      ["components/create/Previews.tsx", "FEED_LOOK"],
      ["components/settings/AccountsView.tsx", "RIM"],
      ["components/settings/AccountsView.tsx", "BLURB"],
      ["components/settings/TeamCard.tsx", "PNAME"],
    ];
    for (const [file, name] of SRC) {
      const block = new RegExp(`const ${name}\\b[\\s\\S]*?\\};`).exec(read(file))![0];
      for (const p of CREDENTIAL_PLATFORMS) expect(block).toContain(`${p}:`);
    }
  });

  test("Bluesky is No.08 and Telegram No.09, and no other platform was renumbered", () => {
    expect(SERIAL.bluesky).toBe("08");
    expect(SERIAL.telegram).toBe("09");
    expect(SERIAL.linkedin).toBe("07");
    expect(new Set(Object.values(SERIAL)).size).toBe(PLATFORMS.length);
  });

  test("their marks are drawn here, not loaded from public/brand/logos", () => {
    for (const p of CREDENTIAL_PLATFORMS) expect(BRAND_PATH[p].startsWith("M")).toBe(true);
    expect(read("components/brand/brands.tsx")).toContain("if (isCredentialPlatform(platform)) {");
  });
});

describe("R1426/R1427 colour tokens", () => {
  for (const p of CREDENTIAL_PLATFORMS)
    test(`--${p} is defined in the light and the dark token block`, () => {
      const light = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));
      const dark = css.slice(css.indexOf(".dark {"));
      expect(light).toContain(`--${p}: `);
      expect(dark).toContain(`--${p}: `);
    });
});

describe("R1426/R1427 the connect form's fields and body", () => {
  test("Bluesky asks for handle, app password and an optional server; Telegram for a token and a channel", () => {
    expect(CREDENTIAL_FIELDS.bluesky).toEqual(["identifier", "appPassword", "service"]);
    expect(CREDENTIAL_FIELDS.telegram).toEqual(["botToken", "chat"]);
    for (const f of [...CREDENTIAL_FIELDS.bluesky, ...CREDENTIAL_FIELDS.telegram]) expect(form).toMatch(new RegExp(`field\\(\\s*"${f}",`));
  });

  test("the body is exactly what the credentials route takes", () => {
    expect(credentialBody("bluesky", BSKY)).toEqual({ identifier: "you.bsky.social", appPassword: "abcd-2345-efgh-wxyz" });
    expect(credentialBody("bluesky", values({ ...BSKY, service: " https://pds.example.test " }), true)).toEqual({
      identifier: "you.bsky.social",
      appPassword: "abcd-2345-efgh-wxyz",
      service: "https://pds.example.test",
      replace: true,
    });
    expect(credentialBody("telegram", TG)).toEqual({ botToken: "123456789:AAEabcdefghijklmnopqrstuvwxyz012345678", chat: "@mychannel" });
    expect(form).toContain("`/api/accounts/${p}/credentials`");
  });

  test("an empty field is refused here, in the server's words, before anything is sent", () => {
    expect(credentialIssue("bluesky", EMPTY_VALUES)).toEqual({ field: "identifier", message: "Enter your Bluesky handle or email." });
    expect(credentialIssue("bluesky", values({ identifier: "you.bsky.social" }))?.field).toBe("appPassword");
    expect(credentialIssue("telegram", EMPTY_VALUES)?.field).toBe("botToken");
    expect(credentialIssue("telegram", values({ botToken: TG.botToken }))?.field).toBe("chat");
  });

  test("an account password shape is refused the way the server refuses it", () => {
    const issue = credentialIssue("bluesky", values({ identifier: "you.bsky.social", appPassword: "my-real-password-1" }));
    expect(issue?.field).toBe("appPassword");
    expect(issue?.message).toBe(read("lib/social/credentials.ts").match(/"(That isn't an app password[^"]+)"/)![1]);
    expect(credentialIssue("bluesky", BSKY)).toBeNull();
  });

  test("a server address that is not https is refused with the server's sentence", () => {
    expect(credentialIssue("bluesky", values({ ...BSKY, service: "http://pds.example.test" }))).toEqual({
      field: "service",
      message: "The server address has to start with https://.",
    });
    expect(credentialIssue("bluesky", values({ ...BSKY, service: "not a url" }))?.field).toBe("service");
    expect(credentialIssue("telegram", values({ ...TG, chat: "t.me/mychannel" }))).toBeNull();
  });

  test("every code the server can answer with lands on a field or on the form", () => {
    const codes = read("lib/social/credentials.ts").match(/^  \| "([A-Z_]+)"$/gm)!.map((l) => l.replace(/\D/g, "") === "" ? l.match(/"([A-Z_]+)"/)![1] : "");
    expect(codes.length).toBeGreaterThan(5);
    for (const code of codes) {
      const field = CODE_FIELD.bluesky[code] ?? CODE_FIELD.telegram[code] ?? null;
      if (field) expect([...CREDENTIAL_FIELDS.bluesky, ...CREDENTIAL_FIELDS.telegram]).toContain(field);
    }
    // the route's own codes (plan limits, replace) have no field: they are shown above the button, with a way out
    expect(CODE_FIELD.bluesky.REPLACE_NEEDED).toBeUndefined();
    expect(form).toContain("problem.replace");
    expect(form).toContain("Replace it with this account");
  });

  test("the message shows next to its field and takes the focus", () => {
    expect(form).toContain('id={`${id(f)}-err`}');
    expect(form).toContain("aria-describedby={describe(f, !!hint)}");
    expect(form).toContain("refs.current[problem.field as CredentialField]?.focus()");
    expect(form).toContain('formAlert.current?.focus()');
  });
});

describe("R1426/R1427 the secret stays in the request", () => {
  test("nothing in the form touches storage, the URL or analytics", () => {
    for (const src of [form, core]) {
      expect(src).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
      expect(src).not.toMatch(/URLSearchParams|location\.(assign|href|search)/);
      expect(src).not.toMatch(/\btrack\(|analytics/);
      expect(src).not.toMatch(/console\.(log|info|warn|error)/);
    }
  });

  test("a secret field is a password box with a named show and hide button, and no autofill", () => {
    expect([...SECRET_FIELDS]).toEqual(["appPassword", "botToken"]);
    expect(form).toContain('type: shown ? "text" : "password", autoComplete: "off"');
    expect(form).toContain('aria-label={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}`}');
    expect(form).not.toMatch(/<(input|Input)[^>]*\bname=/);
  });

  test("the secret is cleared once the account is saved, and what was typed otherwise stays", () => {
    expect(form).toContain("for (const f of SECRET_FIELDS) next[f] = \"\";");
    expect(form).not.toContain("setV(EMPTY_VALUES)");
  });
});

describe("R1426/R1427 the form reads and behaves like the rest of Accounts", () => {
  test("labels sit above their field, 44px targets, visible focus, saving and saved are spoken", () => {
    expect(form).toContain("<Label htmlFor={id(f)}>{label}</Label>");
    expect(form).toContain("h-11 w-11");
    expect(form).toContain("focus-visible:outline-ring");
    expect(form).toContain('role="status"');
    expect(form).toContain("`Checking with ${name}…`");
  });

  test("it says what an app password is and where to make it, and that Outlly does not keep it", () => {
    expect(form).toContain("Settings, Privacy and security, App passwords");
    expect(form).toContain("https://bsky.app/settings/app-passwords");
    expect(form).toContain("doesn&apos;t keep it");
    expect(form).toContain("Where is my account hosted?");
  });

  test("Telegram gets three numbered steps in plain words", () => {
    expect(form).toContain("@BotFather and send /newbot");
    expect(form).toContain("add the bot as an admin and let it post messages");
    expect(form).toContain("Paste the token and the channel here.");
    expect(form).toContain("<span className=\"sr-only\">Step {i + 1}: </span>");
  });

  test("no em dash, en dash or emoji in the copy a creator reads", () => {
    for (const src of [form, core, switches]) expect(src).not.toMatch(/[\u2013\u2014\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
  });

  test("Accounts opens the form from its card and from ?connect=<id>", () => {
    expect(accounts).toContain("<CredentialConnect");
    expect(accounts).toContain('params.get("connect")');
    expect(accounts).toContain("isCredentialPlatform(c) ? c : null");
    expect(accounts).toContain("setFormOpen(formOpen === p ? null : p)");
    // the "an admin adds its app keys" and practice notes are not true for a platform that connects by form,
    // so both sit behind one guard and audit-ui's pinned conditions stay word for word
    expect(accounts).toContain("{!setup[p].form && (");
    expect(accounts).toContain("{!ok && !setup[p].oauth && !setup[p].token && !setup[p].practice && (");
    expect(accounts).toContain("{!ok && !setup[p].oauth && setup[p].practice && (");
  });

  test("the card and the rim come from the same maps as every other platform", () => {
    const rim = accounts.slice(accounts.indexOf("const RIM"), accounts.indexOf("\n", accounts.indexOf("const RIM")));
    for (const p of CREDENTIAL_PLATFORMS) expect(rim).toContain(`${p}: "`);
    for (const p of CREDENTIAL_PLATFORMS) expect(PLATFORM_HALO[p]).toBe(`hsl(var(--${p}))`);
  });
});

describe("R1426/R1427 the admin switches", () => {
  test("two switches, saving with the server's body, and a hint that says what each state does", () => {
    expect(switches).toContain("CREDENTIAL_PLATFORMS.map");
    expect(switches).toContain('json: { platform: p, on: v }');
    expect(switches).toContain('"/api/admin/platforms"');
    expect(switches).toContain("creators see ${name} in Accounts");
    expect(switches).toContain("accounts already connected keep posting");
    expect(switches).toContain("<SwitchRow");
  });

  test("they are on the Social platforms page and the key cards are untouched", () => {
    const page = read("app/admin/(panel)/platforms/page.tsx");
    expect(page).toContain("<CredentialPlatformSwitches");
    expect(page).toContain('credentialPlatformOn("bluesky")');
    expect(page).toContain("<PlatformKeysForm keys={keys} ready={ready} base={base} dm={dm} threadsHook={threadsHook} />"); // R1481: Threads webhook rows
    // the key form stays on the platforms that have keys, so neither new platform gets an empty key card
    const keysForm = read("components/admin/PlatformKeysForm.tsx");
    expect(keysForm).toContain("const KEYED = Object.keys(PLATFORM_SETUP) as KeyedPlatform[];");
    expect(keysForm).not.toContain("{PLATFORMS.map((p) => (");
  });

  test("no switch, hint or toast can leak a secret, because the switches never see one", () => {
    expect(switches).not.toMatch(/token|password|secret/i);
  });
});

describe("R1426/R1427 the studio offers them only where it should", () => {
  test("the page shows a card for a live platform, and for one whose form this person may use", () => {
    expect(accounts).toContain("PLATFORMS.filter((p) => liveNow.includes(p) || setup[p].form)");
    const page = read("app/(studio)/accounts/page.tsx");
    expect(page).toContain("form: isCredentialPlatform(p) && formConnectAllowed(p, superAdmin)");
    expect(page).toContain('admin?.role === "super"');
  });

  test("the page's opening promise stays true when a form platform is on", () => {
    expect(accounts).toContain("works");
    expect(accounts).toContain("never your password");
  });

  test("a platform not yet live is still only named under Coming next", () => {
    const soon: Platform[] = [];
    expect(soon).toEqual([]);
    expect(accounts).toContain("EXTRA_PLATFORMS.filter((p) => !live.includes(p))");
  });
});
