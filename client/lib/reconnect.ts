export function retryDelay(failures: number, random = Math.random()) {
    return Math.min(30_000, Math.round(Math.min(30_000, 1000 * 2 ** Math.max(0, failures - 1)) * (0.75 + random * 0.5)));
}

type Options = {
    signal: AbortSignal;
    eligible: () => boolean;
    attempt: (signal: AbortSignal, failures: number) => Promise<void>;
    failed: (error: unknown) => { retry: boolean; retryAfterMs?: number };
    waiting: () => void;
};

export function createReconnectScheduler(options: Options) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt: AbortController | undefined;
    let connectedAt: number | undefined;
    let failures = 0;
    let notBefore = 0;
    let stopped = false;

    const pause = () => {
        clearTimeout(timer);
        timer = undefined;
        attempt?.abort();
    };
    const dispose = () => {
        stopped = true;
        pause();
        options.signal.removeEventListener("abort", dispose);
    };
    options.signal.addEventListener("abort", dispose, { once: true });

    function wake() {
        if (stopped || options.signal.aborted || !options.eligible() || attempt || timer || connectedAt !== undefined) return;
        const delay = notBefore - Date.now();
        if (delay > 0) {
            options.waiting();
            timer = setTimeout(() => { timer = undefined; wake(); }, delay);
            return;
        }
        const controller = attempt = new AbortController();
        void options.attempt(controller.signal, failures).then(() => {
            if (!stopped && !controller.signal.aborted) connectedAt = Date.now();
        }).catch(error => {
            if (stopped || controller.signal.aborted) return;
            const result = options.failed(error);
            if (!result.retry) { dispose(); return; }
            failures++;
            notBefore = Date.now() + Math.max(retryDelay(failures), result.retryAfterMs ?? 0);
        }).finally(() => {
            if (attempt === controller) attempt = undefined;
            wake();
        });
    }

    function disconnected() {
        if (connectedAt === undefined) return;
        if (Date.now() - connectedAt >= 30_000) failures = 0;
        connectedAt = undefined;
        failures++;
        notBefore = Date.now() + retryDelay(failures);
        wake();
    }

    function retry() {
        if (options.signal.aborted) return;
        if (stopped) {
            stopped = false;
            failures = 0;
            options.signal.addEventListener("abort", dispose, { once: true });
        }
        wake();
    }

    return { wake, pause, dispose, disconnected, retry };
}
