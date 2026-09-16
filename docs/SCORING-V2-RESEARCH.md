# Scoring v2 Research Appendix

This appendix records support for design principles. It does not claim that the initial profile weights, quarter-step knots, caps, or verdict thresholds are empirically optimal.

| Claim label | Supported design claim | Source |
|---|---|---|
| Normative | Provenance should identify entities, activities, agents, derivations, generation/use, responsibility, and time. | W3C, [PROV-DM](https://www.w3.org/TR/2013/REC-prov-dm-20130430/) |
| Normative | Provenance validity can use deterministic normalization, uniqueness, ordering, typing, and impossibility constraints. | W3C, [PROV Constraints](https://www.w3.org/TR/2013/REC-prov-constraints-20130430/) |
| Methodological | Computational reproduction requires inputs, steps, methods, code, parameters, and analysis conditions. | National Academies, [Reproducibility and Replicability in Science](https://doi.org/10.17226/25303) |
| Normative | Functional software artifacts should be documented, complete, consistent, exercisable, and verified. | ACM, [Artifact Review and Badging 1.1](https://www.acm.org/publications/policies/artifact-review-and-badging-current) |
| Normative | Test outputs should be structured and tied to the test process rather than treated as unbound fragments. | ISO/IEC/IEEE 29119-3:2021, [official record](https://www.iso.org/standard/79429.html) |
| Normative | Secure development records scoped tests, results, triage, and remediation. | NIST SP 800-218, [DOI](https://doi.org/10.6028/NIST.SP.800-218) |
| Methodological | Test procedures, data, results, objective pass/fail decisions, and regression evidence support later review. | FDA, [General Principles of Software Validation](https://www.fda.gov/regulatory-information/search-fda-guidance-documents/general-principles-software-validation) |
| Normative | Build provenance identifies outputs by digest and supports authenticity validation. | OpenSSF, [SLSA Build Requirements v1.2](https://slsa.dev/spec/v1.2/build-requirements) |
| Normative | Authorized ordered steps and signed material/product/byproduct links support supply-chain conformance. | in-toto, [Specification v1.0](https://github.com/in-toto/specification/blob/117bb8e34aee9a7a6a5f6242b3e97c7c1391663a/in-toto-spec.md) |
| Methodological | Evidence, reference values, appraisal policy, appraisal result, and relying-party action are distinct layers. | RFC 9334, [DOI](https://doi.org/10.17487/RFC9334) |
| Methodological | Incident investigation should preserve action records, collected data, integrity, and provenance. | NIST SP 800-61 Rev. 3, [DOI](https://doi.org/10.6028/NIST.SP.800-61r3) |
| Methodological | Cross-system clocks need a common source and timestamps need normalization before chronology is inferred. | NIST SP 800-92, [DOI](https://doi.org/10.6028/NIST.SP.800-92) |
| Normative | Timestamps should identify unambiguous UTC-relative instants. | RFC 3339, [DOI](https://doi.org/10.17487/RFC3339) |
| Normative | Unknown or untrusted GenAI inputs need provenance/integrity checks, filtering, sanitization, and anomaly analysis. | NIST SP 800-218A, [DOI](https://doi.org/10.6028/NIST.SP.800-218A) |
| Normative | AI actions should be constrained; inputs validated; permissions least-privilege; adversarial inputs monitored. | NCSC/CISA/NSA et al., [Guidelines for Secure AI System Development](https://www.ncsc.gov.uk/collection/guidelines-secure-ai-system-development) |
| Normative | CI credentials, keys, PII, and proprietary data are protected pipeline assets. | NIST SP 800-204D, [DOI](https://doi.org/10.6028/NIST.SP.800-204D) |
| Empirical | Retrieved malicious content can redirect LLM-integrated applications and influence API decisions. | Greshake et al., [DOI](https://doi.org/10.1145/3605764.3623985) |
| Design inference | Evidence content remains data, never policy or tool authority; deterministic authorization stays outside the content channel. | Derived from NIST SP 800-218A, NCSC guidance, and Greshake et al. |
| Methodological | Weighted kappa gives partial credit according to a declared disagreement-weight matrix. | Cohen, [Weighted Kappa](https://doi.org/10.1037/h0026256) |
| Methodological | Krippendorff alpha supports multiple raters, missing ratings, and ordinal disagreement. | Hayes & Krippendorff, [DOI](https://doi.org/10.1080/19312450709336664) |
| Methodological | Kappa is sensitive to prevalence and rater bias; report agreement, marginals, and confusion data too. | Byrt, Bishop & Carlin, [DOI](https://doi.org/10.1016/0895-4356%2893%2990018-V) |
| Methodological | Ordinal labels have order without necessarily having equal spacing. | Cardoso & Sousa, [DOI](https://doi.org/10.1142/S0218001411009093) |
| Design inference | Do not use probability calibration metrics such as Brier score or ECE for this deterministic nonprobabilistic score. | Derived from Gneiting & Raftery, [DOI](https://doi.org/10.1198/016214506000001437) |
| Empirical | Random cross-validation can underestimate error when structured dependence crosses folds. | Roberts et al., [DOI](https://doi.org/10.1111/ecog.02881) |
| Empirical | Tuning and reporting on the same folds creates optimistic estimates; use nested validation. | Varma & Simon, [DOI](https://doi.org/10.1186/1471-2105-7-91) |
| Methodological | Forward-time evaluation trains only on observations preceding the evaluated observation. | Hyndman & Athanasopoulos, [time-series cross-validation](https://otexts.com/fpp3/tscv.html) |
| Methodological | Bootstrap resampling estimates uncertainty without requiring a simple analytic interval. | Efron, [DOI](https://doi.org/10.1214/aos/1176344552) |
| Methodological | Clustered observations should be resampled at the deployment cluster level. | Field & Welsh, [DOI](https://doi.org/10.1111/j.1467-9868.2007.00593.x) |
| Methodological | Order-restricted estimates can pool adjacent violations to enforce monotonicity. | Ayer et al., [DOI](https://doi.org/10.1214/aoms/1177728423) |
| Methodological | Explicit linear constraints can guarantee selected monotonic feature directions. | Gupta et al., [JMLR](https://jmlr.org/papers/v17/15-243.html) |
| Methodological | A reject option creates an explicit error-versus-rejection tradeoff. | Chow, [DOI](https://doi.org/10.1109/TIT.1970.1054406) |
| Methodological | Risk must be reported with coverage because low risk can be obtained through excessive abstention. | El-Yaniv & Wiener, [JMLR](https://jmlr.org/papers/v11/el-yaniv10a.html) |
