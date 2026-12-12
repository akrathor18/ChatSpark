export function setupBrowser(id) {
    const values = new Map();
    globalThis.localStorage = {
        get length() { return values.size; },
        key: i => [...values.keys()][i] ?? null,
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key),
    };
    globalThis.document = Object.assign(new EventTarget(), { documentElement: {
        removeAttribute() {}, setAttribute() {},
    }, visibilityState: "visible" });
    globalThis.window = new EventTarget();
    Object.defineProperty(navigator, "locks", { configurable: true,
        value: { request: async (_name, ...args) => args.at(-1)({}) } });
    if (id) localStorage.setItem("chatspark.session.v1.head", JSON.stringify({ v: 1, id, op: "login", phase: "eligible" }));
    return values;
}
