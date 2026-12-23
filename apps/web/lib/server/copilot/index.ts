import { ready, YOU } from "../db";
import { hub } from "../hub";
import { claudeConfigured, createClaudePlanner } from "./claude";
import { Copilot } from "./copilot";
import { OfflinePlanner } from "./offline";

export type { Role } from "./tools";

const g = globalThis as unknown as { __switchboardCopilot?: Copilot };

/** One copilot per server process. Uses Claude when credentials are set, the offline planner otherwise. */
export function copilot(): Copilot {
  if (!g.__switchboardCopilot) {
    const offline = new OfflinePlanner();
    const context = async () => {
      const h = await hub();
      const { store, pool } = await ready();
      return { store, pool, floor: h.floor, actor: YOU.name, selfId: YOU.id };
    };
    g.__switchboardCopilot = claudeConfigured()
      ? new Copilot(context, createClaudePlanner(), offline)
      : new Copilot(context, offline);
  }
  return g.__switchboardCopilot;
}
