import { normalizeApiError } from "@/api/api-error";
import { connectivityStore } from "@/lib/connectivity";
import { retryDelay } from "@/lib/reconnect";
import { isCurrentSession, type SessionScope } from "@/lib/session";
import { useConversationStore } from "../store/useConversationStore";
import { useMessageStore } from "../store/useMessageStore";
import { useProfileStore } from "@/features/profile/store/useProfileStore";
import { fetchConversationDescriptor } from "./conversation.service";
import { getBlockedUsers, getProfile } from "@/features/profile/services/profile.service";

export type RoomResult = { ok: boolean; code?: string; retryAfterMs?: number; conversationId?: string | null; canSend?: boolean; users?: string[] };
type Options = {
    scope: SessionScope;
    connected: () => boolean;
    eligible: () => boolean;
    register: () => Promise<void>;
    select: (id: string | null) => Promise<RoomResult>;
};

const denied = (reply: RoomResult) => reply.code === "UNAVAILABLE" || reply.code === "INVALID_SELECTION";
function roomFailure(reply: RoomResult) {
    return Object.assign(Error("Active chat subscription unavailable"), { retryAfterMs: reply.retryAfterMs });
}

// One owner per mounted chat and session. The socket lifecycle supplies the
// current connection epoch; selection changes cancel the old attempt outright.
export function createChatRecovery(options: Options) {
    const { scope } = options;
    let disposed = false;
    let available = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let notBefore = 0;
    let retryAfterDeadline = 0;
    let active: AbortController | undefined;
    let dirty = false;
    let applyingBlocks = false;
    let transportKey: string | undefined;
    let profileRefresh: AbortController | undefined;
    const chat = () => useConversationStore.getState();
    const history = () => useMessageStore.getState();
    const live = () => !disposed && isCurrentSession(scope) && options.eligible();
    const publish = (patch: Partial<ReturnType<typeof connectivityStore.getState>>) => {
        if (live()) connectivityStore.setState(patch);
    };
    const unready = (recovery: "pending" | "recovering" | "incomplete") => publish({ recovery, readyConversation: null,
        readyEpoch: -1, canSend: false });
    function cancel() {
        clearTimeout(timer); timer = undefined;
        const attempt = active; active = undefined; attempt?.abort();
        if (isCurrentSession(scope)) history().cancelHistory();
    }
    function denySelection(id: string) {
        history().forgetHistory(id);
        useConversationStore.setState(state => ({ conversations: state.conversations.filter(row => row.conversationId !== id) }));
        if (chat().selectedConversationId === id) chat().setSelectedConversationId(null);
    }
    async function readDomains(id: string | null, signal: AbortSignal, owns: () => boolean) {
        const blocksBefore = chat().blockedByMe;
        const results = await Promise.allSettled([
            chat().recoverConversations(signal),
            id ? history().recoverHistory(id, signal) : Promise.resolve(),
            getBlockedUsers(signal),
        ]);
        if (!owns()) throw Error("Recovery cancelled");
        for (let index = 0; index < results.length; index++) {
            const result = results[index];
            if (result.status === "rejected") {
                if (index === 1 && id && normalizeApiError(result.reason).status === 404) { denySelection(id); throw Error("Selection unavailable"); }
                throw result.reason;
            }
        }
        const blocks = (results[2] as PromiseFulfilledResult<Awaited<ReturnType<typeof getBlockedUsers>>>).value;
        if (!Array.isArray(blocks) || blocks.some(row => typeof row?._id !== "string")) throw Error("Invalid recovery block list");
        if (blocksBefore !== chat().blockedByMe) throw Error("Block policy changed during recovery");
        applyingBlocks = true;
        useConversationStore.setState({ blockedByMe: blocks.map(row => row._id) });
        applyingBlocks = false;
        if (!id) return false;
        const descriptor = await fetchConversationDescriptor(id, signal).catch(error => {
            if (owns() && normalizeApiError(error).status === 404) denySelection(id);
            throw error;
        });
        if (!owns()) throw Error("Recovery cancelled");
        chat().applyDescriptor(id, descriptor);
        const peer = Array.isArray(descriptor.user) ? null : descriptor.user?._id;
        if (peer && descriptor.canSend && chat().blockedMe.includes(peer)) {
            applyingBlocks = true;
            chat().removeBlockedMe(peer);
            applyingBlocks = false;
        }
        return descriptor.canSend as boolean;
    }
    function run() {
        if (!live() || !available || active || timer || failures >= 3) return;
        if (notBefore > Date.now()) {
            timer = setTimeout(() => { timer = undefined; run(); }, notBefore - Date.now());
            return;
        }
        const controller = active = new AbortController();
        const epoch = connectivityStore.getState().connectionEpoch;
        const id = chat().selectedConversationId;
        const connected = options.connected();
        const current = () => live() && active === controller && epoch === connectivityStore.getState().connectionEpoch &&
            id === chat().selectedConversationId && connected === options.connected();
        const owns = () => current() && !controller.signal.aborted;
        function failed(error: unknown) {
            failures++;
            const retryAfter = normalizeApiError(error).retryAfterMs ?? (error as RoomResult)?.retryAfterMs ?? 0;
            retryAfterDeadline = Math.max(retryAfterDeadline, Date.now() + retryAfter);
            notBefore = Date.now() + Math.max(retryDelay(failures), retryAfter);
            unready("incomplete");
            publish({ recoveryAttempts: failures, recoveryError: "Unable to refresh chat. Retry when ready." });
        }
        const deadline = setTimeout(() => {
            if (active !== controller) return;
            const shouldRetry = current();
            active = undefined;
            controller.abort(Error("Recovery deadline exceeded"));
            if (!shouldRetry) return;
            history().cancelHistory();
            failed(controller.signal.reason);
            run();
        }, 30_000);
        controller.signal.addEventListener("abort", () => clearTimeout(deadline), { once: true });
        history().invalidateHistories(id);
        chat().resetTyping();
        unready("recovering");
        void (async () => {
            let error: unknown;
            for (let pass = 0; pass < 2 && owns(); pass++) {
                dirty = false;
                try {
                    let roomCanSend = false;
                    let subscriptionError: unknown;
                    if (connected) try {
                        await options.register();
                        if (!owns()) throw Error("Recovery cancelled");
                        const reply = await options.select(id);
                        if (!owns()) throw Error("Recovery cancelled");
                        if (!reply.ok && id && denied(reply)) { denySelection(id); return; }
                        if (!reply.ok || reply.conversationId !== id || typeof reply.canSend !== "boolean") throw roomFailure(reply);
                        roomCanSend = reply.canSend;
                    } catch (failure) { subscriptionError = failure; }
                    if (!owns()) throw Error("Recovery cancelled");
                    const canSend = await readDomains(id, controller.signal, owns);
                    if (!owns()) throw Error("Recovery cancelled");
                    if (subscriptionError) throw subscriptionError;
                    if (dirty || (connected && id && roomCanSend !== canSend)) throw Error("Send policy or chat changed during recovery");
                    failures = 0; notBefore = 0;
                    publish({ recovery: "synchronized", lastRecovery: Date.now(), recoveryAttempts: 0, recoveryError: null,
                        readyConversation: connected ? id : null, readyEpoch: connected ? epoch : -1, canSend: connected && canSend });
                    return;
                } catch (failure) {
                    if (!current()) return;
                    error = failure;
                    const normalized = normalizeApiError(failure);
                    if (normalized.retryAfterMs || (failure as RoomResult)?.retryAfterMs) break;
                }
            }
            if (!current()) return;
            failed(error);
        })().finally(() => {
            clearTimeout(deadline);
            if (active !== controller) return;
            active = undefined;
            if (live() && connectivityStore.getState().recovery !== "synchronized") run();
        });
    }
    function restart() {
        if (!live()) return;
        cancel(); failures = 0; notBefore = retryAfterDeadline;
        publish({ recoveryAttempts: 0, recoveryError: null });
        unready("pending");
        run();
    }
    const unsubscribe = useConversationStore.subscribe((state, previous) => {
        if (state.selectedConversationId !== previous.selectedConversationId) restart();
        else if (!applyingBlocks && (state.blockedByMe !== previous.blockedByMe || state.blockedMe !== previous.blockedMe)) invalidate();
    });
    function invalidate() {
        if (!live()) return;
        dirty = true;
        unready("pending");
        if (!active && !timer && failures < 3) run();
    }
    function transportChanged() {
        const key = `${connectivityStore.getState().connectionEpoch}:${options.connected()}`;
        if (key === transportKey) return;
        transportKey = key; available = true; restart();
        profileRefresh?.abort();
        const controller = profileRefresh = new AbortController();
        const profileBefore = useProfileStore.getState().user;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        void getProfile(signal).then((profile: unknown) => {
            if (profileRefresh === controller && !signal.aborted && live() &&
                profile && typeof profile === "object" && "_id" in profile && profile._id === scope.accountId && useProfileStore.getState().user === profileBefore) {
                useProfileStore.getState().setUser(profile);
            }
        }).catch(() => {});
    }
    function wake() {
        if (!live() || !available || active || timer || connectivityStore.getState().recovery === "synchronized") return;
        run();
    }
    function dispose() {
        disposed = true; profileRefresh?.abort(); cancel(); unsubscribe();
        scope.signal.removeEventListener("abort", dispose);
    }
    scope.signal.addEventListener("abort", dispose, { once: true });
    return { transportChanged, wake, invalidate, retry: restart, dispose };
}
