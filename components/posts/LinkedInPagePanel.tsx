"use client";
import { useEffect, useState } from "react";
import { Download, ExternalLink, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton, copyText } from "@/components/ui/copy-button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { PLATFORM_META } from "@/lib/domain";
import { pageComposerUrl, pageTextOver } from "@/lib/social/linkedin-page";

/**
 * R1493: "Post to company page". Outlly posts to LinkedIn as the member; until LinkedIn approves posting as a Page, this
 * opens the Page's own composer with the post's words already in it. The creator checks it and presses Post on
 * LinkedIn. The Page is kept as its number on the account (/api/me/linkedin-page), so every device opens the same one.
 */
export function LinkedInPagePanel({ text, media }: { text: string; media?: { url: string; filename?: string } | null }) {
  const toast = useToast();
  /** undefined = still asking, null = none saved yet. */
  const [pageId, setPageId] = useState<string | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [link, setLink] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api<{ pageId: string | null }>("/api/me/linkedin-page").then(
      (r) => alive && setPageId(r.pageId),
      () => alive && setPageId(null),
    );
    return () => {
      alive = false;
    };
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ pageId: string }>("/api/me/linkedin-page", { method: "PUT", json: { link } });
      setPageId(r.pageId);
      setEditing(false);
      setLink("");
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : "Couldn't save that. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const over = pageTextOver(text);
  const form = pageId === null || editing;
  const open = pageId ? pageComposerUrl(pageId, text) : null;

  return (
    <div className="space-y-5">
      <section aria-labelledby="lip-text-h" className="pm-card p-4">
        <div className="flex items-center justify-between gap-3">
          <h4 id="lip-text-h" className="text-sm font-semibold">
            What goes in the post
          </h4>
          <CopyButton text={text} what="Post text" variant="subtle" size="sm" label="Copy text" />
        </div>
        <p className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{text}</p>
        {over > 0 && (
          <p className="mt-2 text-xs text-warning-ink">
            It is {over} {over === 1 ? "character" : "characters"} over LinkedIn&rsquo;s {PLATFORM_META.linkedin.captionLimit.toLocaleString("en")} limit. Trim it in the LinkedIn composer, or edit the post first.
          </p>
        )}
      </section>

      {media?.url && (
        <section aria-label="Photo or video" className="pm-card flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">LinkedIn can&rsquo;t take a photo or video through a link. Download it, then add it in the composer.</p>
          <Button asChild variant="outline" size="sm">
            <a href={media.url} download={media.filename} target="_blank" rel="noopener noreferrer">
              <Download className="h-4 w-4" aria-hidden="true" /> Download media
            </a>
          </Button>
        </section>
      )}

      <section aria-labelledby="lip-page-h" className="space-y-3">
        <h4 id="lip-page-h" className="text-sm font-semibold">
          Your LinkedIn Page
        </h4>
        {pageId === undefined && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            Loading…
          </p>
        )}
        {form && (
          <form onSubmit={save} className="space-y-3">
            <div>
              <Label htmlFor="lip-link">Page link</Label>
              <Input id="lip-link" inputMode="url" autoComplete="off" spellCheck={false} placeholder="linkedin.com/company/123456789/admin/" value={link} onChange={(e) => setLink(e.target.value)} aria-describedby="lip-link-help" aria-invalid={err ? true : undefined} />
              <p id="lip-link-help" className="mt-2 text-xs text-muted-foreground">
                Open your Page on LinkedIn while signed in as its admin, then copy the address from the bar. Outlly keeps only the number in it, and gets no access to your Page.
              </p>
              {err && (
                <p role="alert" className="mt-2 text-sm text-destructive">
                  {err}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="lime" disabled={busy || !link.trim()}>
                {busy ? "Saving…" : "Save Page"}
              </Button>
              {editing && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setEditing(false);
                    setErr(null);
                    setLink("");
                  }}
                  disabled={busy}
                >
                  Cancel
                </Button>
              )}
            </div>
          </form>
        )}
        {pageId && !editing && open && (
          <div className="space-y-3">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span>
                Page number <span className="font-semibold text-foreground tabular-nums">{pageId}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditing(true);
                  setErr(null);
                }}
                className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline focus-visible:outline-2"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Change Page
              </button>
            </p>
            <Button asChild variant="lime">
              <a
                href={open.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  // The words go on the clipboard as well: if LinkedIn asks for a sign-in first, the link can lose them.
                  void copyText(text).then((ok) =>
                    toast(
                      open.withText
                        ? ok
                          ? "Opening your Page composer with the text in it. It is on your clipboard too."
                          : "Opening your Page composer with the text in it."
                        : ok
                          ? "Text copied. Paste it into the composer LinkedIn opens."
                          : "Couldn't copy. Use Copy text above, then paste it into the composer.",
                      "info",
                    ),
                  );
                }}
              >
                Open the Page composer <ExternalLink className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">(new tab)</span>
              </a>
            </Button>
            <p className="text-xs text-muted-foreground">You press Post on LinkedIn. It needs you signed in there as an admin of the Page.</p>
          </div>
        )}
      </section>
    </div>
  );
}
