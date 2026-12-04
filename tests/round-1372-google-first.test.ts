/**
 * R1372: Google sign-in comes first on /login and /signup. It used to be the last thing on the card, under the
 * email form, below the fold on a phone. Now the one-tap ways in (Google, then Apple and WhatsApp when switched on)
 * open the form, then "or use your email", then the fields. On sign-up the 18+ box gates every path, so it moves
 * above the buttons, and an age, Google or Apple error shows there instead of by the email button.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const form = read("components/auth/AuthForm.tsx");
const body = form.slice(form.indexOf("<form onSubmit={submit}"), form.indexOf("</form>"));
const at = (s: string) => {
  const i = body.indexOf(s);
  expect(i).toBeGreaterThan(-1);
  return i;
};

describe("R1372 Google first", () => {
  test("Google is the first button in the form, ahead of Apple, WhatsApp and every field", () => {
    const google = at("<GoogleButton");
    expect(body.indexOf("<GoogleButton", google + 1)).toBe(-1);
    expect(google).toBeLessThan(at("{apple && <AppleButton"));
    expect(google).toBeLessThan(at("onClick={useWhatsApp}"));
    expect(google).toBeLessThan(at('<Input id="name"'));
    expect(google).toBeLessThan(at('id="email"'));
    expect(google).toBeLessThan(at('type="submit"'));
  });

  test("the divider reads 'or use your email' and sits between the buttons and the fields", () => {
    const rule = at("or use your email");
    expect(rule).toBeGreaterThan(at("<GoogleButton"));
    expect(rule).toBeLessThan(at('<Input id="name"'));
    expect(body).not.toContain("or continue with");
    expect(body).not.toContain("Email &amp; password");
  });

  test("the buttons show on the first step only, never on the second step or a reset", () => {
    expect(form).toContain('const social = step !== "2fa" && step !== "reset";');
    expect(at("{social && (")).toBeLessThan(at("<GoogleButton"));
  });

  test("sign-up: the 18+ box is above the buttons and still gates Google and Apple", () => {
    expect(at("I&apos;m 18 or older.")).toBeLessThan(at("<GoogleButton"));
    expect(body.split("onClick={mode === \"signup\" ? (e) => { if (!adult) { e.preventDefault(); askAge(); } } : undefined}").length - 1).toBe(2);
    expect(body).toContain('aria-describedby={ageErr ? "auth-error" : undefined}');
  });

  test("one error slot: age, Google and Apple errors up top, the rest by the email button", () => {
    expect(form).toContain("const topErr = !!error && (ageErr || Object.values(GOOGLE_ERRORS).includes(error) || Object.values(APPLE_ERRORS).includes(error));");
    const top = at("{topErr && errorNote}");
    const bottom = at("{!topErr && errorNote}");
    expect(top).toBeLessThan(at("<GoogleButton"));
    expect(bottom).toBeGreaterThan(at('id="email"'));
    expect(bottom).toBeLessThan(at('type="submit"'));
    expect(body.split('id="auth-error"').length - 1).toBe(0); // the one <p id="auth-error"> lives in errorNote
    expect(form.split('<p id="auth-error"').length - 1).toBe(1);
  });

  test("the sign-up / sign-in switch link stays at the end", () => {
    expect(at("Don't have an account? ")).toBeGreaterThan(at('type="submit"'));
  });

  test("the loading skeleton has the same order: Google pill, rule, fields, then the main button", () => {
    const sk = read("components/auth/AuthFormSkeleton.tsx");
    const pill = sk.indexOf('<div className="h-12 rounded-full bg-secondary" />');
    expect(pill).toBeGreaterThan(-1);
    expect(sk.indexOf('<div className="h-12 rounded-full bg-secondary" />', pill + 1)).toBe(-1);
    expect(pill).toBeLessThan(sk.indexOf("Array.from({ length: fields }"));
    expect(sk.indexOf("Array.from({ length: fields }")).toBeLessThan(sk.indexOf("bg-lime/40"));
  });
});
