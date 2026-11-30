import { createTunnel, upstashStore } from "../../../../../lib/tunnel-relay.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request) => createTunnel(req, upstashStore());
