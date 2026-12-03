import type { NextRequest } from "next/server";
import { handleGateway } from "@/lib/server/api-gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function route(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
    return handleGateway(request, (await context.params).path);
}

export { route as GET, route as HEAD, route as POST, route as PUT, route as PATCH, route as DELETE };
