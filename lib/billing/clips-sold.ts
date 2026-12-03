import "server-only";
import { env } from "../env";
import { renderModeOf } from "../clipper/render-core";

/** R1366: ready-to-post clips are only sold (plan migration, cost model) where the server renderer is switched on. */
export const clipsSold = () => renderModeOf(env.CLIPPER_RENDER_MODE, env.NODE_ENV) !== "off";

/**
 * Where the clip price migration may run. Not in the render worker (CLIPPER_WORKER=1, the same test as
 * lib/clipper/worker.ts isWorkerProcess): it boots with the mode on while the web service may still have it off.
 */
export const clipMigrationHere = () => clipsSold() && env.CLIPPER_WORKER !== "1";
