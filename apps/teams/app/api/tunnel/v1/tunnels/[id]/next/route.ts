import { pollTunnel, upstashStore } from "../../../../../../../lib/tunnel-relay.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 40;

export const GET = async (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  pollTunnel(req, (await ctx.params).id, Number(new URL(req.url).searchParams.get("wait") ?? 25), upstashStore());
