"use client";
import { useId, useRef, useState, type FormEvent } from "react";
import { Link2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { YT_MAX_SEC, parseYouTubeUrl } from "@/lib/clipper/youtube-core";

/**
 * R1511: paste a YouTube link instead of uploading. The link is read here first, so a playlist, a channel or a typo is
 * said at once; the server checks the rest (the video exists, its length, the account's room) and fetches it.
 * `onSubmit` answers null when the job was made, else the words to show under the box.
 */
export function YouTubeLink({ onSubmit, disabled = false }: { onSubmit: (url: string) => Promise<string | null>; disabled?: boolean }) {
  const id = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || disabled) return;
    const link = parseYouTubeUrl(value);
    if (!link.ok) {
      setError(link.error);
      return input.current?.focus();
    }
    setBusy(true);
    setError(null);
    const problem = await onSubmit(link.url).catch(() => "Couldn't reach Outlly. Check your connection and try again.");
    setBusy(false);
    if (problem) {
      setError(problem);
      input.current?.focus();
    } else setValue("");
  };

  return (
    <form onSubmit={submit} noValidate aria-busy={busy || undefined} className="mt-5" data-clipper-youtube="">
      <div aria-hidden className="flex items-center gap-3 text-[12px] font-medium text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>
      <label htmlFor={`${id}-url`} className="mt-4 block text-[14px] font-medium">
        Paste a YouTube link
      </label>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <Link2 aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={input}
            id={`${id}-url`}
            name="youtube"
            type="url"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            dir="ltr"
            placeholder="https://youtu.be/..."
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
            disabled={disabled}
            readOnly={busy}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-note`}
            className="pl-11"
          />
        </div>
        <Button type="submit" variant="outline" className="h-12 shrink-0 sm:px-5" disabled={disabled} aria-disabled={busy || undefined}>
          {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
          {busy ? "Checking the link" : "Fetch video"}
        </Button>
      </div>
      {error ? (
        <p id={`${id}-note`} role="alert" className="mt-2 text-[13px] text-destructive">
          {error}
        </p>
      ) : (
        <p id={`${id}-note`} className="mt-2 text-[13px] text-muted-foreground">
          Public or unlisted, up to {Math.round(YT_MAX_SEC / 60)} minutes. Only clip videos you own or have permission to use.
        </p>
      )}
    </form>
  );
}
