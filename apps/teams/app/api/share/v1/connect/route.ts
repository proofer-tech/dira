/** P585-7 `POST <B 링크>/connect` - 호스트(A)가 보내는 연결 요청. 판정은 `lib/share.ts`가 한다(DESIGN.md P585 §값 - 공유 워커).
 *  키가 틀리거나 쓰였거나 만료면 `401`, 본문이 틀리면 `400`, 맞으면 `202 {conn_id}`. */
import { acceptConnect, bearerOf, reconcileTunnel } from "../../../../../lib/share.ts";

export const dynamic = "force-dynamic";

const MAX_BODY = 8 * 1024;

export async function POST(req: Request) {
  const text = await req.text();
  let body: unknown = null;
  if (text.length <= MAX_BODY) {
    try {
      body = JSON.parse(text);
    } catch {}
  }
  const r = acceptConnect(bearerOf(req.headers.get("authorization")), body);
  if (!r.ok) {
    return Response.json({ error: r.reason }, { status: r.reason === "unauthorized" ? 401 : 400 });
  }
  reconcileTunnel();
  return Response.json({ conn_id: r.connId }, { status: 202 });
}
