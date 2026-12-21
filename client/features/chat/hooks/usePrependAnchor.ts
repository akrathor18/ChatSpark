import { useCallback, useLayoutEffect, useRef } from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import { captureSession, isCurrentSession } from "@/lib/session";
import { useMessageStore } from "../store/useMessageStore";

type Anchor = { messageId: string; top: number };

function renderedRows(scroller: HTMLElement) {
    return Array.from(scroller.querySelectorAll<HTMLElement>("[data-item-index]")).flatMap(row => {
        const messageId = row.querySelector<HTMLElement>("[data-message-id]")?.dataset.messageId;
        return messageId && /^[a-f0-9]{24}$/.test(messageId) ? [{ row, messageId }] : [];
    });
}

/** Restore the visible canonical row after Virtuoso has measured a prepended page. */
export function usePrependAnchor(conversationId: string | null, firstItemIndex: number,
    virtuosoRef: React.RefObject<VirtuosoHandle | null>) {
    const scroller = useRef<HTMLElement | null>(null);
    const pending = useRef<Anchor | null>(null);
    const frame = useRef(0);
    const cancel = useCallback(() => {
        pending.current = null;
        cancelAnimationFrame(frame.current);
        frame.current = 0;
    }, []);
    const scrollerRef = useCallback((element: HTMLElement | Window | null) => {
        cancel();
        scroller.current = element instanceof HTMLElement ? element : null;
    }, [cancel]);

    useLayoutEffect(() => {
        if (!conversationId) return;
        const scope = captureSession();
        const unsubscribe = useMessageStore.subscribe((state, previous) => {
            if (!isCurrentSession(scope)) return;
            const before = previous.history[conversationId]?.firstItemIndex;
            const after = state.history[conversationId]?.firstItemIndex;
            const element = scroller.current;
            if (!element || before === undefined || after === undefined || after >= before) return;
            cancel();
            const viewport = element.getBoundingClientRect();
            const visible = renderedRows(element).filter(({ row }) => {
                const rect = row.getBoundingClientRect();
                return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
            });
            // The old first row can lose a date separator or change grouping at the page boundary.
            const anchor = visible.find(({ row }) => Number(row.dataset.itemIndex) !== before) ?? visible[0];
            if (anchor) pending.current = { messageId: anchor.messageId, top: anchor.row.getBoundingClientRect().top - viewport.top };
        });
        scope?.signal.addEventListener("abort", cancel, { once: true });
        return () => {
            unsubscribe();
            scope?.signal.removeEventListener("abort", cancel);
            cancel();
        };
    }, [conversationId, cancel]);

    useLayoutEffect(() => {
        const anchor = pending.current;
        const element = scroller.current;
        const scope = captureSession();
        if (!anchor || !element || !conversationId || !isCurrentSession(scope)) return;
        // Let the virtualizer finish its own prepend compensation before correcting its estimate.
        // Compare geometry on animation frames, including any newly measured variable-height rows.
        let previous = "";
        let stable = 0;
        let frames = 0;
        let requestedIndex = false;
        const tick = () => {
            if (pending.current !== anchor || scroller.current !== element || !isCurrentSession(scope) || ++frames > 120) {
                cancel();
                return;
            }
            const row = renderedRows(element).find(item => item.messageId === anchor.messageId)?.row;
            if (!row) {
                if (!requestedIndex) {
                    const index = useMessageStore.getState().messages[conversationId]?.findIndex(message => message._id === anchor.messageId);
                    if (index === undefined || index < 0) { cancel(); return; }
                    virtuosoRef.current?.scrollToIndex({ index, align: "start", behavior: "auto", offset: -anchor.top });
                    requestedIndex = true;
                }
                stable = 0;
            } else {
                const top = row.getBoundingClientRect().top - element.getBoundingClientRect().top;
                const measurement = `${top}:${element.scrollTop}:${element.scrollHeight}:${element.clientHeight}`;
                stable = measurement === previous ? stable + 1 : 0;
                previous = measurement;
                if (stable >= 2) {
                    const difference = top - anchor.top;
                    if (Math.abs(difference) < 1) { cancel(); return; }
                    const oldTop = element.scrollTop;
                    element.scrollTop += difference;
                    if (element.scrollTop === oldTop) { cancel(); return; }
                    stable = 0;
                }
            }
            frame.current = requestAnimationFrame(tick);
        };
        frame.current = requestAnimationFrame(tick);
        for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) element.addEventListener(event, cancel);
        return () => {
            for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) element.removeEventListener(event, cancel);
            cancelAnimationFrame(frame.current);
        };
    }, [conversationId, firstItemIndex, virtuosoRef, cancel]);

    return scrollerRef;
}
