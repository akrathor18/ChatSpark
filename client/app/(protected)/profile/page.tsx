import { SessionBoundary } from "@/lib/session-boundary";
import ProfileScreen from "./screen";

export const dynamic = "force-dynamic";

export default function Page() {
    return <SessionBoundary><ProfileScreen /></SessionBoundary>;
}
