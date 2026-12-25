"use client";
import type { ReactNode } from "react";
import type { ProjectDoc } from "@/lib/editor/doc-core";
import type { EditorFile } from "@/lib/editor/projects";
import type { Result } from "@/lib/editor/timeline-core";
import { CaptionsPanel } from "./CaptionsPanel";
import { ExportWindow } from "./ExportWindow";
import { SmartPanel } from "./SmartPanel";

/**
 * R1563: where the parts other rounds build plug into the Editor screen. The screen shows a button or a tab only
 * when its part is registered here, so nothing on it is ever a dead end.
 *
 * To wire a part, import its component in this file and set the field, as the export window is below. To take a
 * part off the screen again, remove its field from EXTRAS.
 */

/** What the export window gets. `ensureSaved` sends any pending change first and is true when the server has it all. */
export type ExportUiProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  projectName: string;
  revision: number;
  doc: ProjectDoc;
  durationUs: number;
  /** The tallest export the plan allows (the short side), and the plan's name for the upgrade line. */
  maxP: number;
  planName: string;
  ensureSaved: () => Promise<boolean>;
  /** Each file's own size, to tell when footage is smaller than the export. */
  sizes: Record<string, { width: number | null; height: number | null } | undefined>;
  /** The project's files, for an export made on this device. */
  files: ReadonlyMap<string, EditorFile>;
  /** True while the timeline has changes the server does not have yet. */
  unsaved: boolean;
  /** The list of this project's exports, with their progress. */
  listOpen: boolean;
  onListOpenChange: (open: boolean) => void;
};

/** What a side panel (captions, smart tools) gets: the timeline, what is picked, and a way to change it with undo. */
export type PanelProps = {
  projectId: string;
  revision: number;
  doc: ProjectDoc;
  selection: readonly string[];
  playheadUs: number;
  /** Puts a new timeline on screen as one undo step. False (with a message shown) when it is refused. */
  apply: (next: Result | ProjectDoc, label: string) => boolean;
  ensureSaved: () => Promise<boolean>;
};

export type EditorExtras = {
  /** The export window. Registered: the toolbar shows "Export". */
  exportUi?: (p: ExportUiProps) => ReactNode;
  /** The Captions tab's content. */
  captions?: (p: PanelProps) => ReactNode;
  /** The Smart tools tab's content (cut silences, reframe). */
  smart?: (p: PanelProps) => ReactNode;
};

export const EXTRAS: EditorExtras = { exportUi: (p) => <ExportWindow {...p} />, captions: (p) => <CaptionsPanel {...p} />, smart: (p) => <SmartPanel {...p} /> };
