"use client";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { whenSettled } from "@/lib/client/when-idle";
import { afterWelcome } from "@/lib/pwa-welcome";
import { isEditorWorkspace } from "@/lib/client/editor-workspace";

const ChatWidget = dynamic(() => import("./ChatWidget").then((m) => m.ChatWidget), { ssr: false });

/**
 * Pip loads after the page is idle, so its code (chat, help copy in 12 languages, the mascot)
 * never competes with the first paint. The bubble appears a moment later; nothing shifts.
 *
 * R1556: its chunk takes about a second to run on a slow phone, so it now waits until the welcome has gone, the
 * page has fully loaded, PIP_SETTLE_MS more and an idle moment. Asking for Pip (outly:chat-open) still loads it at once.
 *
 * R1572: not on the Agent workspace (/agent), whose own chat and composer sit where the bubble would.
 * R1578: nor in an Editor project, a full-screen workspace of its own; its code then never loads there either.
 */
export const PIP_HIDDEN_ON = (path: string | null) => path === "/agent" || isEditorWorkspace(path);
export const PIP_SETTLE_MS = 3_000;

export function LazyChat() {
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<{ q?: string } | null>(null);
  const hidden = PIP_HIDDEN_ON(usePathname());
  useEffect(() => {
    const go = () => setReady(true);
    const open = (e: Event) => {
      const q = (e as CustomEvent<string | undefined>).detail;
      setPending({ q: typeof q === "string" ? q : undefined });
      go();
    };
    window.addEventListener("outly:chat-open", open, { once: true });
    let stop = () => {};
    const unwelcome = afterWelcome(() => (stop = whenSettled(go, PIP_SETTLE_MS)));
    return () => {
      window.removeEventListener("outly:chat-open", open);
      unwelcome();
      stop();
    };
  }, []);
  return ready && !hidden ? <ChatWidget pending={pending} /> : null;
}
