// Missing or unprojected settings cannot establish permission to disclose presence.
export function presenceEnabled(settings: { showOnlineStatus?: boolean } | null | undefined): boolean {
    return settings?.showOnlineStatus === true;
}
