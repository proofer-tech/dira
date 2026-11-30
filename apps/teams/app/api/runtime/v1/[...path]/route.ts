import { handleRuntime } from "../../../../../lib/runtime-server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };
const h = async (req: Request, { params }: Ctx) => handleRuntime(req, (await params).path);

export const GET = h;
export const POST = h;
export const PUT = h;
export const DELETE = h;
