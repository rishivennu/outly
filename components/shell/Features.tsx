"use client";
import { createContext, useContext } from "react";

/**
 * R1446: switches an admin turns on for everyone (Admin, Social platforms, Release 3). Off until a real account test passes.
 * R1464: autoReplies = keyword auto-replies are open on Outlly (or this studio's owner is a super admin trying them), so
 * the studio shows their section; a Free studio still sees it and gets the plan offer there.
 * R1479: live = the Live tab's switch is on (or this studio's owner is a super admin trying it).
 * R1562: editor = the Editor tab's switch is on (or this studio's owner is a super admin trying it).
 */
export type Features = { threadChains: boolean; linkedinPdf: boolean; recycling: boolean; autoReplies: boolean; live: boolean; editor: boolean };
const OFF: Features = { threadChains: false, linkedinPdf: false, recycling: false, autoReplies: false, live: false, editor: false };
const Ctx = createContext<Features>(OFF);

export function FeaturesProvider({ value, children }: { value: Features | null; children: React.ReactNode }) {
  return <Ctx.Provider value={value ?? OFF}>{children}</Ctx.Provider>;
}

export const useFeatures = () => useContext(Ctx);
