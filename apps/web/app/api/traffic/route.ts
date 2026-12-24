import { hub } from "@/lib/server/hub";
import { handle, json } from "@/lib/server/http";
import { TRAFFIC_RATES, type TrafficLevel } from "@/lib/server/floor";
import { limitWrites } from "@/lib/server/demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () =>
  handle(async () => {
    const h = await hub();
    return json({ level: h.floor!.level, rates: TRAFFIC_RATES });
  });

export const POST = (request: Request) =>
  handle(async () => {
    const limited = limitWrites(request);
    if (limited) return limited;
    const { level } = (await request.json()) as { level?: string };
    if (!level || !(level in TRAFFIC_RATES)) {
      return json({ error: `level must be one of ${Object.keys(TRAFFIC_RATES).join(", ")}` }, 400);
    }
    const h = await hub();
    h.floor!.level = level as TrafficLevel;
    return json({ level });
  });
