import { SessionBoundary } from "@/lib/session-boundary";
import type { ReactNode } from "react";
import { guardApplicationRoute } from "@/lib/server/application-guard";

export const dynamic = "force-dynamic";

export default async function OnboardingLayout({ children }: { children: ReactNode }) {
    const accountId = await guardApplicationRoute(true);
    return <SessionBoundary accountId={accountId || undefined}>{children}</SessionBoundary>;
}
