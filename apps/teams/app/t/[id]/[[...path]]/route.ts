import { publicRequest, upstashStore } from "../../../../lib/tunnel-relay.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 70;

type Ctx = { params: Promise<{ id: string; path?: string[] }> };
// ponytail: 응답을 다 모아 한 번에 보낸다(스트리밍 없음). 저장소 대기는 BLPOP, REST가 막으면 LPOP 폴링(lib/tunnel-relay.ts).
const handle = async (req: Request, ctx: Ctx) => {
  const { id, path } = await ctx.params;
  return publicRequest(req, id, "/" + (path ?? []).map(encodeURIComponent).join("/"), upstashStore());
};
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as OPTIONS, handle as HEAD };
