"use client";
import type { CSSProperties } from "react";
import { Switch as BaseSwitch } from "@/components/settings/notifications/parts";
import { api, ApiError, offerUpgrade } from "@/lib/client/api";

/** R1455: small pieces shared by the auto-replies list and its builder. */

/** The settings switch reads its track colour from --nf-line; the studio pages do not set it. */
export const LINE = { "--nf-line": "var(--border)" } as CSSProperties;

export function Toggle(p: { on: boolean; onChange?: (v: boolean) => void; label: string; describedBy?: string; disabled?: boolean }) {
  return (
    <span className="inline-flex shrink-0" style={LINE}>
      <BaseSwitch {...p} />
    </span>
  );
}

/** The API call, with the upgrade offer when the plan does not include auto-replies. */
export async function arApi<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  try {
    return await api<T>(url, init);
  } catch (e) {
    if (e instanceof ApiError && e.code === "PLAN_LIMIT") offerUpgrade(e.message, "perk");
    throw e;
  }
}

export const errWords = (e: unknown) => (e instanceof ApiError ? e.message : "That didn't go through. Check your connection and try again.");
