import { z } from "zod";
import type { SufficiencyReport } from "./sufficiency.js";

export const MissingFactSchema = z.strictObject({
  id: z.string().regex(/^missing:\d+$/),
  kind: z.enum(["source-reference", "assertion-value", "deployment-environment", "evidence-requirement"]),
  reference: z.string().nullable(),
  requirementId: z.string().nullable(),
  finding: z.string().min(1),
  readOnlyRequest: z.enum(["retrieve-exact-source", "inspect-configured-metadata"]),
});

export const MissingFactsReportSchema = z.strictObject({
  method: z.literal("cq06-missing-facts-v1"),
  facts: z.array(MissingFactSchema).max(32),
  prohibitedActions: z.array(z.enum(["rerun-command", "invent-query", "dump-unbounded-context"])).length(3),
});

export type MissingFact = z.infer<typeof MissingFactSchema>;
export type MissingFactsReport = z.infer<typeof MissingFactsReportSchema>;

export function deriveMissingFacts(report: SufficiencyReport): MissingFactsReport {
  const facts: MissingFact[] = [];
  for (const reference of report.namedButAbsent) {
    facts.push({
      id: `missing:${facts.length + 1}`, kind: "source-reference", reference: reference.reference,
      requirementId: null, finding: `The failure names ${reference.reference}, but that exact source is not supplied.`,
      readOnlyRequest: "retrieve-exact-source",
    });
  }
  for (const requirement of report.requirements) {
    if (requirement.status === "present") continue;
    const guidance = `${requirement.finding} ${requirement.nextAction ?? ""}`;
    const assertionValue = /expected|received|actual|assertion/i.test(guidance);
    const deploymentEnvironment = requirement.id === "reproduction" && /environment|runtime|deployment/i.test(guidance);
    facts.push({
      id: `missing:${facts.length + 1}`,
      kind: assertionValue ? "assertion-value" : deploymentEnvironment ? "deployment-environment" : "evidence-requirement",
      reference: null,
      requirementId: requirement.id, finding: requirement.finding,
      readOnlyRequest: requirement.id === "implicated-source" ? "retrieve-exact-source" : "inspect-configured-metadata",
    });
  }
  return MissingFactsReportSchema.parse({
    method: "cq06-missing-facts-v1", facts: facts.slice(0, 32),
    prohibitedActions: ["rerun-command", "invent-query", "dump-unbounded-context"],
  });
}