import { respondTunnel, upstashStore } from "../../../../../../../../lib/tunnel-relay.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = async (req: Request, ctx: { params: Promise<{ id: string; reqId: string }> }) => {
  const { id, reqId } = await ctx.params;
  return respondTunnel(req, id, reqId, upstashStore());
};
