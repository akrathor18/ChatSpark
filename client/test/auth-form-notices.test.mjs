import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import ts from "typescript";

test("both public auth forms stay clean after confirmed logout", () => {
    const notice = "You are signed out on this browser. The server confirmed sign-out.";
    const require = createRequire(import.meta.url);
    const mocks = {
        "next/link": "a",
        "@/lib/utils": { cn: (...classes) => classes.filter(Boolean).join(" ") },
        "@/components/ui/button": { Button: "button" },
        "@/components/ui/input": { Input: "input" },
        "@/components/ui/label": { Label: "label" },
        "@/store/useAuthStore": { useAuthStore: (select = state => state) => select({ error: notice }) },
        "@/lib/browser-session": {}, "@/lib/provider-session": {}, "@/lib/session": {},
        zustand: { useStore: (_, select = state => state) => select({ notice, transition: false }) },
    };
    function component(path) {
        const source = readFileSync(new URL(path, import.meta.url), "utf8");
        const { outputText } = ts.transpileModule(source, { fileName: path, compilerOptions: {
            jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
        } });
        const exports = {};
        Function("require", "exports", outputText)(id => mocks[id] ?? require(id), exports);
        return exports.default;
    }
    mocks["@/components/auth/oauth-buttons"] = component("../components/auth/oauth-buttons.tsx");
    for (const page of ["sign-in", "sign-up"]) {
        const html = renderToStaticMarkup(createElement(component(`../app/(auth)/${page}/page.tsx`)));
        assert.match(html, /Continue with Google/);
        assert.doesNotMatch(html, /role="alert"|signed out|confirmed sign-out|session is locked|sign in explicitly|verifying session/i);
    }
});
