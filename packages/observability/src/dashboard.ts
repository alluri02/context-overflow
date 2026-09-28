import type { ContextAssessment } from "@context-overflow/core";
import type { AuditEvidenceCoverage } from "./contracts.js";
import type { AuditModelSelection } from "./model-selection.js";

export type AuditRunMode = "interactive" | "offline-eval" | "live-eval" | "simulated-test";
export type AuditModeFilter = AuditRunMode | "all";
export type AuditFlow = "automatic-paste" | "configured-review" | "cli" | "evaluation";
export type OfferState = "accepted" | "rejected" | "cancelled" | "invalidated" | "pending";
export type ContextClassification = ContextAssessment["classification"];
export type ContextSignalId = ContextAssessment["signals"][number]["id"];
export type MissingEvidenceStatus = ContextAssessment["missingOrIncompleteEvidence"][number]["status"];
export type CoverageWorkflow = AuditEvidenceCoverage["workflow"];
export type CoverageVerdict = AuditEvidenceCoverage["verdict"];
export type CoverageAction = AuditEvidenceCoverage["action"];
export type CoverageParameterStatus = AuditEvidenceCoverage["parameters"][number]["status"];

export interface AuditIssue {
  code: string;
  severity: "warning" | "error";
  sessionId: string | null;
  workflowId: string | null;
  message: string;
}

export interface AuditMetrics {
  sessions: number;
  workflows: number;
  assessments: number;
  suggestions: number;
  acceptances: number;
  acceptedContexts: number;
  originalTokens: number;
  finalTokens: number;
  reducedTokens: number;
  reductionPercent: number | null;
  acceptanceRate: number | null;
  rejected: number;
  cancelled: number;
  invalidated: number;
  pending: number;
  evidenceUpdates: number;
  submissions: number;
  submitted: number;
  failedSubmissions: number;
  cancelledSubmissions: number;
  unknownSubmissions: number;
  preparationLatency: { p50Ms: number | null; p95Ms: number | null; samples: number };
  gates: { allow: number; caution: number; deny: number };
  excludedWorkflows: number;
}

export interface AuditAssessmentMetrics {
  workflows: number;
  averageIntentConfidence: number | null;
  classifications: { classification: ContextClassification; count: number }[];
  signals: { id: ContextSignalId; hits: number; workflows: number }[];
  missingEvidence: { requirement: string; status: MissingEvidenceStatus; count: number }[];
}

export interface AuditEvidenceCoverageParameterMetric {
  id: string;
  assessments: number;
  satisfied: number;
  partial: number;
  absent: number;
  conflicting: number;
  notApplicable: number;
  averageEarnedPercent: number | null;
}

export interface AuditEvidenceCoverageMetrics {
  /** Preparations that recorded an Evidence Coverage v2 report. */
  assessments: number;
  /** Preparations whose report produced a score; an invalid report has none. */
  scored: number;
  /** Preparations that carry no Evidence Coverage report at all. */
  unscored: number;
  averageCoverage: number | null;
  acceptedAverageCoverage: number | null;
  verdicts: { sufficient: number; partial: number; insufficient: number; invalid: number };
  actions: { proceed: number; caution: number; block: number };
  workflows: { workflow: CoverageWorkflow; count: number }[];
  conflicted: number;
  truncatedEvidenceSets: number;
  integrityFailures: number;
  /** Workflows whose last scored revision beat, matched or fell below its first. */
  improvedWorkflows: number;
  unchangedWorkflows: number;
  regressedWorkflows: number;
  averageCoverageGain: number | null;
  parameters: AuditEvidenceCoverageParameterMetric[];
  failedGates: { id: string; count: number }[];
  /** Write gates that recorded the exact Evidence Coverage report they enforced. */
  gates: { evaluated: number; explained: number; allow: number; caution: number; deny: number };
}

export interface AuditEvidenceCoverageView {
  workflow: CoverageWorkflow;
  status: AuditEvidenceCoverage["status"];
  coverage: number | null;
  verdict: CoverageVerdict;
  action: CoverageAction;
  hasConflicts: boolean;
  thresholds: { sufficient: number; partial: number };
  evaluatedEvidence: number;
  totalEvidence: number;
  evidenceTruncated: boolean;
  parameters: {
    id: string;
    status: CoverageParameterStatus;
    normalizedWeight: number;
    earnedPoints: number;
    conflict: boolean;
  }[];
  failedGateIds: string[];
  reportDigest: string;
}

export interface AuditModelSelectionMetrics {
  assessments: number;
  ready: number;
  unavailable: number;
  recommendations: number;
  keepCurrent: number;
  gatherEvidence: number;
  decisions: { accepted: number; rejected: number; unconfirmed: number; unavailable: number; pending: number };
}

export interface AuditTrendPoint {
  date: string;
  sessions: number;
  suggestions: number;
  acceptances: number;
  originalTokens: number;
  finalTokens: number;
  reducedTokens: number;
}

export interface AuditReason {
  code: string;
  count: number;
}

export interface AuditSessionSummary {
  id: string;
  title: string;
  startedAt: string;
  lastObservedAt: string;
  host: string;
  platform: string;
  appVersion: string;
  runMode: AuditRunMode;
  flows: AuditFlow[];
  status: "ended" | "unclosed" | "partial" | "invalid";
  latestAssessment: {
    classification: ContextClassification;
    intentConfidence: number;
    reducedPercent: number;
    signalHits: number;
    missingEvidence: number;
  } | null;
  latestEvidenceCoverage: {
    workflow: CoverageWorkflow;
    coverage: number | null;
    verdict: CoverageVerdict;
    action: CoverageAction;
    failedGates: number;
  } | null;
  latestModelSelection: {
    status: AuditModelSelection["status"];
    action: AuditModelSelection["action"];
    currentModelId: string | null;
    recommendedModelId: string | null;
    decision: "pending" | "accepted" | "rejected" | "unconfirmed" | "unavailable";
  } | null;
  eventCount: number;
  issueCount: number;
  metrics: AuditMetrics;
}

export interface AuditPreparationView {
  id: string;
  workflowId: string;
  revision: number;
  previousId: string | null;
  trigger: string;
  occurredAt: string;
  originalTokens: number;
  finalTokens: number;
  reducedTokens: number;
  reducedPercent: number;
  contributesToSavings: boolean;
  sourceCount: number;
  classification: ContextClassification;
  intentConfidence: number;
  reason: string;
  reasonTruncated: boolean;
  signals: Array<ContextAssessment["signals"][number] & { outcome: NonNullable<ContextAssessment["signals"][number]["outcome"]> }>;
  missingOrIncompleteEvidence: Array<Pick<
    ContextAssessment["missingOrIncompleteEvidence"][number],
    "findingId" | "detectorId" | "requirement" | "status" | "description" | "suggestedNextEvidence"
  > & { detailsTruncated: boolean }>;
  evidenceCoverage: AuditEvidenceCoverageView | null;
  pipeline: {
    assessmentDigest: string;
    projectionDigest: string;
    projectionKind: string;
    classifierVersion: string;
    analysisVersion: string;
    reductionPolicyVersion: string;
  };
}

export interface AuditOfferView {
  id: string;
  workflowId: string;
  preparationId: string;
  presentedAt: string;
  decidedAt: string | null;
  state: OfferState;
  valid: boolean;
  acceptanceKind: string | null;
  surface: string;
}

export interface AuditModelSelectionView extends AuditModelSelection {
  adviceId: string;
  workflowId: string;
  preparationId: string;
  assessedAt: string;
  decisionAt: string | null;
  choice: "accept" | "reject" | null;
  decision: "pending" | "accepted" | "rejected" | "unconfirmed" | "unavailable";
  observedCurrentModelId: string | null;
}

export interface AuditTimelineEvent {
  id: string;
  type: string;
  timestamp: string;
  producer: string;
  workflowId: string | null;
  preparationId: string | null;
  suggestionId: string | null;
  attemptId: string | null;
  title: string;
  description: string;
  tone: "neutral" | "positive" | "warning" | "negative";
  details: { label: string; value: string }[];
}

export interface AuditDashboardData {
  schemaVersion: 1;
  metricDefinitionVersion: "context-overflow-metrics-v4";
  generatedAt: string;
  asOf: string;
  counting: { basis: "context-assessment-v1"; method: "estimate" };
  source: { kind: "local-files"; readOnly: true; label: string };
  availableModes: { mode: AuditRunMode; sessions: number }[];
  filters: {
    mode: AuditModeFilter;
    from: string | null;
    to: string | null;
    fromTime: string | null;
    toTime: string | null;
  };
  metrics: AuditMetrics;
  assessment: AuditAssessmentMetrics;
  evidenceCoverage: AuditEvidenceCoverageMetrics;
  modelSelection: AuditModelSelectionMetrics;
  sessions: AuditSessionSummary[];
  trend: AuditTrendPoint[];
  reasons: AuditReason[];
  quality: {
    status: "complete" | "partial" | "empty" | "unavailable";
    totalSessions: number;
    includedSessions: number;
    unclosedSessions: number;
    affectedSessions: number;
    totalRecords: number;
    validRecords: number;
    duplicateEvents: number;
    excludedWorkflows: number;
    issues: AuditIssue[];
  };
}

export interface AuditSessionDetail {
  session: AuditSessionSummary;
  preparations: AuditPreparationView[];
  offers: AuditOfferView[];
  modelSelections: AuditModelSelectionView[];
  timeline: {
    events: AuditTimelineEvent[];
    total: number;
    offset: number;
    nextOffset: number | null;
  };
  issues: AuditIssue[];
}
