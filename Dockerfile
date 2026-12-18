# Outlly on Render (R1312). One image, same behaviour as the Vercel deploy: the same `next build`, the same Prisma
# client against the same Postgres, the same four crons (scripts/cron-scheduler.mjs replays vercel.json against this
# process with CRON_SECRET), the same env names. Build and run from one Debian image so Prisma's engines match.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DATABASE_PROVIDER=postgresql \
    PORT=10000

# openssl: Prisma engines. ffmpeg/ffprobe: lib/media/probe.ts uses them when present (Vercel had none; same code, more
# capable). ca-certificates: outbound HTTPS to the social APIs. postgresql-client-18 (PGDG, not Debian's 15): pg_dump
# for the nightly backup (R1349, lib/backup/db.ts); a newer pg_dump reads any older server, the reverse refuses.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates ffmpeg curl \
  && install -d /usr/share/postgresql-common/pgdg \
  && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-18 \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g bun@1.3

# R1511: yt-dlp fetches a YouTube link pasted into the Clipper (in the clip worker job only, lib/clipper/youtube.ts).
# The standalone Linux build, pinned by version and checksum so a build never picks up a different binary. YouTube
# changes often: a newer release means a new URL and checksum here.
RUN curl -fsSL -o /usr/local/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_linux \
  && echo "57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a  /usr/local/bin/yt-dlp" | sha256sum -c - \
  && chmod 755 /usr/local/bin/yt-dlp

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .

# Render passes the service's environment variables to the build as build args. The blog and workshops pages are ISR
# (revalidate), so `next build` prerenders them against the live database exactly as the Vercel build did; the database
# URL and the two app secrets arrive through a secret mount below, never as ARGs.
ARG DATABASE_PROVIDER=postgresql
ARG RENDER_GIT_COMMIT
# R1345: NEXT_PUBLIC_* values are inlined into the client bundle by `next build`, so they must exist at build time.
# Render only hands a service variable to the build when the Dockerfile declares it as an ARG. All of these are public
# by design (the Supabase anon key is sent to every browser); secrets stay runtime-only and are never declared here.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_MAX_UPLOAD_MB
ARG NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST
# R1355: the public origin. robots.txt, the sitemap and metadataBase are prerendered by `next build`; without APP_URL
# here the static robots.txt said "Host: http://localhost:3040" (Search Console: sitemap "Couldn't fetch"). Public value.
ARG APP_URL
ENV APP_URL=${APP_URL} \
    DATABASE_PROVIDER=${DATABASE_PROVIDER} \
    NEXT_PUBLIC_BUILD=${RENDER_GIT_COMMIT} \
    NEXT_PUBLIC_SUPABASE_URL=${NEXT_PUBLIC_SUPABASE_URL} \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=${NEXT_PUBLIC_SUPABASE_ANON_KEY} \
    NEXT_PUBLIC_MAX_UPLOAD_MB=${NEXT_PUBLIC_MAX_UPLOAD_MB} \
    NEXT_PUBLIC_POSTHOG_KEY=${NEXT_PUBLIC_POSTHOG_KEY} \
    NEXT_PUBLIC_POSTHOG_HOST=${NEXT_PUBLIC_POSTHOG_HOST}

# R1346: `next build` evaluates lib/env.ts (AUTH_SECRET, TOKEN_ENCRYPTION_KEY, DATABASE_URL) while it collects page
# data, and prerenders the ISR pages against the database. Those values come from the Render secret file `build.env`
# (secret ID build_env: DATABASE_URL, DIRECT_URL, AUTH_SECRET, TOKEN_ENCRYPTION_KEY as KEY='value' lines) through a
# BuildKit secret mount: readable only while this instruction runs, never in a layer or in the image history. Without
# the file (the CI build against SQLite) harmless build-only stand-ins are used; at runtime the service's real
# environment always applies, so nothing from this step can leak into a signature or a token.
RUN --mount=type=secret,id=build_env \
  if [ -f /run/secrets/build_env ]; then set -a; . /run/secrets/build_env; set +a; fi \
  && export AUTH_SECRET="${AUTH_SECRET:-build-only-stand-in-not-a-secret-0123456789abcdef}" \
  && export TOKEN_ENCRYPTION_KEY="${TOKEN_ENCRYPTION_KEY:-$(head -c 32 /dev/zero | base64)}" \
  && export DATABASE_URL="${DATABASE_URL:-file:./ci.db}" \
  && bun scripts/prisma-provider.mjs \
  && bunx prisma generate \
  && if [ "$DATABASE_PROVIDER" = "sqlite" ]; then bunx prisma db push --skip-generate; fi \
  && bunx next build \
  && bunx prisma version > /dev/null \
  && mkdir -p /app/storage \
  && chown -R node:node /app/.next /app/storage /app/node_modules/.prisma /app/node_modules/@prisma/engines

# R1521: the app runs as the image's unprivileged `node` user (uid 1000), not root. It can still read everything under
# /app and write the places it writes at runtime: /app/.next (the ISR pages and the image cache, chowned in the build
# step above so the copy costs no extra layer), /app/storage (the local storage driver; production uses R2) and /tmp
# (the clipper's work folders). `prisma version` fetches any engine still missing while this step is root, and the
# engine folders are the node user's too, so the schema push at every start (scripts/db-sync.mjs) never needs root. Code that somehow ran inside the server could no longer rewrite the app, the
# installed packages or the system, or install anything.
USER node

EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["sh", "scripts/render-start.sh"]
