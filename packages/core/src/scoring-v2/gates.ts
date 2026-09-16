import {
  CapSignalsSchema,
  HardGateSignalsSchema,
  hardGateFindingsForSignals,
  scoreCapsForSignals,
} from "./contracts.js";
import type {
  AppliedCap,
  CapSignals,
  HardGateFinding,
  HardGateSignals,
  ScoringProfile,
} from "./contracts.js";

export function evaluateHardGates(input: HardGateSignals): HardGateFinding[] {
  return hardGateFindingsForSignals(HardGateSignalsSchema.parse(input));
}

export function evaluateScoreCaps(input: {
  profile: ScoringProfile;
  currentValidation: boolean;
  capSignals: CapSignals;
  hardGateSignals: HardGateSignals;
}): AppliedCap[] {
  return scoreCapsForSignals({
    profile: input.profile,
    currentValidation: input.currentValidation,
    capSignals: CapSignalsSchema.parse(input.capSignals),
    hardGateSignals: HardGateSignalsSchema.parse(input.hardGateSignals),
  });
}
