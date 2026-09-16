import { z } from "zod";
import {
  CriterionApplicabilitySchema,
  CriterionIdSchema,
  ScoringProfileSchema,
  WeightBasisPointsSchema,
  hashScoringSpec,
} from "./contracts.js";
import type { CriterionId, ScoringProfile } from "./contracts.js";

export const PROFILE_SPEC_VERSION = "developer-workflow-profile-priors-v2.0.0";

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
  "test-failure": profile("test-failure", [10, 18, 10, 18, 14, 10, 10, 5, 5, 0], ["N", "T"]),
  "runtime-exception": profile("runtime-exception", [8, 22, 12, 15, 14, 14, 5, 4, 6, 0], ["V", "N", "T"]),
  "build-ci-failure": profile("build-ci-failure", [8, 20, 14, 14, 12, 14, 10, 3, 5, 0], ["N", "T"]),
  "operational-incident": profile("operational-incident", [8, 18, 10, 8, 10, 20, 8, 5, 8, 5], ["V", "N", "T", "H"]),
  "source-diff-review": profile("source-diff-review", [14, 18, 14, 2, 18, 2, 14, 4, 12, 2], ["R", "E", "N", "H"]),
  "implementation-request": profile("implementation-request", [20, 8, 10, 4, 18, 6, 16, 5, 10, 3], ["D", "R", "E", "N", "H"]),
  explanation: profile("explanation", [16, 22, 16, 2, 12, 4, 4, 10, 12, 2], ["R", "E", "V", "N", "H"]),
  "continue-work-handoff": profile("continue-work-handoff", [12, 8, 14, 8, 10, 6, 12, 5, 7, 18], ["D", "R", "C", "E", "N", "T"]),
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
