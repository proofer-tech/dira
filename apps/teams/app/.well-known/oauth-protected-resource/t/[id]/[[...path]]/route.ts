import { publicRequest, upstashStore } from "../../../../../../lib/tunnel-relay.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 70;

// 같은 큐로 넣어 에이전트에 `/.well-known/...` 경로 그대로 보낸다(DESIGN.md §P584 §값 중계 - 자리).
const handle = async (req: Request, ctx: { params: Promise<{ id: string; path?: string[] }> }) => {
  const { id, path } = await ctx.params;
  const tail = (path ?? []).map(encodeURIComponent).join("/");
  return publicRequest(req, id, `/.well-known/oauth-protected-resource/t/${id}${tail ? "/" + tail : ""}`, upstashStore());
};
export { handle as GET, handle as OPTIONS, handle as HEAD };
