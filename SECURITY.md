# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` (latest) | Yes |
| Earlier snapshots | No — upgrade to latest release |

## Reporting a Vulnerability

**Do NOT open a public GitHub issue, PR, or discussion for suspected security vulnerabilities.**

1. Preferred: use **GitHub Private Vulnerability Reporting** via the repository's **Security -> Advisories -> Report a vulnerability** tab.
2. Fallback: email `hello@sinaestavi.com` with subject `[SECURITY] model-abi-diff` containing only a minimal synthetic reproduction (never real credentials, private schemas, or customer data).

We acknowledge reports within `72` hours and coordinate disclosure before publishing a fix and regression test.

## Security Guarantees & Trust Boundary

- **Offline by default:** zero runtime dependencies, zero telemetry, zero update pings, and zero outbound network calls.
- **DoS-hardened untrusted-schema parsing:** traversal enforces bounded physical depth (`512`), node count (`50,000`), logical DFS depth (`64`), DFS visits (`20,000`), and escape-proof step budgets (`4,096` / `32,768`), emitting explicit `*-TRUNCATED` `UNKNOWN` diagnostics instead of hanging or failing silently.
- **Prototype-pollution & output amplification defenses:** schema keyword lookups and local `$ref` resolution use own-property checks (`Object.hasOwn`), and diagnostic value previews are length-bounded and UTF-16-safe.
- **Fail-closed posture:** unreadable paths, malformed JSON, and CLI usage errors return exit code `2` rather than silently passing.
- **No runtime provider guarantees:** diagnostics are version-pinned static heuristics; see `README.md` ("Honest Heuristics Notice") and `docs/RULE-EVIDENCE.md`.
