"use client";
import { createContext, useContext } from "react";

/** R1446: switches an admin turns on for everyone (Admin, Social platforms, Release 3). Off until a real account test passes. */
export type Features = { threadChains: boolean; linkedinPdf: boolean; recycling: boolean };
const OFF: Features = { threadChains: false, linkedinPdf: false, recycling: false };
const Ctx = createContext<Features>(OFF);

export function FeaturesProvider({ value, children }: { value: Features | null; children: React.ReactNode }) {
  return <Ctx.Provider value={value ?? OFF}>{children}</Ctx.Provider>;
}

export const useFeatures = () => useContext(Ctx);
