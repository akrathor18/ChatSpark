import { NextResponse } from "next/server";
import { verifyApplicationIdentity } from "@/lib/server/application-identity";
import { noStoreHeaders } from "@/lib/server/application-session";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
    const site = request.headers.get("sec-fetch-site");
    if (request.headers.get("X-ChatSpark-Request") !== "1" || (site && site !== "same-origin")) {
        return NextResponse.json({ message: "Same-origin verification required" }, { status: 403, headers: noStoreHeaders });
    }
    const result = await verifyApplicationIdentity();
    return NextResponse.json(result, { headers: noStoreHeaders,
        status: result.kind === "authenticated" ? 200 : result.kind === "unavailable" ? 503 : 401 });
}
