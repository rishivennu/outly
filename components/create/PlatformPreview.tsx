"use client";
import { useId, useState } from "react";
import { ChevronDown, Eye } from "lucide-react";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import type { Draft } from "@/lib/client/checks";
import { cn } from "@/lib/utils";
import { PreviewFor } from "./Previews";
import { aspectOf } from "./deck-logic";
import type { AccountView } from "./types";

interface Props {
  platform: Platform;
  draft: Draft;
  media: { src: string | null; poster: string | null; width?: number | null; height?: number | null };
  account?: AccountView;
  writing: boolean;
  /** Set for a place that is not connected yet: the line under the card saying nothing is sent there. */
  previewOnly?: string;
}

const FULL_SCREEN: Platform[] = ["instagram", "youtube", "tiktok"];

/**
 * The live preview beside the form. One player only, poster until play. R1484: the step's own width decides the
 * layout (globals.css R1484b): under 700px it folds behind a button so the fields come first; from 700px it is
 * always open, and from 940px it sits beside the editor and sticks while the form scrolls.
 */
export function PlatformPreview({ platform, draft, media, account, writing, previewOnly }: Props) {
  // A preview-only place has no fields to come first, so its preview starts open on phones too.
  const [open, setOpen] = useState(!!previewOnly);
  const id = useId();
  const aspect = aspectOf(media);
  const meta = PLATFORM_META[platform];
  const props = {
    draft,
    src: media.src,
    poster: media.poster,
    handle: account?.username ?? `your${platform}`,
    name: account?.displayName ?? account?.username ?? "You",
    avatar: account?.avatar,
    aspect,
    interactive: true,
  };
  const tall = FULL_SCREEN.includes(platform);
  return (
    <div className="eb-prev-card glass bento-card min-w-0" data-testid="bento-preview-card">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="eb-prev-toggle flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl px-1 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
      >
        <span className="flex items-center gap-2"><Eye className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> {open ? "Hide preview" : `Preview on ${meta.name}`}</span>
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform duration-nav ease-out motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
      </button>
      <div id={id} data-open={open ? "true" : "false"} className="eb-prev-body">
        <p className="eb-prev-title bento-title mb-3">{previewOnly ? `How it would look on ${meta.name}` : `How it looks on ${meta.name}`}</p>
        {writing ? (
          <div
            className={cn("skeleton mx-auto w-full rounded-[26px]", tall ? "aspect-[9/16] max-w-[340px]" : "aspect-[4/5] max-w-[440px]")}
            aria-label="Writing the copy"
            role="status"
          />
        ) : (
          <>
            {previewOnly && (
              <p className="mb-2 flex justify-center">
                <span className="rounded-full bg-secondary/70 px-3 py-1 text-xs font-semibold text-muted-foreground hairline">Connect to send</span>
              </p>
            )}
            <PreviewFor platform={platform} {...props} className={tall ? "max-w-[340px]" : undefined} />
          </>
        )}
        {previewOnly ? (
          <p className="mt-3 text-center text-[13px] text-muted-foreground">{previewOnly}</p>
        ) : draft.enabled ? null : (
          <p className="mt-3 text-center text-[13px] text-muted-foreground">Skipped. Turn it on to send it here.</p>
        )}
      </div>
    </div>
  );
}
