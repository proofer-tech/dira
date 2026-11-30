import { deleteTunnel, upstashStore } from "../../../../../../lib/tunnel-relay.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = async (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  deleteTunnel(req, (await ctx.params).id, upstashStore());
