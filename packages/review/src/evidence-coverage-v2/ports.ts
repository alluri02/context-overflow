import type {
  EvidenceCoverageV2DependencyAvailability,
  EvidenceCoverageV2SourceRevisionStatus,
  SourceRange,
} from "@context-overflow/core";

export interface RunIdentity {
  readonly provider: string;
  readonly repository: string | null;
  readonly ref: string | null;
  readonly sha: string | null;
  readonly workflow: string | null;
  readonly runId: string | null;
  readonly attempt: string | null;
  readonly job: string | null;
  readonly capturedAt: string | null;
}

export interface RunIdentityInput {
  readonly request: string | null;
  readonly sources: readonly {
    readonly sourceId: string;
    readonly name: string;
    readonly content: string;
  }[];
}

export interface RunIdentityProvider {
  readonly id: string;
  readonly version: string;
  parse(input: RunIdentityInput, signal: AbortSignal): Promise<RunIdentity | null>;
}

export interface PrimarySourceResolution {
  readonly failureId: string;
  readonly candidates: number;
  readonly sourcePath: string;
  readonly symbol: string | null;
  readonly range: SourceRange | null;
  readonly sourceHash: string;
  readonly revisionStatus: EvidenceCoverageV2SourceRevisionStatus;
  readonly readable: boolean;
  readonly inspectable: boolean;
  readonly resolutionComplete: boolean;
  readonly diagnosticEvidenceIds: readonly string[];
  readonly authorizationScopeDigest: string;
}

export interface PrimarySourceResolverInput {
  readonly failureId: string;
  readonly sourceId: string;
  readonly messages: readonly string[];
  readonly frames: readonly string[];
  readonly diagnosticEvidenceIds: readonly string[];
  readonly runIdentity: RunIdentity | null;
}

export interface PrimarySourceResolverPort {
  readonly id: string;
  readonly version: string;
  resolve(
    input: PrimarySourceResolverInput,
    signal: AbortSignal,
  ): Promise<PrimarySourceResolution | null>;
}

export interface DependencyResolution {
  readonly availability: EvidenceCoverageV2DependencyAvailability;
  readonly relevantDependencies: readonly string[];
  readonly resolvedDependencies: readonly string[];
  readonly missingNoncriticalDependencies: readonly string[];
  readonly missingCriticalDependencies: readonly string[];
  readonly authorizationScopeDigest: string;
}

export interface DependencyResolverInput {
  readonly workflow: "bug-fix";
  readonly primarySources: readonly PrimarySourceResolution[];
}

export interface DependencyResolverPort {
  readonly id: string;
  readonly version: string;
  resolve(
    input: DependencyResolverInput,
    signal: AbortSignal,
  ): Promise<DependencyResolution | null>;
}

export interface EvidenceRetrievalCapabilityInput {
  readonly caseHandle: string;
  readonly evidenceId: string;
  readonly retrievalHandle: string;
}

export interface EvidenceRetrievalCapability {
  readonly id: string;
  readonly version: string;
  canRetrieve(
    input: EvidenceRetrievalCapabilityInput,
    signal: AbortSignal,
  ): Promise<boolean>;
}

export interface EvidenceCoverageV2Ports {
  readonly runIdentityProviders?: readonly RunIdentityProvider[];
  readonly primarySourceResolver?: PrimarySourceResolverPort;
  readonly dependencyResolver?: DependencyResolverPort;
  readonly retrievalCapability?: EvidenceRetrievalCapability;
}
