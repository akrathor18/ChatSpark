import { SessionBoundary } from "@/lib/session-boundary";
import { trustedBackend } from "@/lib/server/application-session";
import ChatScreen from "./screen";

export const dynamic = "force-dynamic";

export default function Page() {
    return <SessionBoundary chat><ChatScreen socketOrigin={trustedBackend().origin} /></SessionBoundary>;
}
