import type {
  EvidenceCoverageV2ParameterId,
  EvidenceCoverageV2ParameterResult,
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import type { EvidenceCoverageV2MandatoryGate } from "./gates/index.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./parameters/types.js";

export interface EvidenceCoverageV2ProfileParameter {
  readonly id: EvidenceCoverageV2ParameterId;
  readonly weight: number;
  readonly applicability: "required" | "optional";
}

export interface EvidenceCoverageV2ProfileDefinition {
  readonly id: EvidenceCoverageV2Workflow;
  readonly parameters: readonly EvidenceCoverageV2ProfileParameter[];
  readonly thresholds: {
    readonly sufficient: number;
    readonly partial: number;
  };
  readonly mandatoryGates: readonly EvidenceCoverageV2MandatoryGate[];
  capVerdict?(
    assessment: NormalizedEvidenceCoverageV2Assessment,
    parameters: ReadonlyMap<string, EvidenceCoverageV2ParameterResult>,
    verdict: "insufficient" | "partial" | "sufficient",
  ): "insufficient" | "partial" | "sufficient";
}

export class EvidenceCoverageV2RegistryError extends Error {
  override readonly name = "EvidenceCoverageV2RegistryError";
}

function fail(message: string): never {
  throw new EvidenceCoverageV2RegistryError(message);
}

function sealedParameter(
  definition: EvidenceCoverageV2ParameterStrategy,
): EvidenceCoverageV2ParameterStrategy {
  const profiles = Object.freeze(Object.fromEntries(
    Object.entries(definition.profiles).map(([workflow, configuration]) => [
      workflow,
      configuration === undefined ? undefined : Object.freeze({ ...configuration }),
    ]),
  ));
  return Object.freeze({
    id: definition.id,
    label: definition.label,
    definition: definition.definition,
    profiles,
    evaluate: definition.evaluate,
    score: definition.score,
  });
}

function sealedGate(gate: EvidenceCoverageV2MandatoryGate): EvidenceCoverageV2MandatoryGate {
  return Object.freeze({
    id: gate.id,
    label: gate.label,
    evaluate: gate.evaluate,
  });
}

function sealedProfile(
  definition: EvidenceCoverageV2ProfileDefinition,
): EvidenceCoverageV2ProfileDefinition {
  return Object.freeze({
    id: definition.id,
    parameters: Object.freeze(
      definition.parameters.map((parameter) => Object.freeze({ ...parameter })),
    ),
    thresholds: Object.freeze({ ...definition.thresholds }),
    mandatoryGates: Object.freeze(definition.mandatoryGates.map(sealedGate)),
    ...(definition.capVerdict === undefined ? {} : { capVerdict: definition.capVerdict }),
  });
}

export class EvidenceCoverageV2Registry {
  readonly #parameters = new Map<EvidenceCoverageV2ParameterId, EvidenceCoverageV2ParameterStrategy>();
  readonly #profiles = new Map<EvidenceCoverageV2Workflow, EvidenceCoverageV2ProfileDefinition>();
  #sealed = false;

  seal(): this {
    this.#sealed = true;
    return this;
  }

  registerParameter(definition: EvidenceCoverageV2ParameterStrategy): this {
    if (this.#sealed) {
      fail("This evidence-coverage registry is sealed.");
    }
    if (this.#parameters.has(definition.id)) {
      fail(`Duplicate evidence-coverage parameter "${definition.id}".`);
    }
    if (definition.label.trim().length === 0 || definition.definition.trim().length === 0
      || typeof definition.evaluate !== "function" || typeof definition.score !== "function") {
      fail(`Evidence-coverage parameter "${definition.id}" requires metadata, evaluation, and scoring.`);
    }
    const configurations = Object.values(definition.profiles);
    if (configurations.length === 0 || configurations.some((configuration) =>
      configuration === undefined || !Number.isInteger(configuration.weight)
      || configuration.weight <= 0 || configuration.weight > 100)) {
      fail(`Evidence-coverage parameter "${definition.id}" requires valid profile weights.`);
    }
    this.#parameters.set(definition.id, sealedParameter(definition));
    return this;
  }

  registerProfile(definition: EvidenceCoverageV2ProfileDefinition): this {
    if (this.#sealed) {
      fail("This evidence-coverage registry is sealed.");
    }
    if (this.#profiles.has(definition.id)) {
      fail(`Duplicate evidence-coverage profile "${definition.id}".`);
    }
    if (definition.parameters.length === 0) {
      fail(`Evidence-coverage profile "${definition.id}" must contain parameters.`);
    }
    const ids = new Set<EvidenceCoverageV2ParameterId>();
    let total = 0;
    for (const parameter of definition.parameters) {
      const strategy = this.#parameters.get(parameter.id);
      if (strategy === undefined) {
        fail(`Evidence-coverage profile "${definition.id}" references unknown parameter "${parameter.id}".`);
      }
      if (ids.has(parameter.id)) {
        fail(`Evidence-coverage profile "${definition.id}" references parameter "${parameter.id}" more than once.`);
      }
      if (!Number.isInteger(parameter.weight) || parameter.weight <= 0 || parameter.weight > 100) {
        fail(`Evidence-coverage profile "${definition.id}" has an invalid weight for "${parameter.id}".`);
      }
      const declared = strategy.profiles[definition.id];
      if (declared === undefined || declared.weight !== parameter.weight
        || declared.applicability !== parameter.applicability) {
        fail(`Evidence-coverage profile "${definition.id}" must use parameter "${parameter.id}"'s declared policy.`);
      }
      ids.add(parameter.id);
      total += parameter.weight;
    }
    if (total !== 100) {
      fail(`Evidence-coverage profile "${definition.id}" weights must total 100.`);
    }
    const { sufficient, partial } = definition.thresholds;
    if (!Number.isInteger(sufficient) || !Number.isInteger(partial)
      || sufficient < 1 || sufficient > 100 || partial < 0 || partial >= sufficient) {
      fail(`Evidence-coverage profile "${definition.id}" has invalid thresholds.`);
    }
    const gateIds = definition.mandatoryGates.map(({ id }) => id);
    if (new Set(gateIds).size !== gateIds.length) {
      fail(`Evidence-coverage profile "${definition.id}" has duplicate mandatory-gate IDs.`);
    }
    if (definition.mandatoryGates.some((gate) =>
      gate.id.trim().length === 0 || gate.label.trim().length === 0
      || typeof gate.evaluate !== "function")) {
      fail(`Evidence-coverage profile "${definition.id}" has an invalid mandatory gate.`);
    }
    this.#profiles.set(definition.id, sealedProfile(definition));
    return this;
  }

  parameter(id: EvidenceCoverageV2ParameterId): EvidenceCoverageV2ParameterStrategy {
    return this.#parameters.get(id) ?? fail(`Unknown evidence-coverage parameter "${id}".`);
  }

  profile(id: EvidenceCoverageV2Workflow): EvidenceCoverageV2ProfileDefinition {
    return this.#profiles.get(id) ?? fail(`Unknown evidence-coverage profile "${id}".`);
  }
}
