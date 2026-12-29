"use client";
import { createContext, useContext } from "react";

/**
 * R1617: the platform Analytics Home is showing ("all" or a platform id). PulseHome provides it, so the panels the
 * server streams into the grid (the recommendation, the baselines) can keep to the picked platform without a
 * fetch of their own: a pick of Instagram hides a YouTube recommendation and leaves only Instagram's baseline.
 */
export const PulseScope = createContext<string>("all");
export const usePulseScope = () => useContext(PulseScope);
export const inScope = (scope: string, platform: string) => scope === "all" || scope === platform;
