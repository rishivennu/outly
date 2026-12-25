import "server-only";
import { getConfig } from "../settings";
import { OFFER_OPEN, normalizeRollout, offerFor, type DeviceOffer } from "./rollout-core";

/** R1585: what this studio is offered. A settings read that fails changes nothing: the offer stays as shipped. */
export async function deviceOffer(studioId: string): Promise<DeviceOffer> {
  try {
    return offerFor(normalizeRollout(await getConfig("rendering")), studioId);
  } catch {
    return OFFER_OPEN;
  }
}
