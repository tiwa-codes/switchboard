import { hub } from "@/lib/server/hub";
import { handle, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => handle(async () => json(await (await hub()).current()));
