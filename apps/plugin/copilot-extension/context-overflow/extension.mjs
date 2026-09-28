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
const pastedTextNamePattern = /pasted-text-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt/gi;
// Pasted-text attachments whose content reaches the model only through a reviewed prompt.
const withheldPastes = new Set();
// The prompt hook can replace text but cannot cancel the turn the host starts for it, so an
// intercepted prompt's turn is aborted as soon as it begins.
let abortNextUserMessage = false;
const interactionsToAbort = new Set();
// Set from a panel send until its prompt reaches the hook, so an earlier turn's idle event
// cannot end the approved dispatch before the approved prompt has even started.
let approvedSendPendingSince;
const approvedSendWaitMs = 60_000;

function report(error, fallback) {
    const message = error instanceof Error ? error.message : fallback;
    if (session === undefined) {
        process.stderr.write(`Context Overflow: ${message}\n`);
        return;
    }
    void session.log(message, { level: "error" });
}

function pastedTextNames(text) {
    return [...String(text ?? "").matchAll(pastedTextNamePattern)].map(([name]) => name.toLowerCase());
}

function withholdPastedText(text) {
    const names = pastedTextNames(text);
    if (names.length === 0) return;
    for (const name of names) withheldPastes.add(name);
    void automaticWorkflowPromise?.then((workflow) => workflow.withholdAttachments(names))
        .catch((error) => report(error, "The withheld paste could not be recorded."));
}

function isPasteLike(prompt) {
    return pastedTextHint.test(prompt) || isLargeAutomaticPaste(prompt);
}

// Sent with the prompt the user approved, so the model treats it as final instead of
// investigating the review tooling that prepared it.
const approvedPromptContext = [
    "The user already reviewed this prompt in the Context Overflow panel and sent it. It is the complete request.",
    "Work only from this prompt and its attachments. Do not open Context Overflow canvases, call Context Overflow tools, or read its session files.",
    "If a file or repository change is blocked, do not retry or work around the block: explain the fix and show it as a suggested diff or code block.",
].join(" ");

function withheldPrompt(message, pasteLike) {
    return {
        modifiedPrompt: [
            "[CONTEXT OVERFLOW - AUTOMATIC PASTE WITHHELD]",
            pasteLike
                ? "The large paste could not be prepared safely and was not forwarded to the model."
                : "Context Overflow could not check this prompt against the open review, so it was not forwarded to the model.",
            `Preparation failure: ${message}`,
            "Tell the user that preparation failed, report that reason verbatim, and offer the configured file-based prepare-context workflow.",
        ].join("\n"),
        additionalContext: "Do not reconstruct or infer the withheld paste. Report the preparation failure without performing durable actions.",
    };
}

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
    description: "Opens the local evidence receipt of a configured-source preparation (from context_prepare) for the user to inspect and approve. Not related to automatically intercepted pastes.",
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
    description: "Opened automatically for the user when a large paste is intercepted. User-facing only: agents must not open it; the user reviews and sends the prompt from it.",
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
        // Only the panel this extension opened for the user is served; an agent opening it
        // would otherwise read the withheld paste and start acting on the review itself.
        if (ctx.instanceId !== activeAutomaticInstanceId) {
            throw new CanvasError("user_only", "The Context Overflow paste review is opened automatically for the user and cannot be opened by an agent. Do not retry; answer from the prompt you received.");
        }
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
                onContinue: async (prompt, attachments = []) => {
                    abortNextUserMessage = false;
                    approvedSendPendingSince = Date.now();
                    try {
                        await session.send(attachments.length === 0 ? { prompt } : { prompt, attachments });
                    } catch (error) {
                        approvedSendPendingSince = undefined;
                        throw error;
                    }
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

function openAutomaticReview({ replace = false } = {}) {
    const previous = activeAutomaticInstanceId;
    // A panel still showing an earlier, already-decided review is replaced by the new review.
    if (previous !== undefined && !replace) return;
    const instanceId = `${automaticCanvasId}-${++automaticInstanceSequence}`;
    activeAutomaticInstanceId = instanceId;
    setTimeout(() => {
        if (!automaticGateActive || activeAutomaticInstanceId !== instanceId) return;
        void (async () => {
            if (previous !== undefined) {
                await session.rpc.canvas.close({ instanceId: previous }).catch(() => undefined);
            }
            await session.rpc.canvas.open({
                canvasId: automaticCanvasId,
                instanceId,
                input: { mode: "automatic-paste" },
            });
        })().catch((error) => {
            if (activeAutomaticInstanceId === instanceId) activeAutomaticInstanceId = undefined;
            report(error, "The automatic paste review could not be opened.");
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

async function reviewSubmittedPrompt(input) {
    const prompt = String(input?.prompt ?? "");
    if (/(?:^|\s)\/context-overflow:prepare-context(?:\s|$)/i.test(prompt)) {
        manualGateActive = true;
    }
    const pasteLike = isPasteLike(prompt);
    // The host can deliver a prompt before joinSession resolves; nothing can be reviewed yet.
    if (session === undefined) {
        if (!pasteLike) return undefined;
        withholdPastedText(prompt);
        return withheldPrompt("Context Overflow was still starting in this session. Paste it again in a moment.", true);
    }
    let extensionRuntime;
    let workflow;
    try {
        extensionRuntime = await runtime();
        workflow = await automaticWorkflow(input.workingDirectory);
    } catch (error) {
        // An unbuilt runtime must not block ordinary prompts while no review is armed.
        if (!pasteLike && !automaticGateActive) return undefined;
        throw error;
    }
    // The exact prompt sent from the review panel is the only one an active review releases.
    if (await workflow.admitsDispatchedPrompt(prompt)) {
        abortNextUserMessage = false;
        approvedSendPendingSince = undefined;
        return { additionalContext: approvedPromptContext };
    }
    const stageBefore = (await workflow.current())?.stage;
    const expanded = await extensionRuntime.expandCopilotPastedTextPrompt(prompt, session.sessionId);
    const result = await workflow.handlePrompt(
        expanded?.prompt ?? prompt,
        expanded ?? undefined,
        { rawPrompt: prompt },
    );
    if (result.kind === "pass") {
        abortNextUserMessage = false;
        return undefined;
    }
    withholdPastedText(prompt);
    automaticGateActive = true;
    abortNextUserMessage = true;
    approvedSendPendingSince = undefined;
    openAutomaticReview({ replace: stageBefore !== "awaiting-decision" });
    return {
        modifiedPrompt: "",
        suppressOutput: true,
    };
}

function deny(permissionDecisionReason) {
    return { permissionDecision: "deny", permissionDecisionReason };
}

void joinSession({
    canvases: [reviewCanvas, automaticPasteCanvas],
    hooks: {
        onUserPromptSubmitted: async (input) => {
            try {
                return await reviewSubmittedPrompt(input);
            } catch (error) {
                // The SDK turns a thrown hook into an unmodified prompt, so no failure may escape.
                const prompt = String(input?.prompt ?? "");
                const pasteLike = isPasteLike(prompt);
                if (!pasteLike && !automaticGateActive) return undefined;
                abortNextUserMessage = false;
                withholdPastedText(prompt);
                report(error, "Automatic paste preparation failed.");
                return withheldPrompt(error instanceof Error ? error.message : "Automatic paste preparation failed.", pasteLike);
            }
        },
        onPreMcpToolCall: (input) => {
            if (isContextOverflowTool(input.serverName, input.toolName)) manualGateActive = true;
        },
        onPreToolUse: async (input) => {
            let toolArguments = "";
            try {
                toolArguments = JSON.stringify(input.toolArgs ?? null) ?? "";
            } catch {
                toolArguments = String(input.toolArgs);
            }
            if (pastedTextNames(toolArguments).some((name) => withheldPastes.has(name))) {
                return deny("Context Overflow withheld this paste from model context. It reaches the model only through the prompt the user sends from the review panel.");
            }
            if (automaticGateActive) {
                try {
                    if ((await (await automaticWorkflow()).current())?.stage === "awaiting-decision") {
                        return deny("Context Overflow is waiting for the user's decision in the review panel. Stop and wait: do not use tools until the user sends a prompt from the panel.");
                    }
                } catch (error) {
                    report(error, "The automatic paste review could not be read.");
                    return deny("Context Overflow could not read the open paste review, so this tool call was blocked. Close the review panel to disarm it before retrying.");
                }
            }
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
                report(error, message);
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
            for (const name of await workflow.withheldAttachments()) withheldPastes.add(name);
            const state = await workflow.current();
            automaticGateActive = state?.stage === "awaiting-decision" || state?.stage === "active";
            if (state?.stage === "awaiting-decision") openAutomaticReview();
        }).catch(() => {
            // Automatic paste remains dormant until a qualifying prompt is submitted.
        });
    }, 0);

    // Only the turn of the intercepted prompt is aborted; its user.message immediately follows
    // the prompt hook, and the turn that answers it carries the same interaction id.
    session.on("user.message", (event) => {
        if (!abortNextUserMessage) return;
        abortNextUserMessage = false;
        const interaction = event?.data?.interactionId;
        interactionsToAbort.add(typeof interaction === "string" && interaction.length > 0 ? interaction : "*");
    });
    session.on("assistant.turn_start", (event) => {
        const interaction = event?.data?.interactionId;
        if (!interactionsToAbort.delete(interaction) && !interactionsToAbort.delete("*")) return;
        void session.abort().catch((error) => report(error, "The intercepted turn could not be stopped."));
    });

    session.on("session.idle", () => {
        if (!automaticGateActive) return;
        if (approvedSendPendingSince !== undefined && Date.now() - approvedSendPendingSince < approvedSendWaitMs) return;
        approvedSendPendingSince = undefined;
        void automaticWorkflow().then(async (workflow) => {
            const state = await workflow.current();
            if (state?.stage !== "active") return;
            if (!await workflow.completeActiveTurn()) return;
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
