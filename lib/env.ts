import "server-only";
import "./env-clean";
import { z } from "zod";
import { siteUrl } from "./site-url";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  APP_URL: z.string().url().default(siteUrl()), // R1355: production without APP_URL means the real site, not localhost
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  TOKEN_ENCRYPTION_KEY: z.string().min(40, "TOKEN_ENCRYPTION_KEY must be a base64 32-byte key"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional().default(""),
  STORAGE_DRIVER: z.enum(["local", "s3", "r2", "supabase"]).default("local"),
  SUPABASE_URL: z.string().optional().default(""),
  SUPABASE_SECRET_KEY: z.string().optional().default(""),
  SUPABASE_BUCKET: z.string().optional().default("media"),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().optional().default(""),
  AUTH_PROVIDER: z.enum(["local", "supabase"]).default("local"),
  S3_ENDPOINT: z.string().optional().default(""),
  S3_REGION: z.string().optional().default("auto"),
  S3_BUCKET: z.string().optional().default(""),
  S3_ACCESS_KEY_ID: z.string().optional().default(""),
  S3_SECRET_ACCESS_KEY: z.string().optional().default(""),
  /** Cloudflare R2 (STORAGE_DRIVER=r2). Endpoint is derived from the account id; R2_ENDPOINT overrides it (e.g. EU jurisdiction). */
  R2_ACCOUNT_ID: z.string().optional().default(""),
  R2_ACCESS_KEY_ID: z.string().optional().default(""),
  R2_SECRET_ACCESS_KEY: z.string().optional().default(""),
  R2_BUCKET: z.string().optional().default("outlly-media"),
  R2_ENDPOINT: z.string().optional().default(""),
  /** Pin each presigned upload URL to its exact Content-Length (default on). Turn off only if the bucket rejects signed lengths. */
  UPLOAD_PIN_LENGTH: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  /**
   * Part size for browser multipart uploads to R2/S3, in MB. R2 needs every part but the last the same size and at
   * least 5 MiB, and at most 10,000 parts, so a file too big for this size gets a bigger one (lib/storage partSizeFor).
   * R1193: 16 MB by default (was 10): fewer requests per GB, and a lost part costs seconds even on 4G.
   */
  UPLOAD_PART_MB: z.coerce.number().int().min(5).max(100).default(16),
  /** R1193: how long a presigned part or file URL stays valid, in seconds. The browser signs again when one runs out. */
  UPLOAD_URL_TTL_SEC: z.coerce.number().int().min(60).max(21_600).default(900),
  /** R1387: seconds a signed preview link (an image or video shown in the studio) stays valid. Each load signs a new one. */
  MEDIA_PREVIEW_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(900),
  /** R1387: the Outlly app's players have no session cookie, so they still get direct signed links, valid this long. */
  MEDIA_NATIVE_URL_TTL_SEC: z.coerce.number().int().min(60).max(21_600).default(21_600),
  /** R1591: not a plan limit (no plan caps one file). The ceiling of the one path that streams a file through this server (the API, imports); studio uploads go straight to the bucket. */
  MAX_UPLOAD_MB: z.coerce.number().int().positive().max(4096).default(500),
  FFMPEG_PATH: z.string().optional().default(""),
  FFPROBE_PATH: z.string().optional().default(""),
  /** R1361: long side of a server-rendered clip (1280 -> 720x1280; 1920 -> 1080x1920). See lib/clipper/README.md. */
  CLIPPER_OUT_LONG: z.coerce.number().int().min(640).max(1920).default(1280),
  /** Where clip renders run: "off" (none; production default, the web box has no memory to spare), "inline" (in this process) or "job" (a Render one-off job, lib/clipper/worker.ts). Unset = by NODE_ENV. */
  CLIPPER_RENDER_MODE: z.enum(["off", "inline", "job"]).optional(),
  /** R1366 job mode: a Render API key and the web service id (Render sets RENDER_SERVICE_ID itself on the service and its jobs). */
  RENDER_API_KEY: z.string().optional().default(""),
  RENDER_SERVICE_ID: z.string().optional().default(""),
  /** Instance type of the clip worker job (plan-srv-008 = 1 CPU / 2 GB). */
  CLIPPER_JOB_PLAN: z.string().optional().transform((v) => v || "plan-srv-008"),
  /** "1" only inside the clip worker job (scripts/clip-worker.sh sets it). */
  CLIPPER_WORKER: z.string().optional().default(""),
  /** Long side of clips the worker renders (scripts/clip-worker.sh passes it on as CLIPPER_OUT_LONG). */
  CLIPPER_WORKER_OUT_LONG: z.coerce.number().int().min(640).max(1920).default(1920),
  /** Free memory (MB, cgroup limit minus working set) a clip render needs before it starts. */
  CLIPPER_MEM_NEED_MB: z.coerce.number().int().min(64).max(8192).default(300),
  /** R1508: the clip video encoder. "libx264" (CPU, the default: Render has no GPU), "auto" (NVENC, then Quick Sync, then libx264, whichever this machine really runs), or one GPU encoder by name. A GPU encode that fails falls back to libx264 for that clip and for the rest of the process. */
  CLIPPER_ENCODER: z.enum(["libx264", "auto", "h264_nvenc", "h264_qsv"]).default("libx264"),
  /** R1508: libx264 preset and quality for clips (bench in lib/clipper/render-core.ts: superfast 24 looks like veryfast 22 for 34% less CPU). */
  CLIPPER_X264_PRESET: z.enum(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"]).default("superfast"),
  CLIPPER_X264_CRF: z.coerce.number().int().min(16).max(32).default(24),
  /** R1511: the yt-dlp binary a YouTube link is fetched with (the Docker image puts it on PATH; unset = `yt-dlp` on PATH). */
  YTDLP_PATH: z.string().optional().default(""),
  /**
   * R1511: an HTTP or SOCKS proxy for yt-dlp only, for when YouTube refuses the server's own address. Unset = direct.
   * R1512: `{session}` in it (a residential gateway's sticky-session name, in the username) is filled in per fetch, so the
   * details and the download share one exit address, and a refused address is swapped for a fresh one.
   */
  YTDLP_PROXY: z.string().optional().default(""),
  /** R1512: "off" hides the Clipper's YouTube link box and refuses links (uploads are untouched). Unset = on when a fetch can run. */
  CLIPPER_YOUTUBE: z.string().optional().default("").transform((s) => s.trim().toLowerCase()),
  /** R1511: the JavaScript runtime yt-dlp solves YouTube's player with, as `node:/path` or `bun:/path`. Unset = the one running this server. */
  YTDLP_JS_RUNTIME: z.string().optional().default(""),
  /** R1508: the daily bucket reconcile (lib/storage/reconcile.ts). "report" lists files no row owns in the admin feed; "delete" also removes them (2 days old or more, re-checked first, paused when a page is mostly orphans). */
  STORAGE_RECONCILE: z.enum(["off", "report", "delete"]).default("report"),
  MOCK_SOCIAL_PUBLISHING: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  MOCK_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0.15),
  INSTAGRAM_CLIENT_ID: z.string().optional().default(""),
  INSTAGRAM_CLIENT_SECRET: z.string().optional().default(""),
  /** Webhook verify token for Meta (Instagram + Page messages). Empty = derived from AUTH_SECRET; shown in Admin > Social platforms. */
  META_WEBHOOK_VERIFY_TOKEN: z.string().optional().default(""),
  YOUTUBE_CLIENT_ID: z.string().optional().default(""),
  YOUTUBE_CLIENT_SECRET: z.string().optional().default(""),
  /** R1461: import from Dropbox (the Chooser's app key) and Google Drive (browser API key, project number, and a web client; empty = the YouTube one). Public values. */
  DROPBOX_APP_KEY: z.string().optional().default(""),
  GOOGLE_PICKER_API_KEY: z.string().optional().default(""),
  GOOGLE_PICKER_APP_ID: z.string().optional().default(""),
  GOOGLE_PICKER_CLIENT_ID: z.string().optional().default(""),
  /** Sign in with Apple (1153). All four or the button stays hidden. CLIENT_ID is the Services ID (e.g. com.outlly.web), not the App ID. */
  APPLE_CLIENT_ID: z.string().optional().default(""),
  APPLE_TEAM_ID: z.string().optional().default(""),
  APPLE_KEY_ID: z.string().optional().default(""),
  /** The AuthKey_XXXX.p8 file's contents (as is, one line with \\n, or base64). Server only. */
  APPLE_PRIVATE_KEY: z.string().optional().default(""),
  // Fallbacks for the other platforms; Admin > Social platforms wins field by field.
  FACEBOOK_CLIENT_ID: z.string().optional().default(""), // Meta App ID
  FACEBOOK_CLIENT_SECRET: z.string().optional().default(""),
  THREADS_CLIENT_ID: z.string().optional().default(""), // Threads app ID (Use cases > Threads API)
  THREADS_CLIENT_SECRET: z.string().optional().default(""),
  LINKEDIN_CLIENT_ID: z.string().optional().default(""),
  LINKEDIN_CLIENT_SECRET: z.string().optional().default(""),
  // R1401: a second LinkedIn app approved for the Community Management API, for posting as company pages.
  LINKEDIN_PAGES_CLIENT_ID: z.string().optional().default(""),
  LINKEDIN_PAGES_CLIENT_SECRET: z.string().optional().default(""),
  TIKTOK_CLIENT_ID: z.string().optional().default(""), // TikTok "Client key"
  TIKTOK_CLIENT_SECRET: z.string().optional().default(""),
  X_CLIENT_ID: z.string().optional().default(""),
  X_CLIENT_SECRET: z.string().optional().default(""),
  /** R1622: who writes captions in Indian languages first: "" = the normal order (NVIDIA), "gemini" = Gemini's light models, NVIDIA behind them. */
  INDIC_CAPTIONS_FIRST: z.enum(["", "gemini"]).optional().default(""),
  /** R1633: whose Telugu, Hindi and Tamil captions are heard on their own device: "" = nobody, sign-in emails (comma separated) = those people, "all". */
  ON_DEVICE_CAPTIONS: z.string().optional().default(""),
  GEMINI_API_KEY: z.string().optional().default(""),
  /** Moonshot (Kimi) key: a second AI provider, raced against Gemini when Gemini is slow or failing. Empty = Gemini only. */
  KIMI_API_KEY: z.string().optional().default(""),
  /** NVIDIA NIM key (R1177): the default text and vision provider for captions, hooks, highlights and the blog. Gemini and Kimi run behind it. */
  NVIDIA_API_KEY: z.string().optional().default(""),
  /** NIM model ids; change here or in the deployment, never in the callers. */
  /** R1622: Nemotron 3 Ultra answers 404 "Not found for account" (12-26 on), so the 120B Super writes too. */
  NVIDIA_MODEL: z.string().optional().default("nvidia/nemotron-3.5-super-vl-120b-a12b"),
  NVIDIA_FAST_MODEL: z.string().optional().default("nvidia/nemotron-3.5-lightning-30b-a3b"),
  NVIDIA_VISION_MODEL: z.string().optional().default("nvidia/nemotron-3.5-super-vl-120b-a12b"),
  /** R1540: a second NIM model for pictures and one more for text. Empty = none. R1622: none by default, since Qwen 4 35B
   * stopped answering (12-29: silent for 60 s on text and pictures) and every call it stood in waited 2.5 s for nothing. */
  NVIDIA_VISION_BACKUP_MODEL: z.string().optional().default(""),
  NVIDIA_BACKUP_MODEL: z.string().optional().default(""),
  /** Groq key (R1177): Whisper large-v3 transcription for video captions, 15-20x faster than Gemini on the same chunk. Gemini stays as the fallback. */
  GROQ_API_KEY: z.string().optional().default(""),
  GROQ_WHISPER_MODEL: z.string().optional().default("whisper-large-v3-turbo"),
  /** R1607: names the spoken language before turbo transcribes it (turbo heard a Telugu reel as "Tamil" and translated it). */
  GROQ_PROBE_MODEL: z.string().optional().default("whisper-large-v3"),
  /** R1540: Groq as a fourth answer provider behind NVIDIA and Gemini (same key). Empty = Groq only transcribes. */
  GROQ_TEXT_MODEL: z.string().optional().default("openai/gpt-oss-120b"),
  GROQ_VISION_MODEL: z.string().optional().default("qwen/qwen3.8-27b"),
  /** Tavily search key (R1490): live web search for the blog's research stage, 3 searches (credits) per run. Empty = research writes without the web. */
  TAVILY_API_KEY: z.string().optional().default(""),
  /** Firebase service account (JSON, or the same JSON base64-encoded) for Android app push. Empty = no push. */
  FCM_SERVICE_ACCOUNT: z.string().optional().default(""),
  /** Web Push (1118). Optional: without them the server makes a VAPID pair once and keeps it encrypted in Settings. */
  VAPID_PUBLIC_KEY: z.string().optional().default(""),
  VAPID_PRIVATE_KEY: z.string().optional().default(""),
  /** Contact the push services can reach (https URL or mailto:). Defaults to APP_URL. */
  VAPID_SUBJECT: z.string().optional().default(""),
  /* Optional FunASR (Paraformer) subtitle worker, the speech engine FunClip uses. POST audio/wav, returns FunASR JSON. */
  FUNASR_URL: z.string().optional().default(""),
  FUNASR_TOKEN: z.string().optional().default(""),
  /** Bearer secret for /api/cron/* (Vercel Cron sends it automatically when set). */
  CRON_SECRET: z.string().optional().default(""),
  /** R1498: bearer secret for POST /api/outreach/sync (the founder's outreach job mirrors its emails into the admin panel). At least 24 characters; unset = the route is off. */
  OUTREACH_SYNC_SECRET: z.string().optional().default(""),
  /** IndexNow key (8-128 letters, digits, dashes). Set = publishing an article pings Bing and friends; the key is served at /api/indexnow-key. */
  INDEXNOW_KEY: z.string().optional().default(""),
  /** Upstash Redis REST, so rate limits are shared across serverless instances instead of per-process. */
  UPSTASH_REDIS_REST_URL: z.string().optional().default(""),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional().default(""),
  /** AI calls one creator may make per UTC day (app/api/ai/*), and separately in support chat. */
  AI_DAILY_LIMIT: z.coerce.number().int().min(0).default(60),
  AI_SUPPORT_DAILY_LIMIT: z.coerce.number().int().min(0).default(40),
  /** Help-chat model calls for signed-out visitors: per IP per day, and for all visitors together per day. 0 = no AI for visitors. */
  AI_SUPPORT_ANON_PER_IP: z.coerce.number().int().min(0).default(15),
  AI_SUPPORT_ANON_DAILY: z.coerce.number().int().min(0).default(300),
  /** PostHog (1149). Defaults live in lib/analytics/config.ts; these override them. The personal key is server only. */
  NEXT_PUBLIC_POSTHOG_KEY: z.string().optional(),
  NEXT_PUBLIC_POSTHOG_HOST: z.string().optional(),
  POSTHOG_PERSONAL_API_KEY: z.string().optional().default(""),
  POSTHOG_PROJECT_ID: z.string().optional(),
  POSTHOG_APP_HOST: z.string().optional(),
});

export const env = schema.parse(process.env);
export type Env = typeof env;
