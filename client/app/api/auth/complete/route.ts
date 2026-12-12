import { uuid } from "@/lib/transition-id";
import { NextRequest, NextResponse } from "next/server";
import { frontendOrigin, noStoreHeaders } from "@/lib/server/application-session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
    const id = request.nextUrl.searchParams.get("attempt");
    const destination = new URL(uuid(id) ? "/auth-return" : "/sign-in", frontendOrigin());
    if (uuid(id)) destination.searchParams.set("attempt", id);
    const response = NextResponse.redirect(destination);
    response.headers.set("Referrer-Policy", "no-referrer");
    for (const [name, value] of Object.entries(noStoreHeaders)) response.headers.set(name, value);
    return response;
}
