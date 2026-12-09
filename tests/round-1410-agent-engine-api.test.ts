/** R1410 Outlly Agent API surface owned by the engine: every route is dynamic, no-store, wrapped by route(), and its body schema holds. */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ApproveBody, EditBody, FramesBody, RunBody, SendBody, pickFrames } from "../lib/agent/route-core";

const OWN = ["home", "settings", "emergency-stop", "reactivate", "activity", "usage", "conversations", "runs", "approvals"];
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f === "route.ts" ? [join(d, f)] : []));
const files = OWN.flatMap((d) => walk(join("app/api/agent", d)));

describe("engine routes", () => {
  test("all present, dynamic, no-store, rate limited, never read an owner from the body", () => {
    expect(files.length).toBe(23);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src).toContain('export const dynamic = "force-dynamic"');
      expect(src).toContain('"Cache-Control": "no-store"');
      expect(src).toMatch(/route(<[^>]+>)?\(/);
      expect(src).toMatch(/limit: \[\d+, 60_000\]/);
      expect(src).not.toMatch(/ownerId|userId/);
    }
  });

  test("bodies: decisions need a version, frames accept data URLs and stay capped", () => {
    expect(ApproveBody.safeParse({}).success).toBe(false);
    expect(ApproveBody.parse({ version: 2 }).version).toBe(2);
    expect(EditBody.parse({ version: 1, changes: { caption: "x", accountId: "evil" } }).changes).toEqual({ caption: "x", accountId: "evil" });
    expect(SendBody.safeParse({ text: "hi", clientKey: "short" }).success).toBe(false);
    expect(RunBody.parse({ instruction: "Post it", clientKey: "abcdefgh12" }).instruction).toBe("Post it");
    const b64 = "A".repeat(400);
    const f = FramesBody.parse({ kind: "frames", frames: [`data:image/jpeg;base64,${b64}`, b64] });
    expect(f.frames).toEqual([b64, b64]);
    expect(FramesBody.safeParse({ kind: "frames", frames: Array(7).fill(b64) }).success).toBe(false);
    expect(pickFrames([b64, b64, b64], 900)).toEqual([b64, b64]);
  });
});
