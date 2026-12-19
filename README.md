# model-abi-diff

Offline static compatibility linter for JSON Schemas, MCP `tools/list` manifests, and LLM request configs across **OpenAI**, **Anthropic**, and **Google Gemini** APIs.

- **Zero runtime dependencies** (Node.js `>=22.13`, strict TypeScript ESM)
- **100% offline, zero API keys, zero telemetry**
- **Three distinct diagnostic classes:** `REJECT`, `SILENT_STRIP`, and `UNKNOWN`
- **Explicit rule provenance + staleness CI gate:** every rule carries an official vendor documentation URL and `lastVerified` date checked by `model-abi-diff check-rules --max-age-days 60`
- **CI-native output:** ASCII compatibility matrix, Markdown, JSON, and **SARIF 2.1.0** for GitHub Code Scanning

> **Honest Heuristics Notice:** `model-abi-diff` reports **version-pinned static compatibility heuristics** derived from vendor documentation, not runtime guarantees. Provider constrained-decoding engines evolve across snapshots; always verify against pinned model versions and enforce critical invariants in application code (e.g. Zod or Pydantic).

## Why This Exists

When migrating structured outputs or MCP tool schemas between OpenAI, Anthropic, and Google Gemini, failures fall into three very different operational categories:

| Classification | What Happens at Runtime | Operational Risk |
| --- | --- | --- |
| `REJECT` | Request fails fast with HTTP `400` / schema compilation error (e.g. missing `additionalProperties: false`, unbounded required recursion, `thinking` + forced `tool_choice`, or removed `response_mime_type`). | Immediate outage during provider failover or SDK upgrade. |
| `SILENT_STRIP` | Provider or adapter accepts HTTP `200`, silently drops constraints (e.g. `minLength`, `maxLength`, `uniqueItems`, `minProperties`, `contains` on Gemini), and emits non-conforming payloads. | Silent validation drift in production pipelines. |
| `UNKNOWN` | Behavior varies by model snapshot, multi-turn setup, non-strict tool defaults, safety-cap truncation, or undocumented keyword coverage (e.g. non-standard `format`, `thinking` + `tools` + `output_config`, bounded recursive `$ref` on Anthropic, or strict-only checks on non-strict Chat/Anthropic/MCP tools). | Requires explicit verification against a pinned snapshot. |

## Quickstart (60-Second Offline Demo)

Build and run from source against the three bundled fixtures (an OpenAI strict e-commerce schema, an MCP `tools/list` manifest with bounded recursive `$ref`, and a multi-feature `thinking + tools + output_config` request) with zero API keys:

```bash
git clone https://github.com/SinaEstavi/model-abi-diff.git
cd model-abi-diff
npm ci
npm run build
node dist/cli.js demo
```

> **npm package note:** `npx model-abi-diff demo` activates automatically once `v0.1.0` is published to npm.

## CLI Usage

### Scan files or directories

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
```

### Supported Target Surfaces (`--to`)

| Shorthand / Surface ID | Provider | Target API Surface |
| --- | --- | --- |
| `openai` / `openai-responses-strict` | OpenAI | Responses API strict Structured Outputs & tools |
| `openai-chat-strict` | OpenAI | Chat Completions strict mode & reasoning/tool checks |
| `anthropic` / `anthropic-messages-output-config` | Anthropic | Messages API `output_config.format` (`type: "json_schema"`) |
| `anthropic-tools-strict` | Anthropic | Strict tool definitions (`strict: true`) |
| `gemini` / `gemini-interactions-2026-05` | Google Gemini | Interactions API (`Api-Revision: 2026-05-20`) |
| `gemini-generate-content-legacy` | Google Gemini | Legacy `generateContent` `Schema` proto checks |
| `all` | All | Runs all six surfaces above |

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

### Rule Freshness Check (Anti-Rot CI Gate)

Every rule in `src/rules/` carries `sourceUrl` and `lastVerified` (summarized with official vendor documentation provenance in [docs/RULE-EVIDENCE.md](docs/RULE-EVIDENCE.md)). Run `check-rules` in CI so documentation-derived rules cannot silently go stale:

```bash
model-abi-diff check-rules --max-age-days 60
```

## Provider Coverage Highlights (Verified 2026-12-08)

Full rule provenance and verified vendor constraints are documented in [docs/RULE-EVIDENCE.md](docs/RULE-EVIDENCE.md). Static heuristics are conservative approximations — if recursion/complexity analysis hits internal safety caps (`MAX_LOGICAL_DEPTH=64` or `MAX_DFS_VISITS=20000`), an explicit `*-TRUNCATED` `UNKNOWN` diagnostic is emitted instead of failing silently.

- **OpenAI (`openai-responses-strict`, `openai-chat-strict`):**
  - `REJECT`: missing `additionalProperties: false`, object properties omitted from or extra in `required`, non-object root schema, `default`, `oneOf`, unsupported strict combinators/conditionals (`allOf`, `not`, `patternProperties`, `if`/`then`/`else`, `dependentRequired`, `propertyNames`), nesting depth `> 10`, `$ref` with sibling keywords (allowing `$schema`/`$defs`/`definitions` on root), non-OpenAI output envelopes (`output_config`, `response_mime_type`, `response_schema`), and Chat Completions `reasoning` object / incompatible reasoning + forced `tool_choice` or custom `temperature`.
  - Non-strict tool handling: `openai-responses-strict` and explicit `response_format` keep strict checks active as `REJECT`; on `openai-chat-strict` (where tools default to `strict: false`), tool schemas and MCP `tools/list` manifests without `"strict": true` demote strict-only checks to `UNKNOWN` unless `--assume-strict` is passed.
  - `SILENT_STRIP` / `UNKNOWN`: `minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`; snapshot nuances on `pattern`, `format`, `minimum`, `maximum`, `multipleOf`; official Structured Outputs size limits (`> 5,000` total properties, `> 1,000` total enum values, `> 120,000` total string chars, and `> 15,000` combined string chars for any single `> 250`-value string enum); `*-TRUNCATED` safety cap.
- **Anthropic (`anthropic-messages-output-config`, `anthropic-tools-strict`):**
  - `REJECT`: missing `additionalProperties: false`, undeclared keys in `required` (optional properties omitted from `required` are natively supported and pass cleanly), unsupported strict keywords (`not`, `patternProperties`, `if`/`then`/`else`, `dependentRequired`, `propertyNames`), compiled grammar complexity / branching / unbounded recursion limits, `thinking` + forced `tool_choice` (`any` / `required` / `tool`), non-Anthropic output format envelopes (`response_format`, `text.format`, `response_mime_type`, `response_schema`).
  - Non-strict tool handling: explicit `output_config.format` keeps strict checks active as `REJECT`; tool schemas and MCP `tools/list` manifests without `"strict": true` demote strict-only checks to `UNKNOWN` unless `--assume-strict` is passed.
  - `SILENT_STRIP` / `UNKNOWN`: grammar-unenforced constraints (`minLength`, `maxLength`, `minimum`, `maximum`, `multipleOf`, `minItems > 1`, `maxItems`, `minProperties`, `maxProperties`, `uniqueItems`), bounded recursive `$ref` advisory (`ANTHROPIC-*-010`), `thinking + tools + output_config` multi-turn warning, non-ASCII escaping advisory, `*-TRUNCATED` safety cap.
- **Google Gemini (`gemini-interactions-2026-05`, `gemini-generate-content-legacy`):**
  - `REJECT`: May 2026 (`Api-Revision: 2026-05-20`) removed `response_mime_type` / `response_schema` / `generation_config.image_config` / bare-object or malformed `response_format` / OpenAI `text.format` on `gemini-interactions-2026-05`, unbounded required recursion (`$ref` through required fields or arrays with `minItems > 0`), state-machine complexity limits (`minItems`/`maxItems` duplication, property-name state budget, enum size), tools + structured outputs on pre-Gemini-3 model IDs, and legacy `generateContent` `anyOf` siblings / type arrays / `$ref` / `prefixItems`.
  - `SILENT_STRIP`: verified auto-stripped keywords (`minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`, `contains`, `minContains`, `maxContains` and snake_case variants).
  - Documented as supported on `gemini-interactions-2026-05`: object or polymorphic array `response_format`, bounded recursive `$ref`/`$defs` (optional, nullable, `const: null`, or empty-array escape), `type: ["string", "null"]`, `minItems`, `maxItems`, `minimum`, `maximum`, `prefixItems`, `format` (`date-time`, `date`, `time`), `enum`, and `additionalProperties`.
  - `UNKNOWN`: unrecognized/missing model ID when combining tools + structured output; undocumented string `format` values; undocumented conditional/dynamic JSON Schema keywords (`patternProperties`, `if`/`then`/`else`, `not`, `dependentRequired`, `propertyNames`); `*-TRUNCATED` safety cap.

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
      - uses: SinaEstavi/model-abi-diff@v0.1.0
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

For browser or edge runtimes without `node:fs` / `node:path`, import the pure parser and evaluator subpaths directly:

```ts
import { parseArtifactObject } from 'model-abi-diff/parse-object';
import { evaluateArtifact, resolveTargetSurfaces } from 'model-abi-diff/rules';

const artifact = parseArtifactObject(mySchema, 'order.schema.json');
if (artifact) {
  const report = evaluateArtifact(artifact, resolveTargetSurfaces('openai,anthropic,gemini'));
  console.log(report.diagnostics);
}
```

## Architecture Blueprint & Companion Research

![Cross-Provider Structured Output ABI Compatibility Blueprint](./docs/architecture-blueprint.webp)

- **Zero-Backend Browser JSON Schema & ABI Validator:** [sinaestavi.com/lab/tools/schema-validator/](https://sinaestavi.com/lab/tools/schema-validator/)
- **Interactive Lab Kit (6:06 Video w/ 5-Lang Captions, 14-Slide PDF, 12-Question Quiz, 18 Flashcards):** [sinaestavi.com/lab/model-abi-diff/](https://sinaestavi.com/lab/model-abi-diff/)
- **Canonical Systems Paper:** [*Cross-Provider Structured Output ABI Compatibility*](https://sinaestavi.com/lab/research/cross-provider-structured-output-abi/)
- **32-Minute Architectural Deep Dive Podcast (EN):** [sinaestavi.com/podcast/cross-provider-structured-output-abi/](https://sinaestavi.com/podcast/cross-provider-structured-output-abi/) · **Persian Deep Dive (FA):** [sinaestavi.com/fa/podcast/cross-provider-structured-output-abi/](https://sinaestavi.com/fa/podcast/cross-provider-structured-output-abi/)
- **Offline Architecture Briefing & Rule Provenance:** [`docs/architecture-study-guide.md`](./docs/architecture-study-guide.md) · [`docs/RULE-EVIDENCE.md`](./docs/RULE-EVIDENCE.md)
- **Machine-Readable Agent Skill:** [`SKILL.md`](./SKILL.md) (hosted copy: [sinaestavi.com/lab/skills/model-abi-diff.md](https://sinaestavi.com/lab/skills/model-abi-diff.md))

## License

MIT License. Copyright (c) 2026 Sina Estavi.
