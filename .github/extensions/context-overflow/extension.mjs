import { access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CanvasError, createCanvas, joinSession } from "@github/copilot-sdk/extension";

const extensionDirectory = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(extensionDirectory, "../../..");
const runtimeCandidates = [
    resolve(pluginRoot, "runtime", "extension-runtime.mjs"),
    resolve(pluginRoot, "dist", "context-overflow", "runtime", "extension-runtime.mjs"),
];
const openReviews = new Map();
let runtimePromise;
let gateActive = false;

async function runtime() {
    if (!runtimePromise) {
        runtimePromise = (async () => {
            for (const candidate of runtimeCandidates) {
                try {
                    await access(candidate);
                    return import(pathToFileURL(candidate).href);
                } catch {
                    // Try the packaged path, then the project-development path.
                }
            }
            throw new Error("Build the Context Overflow plugin before using its canvas or write gate.");
        })();
    }
    return runtimePromise;
}

function isContextOverflowTool(serverName, toolName) {
    const server = String(serverName ?? "").toLowerCase();
    const tool = String(toolName ?? "").toLowerCase();
    return server.includes("context-overflow") || /(?:^|[-_.:/])context_(?:sources|prepare|open_review|receipt|inspect|retrieve|restore|reprepare|revoke|handoff)$/.test(tool);
}

async function closeReview(instanceId) {
    const entry = openReviews.get(instanceId);
    if (!entry) return;
    openReviews.delete(instanceId);
    await entry.close();
}

const reviewCanvas = createCanvas({
    id: "context-overflow-review",
    displayName: "Context Overflow review",
    description: "Open the current local evidence receipt for human inspection, evidence addition, and approval.",
    inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
            anchor: {
                type: "string",
                pattern: "^blob:sha256:[0-9a-f]{64}$",
                description: "The anchorCaseHandle returned by context_prepare.",
            },
        },
        required: ["anchor"],
    },
    actions: [],
    open: async (ctx) => {
        gateActive = true;
        const anchor = ctx.input?.anchor;
        if (typeof anchor !== "string") {
            throw new CanvasError("invalid_anchor", "Open this canvas with the anchorCaseHandle returned by context_prepare.");
        }
        const current = openReviews.get(ctx.instanceId);
        if (current?.anchor === anchor) {
            return { title: "Context Overflow review", status: "Current receipt", url: current.url };
        }
        if (current) await closeReview(ctx.instanceId);
        try {
            const opened = await (await runtime()).openCanvasReview(anchor);
            openReviews.set(ctx.instanceId, { anchor, ...opened });
            return { title: "Context Overflow review", status: "Current receipt", url: opened.url };
        } catch {
            throw new CanvasError("review_unavailable", "The current review could not be opened. Build the plugin, verify CONTEXT_OVERFLOW_CONFIG, and prepare a receipt first.");
        }
    },
    onClose: async (ctx) => {
        await closeReview(ctx.instanceId);
    },
});

await joinSession({
    canvases: [reviewCanvas],
    hooks: {
        onUserPromptSubmitted: (input) => {
            if (/(?:^|\s)\/context-overflow:prepare-context(?:\s|$)/i.test(input.prompt)) {
                gateActive = true;
            }
        },
        onPreMcpToolCall: (input) => {
            if (isContextOverflowTool(input.serverName, input.toolName)) gateActive = true;
        },
        onPreToolUse: async (input) => {
            if (isContextOverflowTool("", input.toolName)) {
                gateActive = true;
                return;
            }
            if (!gateActive) return;
            try {
                const extensionRuntime = await runtime();
                const classification = extensionRuntime.classifyDurableToolCall(input.toolName, input.toolArgs);
                if (!classification.durable) return;
                const enforcement = extensionRuntime.enforceWriteGate(await extensionRuntime.readWriteGate());
                if (enforcement.decision === "deny") {
                    return {
                        permissionDecision: "deny",
                        permissionDecisionReason: enforcement.message,
                    };
                }
                if (enforcement.decision === "caution") {
                    return { additionalContext: enforcement.message };
                }
            } catch {
                return {
                    permissionDecision: "deny",
                    permissionDecisionReason: "Context Overflow could not validate the evidence gate, so this durable write was blocked. Rebuild or reconfigure the plugin and prepare a current receipt.",
                };
            }
        },
    },
});
