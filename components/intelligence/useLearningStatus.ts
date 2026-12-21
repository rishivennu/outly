"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import type { LearningStatus } from "./hub-core";

/**
 * R1553: the personal model's state for the header chip and Model learning. Asked only with the personal layer
 * (the route is plan gated); `nonce` re-reads it after a refresh. A failed read leaves it null, which both places
 * word as "not read", never as a number.
 */
export function useLearningStatus(personal: boolean, client: string | null, nonce: number) {
  const [status, setStatus] = useState<LearningStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!personal) return;
    let live = true;
    setFailed(false);
    api<LearningStatus>(`/api/intelligence/status${client ? `?client=${encodeURIComponent(client)}` : ""}`)
      .then((s) => live && setStatus(s))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [personal, client, nonce]);
  return { status: personal ? status : null, failed };
}

/** The current time, set after mount and once a minute, so a relative time is never part of the server's HTML. */
export function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}
