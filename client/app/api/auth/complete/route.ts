import { NextResponse } from "next/server";
import { verifyApplicationIdentity } from "@/lib/server/application-identity";
import { frontendOrigin, noStoreHeaders } from "@/lib/server/application-session";

export const dynamic = "force-dynamic";

export async function GET() {
    const identity = await verifyApplicationIdentity();
    if (identity.kind === "unavailable") {
        return NextResponse.json({ message: "Authentication is temporarily unavailable" },
            { status: 503, headers: noStoreHeaders });
    }
    const path = identity.kind === "authenticated"
        ? (identity.isOnboarded ? "/chat" : "/onboarding") : "/sign-in";
    const response = NextResponse.redirect(new URL(path, frontendOrigin()));
    for (const [name, value] of Object.entries(noStoreHeaders)) response.headers.set(name, value);
    return response;
}
