"use client";
import { useEffect, useState } from "react";
import { LANDING_HINT } from "@/lib/landing";

/**
 * Landing anchors the admin switched off (read from the hint cookie the middleware keeps in step, like
 * useWaitlist). On the home page itself the DOM is the truth: a link stays only if its section is there.
 *
 * R1357: `known` is the same list read on the server (the marketing layout passes it to the nav). With it the
 * first HTML already leaves the link out, so a crawler, which keeps no cookie, never sees a link to a page that
 * is switched off (/workshops answered 404 while the menu still linked to it). Without it, the cookie decides.
 */
export function useHiddenSections(pathname?: string | null, known?: readonly string[]) {
  const key = known ? known.join(".") : null;
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(known ?? []));
  useEffect(() => {
    const raw = key ?? decodeURIComponent(document.cookie.split("; ").find((c) => c.startsWith(`${LANDING_HINT}=`))?.slice(LANDING_HINT.length + 1) ?? "");
    const set = new Set(raw.split(".").filter(Boolean));
    if (pathname === "/") for (const id of ["how", "features", "demo", "why", "platforms", "compare", "pricing", "faq"]) if (!document.getElementById(id)) set.add(id);
    setHidden(set);
  }, [pathname, key]);
  return hidden;
}
