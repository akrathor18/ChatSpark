import type { ReactNode } from "react";
import { guardApplicationRoute } from "@/lib/server/application-guard";

export const dynamic = "force-dynamic";

export default async function OnboardingLayout({ children }: { children: ReactNode }) {
    if (!await guardApplicationRoute(true)) return <p role="alert">Authentication is temporarily unavailable. Please try again.</p>;
    return children;
}
