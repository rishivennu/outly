"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { MousePointerClick } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { replaceLinks, trackable } from "@/lib/short-links/core";

/** Platforms whose captions don't make links tappable (Instagram, TikTok): a short link there would never be tapped. */
export const NO_LINKS = new Set(["instagram", "tiktok"]);

/**
 * R1458: under a caption with https links, "Track links" swaps them for tracked short links (outlly.com/l/<code>),
 * so this post's taps show in Analytics, Links. Shown only when there is something to track, after the page has
 * loaded (the site address comes from the browser, so the server and the first render agree on nothing showing).
 */
export function TrackLinks({ text, platform, onDone }: { text: string; platform: string; onDone: (text: string) => void }) {
  const [site, setSite] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  // The caption as it is now, so an answer that arrives after more typing is applied to the new words, not the old.
  const latest = useRef(text);
  latest.current = text;
  useEffect(() => setSite(window.location.origin), []);
  const found = useMemo(() => (site && !NO_LINKS.has(platform) ? trackable(text, site) : []), [site, text, platform]);
  if (found.length === 0) return null;
  const n = found.length;
  return (
    <Button
      type="button"
      variant="subtle"
      size="md"
      className="mt-2"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const sent = text;
          const r = await api<{ text: string; made: number; swaps: { raw: string; short: string }[] }>("/api/links/shorten", { method: "POST", json: { text: sent, platform } });
          if (r.made === 0) {
            toast("Those links can't be tracked. They may already be Outlly links.", "error");
            return;
          }
          onDone(latest.current === sent ? r.text : replaceLinks(latest.current, site ?? window.location.origin, new Map(r.swaps.map((s) => [s.raw, s.short]))));
          toast(r.made === 1 ? "That link is tracked now. See its taps in Analytics, Links." : `${r.made} links are tracked now. See their taps in Analytics, Links.`, "ok");
        } catch (e) {
          toast(e instanceof ApiError ? e.message : "That didn't go through. Check your connection and try again.", "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <MousePointerClick className="h-4 w-4" aria-hidden="true" />
      {n === 1 ? "Track this link" : `Track these ${n} links`}
    </Button>
  );
}
