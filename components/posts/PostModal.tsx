"use client";
import { useEffect, useLayoutEffect, useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { PresenceBoundary } from "@/components/shared/PresenceBoundary";
import { Play, X } from "lucide-react";
import { Thumb } from "@/components/shared/Thumb";
import { DocTile, TextTile, postText } from "@/components/shared/TextTile";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { FX } from "@/lib/motion/tokens";
import { FORMAT_LABEL } from "@/lib/formats";
import { cn } from "@/lib/utils";
import type { PostView } from "@/lib/services";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Layer 0 = Post Performance; layer 1 = Post Details & Actions, which stacks over it. Literal classes for Tailwind. */
const LAYER = [
  { scrim: "z-[70] bg-black/55 backdrop-blur-[6px]", wrap: "z-[71]" },
  { scrim: "z-[80] bg-black/40 backdrop-blur-[2px]", wrap: "z-[81]" },
] as const;

/**
 * R1488: the one centred surface for a post (Post Performance and Post Details & Actions). Always Outlly's dark set
 * (`.dark` on the panel), whatever the site theme. Radix gives the focus trap, Escape, aria-modal and the scroll lock;
 * a stacked layer answers its own Escape and outside click only, so closing Details lands back on Performance with its
 * numbers kept. On close, focus goes back to whatever opened it.
 */
export function PostModal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  badge,
  width = "md",
  layer = 0,
  footer,
  children,
  closeLabel = "Close",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  badge?: React.ReactNode;
  width?: "md" | "lg";
  layer?: 0 | 1;
  footer?: React.ReactNode;
  children: React.ReactNode;
  closeLabel?: string;
}) {
  const back = useRef<HTMLElement | null>(null);
  // Layout effects run before Radix moves focus in (its FocusScope uses a plain effect), so this is the opener.
  useIsoLayoutEffect(() => {
    if (open) back.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);
  const l = LAYER[layer];
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div className={cn("fixed inset-0 data-[state=closed]:pointer-events-none", l.scrim)} {...FX.scrim} />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              forceMount
              {...(subtitle ? {} : { "aria-describedby": undefined })}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                const el = back.current;
                if (el?.isConnected) el.focus({ preventScroll: true });
              }}
            >
              <div
                data-lenis-prevent
                className={cn("kb-fit fixed inset-0 flex items-center justify-center data-[state=closed]:pointer-events-none px-2 pb-[max(0.5rem,var(--sa-b))] pt-[max(0.5rem,var(--sa-t))] sm:p-6", l.wrap)}
                onPointerDown={(e) => e.target === e.currentTarget && onClose()}
              >
                <motion.div
                  {...FX.dialog}
                  className={cn(
                    "pm-panel dark flex h-full w-full flex-col overflow-hidden rounded-[20px] text-foreground [color-scheme:dark] sm:h-auto sm:max-h-[85vh]",
                    width === "lg" ? "sm:max-w-[880px]" : "sm:max-w-[720px]",
                  )}
                >
                  <div className="flex shrink-0 items-start gap-3 border-b border-white/[0.07] px-4 pb-4 pt-4 sm:gap-4 sm:px-7 sm:pb-5 sm:pt-6">
                    <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] bg-lime/10 text-lime-ink ring-1 ring-inset ring-lime/20 [&_svg]:h-5 [&_svg]:w-5">
                      {icon}
                    </span>
                    <div className="min-w-0 flex-1 pt-0.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <Dialog.Title className="text-lg font-semibold leading-tight tracking-tight sm:text-xl">{title}</Dialog.Title>
                        {badge}
                      </div>
                      {subtitle && <Dialog.Description className="mt-1 text-sm text-muted-foreground">{subtitle}</Dialog.Description>}
                    </div>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label={closeLabel}
                        className="-mr-1.5 -mt-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <X className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </Dialog.Close>
                  </div>
                  <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-7 sm:py-6">
                    <PresenceBoundary>{children}</PresenceBoundary>
                  </div>
                  {footer && <div className="shrink-0 border-t border-white/[0.07] px-4 py-3.5 sm:px-7 sm:py-4"><PresenceBoundary>{footer}</PresenceBoundary></div>}
                </motion.div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

/** Published reads in the brand lime; every other state is the shared badge (dot + word, never colour alone). */
export function PostStatus({ status }: { status: string }) {
  if (status !== "published") return <StatusBadge status={status} />;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-lime/10 px-2.5 py-1 text-xs font-medium text-lime-ink ring-1 ring-inset ring-lime/25">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-lime" aria-hidden="true" />
      Published
    </span>
  );
}

/** Width over height for the post's own picture: a reel stays 9:16, a wide video crops to a square, never wider. */
function thumbAspect(post: PostView) {
  if (post.format === "text" || post.format === "document") return 3 / 4;
  const w = post.media?.width;
  const h = post.media?.height;
  if (w && h) return Math.min(1, Math.max(9 / 16, w / h));
  return post.format === "photo" || post.format === "carousel" ? 4 / 5 : 9 / 16;
}

/** The post's real cover (its own cover image, else the media's thumbnail), with a play mark on a video. Height from className. */
export function PostThumb({ post, className }: { post: PostView; className?: string }) {
  const video = post.format !== "text" && post.format !== "document" && post.media?.kind === "video";
  return (
    <div className={cn("relative shrink-0 overflow-hidden rounded-[14px] bg-secondary ring-1 ring-inset ring-white/[0.06]", className)} style={{ aspectRatio: String(thumbAspect(post)) }}>
      {post.format === "text" ? (
        <TextTile text={postText(post)} className="absolute inset-0" />
      ) : post.format === "document" ? (
        <DocTile className="absolute inset-0" />
      ) : (
        <Thumb src={post.coverUrl ?? post.media?.thumbnailUrl ?? null} video={null} alt="" className="absolute inset-0" playOnHover={false} />
      )}
      {video && (
        <span aria-hidden="true" className="absolute inset-0 grid place-items-center bg-gradient-to-t from-black/40 via-transparent to-transparent">
          <span className="grid h-10 w-10 place-items-center rounded-full bg-black/50 ring-1 ring-white/25 backdrop-blur-sm">
            <Play className="ml-0.5 h-4 w-4 fill-white text-white" />
          </span>
        </span>
      )}
    </div>
  );
}

/** "Video", "Photo", "Text post", ... */
export const formatName = (f: string) => (f === "text" ? "Text post" : ((FORMAT_LABEL as Record<string, string>)[f] ?? f));

/** The post's public links, one per platform it is live on (https only). */
export const postLinks = (post: PostView) => post.targets.filter((t) => !!t.url && /^https:\/\//i.test(t.url)).map((t) => ({ id: t.id, url: t.url as string, platform: t.platform }));
