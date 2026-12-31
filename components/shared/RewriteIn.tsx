"use client";
import { useEffect, useId, useState } from "react";
import { Languages, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { VERSION_LANGUAGES } from "@/lib/captions/languages";
import { cn } from "@/lib/utils";

const SELECT = "h-11 min-w-[9.5rem] flex-1 cursor-pointer rounded-full bg-secondary px-3 text-sm font-semibold text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 sm:max-w-[14rem]";
const KEY = "outlly:rewrite-language";

/** The language picked last time, in this browser: a Tenglish creator picks it once. */
export function lastLanguage(): string {
  try {
    const v = window.localStorage.getItem(KEY) ?? "";
    return VERSION_LANGUAGES.some((l) => l.code === v) ? v : "";
  } catch {
    return "";
  }
}
export function rememberLanguage(code: string) {
  try {
    window.localStorage.setItem(KEY, code);
  } catch {
    /* not remembered */
  }
}

/** R1628: "write what is here in another language": the language and one button, with Undo once it has run. */
export function RewriteIn({ onRewrite, busy, disabled, onUndo, className }: { onRewrite: (language: string) => void; busy: boolean; disabled?: boolean; onUndo?: (() => void) | null; className?: string }) {
  const id = useId();
  const [to, setTo] = useState("");
  // After mount, so the server's markup and the first render agree.
  useEffect(() => setTo(lastLanguage()), []);
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} data-testid="rewrite-in">
      <label htmlFor={id} className="flex w-full items-center gap-1.5 text-sm font-semibold sm:w-auto">
        <Languages className="h-4 w-4 text-muted-foreground" aria-hidden /> Rewrite in
      </label>
      <select id={id} value={to} disabled={busy || disabled} onChange={(e) => setTo(e.target.value)} className={SELECT}>
        <option value="">Pick a language</option>
        {VERSION_LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
      <Button
        type="button"
        variant="primary"
        className="min-h-11 shrink-0"
        disabled={!to || busy || disabled}
        onClick={() => {
          rememberLanguage(to);
          onRewrite(to);
        }}
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
        {busy ? "Rewriting" : "Rewrite"}
      </Button>
      {onUndo && !busy && (
        <Button type="button" variant="ghost" className="min-h-11 shrink-0" onClick={onUndo}>
          <Undo2 className="h-4 w-4" aria-hidden /> Undo
        </Button>
      )}
    </div>
  );
}
