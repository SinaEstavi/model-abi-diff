# model-abi-diff

[![CI](https://github.com/SinaEstavi/model-abi-diff/actions/workflows/ci.yml/badge.svg)](https://github.com/SinaEstavi/model-abi-diff/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/model-abi-diff.svg)](https://www.npmjs.com/package/model-abi-diff)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/runtime_deps-0-brightgreen.svg)](package.json)

**Porting structured outputs or MCP tool schemas between OpenAI, Anthropic, and Google Gemini? Half the failures fail fast with HTTP 400 (`REJECT`); the dangerous half return HTTP 200 and silently drop your schema constraints (`SILENT_STRIP`).**

`model-abi-diff` is an offline, zero-runtime-dependency static compatibility linter for JSON Schemas, MCP `tools/list` manifests, and LLM request configs across **6 API surfaces** and **64 version-pinned rules**, emitting ASCII matrices, Markdown, JSON, and **SARIF 2.1.0** for GitHub Code Scanning.

| Classification | What Happens at Runtime | Operational Risk |
| --- | --- | --- |
| `REJECT` | Request fails fast with **HTTP `400`** / schema compilation error (e.g. missing `additionalProperties: false`, `uniqueItems` or `contains` on strict OpenAI, numeric/array bounds or `oneOf` on raw Anthropic, unbounded required recursion, `thinking` + forced `tool_choice`, or removed Gemini `response_mime_type`). | Immediate outage during provider failover or SDK upgrade. |
| `SILENT_STRIP` | Provider accepts **HTTP `200`**, silently ignores constraints (e.g. `minLength` / `maxLength` on Anthropic and Gemini; `uniqueItems`, `minProperties`, `maxProperties`, `contains` on Gemini), and emits non-conforming payloads. | Silent validation drift in production pipelines. |
| `UNKNOWN` | Behavior varies by model snapshot, fine-tuned vs base models, Azure vs OpenAI endpoints, multi-turn setup, non-strict tool defaults, or safety-cap truncation (e.g. `default` on OpenAI, `minLength`/`pattern`/`format` on OpenAI, `minProperties`/`maxProperties` on Anthropic, `thinking + tools + output_config`, or bounded recursive `$ref` on Anthropic). | Requires verification against your pinned model snapshot. |

## Live Offline Output (`node dist/cli.js demo`)

Captured verbatim from `model-abi-diff v0.1.1` against the 3 bundled fixtures (`0` API keys, `<100ms`):

```text
$ node dist/cli.js demo
model-abi-diff v0.1.1
Notice: Diagnostics are version-pinned static compatibility heuristics derived from vendor documentation, not runtime guarantees. Always validate against pinned model snapshots and enforce critical constraints in application code.
Targets: openai-responses-strict, anthropic-messages-output-config, gemini-interactions-2026-05

=== Compatibility Matrix ===
+---------------------------------------------+------------------+--------------------+---------------------------+---------------------+
| Artifact                                    | Kind             | openai-responses   | anthropic-output          | gemini-interactions |
+---------------------------------------------+------------------+--------------------+---------------------------+---------------------+
| fixtures/mcp-tools-list.json                | mcp-tools-list   | REJECT(6) UNK(4)   | STRIP(1) UNK(7)           | STRIP(3)            |
| fixtures/multi-feature-request.json         | provider-request | REJECT(4) UNK(2)   | REJECT(2) STRIP(2) UNK(1) | REJECT(2) STRIP(2)  |
| fixtures/openai-ecommerce-order.schema.json | json-schema      | REJECT(1) UNK(6)   | REJECT(3) STRIP(3)        | STRIP(4)            |
| TOTAL (3 artifacts)                         | 6 schemas        | REJECT(11) UNK(12) | REJECT(5) STRIP(6) UNK(8) | REJECT(2) STRIP(9)  |
+---------------------------------------------+------------------+--------------------+---------------------------+---------------------+
Summary: REJECT=18  SILENT_STRIP=15  UNKNOWN=20  TOTAL=53
```

Notice what a single e-commerce schema (`fixtures/openai-ecommerce-order.schema.json`) exposes immediately:
- `/properties/tags/uniqueItems` -> `REJECT` (`OPENAI-RESP-008`, `ANTHROPIC-OUT-009`) on strict OpenAI & raw Anthropic, **but `SILENT_STRIP` (`GEMINI-INT-002`) on Gemini**.
- `/$defs/LineItem/properties/quantity/minimum` -> `REJECT` (`ANTHROPIC-OUT-009`) on raw Anthropic (unless an SDK relocates it into `description`), `UNKNOWN` (`OPENAI-RESP-009`) on OpenAI, and natively supported on Gemini Interactions.
- `/properties/order_id/minLength` -> `SILENT_STRIP` on both Anthropic (`ANTHROPIC-OUT-004`) and Gemini (`GEMINI-INT-002`), and `UNKNOWN` (`OPENAI-RESP-009`, unsupported on fine-tuned models) on OpenAI.

> **Honest Heuristics Notice:** `model-abi-diff` reports **version-pinned static compatibility heuristics** derived from vendor documentation and public API behavior reports, not runtime guarantees. Provider constrained-decoding engines evolve across snapshots; always verify against pinned model versions and enforce critical invariants in application code (e.g. Zod or Pydantic).

## Quickstart (Zero API Keys, 100% Offline)

Requires Node.js `>=22.13.0` (`0` runtime dependencies, `0` telemetry).

```bash
# Once v0.1.1 is published to npm (pending initial registry release):
npx model-abi-diff demo

# Run from source today:
git clone https://github.com/SinaEstavi/model-abi-diff.git
cd model-abi-diff
npm ci
npm run build
node dist/cli.js demo
```

## Rule Coverage (`64` Rules Across `6` API Surfaces)

All `64` rules carry an official HTTPS `sourceUrl` and `lastVerified` date (see [docs/RULE-EVIDENCE.md](docs/RULE-EVIDENCE.md) for rule-by-rule provenance and the `2026-12-24` correction notes for `10/64` OpenAI/Anthropic rules):

| Provider | API Surface (`--to`) | Rules | Verified Baseline | Highlighted Checks |
| --- | --- | ---: | --- | --- |
| **OpenAI** (`28`) | `openai-responses-strict` (`openai`) | `13` | `2026-12-08` (`3` corrected `2026-12-24`) | `additionalProperties: false`, all keys in `required`, object root, nesting `<= 10`, `$ref` siblings, `oneOf`/strict combinators, HTTP 400 limit keywords (`uniqueItems`, `minProperties`, `maxProperties`, `contains`/`minContains`/`maxContains`), `default` & `minLength`/`maxLength` advisories, size/enum limits (`5,000` props / `1,000` enums / `120k` chars) |
| **OpenAI** (`28`) | `openai-chat-strict` | `15` | `2026-12-08` (`3` corrected `2026-12-24`) | All Responses strict rules (non-strict Chat/MCP tools demote strict-only rules to `UNKNOWN` unless `--assume-strict`) + `reasoning` object rejection (`OPENAI-CHAT-012`) and reasoning + forced `tool_choice` / custom `temperature` conflict (`OPENAI-CHAT-013`) |
| **Anthropic** (`21`) | `anthropic-messages-output-config` (`anthropic`) | `11` | `2026-12-08` (`2` corrected `2026-12-24`) | `additionalProperties: false`, optional properties natively allowed, `output_config.format` envelope check, raw HTTP 400 limits (`minimum`, `maximum`, `multipleOf`, `minItems > 1`, `maxItems`, `uniqueItems`, `contains`, `oneOf`, conditionals), `minLength`/`maxLength` `SILENT_STRIP`, `minProperties`/`maxProperties` `UNKNOWN`, `thinking` + forced `tool_choice` rejection, bounded `$ref` & multi-turn advisories |
| **Anthropic** (`21`) | `anthropic-tools-strict` | `10` | `2026-12-08` (`2` corrected `2026-12-24`) | Strict tool definitions (`strict: true`); non-strict tools and MCP manifests demote strict-only checks to `UNKNOWN` unless `--assume-strict` |
| **Google Gemini** (`15`) | `gemini-interactions-2026-05` (`gemini`) | `9` | `2026-12-08` | `Api-Revision: 2026-05-20` envelope rules (`response_format`), verified `SILENT_STRIP` keywords (`minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`, `contains`/`minContains`/`maxContains` + snake_case), unbounded required `$ref` recursion (bounded recursion passes), state-machine complexity limits, Gemini 3/4 tools + structured output gate |
| **Google Gemini** (`15`) | `gemini-generate-content-legacy` | `6` | `2026-12-08` | Legacy `Schema` proto checks (`anyOf` siblings, type arrays, `$ref`/`$defs`, `prefixItems`, unbounded recursion, `SILENT_STRIP` keywords) |

Every surface also emits an explicit `*-TRUNCATED` `UNKNOWN` diagnostic if a hostile or cyclic schema hits DoS-hardening traversal safety caps (`MAX_LOGICAL_DEPTH=64`, `MAX_DFS_VISITS=20000`, `MAX_WALK_DEPTH=512`, `MAX_WALK_NODES=50000`).

## CLI Usage

> Running from a source checkout? Replace `model-abi-diff` with `node dist/cli.js` (or run `npm link`).

```bash
# Scan a directory migrating from OpenAI to Gemini and Anthropic
model-abi-diff scan ./schemas --from openai --to gemini,anthropic

# Scan all six supported API surfaces
model-abi-diff scan ./fixtures --to all

# Fail CI on both REJECT and SILENT_STRIP
model-abi-diff scan ./mcp-tools.json --to gemini-interactions-2026-05 --fail-on-silent-strip

# Enforce strict-only tool rules on MCP manifests / non-strict Chat & Anthropic tools
model-abi-diff scan ./mcp-tools.json --to openai-chat-strict,anthropic-tools-strict --assume-strict

# Emit SARIF 2.1.0 for GitHub Code Scanning
model-abi-diff scan ./schemas --to openai,anthropic,gemini --format sarif -o model-abi-diff.sarif

# Emit Markdown for PR summaries
model-abi-diff scan ./schemas --format markdown

# Check vendor rule provenance freshness (runs on weekly schedule in CI)
model-abi-diff check-rules --max-age-days 60
```

### Supported Input Formats (Auto-Detected)

1. **Standalone JSON Schemas** (Draft 7 / Draft 2020-12, including `$defs` / `definitions` and local `$ref`)
2. **MCP `tools/list` JSON manifests** (`{ "tools": [{ "name", "inputSchema", "outputSchema" }] }` and JSON-RPC `{ "result": { "tools": [...] } }`)
3. **Provider Request Config fixtures** (`model`, `tools`, `thinking`, `tool_choice`, `response_format`, `text.format`, `output_config`, `response_mime_type`, `response_schema`, `reasoning`, `reasoning_effort`)

### Exit Codes

| Exit Code | Meaning |
| --- | --- |
| `0` | Compatible (no `REJECT` findings; or all rules fresh in `check-rules`) |
| `1` | One or more `REJECT` findings (or `SILENT_STRIP` with `--fail-on-silent-strip`, `UNKNOWN` with `--fail-on-unknown`, or stale rule in `check-rules`) |
| `2` | CLI usage error, unreadable path, or invalid JSON |

## GitHub Action

```yaml
name: Model ABI Check
on: [pull_request]

permissions:
  contents: read
  security-events: write

jobs:
  abi-diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: SinaEstavi/model-abi-diff@v0.1.1
        with:
          paths: './schemas ./mcp/tools.json'
          from: openai
          to: openai,anthropic,gemini
          sarif-file: model-abi-diff.sarif
          upload-sarif: 'true'
          fail-on-silent-strip: 'false'
```

## Programmatic API

```ts
import {
  parseArtifactObject,
  scanArtifacts,
  resolveTargetSurfaces,
  formatSarif,
} from 'model-abi-diff';

const artifact = parseArtifactObject(mySchema, 'schemas/order.schema.json');
if (artifact) {
  const report = scanArtifacts([artifact], {
    targets: resolveTargetSurfaces('openai,anthropic,gemini'),
  });
  console.log(formatSarif(report));
}
```

### Browser / Edge-Safe Subpath Imports (Zero `node:*` Dependencies)

For browser or edge runtimes without `node:fs` / `node:path`, import the pure parser, rules, and reporter subpaths directly:

```ts
import { parseArtifactObject } from 'model-abi-diff/parse-object';
import { evaluateArtifact, resolveTargetSurfaces } from 'model-abi-diff/rules';

const artifact = parseArtifactObject(mySchema, 'order.schema.json');
if (artifact) {
  const report = evaluateArtifact(artifact, resolveTargetSurfaces('openai,anthropic,gemini'));
  console.log(report.diagnostics);
}
```

## Coding-Agent Verification Ecosystem

`model-abi-diff` is part of a composable, zero-dependency offline verification suite:

- **[`caserig`](https://github.com/SinaEstavi/caserig)** — mock-model coding-agent harness conformance suite (`$0` model cost).
- **[`mcp-replay-ci`](https://github.com/SinaEstavi/mcp-replay-ci)** — offline MCP cassette recorder, deterministic replayer, pre-disk secret redactor, and transport chaos verifier.
- **[`model-abi-diff`](https://github.com/SinaEstavi/model-abi-diff)** — cross-provider JSON Schema, MCP tool manifest, and request-config static ABI linter.

## Architecture Blueprint & Companion Research

![Cross-Provider Structured Output ABI Compatibility Blueprint](./docs/architecture-blueprint.webp)

- **Zero-Backend Browser JSON Schema & ABI Validator:** [sinaestavi.com/lab/tools/schema-validator/](https://sinaestavi.com/lab/tools/schema-validator/)
- **Interactive Lab Kit (Video, Slides, Quiz, Flashcards):** [sinaestavi.com/lab/model-abi-diff/](https://sinaestavi.com/lab/model-abi-diff/)
- **Canonical Systems Paper:** [*Cross-Provider Structured Output ABI Compatibility*](https://sinaestavi.com/lab/research/cross-provider-structured-output-abi/)
- **Architectural Deep Dive Podcast (EN / FA):** [English](https://sinaestavi.com/podcast/cross-provider-structured-output-abi/) · [Persian](https://sinaestavi.com/fa/podcast/cross-provider-structured-output-abi/)
- **Offline Architecture Briefing & Rule Provenance:** [`docs/architecture-study-guide.md`](./docs/architecture-study-guide.md) · [`docs/RULE-EVIDENCE.md`](./docs/RULE-EVIDENCE.md)
- **Machine-Readable Agent Discovery:** [`SKILL.md`](./SKILL.md) · [`agents.json`](./agents.json) · [`llms.txt`](./llms.txt)

## Security & Contributing

- Report vulnerabilities privately via [`SECURITY.md`](./SECURITY.md).
- See [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) for rule updates, synthetic test fixtures, and pull requests.

## License

MIT License. Copyright (c) 2026 Sina Estavi.
