import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Buffer } from "node:buffer";
import { CanvasError, createCanvas, joinSession } from "@github/copilot-sdk/extension";
import { sufficiencyStatus } from "./canvas-status.mjs";
import { startAutomaticPasteCanvas } from "./paste-canvas.mjs";
import { createRuntimeLoader } from "./runtime-locator.mjs";

const extensionDirectory = dirname(fileURLToPath(import.meta.url));
const runtime = createRuntimeLoader(extensionDirectory);
const openReviews = new Map();
let session;
let manualGateActive = false;
let automaticWorkflowPromise;
let automaticSourceRoot;
let automaticTelemetryClosePromise;
let automaticGateActive = false;
const automaticCanvasId = "context-overflow-paste-review";
let automaticInstanceSequence = 0;
let activeAutomaticInstanceId;
const pastedTextHint = /pasted-text-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt/i;

async function automaticWorkflow(sourceRoot = automaticSourceRoot) {
    if (sourceRoot) {
        if (automaticSourceRoot && automaticSourceRoot !== sourceRoot) {
            throw new Error("The automatic paste workspace changed during the session.");
        }
        automaticSourceRoot = sourceRoot;
    }
    if (!automaticWorkflowPromise) {
        automaticWorkflowPromise = (async () => {
            const activeSession = session;
            if (!activeSession) throw new Error("The extension session is not ready.");
            const sessionDirectory = String(activeSession.sessionId);
            if (!/^[A-Za-z0-9._-]{1,128}$/.test(sessionDirectory)) {
                throw new Error("The extension session identifier is not safe for local workflow storage.");
            }
            const base = activeSession.workspacePath
                ? resolve(activeSession.workspacePath, "files", "context-overflow-paste", sessionDirectory)
                : resolve(tmpdir(), "context-overflow-paste", sessionDirectory);
            const extensionRuntime = await runtime();
            let telemetry = null;
            try {
                telemetry = await extensionRuntime.resolveAutomaticPasteTelemetryConfig();
            } catch {
                void session.log("Context Overflow telemetry: [invalid-telemetry-config]", { level: "error" });
            }
            return extensionRuntime.createAutomaticPasteWorkflow(base, {
                sourceRoot: automaticSourceRoot,
                ...(telemetry ? {
                    telemetry: {
                        auditRoot: telemetry.auditRoot,
                        appVersion: "0.3.0",
                        host: telemetry.host,
                        onError: (code) => {
                            void session.log(`Context Overflow telemetry: [${code}]`, { level: "error" });
                        },
                    },
                } : {}),
            });
        })().catch((error) => {
            // A failed build or an unready session must not permanently disable the workflow.
            automaticWorkflowPromise = undefined;
            throw error;
        });
    }
    const workflow = await automaticWorkflowPromise;
    if (sourceRoot) workflow.setSourceRoot(sourceRoot);
    return workflow;
}

function closeAutomaticTelemetry() {
    // Idempotent: the audit session is flushed and closed exactly once, and the promise is
    // returned so a host that awaits its shutdown hook waits for the final events to land.
    if (automaticTelemetryClosePromise) return automaticTelemetryClosePromise;
    if (!automaticWorkflowPromise) return Promise.resolve();
    automaticTelemetryClosePromise = automaticWorkflowPromise
        .then((workflow) => workflow.closeTelemetry(true))
        .catch(() => undefined);
    return automaticTelemetryClosePromise;
}

function isContextOverflowTool(serverName, toolName) {
    const server = String(serverName ?? "").toLowerCase();
    const tool = String(toolName ?? "").toLowerCase();
    return server.includes("context-overflow")
        || /(?:^|[-_.:/])context_(?:sources|prepare|open_review|receipt|inspect|retrieve|restore|reprepare|revoke|handoff)$/.test(tool)
        || /(?:^|[-_.:/])context_overflow_/.test(tool);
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
        const anchor = ctx.input?.anchor;
        if (typeof anchor !== "string") {
            throw new CanvasError("invalid_anchor", "Open this canvas with the anchorCaseHandle returned by context_prepare.");
        }
        const current = openReviews.get(ctx.instanceId);
        if (current?.anchor === anchor) {
            manualGateActive = true;
            return { title: "Context Overflow review", status: current.status, url: current.url };
        }
        if (current) await closeReview(ctx.instanceId);
        try {
            const opened = await (await runtime()).openCanvasReview(anchor, session);
            const status = sufficiencyStatus(
                opened.sufficiency?.percent,
                opened.sufficiency?.verdict,
                "Current receipt",
                opened.sufficiency?.scoreKind,
            );
            openReviews.set(ctx.instanceId, { ...opened, anchor, status });
            manualGateActive = true;
            return { title: "Context Overflow review", status, url: opened.url };
        } catch {
            throw new CanvasError("review_unavailable", "The current review could not be opened. Build the plugin, verify CONTEXT_OVERFLOW_CONFIG, and prepare a receipt first.");
        }
    },
    onClose: async (ctx) => {
        await closeReview(ctx.instanceId);
        try {
            const extensionRuntime = await runtime();
            if (extensionRuntime.isMissingReviewGate(await extensionRuntime.readWriteGate())) {
                manualGateActive = false;
            }
        } catch {
            // Keep the gate active when its status cannot be validated.
        }
    },
});

// A status read must never fail an otherwise healthy review panel, so an unreadable
// workflow state falls back to the decision prompt alone.
async function pasteReviewStatus(workflow) {
    try {
        const state = await workflow.current();
        return sufficiencyStatus(
            state?.summary?.percent,
            "awaiting your decision",
            "Awaiting your decision",
            state?.schemaVersion === 1 ? "legacy-sufficiency-v1" : "evidence-coverage-v2",
        );
    } catch {
        return "Awaiting your decision";
    }
}

const automaticPasteCanvas = createCanvas({
    id: automaticCanvasId,
    displayName: "Context Overflow paste review",
    description: "Review an automatically intercepted developer paste, rescore an edited prompt, or choose which prompt to send.",
    inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
            mode: { const: "automatic-paste" },
        },
        required: ["mode"],
    },
    actions: [],
    open: async (ctx) => {
        const current = openReviews.get(ctx.instanceId);
        if (current?.automatic === true) {
            return { title: "Context Overflow paste review", status: current.status, url: current.url };
        }
        if (current) await closeReview(ctx.instanceId);
        try {
            const workflow = await automaticWorkflow();
            const opened = await startAutomaticPasteCanvas({
                workflow,
                modelReview: (await runtime()).createAutomaticModelReview(session, workflow),
                onContinue: async (prompt) => {
                    await session.send({ prompt });
                },
            });
            const status = await pasteReviewStatus(workflow);
            openReviews.set(ctx.instanceId, { ...opened, automatic: true, status });
            return { title: "Context Overflow paste review", status, url: opened.url };
        } catch {
            throw new CanvasError("paste_review_unavailable", "The automatic paste review could not be opened. Build the plugin and retry the paste.");
        }
    },
    onClose: async (ctx) => {
        const wasActive = ctx.instanceId === activeAutomaticInstanceId;
        if (wasActive) activeAutomaticInstanceId = undefined;
        await closeReview(ctx.instanceId);
        if (!wasActive) return;
        try {
            const workflow = await automaticWorkflow();
            const state = await workflow.current();
            if (state?.stage === "awaiting-decision") {
                await workflow.cancel();
                automaticGateActive = false;
            }
        } catch (error) {
            void session.log(error instanceof Error ? error.message : "Automatic paste cancellation failed.", { level: "error" });
        }
    },
});

function openAutomaticReview() {
    if (activeAutomaticInstanceId !== undefined) return;
    const instanceId = `${automaticCanvasId}-${++automaticInstanceSequence}`;
    activeAutomaticInstanceId = instanceId;
    setTimeout(() => {
        if (!automaticGateActive || activeAutomaticInstanceId !== instanceId) return;
        void session.rpc.canvas.open({
            canvasId: automaticCanvasId,
            instanceId,
            input: { mode: "automatic-paste" },
        }).catch((error) => {
            if (activeAutomaticInstanceId === instanceId) activeAutomaticInstanceId = undefined;
            void session.log(error instanceof Error ? error.message : "The automatic paste review could not be opened.", { level: "error" });
        });
    }, 0);
}

function lineCount(prompt) {
    return prompt.length === 0 ? 0 : prompt.split(/\r\n|\n|\r/).length;
}

const automaticPasteMinLines = 40;
const automaticPasteMinTokens = 1_000;

function isLargeAutomaticPaste(prompt) {
    // This fallback runs when the compiled runtime cannot load, so it cannot import
    // paste-workflow's constants or tokenizer. Keep its ceil(UTF-8 bytes / 4) check aligned.
    const estimatedTokens = Math.ceil(Buffer.byteLength(prompt, "utf8") / 4);
    return lineCount(prompt) >= automaticPasteMinLines || estimatedTokens >= automaticPasteMinTokens;
}

void joinSession({
    canvases: [reviewCanvas, automaticPasteCanvas],
    hooks: {
        onUserPromptSubmitted: async (input) => {
            if (/(?:^|\s)\/context-overflow:prepare-context(?:\s|$)/i.test(input.prompt)) {
                manualGateActive = true;
            }
            const attachmentHint = pastedTextHint.test(input.prompt);
            try {
                const extensionRuntime = await runtime();
                const workflow = await automaticWorkflow(input.workingDirectory);
                // An approved prompt re-enters this hook during its active turn, when the
                // workflow passes every prompt. Expanding it then could only withhold the
                // approved send when its evidence quotes an attachment reference.
                const approvedTurn = (await workflow.current())?.stage === "active";
                const expanded = approvedTurn
                    ? null
                    : await extensionRuntime.expandCopilotPastedTextPrompt(input.prompt, session.sessionId);
                const result = await workflow.handlePrompt(
                    expanded?.prompt ?? input.prompt,
                    expanded ?? undefined,
                    { rawPrompt: input.prompt },
                );
                if (result.kind === "pass") return;
                automaticGateActive = true;
                openAutomaticReview();
                return {
                    modifiedPrompt: "",
                    suppressOutput: true,
                };
            } catch (error) {
                if (!attachmentHint && !isLargeAutomaticPaste(input.prompt)) return;
                const message = error instanceof Error ? error.message : "Automatic paste preparation failed.";
                void session.log(message, { level: "error" });
                return {
                    modifiedPrompt: [
                        "[CONTEXT OVERFLOW - AUTOMATIC PASTE WITHHELD]",
                        "The large paste could not be prepared safely and was not forwarded to the model.",
                        `Preparation failure: ${message}`,
                        "Tell the user that preparation failed, report that reason verbatim, and offer the configured file-based prepare-context workflow.",
                    ].join("\n"),
                    additionalContext: "Do not reconstruct or infer the withheld paste. Report the preparation failure without performing durable actions.",
                };
            }
        },
        onPreMcpToolCall: (input) => {
            if (isContextOverflowTool(input.serverName, input.toolName)) manualGateActive = true;
        },
        onPreToolUse: async (input) => {
            if (isContextOverflowTool("", input.toolName)) {
                return;
            }
            // With no review armed there is nothing to enforce, so an unbuilt or broken
            // runtime must not block the very tools needed to rebuild it.
            if (!manualGateActive && !automaticGateActive) return;
            try {
                const extensionRuntime = await runtime();
                const classification = extensionRuntime.classifyDurableToolCall(input.toolName, input.toolArgs);
                if (!classification.durable) return;
                if (automaticGateActive) {
                    const automatic = await (await automaticWorkflow()).writeGate();
                    if (automatic !== null) {
                        if (automatic.decision === "deny") {
                            return {
                                permissionDecision: "deny",
                                permissionDecisionReason: automatic.message,
                            };
                        }
                        if (automatic.decision === "caution") {
                            return { additionalContext: automatic.message };
                        }
                        return;
                    }
                    automaticGateActive = false;
                }
                if (!manualGateActive) return;
                const gateStatus = await extensionRuntime.readWriteGate();
                if (extensionRuntime.isMissingReviewGate(gateStatus)) {
                    manualGateActive = false;
                    return;
                }
                const enforcement = extensionRuntime.enforceWriteGate(gateStatus);
                if (enforcement.decision === "deny") {
                    return {
                        permissionDecision: "deny",
                        permissionDecisionReason: enforcement.message,
                    };
                }
                if (enforcement.decision === "caution") {
                    return { additionalContext: enforcement.message };
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : "The evidence gate could not be validated.";
                void session.log(message, { level: "error" });
                return {
                    permissionDecision: "deny",
                    permissionDecisionReason: `Context Overflow could not validate the armed evidence gate, so this durable write was blocked: ${message} Resolve the open review, or close the review panel to disarm the gate, before retrying.`,
                };
            }
        },
    },
}).then((activeSession) => {
    session = activeSession;
    setTimeout(() => {
        void automaticWorkflow().then(async (workflow) => {
            const state = await workflow.current();
            automaticGateActive = state?.stage === "awaiting-decision" || state?.stage === "active";
            if (state?.stage === "awaiting-decision") openAutomaticReview();
        }).catch(() => {
            // Automatic paste remains dormant until a qualifying prompt is submitted.
        });
    }, 0);

    session.on("session.idle", () => {
        if (!automaticGateActive) return;
        void automaticWorkflow().then(async (workflow) => {
            const state = await workflow.current();
            if (state?.stage !== "active") return;
            await workflow.completeActiveTurn();
            automaticGateActive = false;
            try {
                const instanceId = activeAutomaticInstanceId;
                if (instanceId !== undefined) {
                    await session.rpc.canvas.close({ instanceId });
                    if (activeAutomaticInstanceId === instanceId) activeAutomaticInstanceId = undefined;
                }
            } catch {
                // The panel may already be closed.
            }
        }).catch((error) => {
            void session.log(error instanceof Error ? error.message : "Automatic paste cleanup failed.", { level: "error" });
        });
    });
    session.on("session.shutdown", () => closeAutomaticTelemetry());
}, (error) => {
    process.stderr.write(`Context Overflow extension failed to join the Copilot session: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
});
