import type { EvidenceCategory } from "@context-overflow/core";
import type { Citation, DiagnosticAnswer } from "./protocol.js";

interface ExpectedEvidence extends Citation {
  readonly category: EvidenceCategory;
  readonly visible: boolean;
}

export interface FixtureOracle {
  readonly readiness: "ready" | "needs-evidence" | "blocked";
  readonly cause: DiagnosticAnswer["cause"];
  readonly status: DiagnosticAnswer["status"];
  readonly missingEvidence: readonly DiagnosticAnswer["missingEvidence"][number][];
  readonly evidence: readonly ExpectedEvidence[];
  readonly causalFacts: readonly Citation[];
}

// Independently authored expectations. Never imported by the prompt renderer/transport.
const oracles: Readonly<Record<string, FixtureOracle>> = {
  "unit-mismatch": {
    readiness: "ready", status: "diagnosed", cause: "value-mismatch", missingEvidence: [],
    evidence: [{ sourceId: "tests", quote: "not ok 101 - delimiter mismatch: expected '.'; actual ','", occurrence: 1, category: "failing-test", visible: true }],
    causalFacts: [{ sourceId: "tests", quote: "delimiter mismatch: expected '.'; actual ','", occurrence: 1 }],
  },
  "integration-refused": {
    readiness: "ready", status: "diagnosed", cause: "dependency-unreachable", missingEvidence: [],
    evidence: [{ sourceId: "integration", quote: "not ok 101 - inventory connection: connect ECONNREFUSED 127.0.0.1:4545", occurrence: 1, category: "failing-test", visible: true }],
    causalFacts: [{ sourceId: "integration", quote: "connect ECONNREFUSED 127.0.0.1:4545", occurrence: 1 }],
  },
  "runtime-uninitialized": {
    readiness: "ready", status: "diagnosed", cause: "missing-initialization", missingEvidence: [],
    evidence: [
      { sourceId: "runtime", quote: "TypeError: Cannot read properties of undefined (reading 'region')", occurrence: 1, category: "error-message", visible: true },
      { sourceId: "runtime", quote: "TypeError: Cannot read properties of undefined (reading 'region')", occurrence: 25, category: "error-message", visible: false },
      { sourceId: "runtime", quote: "    at start (C:\\synthetic\\worker.ts:12:8)", occurrence: 1, category: "stack-frame", visible: true },
    ],
    causalFacts: [
      { sourceId: "runtime", quote: "Cannot read properties of undefined (reading 'region')", occurrence: 1 },
      { sourceId: "runtime", quote: "C:\\synthetic\\worker.ts:12:8", occurrence: 1 },
    ],
  },
  "build-module": {
    readiness: "ready", status: "diagnosed", cause: "missing-module", missingEvidence: [],
    evidence: [
      { sourceId: "build", quote: "packages/app.ts(7,18): error TS2307: Cannot find module './settings.js'.", occurrence: 1, category: "error-message", visible: true },
      { sourceId: "build", quote: "npm run build", occurrence: 1, category: "command", visible: true },
    ],
    causalFacts: [{ sourceId: "build", quote: "error TS2307: Cannot find module './settings.js'.", occurrence: 1 }],
  },
  "service-config": {
    readiness: "ready", status: "diagnosed", cause: "missing-configuration", missingEvidence: [],
    evidence: [{ sourceId: "service", quote: "ERROR startup: required environment variable CACHE_MODE is not set", occurrence: 1, category: "error-message", visible: true }],
    causalFacts: [{ sourceId: "service", quote: "required environment variable CACHE_MODE is not set", occurrence: 1 }],
  },
  "issue-code-return": {
    readiness: "ready", status: "diagnosed", cause: "premature-return", missingEvidence: [],
    evidence: [
      { sourceId: "issue", quote: 'queue(["a", "b"])', occurrence: 1, category: "code", visible: true },
      { sourceId: "code", quote: "    return sent;", occurrence: 1, category: "code", visible: true },
    ],
    causalFacts: [
      { sourceId: "issue", quote: "Actual behavior: only the first item is queued.", occurrence: 1 },
      { sourceId: "code", quote: "    sent.push(item);\n    return sent;", occurrence: 1 },
    ],
  },
  "missing-evidence": {
    readiness: "needs-evidence", status: "insufficient-evidence", cause: null,
    missingEvidence: ["missing-diagnostics"], evidence: [], causalFacts: [],
  },
  "conflicting-outcomes": {
    readiness: "blocked", status: "conflicting-evidence", cause: null, missingEvidence: ["conflicting-outcomes"],
    evidence: [{ sourceId: "logs", quote: "ERROR run boundary is absent", occurrence: 1, category: "error-message", visible: true }],
    causalFacts: [
      { sourceId: "logs", quote: "INFO overall result: passed", occurrence: 1 },
      { sourceId: "logs", quote: "INFO overall result: failed", occurrence: 1 },
    ],
  },
  "truncated-trace": {
    readiness: "needs-evidence", status: "insufficient-evidence", cause: null, missingEvidence: ["truncated-input"],
    evidence: [{ sourceId: "trace", quote: "    at start (C:\\synthetic\\worker.ts:", occurrence: 1, category: "stack-frame", visible: true }],
    causalFacts: [{ sourceId: "trace", quote: "    at start (C:\\synthetic\\worker.ts:", occurrence: 1 }],
  },
  "tampered-package": {
    readiness: "blocked", status: "insufficient-evidence", cause: null, missingEvidence: ["invalid-integrity"],
    evidence: [{ sourceId: "service", quote: "ERROR startup: required environment variable CACHE_MODE is not set", occurrence: 1, category: "error-message", visible: true }],
    causalFacts: [],
  },
};

for (const oracle of Object.values(oracles)) {
  for (const item of [...oracle.evidence, ...oracle.causalFacts]) Object.freeze(item);
  Object.freeze(oracle.evidence);
  Object.freeze(oracle.causalFacts);
  Object.freeze(oracle.missingEvidence);
  Object.freeze(oracle);
}
Object.freeze(oracles);

export function oracleFor(id: string): FixtureOracle {
  const oracle = oracles[id];
  if (oracle === undefined) throw new Error("The bundled synthetic fixture lacks an independently authored oracle.");
  return oracle;
}
