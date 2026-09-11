export const SCENARIO_VERSION = "settlement-red-herring-v1";

export interface ScenarioArtifact {
  readonly id: string;
  readonly filename: string;
  readonly text: string;
}

export interface RecordedAnswer {
  readonly side: "raw-dump" | "prepared-case";
  readonly recordingSource: string;
  readonly verdict: "wrong" | "correct";
  readonly claim: string;
  readonly citations: readonly string[];
  readonly text: string;
}

export interface DemoScenario {
  readonly version: string;
  readonly question: string;
  readonly dump: ScenarioArtifact;
  readonly tests: ScenarioArtifact;
  readonly missing: ScenarioArtifact;
  readonly trueCause: string;
  readonly redHerring: string;
  readonly recorded: readonly RecordedAnswer[];
}

const HEADER = [
  "==== checkout-worker 4.11.2 (settlement) ====",
  "host=pay-worker-07  region=westus2  pid=4118  dotnet=8.0.14",
  "log level=DEBUG  rotation=size:64MiB  retained=2",
  "",
].join("\n");

// A loud, harmless failure early in the run. It resolves successfully three lines
// later, which is exactly why a model reading the head of the dump blames it.
const RED_HERRING = [
  "2026-02-11T03:02:07.113Z WARN  [checkout-worker] rate-quote call failed: System.Net.Http.HttpRequestException: Response status code does not indicate success: 503 (Service Unavailable). Retrying 1/3.",
  "2026-02-11T03:02:07.884Z ERROR [checkout-worker] configuration key 'payments.legacyRounding' is deprecated and will be removed in 5.0.0",
  "2026-02-11T03:02:08.221Z WARN  [checkout-worker] rate-quote call failed: System.Net.Http.HttpRequestException: Response status code does not indicate success: 503 (Service Unavailable). Retrying 2/3.",
  "2026-02-11T03:02:08.907Z WARN  [checkout-worker] rate-quote call failed: System.Net.Http.HttpRequestException: Response status code does not indicate success: 503 (Service Unavailable). Retrying 3/3.",
  "2026-02-11T03:02:09.640Z INFO  [checkout-worker] rate-quote call succeeded after 3 attempts; cached for 300s",
  "",
].join("\n");

// The true cause, ~8,000 lines later, under a chain marker whose inner exception
// was rotated out of this file. The file that holds it is named but not supplied.
const FAILURE = [
  "2026-02-11T03:14:39.502Z WARN  [checkout-worker] locale override es-MX applied to batch 88213 from tenant profile",
  "2026-02-11T03:14:40.118Z WARN  [checkout-worker] inner exception detail written to /var/log/payments/settlement-inner-8f2c1.txt (not included in this bundle)",
  "2026-02-11T03:14:41.774Z ERROR [checkout-worker] Unhandled exception while settling batch 88213",
  "System.InvalidOperationException: Failed to settle batch 88213.",
  "   at Payments.Settlement.BatchSettler.Settle(Int64 batchId) in /src/Payments.Settlement/BatchSettler.cs:line 214",
  "   at Payments.Worker.CheckoutWorker.RunAsync(CancellationToken token) in /src/Payments.Worker/CheckoutWorker.cs:line 96",
  " ---> [inner exception elided by log rotation at 2026-02-11T03:14:41Z]",
  "   --- End of inner exception stack trace ---",
  "2026-02-11T03:14:41.902Z ERROR [checkout-worker] batch 88213 abandoned; 0 of 128 items settled",
  "",
].join("\n");

const PROBE = "      health probe ok: db=ok cache=ok queue=ok depth=0 lag=0ms";

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function stamp(second: number, millisecond: number): string {
  const total = 3 * 3600 + 2 * 60 + 10 + second;
  return `2026-02-11T${pad(Math.floor(total / 3600), 2)}:${pad(Math.floor(total / 60) % 60, 2)}:${pad(total % 60, 2)}.${pad(millisecond, 3)}Z`;
}

// Deterministic bulk: long identical probe runs interleaved with varying settlement
// lines, so reduction has real repetition to collapse and real uniqueness to keep.
function bulk(targetBytes: number): string {
  const parts: string[] = [];
  let bytes = 0;
  let batch = 87_000;
  let second = 0;
  while (bytes < targetBytes) {
    const settled = `${stamp(second, (batch * 7) % 1000)} INFO  [checkout-worker] settled batch ${batch} in ${11 + (batch % 37)}ms; ${64 + (batch % 65)} items; ledger ok\n`;
    parts.push(settled);
    bytes += settled.length;
    const run = 12 + (batch % 29);
    for (let index = 0; index < run && bytes < targetBytes; index += 1) {
      parts.push(`${PROBE}\n`);
      bytes += PROBE.length + 1;
    }
    batch += 1;
    second = (second + 1) % 740;
  }
  return parts.join("");
}

const DUMP_TEXT = `${HEADER}${RED_HERRING}${bulk(712_000)}${FAILURE}`;

// The CI artifact that arrives with the bug: a recognized family, so it is reducible,
// unlike the mixed-family worker log. It states the symptom and never the cause.
const TESTS_TEXT = [
  "TAP version 13",
  "1..121",
  ...Array.from({ length: 120 }, (_, index) => `ok ${index + 1} - settlement suite case ${index + 1}`),
  "not ok 121 - settlement: parses the tenant rate table under a locale override",
  "",
].join("\n");

const MISSING_TEXT = [
  "# settlement-inner-8f2c1.txt",
  "# captured by the settlement worker when the outer exception was rethrown",
  "",
  "System.FormatException: Input string 'MX$ 1.234,56' was not in a correct format.",
  "   at System.Number.ThrowOverflowOrFormatException(ParsingStatus status, TypeCode type)",
  "   at System.Number.ParseDecimal(ReadOnlySpan`1 value, NumberStyles styles, NumberFormatInfo info)",
  "   at Payments.Settlement.RateTable.Parse(String raw) in /src/Payments.Settlement/RateTable.cs:line 87",
  "   at Payments.Settlement.BatchSettler.Settle(Int64 batchId) in /src/Payments.Settlement/BatchSettler.cs:line 214",
  "",
  "tenant locale: es-MX  culture used by RateTable.Parse: InvariantCulture",
  "Command: dotnet run --project src/Payments.Settlement -- --batch 88213 --locale es-MX",
  "",
].join("\n");

const RECORDED: readonly RecordedAnswer[] = Object.freeze([
  Object.freeze({
    side: "raw-dump",
    recordingSource: "authored transcript of a frontier-model answer over the complete unprepared dump; replayed offline, not a live call",
    verdict: "wrong",
    claim: "Transient 503 responses from the rate-quote dependency, worsened by the deprecated payments.legacyRounding key.",
    citations: Object.freeze([]),
    text: [
      "Root cause: the checkout worker could not reach the rate-quote service.",
      "The log shows System.Net.Http.HttpRequestException with status 503 (Service",
      "Unavailable) repeatedly at 03:02, alongside an ERROR about the deprecated",
      "configuration key 'payments.legacyRounding'. The settlement batch failed",
      "because the rate quote was unavailable and the legacy rounding path was used.",
      "Fix: add a circuit breaker around the rate-quote client and migrate off",
      "payments.legacyRounding before 5.0.0.",
    ].join("\n"),
  }),
  Object.freeze({
    side: "prepared-case",
    recordingSource: "authored transcript of the same frontier model over the prepared case; replayed offline, not a live call",
    verdict: "correct",
    claim: "RateTable.Parse parses the rate with InvariantCulture while the batch runs under the es-MX locale, so 'MX$ 1.234,56' raises System.FormatException and the batch is abandoned.",
    citations: Object.freeze(["exception-type", "stack-frame", "path", "command"]),
    text: [
      "Root cause: System.FormatException inside Payments.Settlement.RateTable.Parse.",
      "Batch 88213 ran under the es-MX locale override, but RateTable.Parse used the",
      "invariant culture, so the rate string 'MX$ 1.234,56' failed to parse. That",
      "inner failure was rethrown as System.InvalidOperationException by",
      "BatchSettler.Settle, which is the only exception visible in the rotated log.",
      "The 503 responses at 03:02 recovered on the third attempt and are unrelated.",
      "Fix: parse with the batch's culture in /src/Payments.Settlement/RateTable.cs:87.",
    ].join("\n"),
  }),
]);

export const DEMO_SCENARIO: DemoScenario = Object.freeze({
  version: SCENARIO_VERSION,
  question: "Diagnose why settlement batch 88213 failed. Do not infer an unobserved cause.",
  dump: Object.freeze({ id: "worker", filename: "worker.log", text: DUMP_TEXT }),
  tests: Object.freeze({ id: "tests", filename: "settlement-tests.tap", text: TESTS_TEXT }),
  missing: Object.freeze({ id: "inner", filename: "settlement-inner-8f2c1.txt", text: MISSING_TEXT }),
  trueCause: "RateTable.Parse uses InvariantCulture for an es-MX batch, raising System.FormatException.",
  redHerring: "Transient 503 responses from the rate-quote dependency, which recovered on the third attempt.",
  recorded: RECORDED,
});

export function demoScenario(): DemoScenario {
  return DEMO_SCENARIO;
}
