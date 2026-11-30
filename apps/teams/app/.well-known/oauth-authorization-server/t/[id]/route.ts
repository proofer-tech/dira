import { publicRequest, upstashStore } from "../../../../../lib/tunnel-relay.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 70;

const handle = async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  return publicRequest(req, id, `/.well-known/oauth-authorization-server/t/${id}`, upstashStore());
};
export { handle as GET, handle as OPTIONS, handle as HEAD };
