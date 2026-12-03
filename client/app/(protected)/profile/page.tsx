import ProfileScreen from "./screen";
import { guardApplicationRoute } from "@/lib/server/application-guard";

export const dynamic = "force-dynamic";

export default async function Page() {
    if (!await guardApplicationRoute(false)) return <p role="alert">Authentication is temporarily unavailable. Please try again.</p>;
    return <ProfileScreen />;
}
