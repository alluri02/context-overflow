export class IntegrityError extends Error {
  override readonly name = "IntegrityError";
  readonly code: "invalid-root" | "invalid-package" | "case-mismatch" | "evidence-coverage" | "source-coverage" | "stored-content" | "transformation-provenance" | "unsupported-tokenizer" | "unknown-retrieval";

  constructor(code: IntegrityError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

export class PreparationLimitError extends Error {
  override readonly name = "PreparationLimitError";
  readonly code: "line-limit" | "transformation-limit" | "payload-limit" | "record-limit";

  constructor(code: PreparationLimitError["code"], message: string) {
    super(`${message} No partial package was produced. Use smaller, explicitly identified sources or batches.`);
    this.code = code;
  }
}
