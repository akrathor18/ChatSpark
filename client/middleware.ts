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
    return NextResponse.next();
}

export const config = { matcher: ["/chat/:path*", "/profile/:path*", "/onboarding/:path*"] };
