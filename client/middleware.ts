import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
    const name = process.env.NODE_ENV === "production" ? "__Host-chatspark-session" : "chatspark-session-dev";
    if (!request.cookies.has(name)) {
        const url = request.nextUrl.clone();
        url.pathname = "/sign-in";
        url.search = "";
        const response = NextResponse.redirect(url);
        response.headers.set("Cache-Control", "private, no-store");
        return response;
    }
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    response.headers.set("CDN-Cache-Control", "no-store");
    response.headers.set("Vercel-CDN-Cache-Control", "no-store");
    return response;
}

export const config = { matcher: ["/chat/:path*", "/profile/:path*", "/onboarding/:path*"] };
