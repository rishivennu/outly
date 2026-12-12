"use client";
import { createContext, useContext } from "react";
import { NO_CLOUD, type CloudKeys } from "@/lib/cloud-core";

/** R1461: the Drive and Dropbox picker keys for this studio (app/(studio)/layout.tsx). Empty: no import buttons. */
const Ctx = createContext<CloudKeys>(NO_CLOUD);

export function CloudKeysProvider({ value, children }: { value: CloudKeys; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useCloudKeys = () => useContext(Ctx);
