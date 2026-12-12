"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { NATIVE_UA } from "@/lib/app-mode";
import { capFor, SOURCE_NAME, WORDS, type CloudKind, type CloudSource } from "@/lib/cloud-core";
import { CloudError, download, pickDrive, pickDropbox, warmPickers, type Pick } from "@/lib/client/cloud-pick";
import { cn } from "@/lib/utils";
import { useCloudKeys } from "./CloudContext";

/**
 * R1461: "Google Drive" and "Dropbox" next to a file picker. A picked file is fetched into this browser and handed to
 * `onFiles`, the same call a file from this device makes, so it is checked and uploaded the same way.
 * Shows nothing when neither has keys, and nothing in the Android app (Google blocks its sign-in in a WebView).
 */
export function CloudButtons({ kinds, multiple = false, room, caps, onFiles, disabled, className }: {
  kinds: readonly CloudKind[];
  multiple?: boolean;
  /** At most this many are fetched (the rest of a big pick is left out before any download). */
  room?: number;
  /** The most one file of each kind may be (the post's or plan's own cap); never above CLOUD_MAX_BYTES. */
  caps?: Partial<Record<CloudKind, number | null>>;
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  className?: string;
}) {
  const keys = useCloudKeys();
  const toast = useToast();
  const [native, setNative] = useState(true);
  const [busy, setBusy] = useState<{ source: CloudSource; name: string; pct: number | null; n: number; of: number } | null>(null);
  const [said, setSaid] = useState("");
  const ctrl = useRef<AbortController | null>(null);
  const live = useRef(true);
  const gen = useRef(0);
  const shown = !native && (!!keys.drive || !!keys.dropbox);
  useEffect(() => setNative(navigator.userAgent.includes(NATIVE_UA)), []);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      ctrl.current?.abort();
    };
  }, []);
  // The providers' scripts load while the page is idle, so a press opens the picker straight away.
  useEffect(() => {
    if (shown) warmPickers(keys);
  }, [shown, keys]);
  if (!shown) return null;

  async function bring(source: CloudSource) {
    // The newest press wins: a picker closed without an answer (some never say) can't leave the buttons stuck.
    const mine = ++gen.current;
    const current = () => live.current && gen.current === mine;
    let picked: Pick;
    try {
      picked = source === "drive" ? await pickDrive(keys.drive!, kinds, multiple) : await pickDropbox(keys.dropbox!, kinds, multiple);
    } catch (e) {
      const m = (e as Error).message;
      if (current()) toast(m === "blocked" ? WORDS.blocked(source) : WORDS.failed(source), "error");
      return;
    }
    if (!current()) return;
    if (picked.skipped.length && !picked.files.length) return void toast(WORDS.notThatKind(picked.skipped[0]), "error");
    if (!picked.files.length) return;
    const list = picked.files.slice(0, Math.max(1, multiple ? (room ?? picked.files.length) : 1));
    if (list.length < picked.files.length && multiple) toast(WORDS.onlyRoom(list.length), "info");
    const c = new AbortController();
    ctrl.current = c;
    const files: File[] = [];
    setSaid(`Getting ${list.length === 1 ? list[0].name : `${list.length} files`} from ${SOURCE_NAME[source]}.`);
    try {
      for (const [i, f] of list.entries()) {
        setBusy({ source, name: f.name, pct: null, n: i + 1, of: list.length });
        files.push(await download(f, { maxBytes: capFor(f.kind, caps), signal: c.signal, onProgress: (pct) => live.current && setBusy((b) => (b ? { ...b, pct } : b)) }));
      }
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      if (!live.current) return;
      if (!aborted) toast(e instanceof CloudError ? e.message : WORDS.failed(source), "error");
      setSaid(aborted ? "Stopped. Nothing was added." : "");
      // What came in before a later one failed still goes on; a cancel drops all of it.
      if (!files.length || aborted) return void setBusy(null);
    } finally {
      if (ctrl.current === c) ctrl.current = null;
    }
    if (!live.current) return;
    setBusy(null);
    setSaid(`Added ${files.length === 1 ? files[0].name : `${files.length} files`} from ${SOURCE_NAME[source]}.`);
    onFiles(files);
  }

  const pct = busy?.pct == null ? null : Math.round(busy.pct * 100);
  return (
    <div className={className}>
      {/* Always mounted, so a screen reader hears the start and the end (not every percent). */}
      <p className="sr-only" aria-live="polite">{said}</p>
      {busy ? (
        <div className="flex min-h-11 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm" data-cloud-busy="">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
          <span className="min-w-0 max-w-full truncate text-muted-foreground">
            Getting {busy.of > 1 ? `${busy.n} of ${busy.of}, ` : ""}
            <span className="text-foreground">{busy.name}</span> from {SOURCE_NAME[busy.source]}
            <span aria-hidden="true">{pct != null ? ` (${pct}%)` : "…"}</span>
          </span>
          <Button size="sm" variant="ghost" className="min-h-11 min-w-11" onClick={() => ctrl.current?.abort()}>Cancel</Button>
        </div>
      ) : (
        <div role="group" aria-label="Or bring it in from" className="flex flex-wrap items-center justify-center gap-2" data-cloud-buttons="">
          {keys.drive && (
            <Button type="button" variant="subtle" className="min-h-11" disabled={disabled} onClick={() => void bring("drive")}>
              <DriveMark /> Google Drive
            </Button>
          )}
          {keys.dropbox && (
            <Button type="button" variant="subtle" className="min-h-11" disabled={disabled} onClick={() => void bring("dropbox")}>
              <DropboxMark /> Dropbox
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/* Simple marks in the brands' own colours, drawn here (no remote images). */
function DriveMark() {
  return (
    <svg viewBox="0 0 24 21" className="h-4 w-4" aria-hidden="true">
      <path d="M8 0h8l8 14h-8z" fill="#FFC107" />
      <path d="M0 14 8 0l4 7-4 7z" fill="#1E88E5" />
      <path d="M4 21l4-7h16l-4 7z" fill="#4CAF50" />
    </svg>
  );
}
function DropboxMark() {
  return (
    <svg viewBox="0 0 24 22" className="h-4 w-4" aria-hidden="true">
      <path fill="#0061FF" d="M6 0 0 4l6 4 6-4zm12 0-6 4 6 4 6-4zM0 12l6 4 6-4-6-4zm18-4-6 4 6 4 6-4zM6 17.5l6 4 6-4-6-4z" />
    </svg>
  );
}
