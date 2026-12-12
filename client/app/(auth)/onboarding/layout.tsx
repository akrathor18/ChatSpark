import { SessionBoundary } from "@/lib/session-boundary";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export default function OnboardingLayout({ children }: { children: ReactNode }) {
    return <SessionBoundary onboarding>{children}</SessionBoundary>;
}
