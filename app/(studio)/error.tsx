"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Pip } from "@/components/brand/Pip";
import { Button } from "@/components/ui/button";
import { isChunkError, reloadOnce } from "@/lib/client/chunk-reload";
import { reportError } from "@/lib/client/report-error";

/**
 * R1478: a studio page that throws keeps the sidebar and tab bar; only the content area says so. app/error.tsx
 * replaced the whole studio with the full-screen sky, so a creator mid-task lost their way around.
 */
export default function StudioError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
    reportError(error); // R1460: Admin, Errors
    if (isChunkError(error)) reloadOnce(); // 1079: an old build's chunk is gone after a deploy
  }, [error]);
  // Read after mount: the server has no navigator, and a render-time read would mismatch on hydration.
  const [offline, setOffline] = useState(false);
  useEffect(() => setOffline(!navigator.onLine), []);
  return (
    <section role="alert" className="mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center">
      <Pip size={88} mood="sad" />
      <h1 className="display mt-5 text-2xl sm:text-3xl">{offline ? "You're offline." : "This page didn't load."}</h1>
      <p className="mt-3 text-base leading-relaxed text-muted-foreground">
        {offline ? "Reconnect and try again." : "Something went wrong on our side, not yours. Trying again usually fixes it."}
      </p>
      {error.digest && <p className="mt-3 text-[13px] text-muted-foreground">Reference {error.digest}</p>}
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        <Button type="button" variant="lime" onClick={reset}>
          Try again
        </Button>
        <Button asChild variant="ghost">
          <Link href="/home">Go home</Link>
        </Button>
      </div>
    </section>
  );
}
