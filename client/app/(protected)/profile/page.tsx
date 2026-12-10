import { SessionBoundary } from "@/lib/session-boundary";
import ProfileScreen from "./screen";
import { guardApplicationRoute } from "@/lib/server/application-guard";

export const dynamic = "force-dynamic";

export default async function Page() {
    const accountId = await guardApplicationRoute(false);
    return <SessionBoundary accountId={accountId || undefined}><ProfileScreen /></SessionBoundary>;
}
