"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ExternalLink, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { api, ApiError } from "@/lib/client/api";
import { fmtHandle } from "@/lib/handle";
import { PLATFORM_META, type CredentialPlatform } from "@/lib/domain";
import type { AccountView } from "@/lib/services";
import { cn } from "@/lib/utils";
import { CODE_FIELD, EMPTY_VALUES, SECRET_FIELDS, credentialBody, credentialIssue, type CredentialField, type CredentialValues } from "./credential-connect-core";

const APP_PASSWORDS_URL = "https://bsky.app/settings/app-passwords";
const BOTFATHER_URL = "https://t.me/BotFather";

type Problem = { field: CredentialField | null; message: string; replace?: boolean };

/**
 * R1426/R1427: Bluesky and Telegram connect with a form, not a sign-in page. The secret goes to the credentials
 * route once and nowhere else: no input has a name (a form sent before the page wakes up carries nothing), the form
 * posts, and the secret is cleared the moment the account is saved. `open` is the parent's; the saved line stays
 * on screen after the form closes, so it can be read and heard.
 */
export function CredentialConnect({ platform: p, open, onConnected, className }: { platform: CredentialPlatform; open: boolean; onConnected: (a: AccountView) => void; className?: string }) {
  const uid = useId();
  const id = (f: CredentialField | "form" | "status") => `${uid}-${p}-${f}`;
  const name = PLATFORM_META[p].name;
  const [v, setV] = useState<CredentialValues>(EMPTY_VALUES);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [hostOpen, setHostOpen] = useState(false);
  const refs = useRef<Partial<Record<CredentialField, HTMLInputElement | null>>>({});
  const formAlert = useRef<HTMLParagraphElement>(null);
  const savedLine = useRef<HTMLParagraphElement>(null);
  const first = p === "bluesky" ? "identifier" : "botToken";

  useEffect(() => {
    if (!open) return;
    setSaved(null);
    refs.current[first]?.focus({ preventScroll: true });
    refs.current[first]?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [open, first]);

  useEffect(() => {
    if (!problem) return;
    if (problem.field) {
      if (problem.field === "service") setHostOpen(true);
      requestAnimationFrame(() => refs.current[problem.field as CredentialField]?.focus());
    } else formAlert.current?.focus();
  }, [problem]);

  const set = (f: CredentialField) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setV((o) => ({ ...o, [f]: value }));
    if (problem?.field === f) setProblem(null);
  };

  const send = async (replace: boolean) => {
    const issue = credentialIssue(p, v);
    if (issue) return setProblem(issue);
    setBusy(true);
    setProblem(null);
    try {
      const r = await api<{ account: AccountView }>(`/api/accounts/${p}/credentials`, { method: "POST", json: credentialBody(p, v, replace) });
      setV((o) => {
        const next = { ...o };
        for (const f of SECRET_FIELDS) next[f] = "";
        return next;
      });
      setShown(false);
      setSaved(`${name} ${fmtHandle(r.account.username)} is connected. Ready to publish.`);
      onConnected(r.account);
      requestAnimationFrame(() => savedLine.current?.focus());
    } catch (x) {
      if (x instanceof ApiError) setProblem({ field: (x.code && CODE_FIELD[p][x.code]) || null, message: x.message, replace: x.code === "REPLACE_NEEDED" });
      else setProblem({ field: null, message: `Couldn't reach Outlly to check this ${name} account. Check your connection and try again.` });
    } finally {
      setBusy(false);
    }
  };

  const err = (f: CredentialField) => (problem?.field === f ? problem.message : null);
  const describe = (f: CredentialField, hint?: boolean) => [hint && `${id(f)}-hint`, err(f) && `${id(f)}-err`].filter(Boolean).join(" ") || undefined;
  const field = (f: CredentialField, label: string, input: Omit<React.InputHTMLAttributes<HTMLInputElement>, "id">, hint?: ReactNode) => (
    <div>
      <Label htmlFor={id(f)}>{label}</Label>
      {hint && (
        <p id={`${id(f)}-hint`} className="-mt-1 mb-2 text-[12.5px] leading-relaxed text-muted-foreground">
          {hint}
        </p>
      )}
      <div className="relative">
        <Input
          ref={(el) => {
            refs.current[f] = el;
          }}
          id={id(f)}
          value={v[f]}
          onChange={set(f)}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={err(f) ? true : undefined}
          aria-describedby={describe(f, !!hint)}
          className={cn(SECRET_FIELDS.has(f) && "pr-14 font-mono text-[15px]", err(f) && "ring-2 ring-destructive/70")}
          {...input}
          {...(SECRET_FIELDS.has(f) ? { type: shown ? "text" : "password", autoComplete: "off" } : {})}
        />
        {SECRET_FIELDS.has(f) && (
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            aria-controls={id(f)}
            aria-label={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}`}
            className="absolute right-0.5 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {shown ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          </button>
        )}
      </div>
      {err(f) && (
        <p id={`${id(f)}-err`} className="mt-1.5 text-[13px] font-medium text-destructive">
          <span className="sr-only">Problem: </span>
          {err(f)}
        </p>
      )}
    </div>
  );

  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 font-medium text-foreground underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      {text} <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );

  return (
    <div className={cn("relative", className)}>
      <p ref={savedLine} tabIndex={-1} role="status" className={cn("text-sm font-medium text-success-ink outline-none", !saved && "sr-only")}>
        {busy ? `Checking with ${name}…` : saved}
      </p>
      <form
        id={id("form")}
        method="post"
        hidden={!open}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void send(false);
        }}
        aria-label={`Connect ${name}`}
        className="mt-4 space-y-4 rounded-2xl bg-secondary/40 p-4 text-sm"
      >
        {p === "bluesky" ? (
          <>
            {field("identifier", "Handle or email", { type: "text", inputMode: "email", autoComplete: "username", placeholder: "you.bsky.social" })}
            {field(
              "appPassword",
              "App password",
              { placeholder: "xxxx-xxxx-xxxx-xxxx" },
              <>
                Not your account password. Make one in Bluesky under Settings, Privacy and security, App passwords. Outlly signs in with it once and doesn&apos;t keep it.
                <span className="block">{link(APP_PASSWORDS_URL, "Open App passwords in Bluesky")}</span>
              </>,
            )}
            <details open={hostOpen} onToggle={(e) => setHostOpen(e.currentTarget.open)} className="rounded-xl">
              <summary className="flex min-h-11 cursor-pointer list-none items-center font-medium text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                Where is my account hosted?
              </summary>
              <div className="pt-2">
                {field("service", "Hosting server", { type: "url", inputMode: "url", placeholder: "https://bsky.social" }, "Most people leave this empty. Fill it in only if your account lives on another server.")}
              </div>
            </details>
          </>
        ) : (
          <>
            <ol className="space-y-2 text-[13px] leading-relaxed text-foreground/85">
              {[
                <>In Telegram, open @BotFather and send /newbot. It asks for a name, then sends you a token. {link(BOTFATHER_URL, "Open BotFather")}</>,
                "Open your channel's admin list, add the bot as an admin and let it post messages.",
                "Paste the token and the channel here.",
              ].map((step, i) => (
                <li key={i} className="flex gap-3">
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-background text-[12px] font-semibold tabular hairline" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="sr-only">Step {i + 1}: </span>
                    {step}
                  </span>
                </li>
              ))}
            </ol>
            {field("botToken", "Bot token", { placeholder: "123456789:AAE…" }, "Outlly keeps it encrypted and uses it only to post to this channel.")}
            {field("chat", "Channel", { type: "text", autoComplete: "off", placeholder: "@yourchannel or t.me/yourchannel" }, "For a private channel, add the bot first and use the channel's numeric id.")}
          </>
        )}

        {problem && !problem.field && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3">
            <p ref={formAlert} tabIndex={-1} role="alert" className="text-[13px] font-medium text-foreground outline-none">
              {problem.message}
            </p>
            {problem.replace && (
              <Button type="button" variant="primary" size="sm" className="mt-2 w-full" disabled={busy} onClick={() => void send(true)}>
                Replace it with this account
              </Button>
            )}
          </div>
        )}

        <Button type="submit" variant="lime" className="w-full" disabled={busy}>
          {busy ? `Checking with ${name}…` : `Connect ${name}`}
        </Button>
      </form>
    </div>
  );
}
