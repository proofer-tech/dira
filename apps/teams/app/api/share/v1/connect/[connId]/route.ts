/** P585-7 `GET <B 링크>/connect/<conn id>` - A의 등록 창이 5초마다 묻는다. Bearer 키는 쓰인 키도 받는다. */
import { bearerOf, connectState } from "../../../../../../lib/share.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ connId: string }> }) {
  const { connId } = await ctx.params;
  const state = connectState(bearerOf(req.headers.get("authorization")), connId);
  if (!state) return Response.json({ error: "unauthorized" }, { status: 401 });
  // 끊긴 연결은 호스트에게 거절과 같다
  return Response.json({ state: state === "disconnected" ? "denied" : state });
}
