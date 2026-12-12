"use client";
import { allowedFileUrl, cleanName, CLOUD_MAX_BYTES, driveFileUrl, driveMimes, dropboxExtensions, kindOf, mimeFor, withExt, WORDS, type CloudKind, type CloudKeys, type CloudSource } from "@/lib/cloud-core";

/*
 * R1461: Google Drive and Dropbox pickers in the browser. Each opens the provider's own window, gives back the files
 * picked, and `download` turns one into a File for the upload this device's files take. The Drive token lives in
 * memory for that one download and is never sent to Outlly; Dropbox gives a short-lived direct link.
 */

export const DROPBOX_SRC = "https://www.dropbox.com/static/api/2/dropins.js";
export const GAPI_SRC = "https://apis.google.com/js/api.js";
export const GSI_SRC = "https://accounts.google.com/gsi/client";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** One picked file, before it is fetched. */
export type Picked = { source: CloudSource; name: string; mime: string; kind: CloudKind; bytes: number | null; url: string; token?: string };
/** What a picker gave back: the files this post takes, and the names of any it can't. */
export type Pick = { files: Picked[]; skipped: string[] };

const loading = new Map<string, Promise<void>>();
/** The script once per page. A failed load removes its tag, so the next press fetches it again. */
function loadScript(src: string, attrs: Record<string, string> = {}): Promise<void> {
  const had = loading.get(src);
  if (had) return had;
  const p = new Promise<void>((res, rej) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    s.addEventListener("load", () => res(), { once: true });
    s.addEventListener("error", () => {
      s.remove();
      loading.delete(src);
      rej(new Error("script"));
    }, { once: true });
    document.head.appendChild(s);
  });
  loading.set(src, p);
  return p;
}

type DropboxFile = { name: string; link: string; bytes?: number };
type DropboxApi = { choose(o: { linkType: "direct"; multiselect: boolean; extensions: string[]; folderselect?: boolean; success(files: DropboxFile[]): void; cancel(): void }): void };
const w = () => window as unknown as { Dropbox?: DropboxApi; gapi?: { load(name: string, cb: () => void): void }; google?: GoogleNs };

const dropboxScript = (appKey: string) => loadScript(DROPBOX_SRC, { id: "dropboxjs", "data-app-key": appKey });
/** gapi with its picker module, once per page. */
let pickerLoad: Promise<void> | null = null;
function pickerReady(): Promise<void> {
  pickerLoad ??= loadScript(GAPI_SRC)
    .then(() => {
      const gapi = w().gapi;
      if (!gapi) throw new Error("gapi");
      return new Promise<void>((res) => gapi.load("picker", res));
    })
    .catch((e) => {
      pickerLoad = null;
      throw e;
    });
  return pickerLoad;
}
/**
 * Load the providers' scripts ahead of the press. A picker opens a pop-up, and a browser only allows that straight
 * from the click: waiting for a script first can get it blocked (Dropbox gives no sign when it is).
 */
export function warmPickers(keys: CloudKeys) {
  if (keys.dropbox) void dropboxScript(keys.dropbox).catch(() => {});
  if (keys.drive) {
    void pickerReady().catch(() => {});
    void loadScript(GSI_SRC).catch(() => {});
  }
}

export async function pickDropbox(appKey: string, kinds: readonly CloudKind[], multiple: boolean): Promise<Pick> {
  await dropboxScript(appKey);
  const dbx = w().Dropbox;
  if (!dbx) throw new Error("dropbox");
  const files = await new Promise<DropboxFile[]>((res) => dbx.choose({ linkType: "direct", multiselect: multiple, extensions: dropboxExtensions(kinds), success: res, cancel: () => res([]) }));
  const out: Pick = { files: [], skipped: [] };
  for (const f of files) {
    const name = cleanName(f.name);
    const kind = kindOf(name, null, kinds);
    if (kind && allowedFileUrl(f.link, "dropbox")) out.files.push({ source: "dropbox", name, mime: mimeFor(name), kind, bytes: typeof f.bytes === "number" ? f.bytes : null, url: f.link });
    else out.skipped.push(name);
  }
  return out;
}

type PickerDoc = { id: string; name: string; mimeType: string; sizeBytes?: number | string };
type PickerData = { action: string; docs?: PickerDoc[] };
type GoogleNs = {
  accounts: { oauth2: { initTokenClient(o: { client_id: string; scope: string; callback: (r: { access_token?: string; expires_in?: number | string; error?: string }) => void; error_callback?: (e: { type?: string }) => void }): { requestAccessToken(o?: { prompt?: string }): void } } };
  picker: {
    Action: { PICKED: string; CANCEL: string };
    Feature: { MULTISELECT_ENABLED: string };
    ViewId: { DOCS: string };
    DocsView: new (id: string) => { setMimeTypes(m: string): unknown; setIncludeFolders(b: boolean): unknown; setSelectFolderEnabled(b: boolean): unknown };
    PickerBuilder: new () => PickerBuilder;
  };
};
type PickerBuilder = {
  addView(v: unknown): PickerBuilder;
  setOAuthToken(t: string): PickerBuilder;
  setDeveloperKey(k: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setOrigin(o: string): PickerBuilder;
  enableFeature(f: string): PickerBuilder;
  setCallback(cb: (d: PickerData) => void): PickerBuilder;
  build(): { setVisible(v: boolean): void };
};

let driveToken: { value: string; until: number } | null = null;

async function driveAccess(clientId: string): Promise<string> {
  if (driveToken && driveToken.until > Date.now() + 60_000) return driveToken.value;
  await loadScript(GSI_SRC);
  const g = w().google;
  if (!g?.accounts?.oauth2) throw new Error("gsi");
  return new Promise<string>((res, rej) => {
    const c = g.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (r) => {
        if (!r.access_token) return rej(new Error(r.error === "access_denied" ? "denied" : "token"));
        // As long as Google says it lasts (an hour, as a rule), less a margin; in memory only.
        const life = Number(r.expires_in) > 0 ? Number(r.expires_in) * 1000 : 3600_000;
        driveToken = { value: r.access_token, until: Date.now() + life - 5 * 60_000 };
        res(r.access_token);
      },
      error_callback: (e) => rej(new Error(e.type === "popup_closed" ? "denied" : e.type === "popup_failed_to_open" ? "blocked" : "token")),
    });
    c.requestAccessToken({ prompt: "" });
  });
}

export async function pickDrive(keys: NonNullable<CloudKeys["drive"]>, kinds: readonly CloudKind[], multiple: boolean): Promise<Pick> {
  await pickerReady();
  let token: string;
  try {
    token = await driveAccess(keys.clientId);
  } catch (e) {
    if ((e as Error).message === "denied") return { files: [], skipped: [] };
    throw e;
  }
  const p = w().google!.picker;
  const view = new p.DocsView(p.ViewId.DOCS);
  view.setMimeTypes(driveMimes(kinds));
  view.setIncludeFolders(true);
  view.setSelectFolderEnabled(false);
  const docs = await new Promise<PickerDoc[]>((res) => {
    let b = new p.PickerBuilder().addView(view).setOAuthToken(token).setDeveloperKey(keys.apiKey).setAppId(keys.appId).setOrigin(window.location.origin);
    if (multiple) b = b.enableFeature(p.Feature.MULTISELECT_ENABLED);
    b.setCallback((d) => {
      if (d.action === p.Action.PICKED) res(d.docs ?? []);
      else if (d.action === p.Action.CANCEL) res([]);
    })
      .build()
      .setVisible(true);
  });
  const out: Pick = { files: [], skipped: [] };
  for (const d of docs) {
    const mime = mimeFor(d.name, d.mimeType);
    const name = withExt(cleanName(d.name), mime);
    const kind = kindOf(name, d.mimeType, kinds);
    const bytes = Number(d.sizeBytes);
    if (kind) out.files.push({ source: "drive", name, mime: mimeFor(name, d.mimeType), kind, bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : null, url: driveFileUrl(d.id), token });
    else out.skipped.push(cleanName(d.name));
  }
  return out;
}

export class CloudError extends Error {}

/**
 * Fetches one picked file into a File, with progress (0 to 1, or null while the size is unknown). Over `maxBytes` it
 * stops before (when the size is known) or as soon as it passes. Only Dropbox's and Drive's own hosts are fetched.
 */
export async function download(f: Picked, opts: { maxBytes?: number | null; signal?: AbortSignal; onProgress?: (p: number | null) => void } = {}): Promise<File> {
  // Never above CLOUD_MAX_BYTES: the file is held in this tab's memory until it is whole.
  const cap = Math.min(opts.maxBytes && opts.maxBytes > 0 ? opts.maxBytes : CLOUD_MAX_BYTES, CLOUD_MAX_BYTES);
  const tooBig = () => new CloudError(cap === CLOUD_MAX_BYTES && (!opts.maxBytes || opts.maxBytes >= CLOUD_MAX_BYTES) ? WORDS.tooBigHere(f.name, f.source) : WORDS.tooBig(f.name, Math.floor(cap / 1048576)));
  if (f.bytes && f.bytes > cap) throw tooBig();
  if (!allowedFileUrl(f.url, f.source)) throw new CloudError(WORDS.failed(f.source));
  let res: Response;
  try {
    res = await fetch(f.url, { headers: f.token ? { Authorization: `Bearer ${f.token}` } : {}, signal: opts.signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "follow" });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new CloudError(WORDS.failed(f.source));
  }
  if (!res.ok || !res.body) throw new CloudError(WORDS.failed(f.source));
  const total = Number(res.headers.get("content-length")) || f.bytes || 0;
  if (total > cap) {
    void res.body.cancel().catch(() => {});
    throw tooBig();
  }
  const reader = res.body.getReader();
  const parts: BlobPart[] = [];
  let seen = 0;
  opts.onProgress?.(total ? 0 : null);
  for (;;) {
    let r: ReadableStreamReadResult<Uint8Array>;
    try {
      r = await reader.read();
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new CloudError(WORDS.failed(f.source));
    }
    if (r.done) break;
    seen += r.value.byteLength;
    if (seen > cap) {
      void reader.cancel().catch(() => {});
      throw tooBig();
    }
    parts.push(r.value as BlobPart);
    opts.onProgress?.(total ? Math.min(1, seen / total) : null);
  }
  if (!seen) throw new CloudError(WORDS.failed(f.source));
  return new File(parts, f.name, { type: f.mime, lastModified: Date.now() });
}
