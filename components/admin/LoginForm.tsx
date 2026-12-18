"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Eye, EyeOff, ShieldCheck } from "lucide-react";
import { Pip, type PipMood } from "@/components/brand/Pip";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { Tooltip } from "./ui";
import { adminApi } from "@/lib/client/admin-api";
import { MOTION_OK, gsap, useGSAP } from "@/lib/motion/gsap";
import { SHAKE_X, shakeTargets } from "@/lib/client/shake";

/**
 * Admin sign in, styled like the creator AuthForm (10-15e): same fields, lime CTA, staggered entrance and
 * a small shake when sign-in fails. Pip reacts (wave, think, happy, sad). Logic unchanged: POST
 * /api/admin/login, remaining-attempts warning, then a full navigation to `next`.
 * R1521: an admin with two-step sign-in on gets a second step here: the app code (or a recovery code) goes to
 * /api/admin/login/verify, which creates the session.
 */
export function AdminLoginForm({ next }: { next: string }) {
  const [login, setLogin] = useState("admin");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mood, setMood] = useState<PipMood>("wave");
  const [tries, setTries] = useState(0);
  const [step, setStep] = useState<"password" | "code">("password");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const pw = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLDivElement>(null);

  const { contextSafe } = useGSAP(() => {
    const root = ref.current;
    if (!root) return;
    const mm = gsap.matchMedia();
    mm.add(MOTION_OK, () => {
      gsap.fromTo(gsap.utils.selector(root)(".gs-in"), { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out", stagger: 0.045, delay: 0.05 });
    });
  }, { scope: ref });
  // 11-19: only the password field moves (lib/client/shake.ts), not the whole card.
  const shake = contextSafe(() => {
    requestAnimationFrame(() => {
      if (!ref.current || !window.matchMedia(MOTION_OK).matches) return;
      const parts = shakeTargets(ref.current, document.activeElement);
      if (parts.length) gsap.fromTo(parts, { x: 0 }, { keyframes: { x: SHAKE_X }, duration: 0.4, ease: "power1.out", clearProps: "x" });
    });
  });
  useEffect(() => {
    if (tries) shake();
  }, [tries, shake]);

  function startOver(msg: string | null = null) {
    setStep("password");
    setCode("");
    setRecovery(false);
    setPassword("");
    setError(msg);
    setBusy(false);
    requestAnimationFrame(() => pw.current?.focus());
  }

  async function submitCode() {
    if (!code.trim()) {
      setError(recovery ? "Enter one of your recovery codes." : "Enter the 6-digit code from your authenticator app.");
      setTries((t) => t + 1);
      codeRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setMood("think");
    try {
      await adminApi("/api/admin/login/verify", { method: "POST", json: { code } });
      setMood("happy");
      window.location.assign(next);
    } catch (err: any) {
      setMood("sad");
      if (err?.code === "2FA_EXPIRED") return startOver(err.message);
      setError(err.message);
      setCode("");
      setBusy(false);
      setTries((t) => t + 1);
      requestAnimationFrame(() => codeRef.current?.focus());
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (step === "code") return submitCode();
    if (!password) {
      setError("Enter your password.");
      setTries((t) => t + 1);
      pw.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setMood("think");
    try {
      const r = await adminApi<{ twoFactor?: boolean }>("/api/admin/login", { method: "POST", json: { login, password } });
      if (r.twoFactor) {
        setStep("code");
        setMood("idle");
        setBusy(false);
        requestAnimationFrame(() => codeRef.current?.focus());
        return;
      }
      setMood("happy");
      window.location.assign(next);
    } catch (err: any) {
      const left = err?.data?.remaining;
      setError(err.message + (typeof left === "number" && left <= 3 ? ` ${left} attempt${left === 1 ? "" : "s"} left before a 15 minute pause.` : ""));
      setMood("sad");
      setPassword("");
      setBusy(false);
      setTries((t) => t + 1);
      requestAnimationFrame(() => pw.current?.focus());
    }
  }

  const label = "mb-1.5 text-[14px] font-semibold text-foreground";
  const field = "h-12 rounded-xl border border-border/60 bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.05)] hover:border-foreground/25 focus:border-foreground/40 focus:bg-card";

  return (
    <div ref={ref} className="gs-stage">
      <div className="gs-in mb-4 flex [@media(max-height:800px)]:hidden">
        <Pip size={56} mood={mood} />
      </div>
      <h1 className="gs-in text-[26px] font-[650] leading-[1.2] sm:text-[28px] lg:text-[30px]">Admin sign in</h1>
      <p className="gs-in mb-6 mt-2.5 max-w-[40ch] text-[15px] leading-relaxed text-muted-foreground">
        {step === "code" ? "Password checked. Now the code from your authenticator app." : "The Outlly team console. Separate from creator accounts."}
      </p>

      <form onSubmit={submit} noValidate className="w-full space-y-4 [@media(max-height:800px)]:space-y-3" aria-describedby={error ? "admin-login-error" : undefined}>
        {step === "code" ? (
          <div>
            <Label htmlFor="admin-code" className={label}>{recovery ? "Recovery code" : "6-digit code"}</Label>
            <Input
              ref={codeRef}
              id="admin-code"
              value={code}
              onChange={(e) => {
                setCode(e.target.value.slice(0, 20));
                if (mood === "sad") setMood("idle");
              }}
              inputMode={recovery ? "text" : "numeric"}
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={recovery ? "abcde-12345" : "000000"}
              className={`${field} tabular text-lg tracking-[0.2em]`}
              aria-invalid={!!error}
              required
            />
            <Button type="button" variant="ghost" size="sm" className="mt-2 px-1" onClick={() => { setRecovery((v) => !v); setCode(""); setError(null); requestAnimationFrame(() => codeRef.current?.focus()); }}>
              {recovery ? "Use the app code instead" : "Lost your phone? Use a recovery code"}
            </Button>
          </div>
        ) : (
        <>
        <div className="gs-in">
          <Label htmlFor="admin-login" className={label}>Login</Label>
          <Input id="admin-login" autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} className={field} required />
        </div>

        <div className="gs-in">
          <Label htmlFor="admin-password" className={label}>Password</Label>
          <div className="relative">
            <Input
              ref={pw}
              id="admin-password"
              type={show ? "text" : "password"}
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (mood === "sad") setMood("idle");
              }}
              className={`${field} pr-12`}
              aria-invalid={!!error}
              required
            />
            <span className="absolute right-1 top-1/2 flex -translate-y-1/2">
              <Tooltip text={show ? "Hide password" : "Show password"}>
                <Button type="button" variant="ghost" size="icon-sm" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"}>
                  {show ? <EyeOff className="h-[18px] w-[18px]" aria-hidden="true" /> : <Eye className="h-[18px] w-[18px]" aria-hidden="true" />}
                </Button>
              </Tooltip>
            </span>
          </div>
        </div>
        </>
        )}

        {error && (
          <p id="admin-login-error" role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="gs-in">
          <Button type="submit" variant="lime" className="auth-cta h-12 w-full text-[15px]" disabled={busy} aria-busy={busy}>
            {busy ? "Checking" : step === "code" ? "Verify" : "Sign in"}
            {!busy && <ArrowRight className="auth-cta-arrow h-[18px] w-[18px]" aria-hidden="true" />}
          </Button>
        </div>

        {step === "code" ? (
          <p className="text-center">
            <Button type="button" variant="ghost" size="sm" onClick={() => startOver()}>Start over</Button>
          </p>
        ) : (
          <p className="gs-in flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> 6 tries per 15 minutes.
          </p>
        )}
        <p className="gs-in text-center text-sm text-muted-foreground">
          Looking for your creator account?{" "}
          <Link href="/login" className="rounded font-semibold text-lime-ink underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
            Sign in here
          </Link>
        </p>
      </form>
    </div>
  );
}
