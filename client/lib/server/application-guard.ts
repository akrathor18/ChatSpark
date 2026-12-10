import { redirect } from "next/navigation";
import { verifyApplicationIdentity } from "./application-identity";

export async function guardApplicationRoute(onboarding: boolean) {
    const identity = await verifyApplicationIdentity();
    if (identity.kind === "unauthenticated") redirect("/sign-in");
    if (identity.kind !== "authenticated") return false;
    if (onboarding && identity.isOnboarded) redirect("/chat");
    if (!onboarding && !identity.isOnboarded) redirect("/onboarding");
    return identity.accountId;
}
