import { SessionBoundary } from "@/lib/session-boundary";
import ChatScreen from "./screen";
import { guardApplicationRoute } from "@/lib/server/application-guard";

export const dynamic = "force-dynamic";

export default async function Page() {
    const accountId = await guardApplicationRoute(false);
    return <SessionBoundary accountId={accountId || undefined}><ChatScreen /></SessionBoundary>;
}
