import { SessionBoundary } from "@/lib/session-boundary";
import ChatScreen from "./screen";

export const dynamic = "force-dynamic";

export default function Page() {
    return <SessionBoundary chat><ChatScreen /></SessionBoundary>;
}
