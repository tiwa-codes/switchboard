import { ready, YOU } from "../db";
import { isDemo } from "../demo";
import type { Desk } from "../desks";
import { hub } from "../hub";
import { claudeConfigured, createClaudePlanner } from "./claude";
import { Copilot } from "./copilot";
import { OfflinePlanner } from "./offline";

export type { Role } from "./tools";

const g = globalThis as unknown as { __switchboardCopilot?: Copilot };

/**
 * One copilot per server process. Uses Claude when credentials are set, the
 * offline planner otherwise. Demo mode always uses the offline planner, so a
 * public demo never spends anything on model calls.
 */
export function copilot(): Copilot {
  if (!g.__switchboardCopilot) {
    const offline = new OfflinePlanner();
    const context = async (desk: Desk = YOU) => {
      const h = await hub();
      const { store, pool } = await ready();
      return { store, pool, floor: h.floor, actor: desk.name, selfId: desk.id };
    };
    g.__switchboardCopilot = claudeConfigured() && !isDemo()
      ? new Copilot(context, createClaudePlanner(), offline)
      : new Copilot(context, offline);
  }
  return g.__switchboardCopilot;
}
