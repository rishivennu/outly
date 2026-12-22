import { makeIssue, type Issue } from "@/lib/client/validation-core";

/**
 * R1571: a batch's issues, one per video and problem, so the fix popup can group them ("8 posts missing captions") and
 * follow each one until it clears. Each issue keeps the same id through a fix (a caption being written again, an
 * upload being retried), so it reads as being checked, then fixed or still open, never as gone and back.
 */
export interface BulkRowView {
  key: string;
  /** "Video 3" or its title, for the popup's list. */
  label: string;
  state: "waiting" | "uploading" | "ready" | "failed";
  gen: "idle" | "queued" | "working" | "ready" | "failed";
  /** Has words for every place it goes (lib/client/bulk-captions hasWords). */
  words: boolean;
  genError?: string;
  at: string | null;
}

export interface BulkIssueInput {
  rows: readonly BulkRowView[];
  now: number;
  /** No place picked for a video. */
  nowhere: boolean;
  /** A place a video goes to has no account picked, in plain words. */
  gap: string | null;
}

/** The ids a fix in flight is about: the captions being written and the uploads being retried. */
export function bulkChecking(rows: readonly BulkRowView[]): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.gen === "queued" || r.gen === "working") out.add(captionId(r.key));
    if (r.state === "waiting" || r.state === "uploading") out.add(uploadId(r.key));
  }
  return out;
}

const captionId = (key: string) => makeIssue({ severity: "blocking", kind: "caption_missing", area: "caption", postId: key, message: "" }).id;
const uploadId = (key: string) => makeIssue({ severity: "blocking", kind: "upload_failed", area: "media", postId: key, message: "" }).id;

export function bulkIssues(i: BulkIssueInput): Issue[] {
  const out: Issue[] = [];
  if (i.nowhere) out.push(makeIssue({ severity: "blocking", kind: "no_destinations", area: "destinations", message: "Pick at least one place to send them.", inline: false }));
  if (i.gap) out.push(makeIssue({ severity: "blocking", kind: "account_missing", area: "account", message: i.gap, inline: false }));
  for (const r of i.rows) {
    if (r.state === "failed") out.push(makeIssue({ severity: "blocking", kind: "upload_failed", area: "media", postId: r.key, message: `${r.label} didn't upload.` }));
    else if (r.state !== "ready") out.push(makeIssue({ severity: "pending", kind: "upload_waiting", area: "media", postId: r.key, message: `${r.label} is still uploading.` }));
    if (r.gen === "queued" || r.gen === "working") out.push(makeIssue({ severity: "pending", kind: "caption_writing", area: "caption", postId: r.key, message: `Pip is writing the captions for ${r.label}.` }));
    else if (!r.words) out.push(makeIssue({ severity: "blocking", kind: "caption_missing", area: "caption", postId: r.key, message: r.gen === "failed" ? `${r.label}: ${r.genError ?? "Pip couldn't write its captions."}` : `${r.label} has no caption yet.` }));
    if (!r.at) out.push(makeIssue({ severity: "pending", kind: "schedule_finding", area: "schedule", postId: r.key, message: "Finding times." }));
    else if (Date.parse(r.at) < i.now + 60_000) out.push(makeIssue({ severity: "blocking", kind: "schedule_past", area: "schedule", postId: r.key, message: `The time for ${r.label} has passed or is under a minute away.` }));
  }
  return out;
}
