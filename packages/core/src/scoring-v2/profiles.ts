import { z } from "zod";
import {
  CriterionApplicabilitySchema,
  CriterionIdSchema,
  PROFILE_SPEC_VERSION,
  SCORING_PROFILE_CONFIG,
  ScoringProfileSchema,
  WeightBasisPointsSchema,
  hashScoringSpec,
} from "./contracts.js";
import type { CriterionId, ScoringProfile } from "./contracts.js";

const ProfileCriterionWeightSchema = z.strictObject({
  criterion: CriterionIdSchema,
  weightBps: WeightBasisPointsSchema,
  applicability: CriterionApplicabilitySchema,
});

export const ScoringProfileSpecSchema = z.strictObject({
  version: z.literal(PROFILE_SPEC_VERSION),
  profile: ScoringProfileSchema,
  criteria: z.array(ProfileCriterionWeightSchema).length(CriterionIdSchema.options.length),
}).superRefine((profile, context) => {
  const ids = profile.criteria.map((criterion) => criterion.criterion);
  if (new Set(ids).size !== CriterionIdSchema.options.length
    || CriterionIdSchema.options.some((criterion) => !ids.includes(criterion))) {
    context.addIssue({ code: "custom", path: ["criteria"], message: "Every criterion must appear exactly once." });
  }
  const total = profile.criteria.reduce((sum, criterion) => sum + criterion.weightBps, 0);
  if (total !== 10_000) {
    context.addIssue({ code: "custom", path: ["criteria"], message: "Profile weights must sum to exactly 10,000 basis points." });
  }
  profile.criteria.forEach((criterion, index) => {
    if ((criterion.weightBps === 0) !== (criterion.applicability === "not-applicable")) {
      context.addIssue({
        code: "custom",
        path: ["criteria", index, "applicability"],
        message: "Only zero-weight criteria may be predeclared not applicable.",
      });
    }
  });
});
export type ScoringProfileSpec = z.infer<typeof ScoringProfileSpecSchema>;

const CRITERIA = CriterionIdSchema.options;

function profile(
  profileName: ScoringProfile,
  weights: readonly number[],
  optional: readonly CriterionId[],
): ScoringProfileSpec {
  return ScoringProfileSpecSchema.parse({
    version: PROFILE_SPEC_VERSION,
    profile: profileName,
    criteria: CRITERIA.map((criterion, index) => {
      const weightBps = (weights[index] ?? -1) * 100;
      return {
        criterion,
        weightBps,
        applicability: weightBps === 0 ? "not-applicable" : optional.includes(criterion) ? "optional" : "required",
      };
    }),
  });
}

const PROFILES: Readonly<Record<ScoringProfile, ScoringProfileSpec>> = Object.freeze({
  "test-failure": profile("test-failure", SCORING_PROFILE_CONFIG["test-failure"].weights, SCORING_PROFILE_CONFIG["test-failure"].optional),
  "runtime-exception": profile("runtime-exception", SCORING_PROFILE_CONFIG["runtime-exception"].weights, SCORING_PROFILE_CONFIG["runtime-exception"].optional),
  "build-ci-failure": profile("build-ci-failure", SCORING_PROFILE_CONFIG["build-ci-failure"].weights, SCORING_PROFILE_CONFIG["build-ci-failure"].optional),
  "operational-incident": profile("operational-incident", SCORING_PROFILE_CONFIG["operational-incident"].weights, SCORING_PROFILE_CONFIG["operational-incident"].optional),
  "source-diff-review": profile("source-diff-review", SCORING_PROFILE_CONFIG["source-diff-review"].weights, SCORING_PROFILE_CONFIG["source-diff-review"].optional),
  "implementation-request": profile("implementation-request", SCORING_PROFILE_CONFIG["implementation-request"].weights, SCORING_PROFILE_CONFIG["implementation-request"].optional),
  explanation: profile("explanation", SCORING_PROFILE_CONFIG.explanation.weights, SCORING_PROFILE_CONFIG.explanation.optional),
  "continue-work-handoff": profile("continue-work-handoff", SCORING_PROFILE_CONFIG["continue-work-handoff"].weights, SCORING_PROFILE_CONFIG["continue-work-handoff"].optional),
});

export function getScoringProfile(profileName: ScoringProfile): ScoringProfileSpec {
  return PROFILES[profileName];
}

export function scoringProfileHash(profileName: ScoringProfile): string {
  return hashScoringSpec(getScoringProfile(profileName));
}

export function allScoringProfiles(): readonly ScoringProfileSpec[] {
  return ScoringProfileSchema.options.map((profileName) => getScoringProfile(profileName));
}

export function weightFor(profileSpec: ScoringProfileSpec, criterion: CriterionId): number {
  return profileSpec.criteria.find((entry) => entry.criterion === criterion)?.weightBps ?? 0;
}
