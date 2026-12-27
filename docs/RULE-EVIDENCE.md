# Rule Provenance & Verification Evidence

> **Honest Heuristics Notice:** Every rule in `model-abi-diff` is a **version-pinned static compatibility heuristic** derived from official vendor documentation, not a runtime guarantee. Provider constrained-decoding engines evolve across model snapshots and SDK releases; always test against pinned model versions and enforce critical invariants in application code.

All rules carry `sourceUrl` and `lastVerified` metadata enforced in CI via:

```bash
model-abi-diff check-rules --max-age-days 60
```

## Summary of Strictness & Default Semantics

| Surface | Default Tool Strictness | Structured Output Envelope | Behavior When `strict` Is Omitted on Tools / MCP Manifests |
| --- | --- | --- | --- |
| `openai-responses-strict` | `strict: true` (Responses API default) | `text.format` (`type: "json_schema"`) | Enforced as `REJECT` (unless explicitly `strict: false`) |
| `openai-chat-strict` | `strict: false` (Chat Completions default) | `response_format` (`type: "json_schema"`) | Strict-only tool checks demoted to `UNKNOWN` unless `strict: true` or `--assume-strict`; explicit `response_format` stays `REJECT` |
| `anthropic-messages-output-config` | Non-strict (tools require explicit `strict: true`) | `output_config.format` (`type: "json_schema"`) | Explicit `output_config.format` stays `REJECT`; tool schemas without `strict: true` (and MCP manifests) demote strict-only checks to `UNKNOWN` unless `--assume-strict` |
| `anthropic-tools-strict` | Non-strict (tools require explicit `strict: true`) | `output_config.format` / standalone schema | Tool schemas without `strict: true` (and MCP manifests) demote strict-only checks to `UNKNOWN` unless `--assume-strict` |
| `gemini-interactions-2026-05` | Constrained decoding via JSON Schema | `response_format: { type: "text", mime_type: "application/json", schema }` (or polymorphic array) | Enforces `Api-Revision: 2026-05-20` envelope rules, unbounded recursion, state limits, and `SILENT_STRIP` keywords |
| `gemini-generate-content-legacy` | Legacy `Schema` proto | `response_schema` + `response_mime_type` | Rejects legacy proto incompatibilities (`anyOf` siblings, type arrays, `$ref`, `prefixItems`) |

---

## 1. OpenAI (`openai-responses-strict`, `openai-chat-strict`)

- **Model family:** `gpt-4o / gpt-5 / o-series` (reasoning rules: `o1 / o3 / o4-mini / gpt-5`)
- **Primary official documentation:**
  - Structured Outputs: https://platform.openai.com/docs/guides/structured-outputs
  - Structured Outputs Nesting & Size Limits: https://developers.openai.com/api/docs/guides/structured-outputs#objects-have-limitations-on-nesting-depth-and-size
  - Function Calling: https://platform.openai.com/docs/guides/function-calling
  - Reasoning Models: https://platform.openai.com/docs/guides/reasoning
- **Last verified:** `2026-12-08` (`2026-12-24` for the 6 corrected OpenAI limit & `"default"` rules: `OPENAI-{RESP,CHAT}-{004,008,009}`)

| Rule Family | Class | Official Vendor Doc URL | Verified Constraint | Last Verified |
| --- | --- | --- | --- | --- |
| `OPENAI-RESP-001` / `OPENAI-CHAT-001` | `REJECT` (`UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`) | https://platform.openai.com/docs/guides/structured-outputs | Strict mode requires `"additionalProperties": false` on every object node; dynamic map schemas are rejected. | `2026-12-08` |
| `OPENAI-RESP-002` / `OPENAI-CHAT-002` | `REJECT` (missing keys demoted to `UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`; undeclared `required` keys stay `REJECT`) | https://platform.openai.com/docs/guides/structured-outputs | Strict mode requires every key in `"properties"` to appear in `"required"` (optional fields must be modeled as nullable unions) and rejects undeclared keys in `"required"`. | `2026-12-08` |
| `OPENAI-RESP-003` / `OPENAI-CHAT-003` | `REJECT` | https://platform.openai.com/docs/guides/structured-outputs | Root schema must resolve to `"type": "object"` (local `$ref` chains resolving to an object root are permitted). | `2026-12-08` |
| `OPENAI-RESP-004` / `OPENAI-CHAT-004` | `UNKNOWN` *(corrected from `REJECT` in `v0.1.1`)* | https://platform.openai.com/docs/guides/structured-outputs | OpenAI Structured Outputs documentation does not mention `"default"`. OpenAI's own API has been observed accepting it while Azure OpenAI has been reported refusing it; since strict mode requires every field in output, defaults never apply. | `2026-12-24` |
| `OPENAI-RESP-005` / `OPENAI-CHAT-005` | `REJECT` (`UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`) | https://platform.openai.com/docs/guides/structured-outputs | `"oneOf"` is not supported in strict mode (use `"anyOf"` instead). | `2026-12-08` |
| `OPENAI-RESP-006` / `OPENAI-CHAT-006` | `REJECT` (`UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`) | https://developers.openai.com/api/docs/guides/structured-outputs#objects-have-limitations-on-nesting-depth-and-size | **Official OpenAI Structured Outputs nesting limit:** maximum **10 nesting levels** of objects/arrays. | `2026-12-08` |
| `OPENAI-RESP-007` / `OPENAI-CHAT-007` | `REJECT` (`UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`) | https://platform.openai.com/docs/guides/structured-outputs | `"$ref"` nodes cannot carry sibling keywords (except `$schema`, `$defs`, `definitions` on the root node). | `2026-12-08` |
| `OPENAI-RESP-008` / `OPENAI-CHAT-008` | `REJECT` (`UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`) *(corrected from `SILENT_STRIP` in `v0.1.1`)* | https://platform.openai.com/docs/guides/structured-outputs | Unsupported limit keywords (`minProperties`, `maxProperties`, `uniqueItems`, `contains`, `minContains`, `maxContains`) are rejected with HTTP `400` ("keyword is not supported for strict schemas") rather than silently stripped. | `2026-12-24` |
| `OPENAI-RESP-009` / `OPENAI-CHAT-009` | `UNKNOWN` *(expanded to include `minLength`/`maxLength` in `v0.1.1`)* | https://platform.openai.com/docs/guides/structured-outputs | Documented constraint keywords (`minLength`, `maxLength`, `pattern`, `format`, `minimum`, `maximum`, `multipleOf`) are supported on standard models, not supported for fine-tuned models, and vary across model snapshots. | `2026-12-24` |
| `OPENAI-RESP-011` / `OPENAI-CHAT-011` | `UNKNOWN` | https://developers.openai.com/api/docs/guides/structured-outputs#objects-have-limitations-on-nesting-depth-and-size | **Official OpenAI Structured Outputs size limits:** up to **5,000 total object properties**, up to **1,000 total enum values**, up to **120,000 total string characters** across property names, definition names, enum values, and const values, and for any **single string enum with > 250 values**, at most **15,000 combined string characters**. | `2026-12-08` |
| `OPENAI-CHAT-012` | `REJECT` | https://platform.openai.com/docs/guides/reasoning | Nested `"reasoning"` object belongs to the Responses API and is rejected on Chat Completions (use top-level `"reasoning_effort"`). | `2026-12-08` |
| `OPENAI-CHAT-013` | `REJECT` | https://platform.openai.com/docs/guides/function-calling | Chat Completions reasoning configuration combined with forced `"tool_choice"` or non-default `"temperature"` causes API rejection. | `2026-12-08` |
| `OPENAI-RESP-014` / `OPENAI-CHAT-014` | `REJECT` (`UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`) | https://platform.openai.com/docs/guides/structured-outputs | Strict mode does not support `allOf`, `not`, `patternProperties`, `if`/`then`/`else`, `dependentRequired`, `dependentSchemas`, or `propertyNames`. | `2026-12-08` |
| `OPENAI-RESP-015` / `OPENAI-CHAT-015` | `REJECT` | https://platform.openai.com/docs/guides/structured-outputs | Cross-provider structured output keys (`output_config`, `response_mime_type`, `response_schema`) are unknown top-level parameters rejected by OpenAI APIs. | `2026-12-08` |
| `OPENAI-RESP-TRUNCATED` / `OPENAI-CHAT-TRUNCATED` | `UNKNOWN` | https://platform.openai.com/docs/guides/structured-outputs | Emitted whenever static DFS hits safety caps (`MAX_LOGICAL_DEPTH=64` or `MAX_DFS_VISITS=20000`) so incomplete analysis never fails silently. | `2026-12-08` |

---

## 2. Anthropic (`anthropic-messages-output-config`, `anthropic-tools-strict`)

- **Model family:** `claude-4+` (Structured Outputs launched with Claude 4 series)
- **Primary official documentation:**
  - Structured Outputs: https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs
  - Tool Use: https://docs.anthropic.com/en/docs/build-with-claude/tool-use/implement-tool-use
  - Extended Thinking: https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking
- **Last verified:** `2026-12-08` (`2026-12-24` for the 4 corrected Anthropic limit rules: `ANTHROPIC-{OUT,TOOL}-{004,009}`)

| Rule Family | Class | Official Vendor Doc URL | Verified Constraint | Last Verified |
| --- | --- | --- | --- | --- |
| `ANTHROPIC-OUT-001` / `ANTHROPIC-TOOL-001` | `REJECT` (`UNKNOWN` on non-strict tools/MCP without `--assume-strict`) | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | `output_config.format` and strict tools (`strict: true`) require explicit `"additionalProperties": false` on object schema nodes. | `2026-12-08` |
| `ANTHROPIC-OUT-002` / `ANTHROPIC-TOOL-002` | `REJECT` | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | **Anthropic natively allows optional properties** (declared properties omitted from `"required"` PASS cleanly). Only invalid schemas where `"required"` references a key not declared in `"properties"` are rejected. | `2026-12-08` |
| `ANTHROPIC-OUT-003` / `ANTHROPIC-TOOL-003` | `REJECT` (`UNKNOWN` on non-strict tools/MCP without `--assume-strict`) | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | Conservative compiled-grammar complexity heuristic (unbounded `$ref` cycles, high union branching, large enum + union combinations, or high complexity score) warning of `"Schema is too complex"` / `"compiled grammar is too large"`. | `2026-12-08` |
| `ANTHROPIC-OUT-004` / `ANTHROPIC-TOOL-004` | `SILENT_STRIP` (`minLength`, `maxLength`); `UNKNOWN` (`minProperties`, `maxProperties`) *(narrowed & split in `v0.1.1`)* | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | `minLength` and `maxLength` are accepted by the API but not enforced by constrained decoding (`SILENT_STRIP`). `minProperties` and `maxProperties` are not documented (`UNKNOWN`). Number/array limits (`minimum`, `maximum`, `multipleOf`, `minItems > 1`, `maxItems`, `uniqueItems`, etc.) moved to `ANTHROPIC-*-009` (`REJECT` on raw requests). | `2026-12-24` |
| `ANTHROPIC-OUT-005` / `ANTHROPIC-TOOL-005` | `REJECT` | https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking | Extended thinking (`"thinking"` enabled) cannot be combined with forced `"tool_choice"` (`"any"`, `"required"`, or a specific `"tool"`). | `2026-12-08` |
| `ANTHROPIC-OUT-006` / `ANTHROPIC-TOOL-006` | `UNKNOWN` | https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking | Combining `"thinking"` + `"tools"` + `"output_config"` requires preserving unmodified thinking blocks across multi-turn tool calls and exhibits snapshot-dependent edge cases. | `2026-12-08` |
| `ANTHROPIC-OUT-007` / `ANTHROPIC-TOOL-007` | `UNKNOWN` | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | Non-ASCII characters in tool names, property keys, enum literals, `const` strings, or regex patterns carry unicode-escaping/tokenizer edge-case risk. | `2026-12-08` |
| `ANTHROPIC-OUT-008` | `REJECT` | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | Request uses non-Anthropic structured output fields (`response_format`, `text.format`, `response_mime_type`, `response_schema`) instead of `"output_config": { "format": { "type": "json_schema", "schema": ... } }`. | `2026-12-08` |
| `ANTHROPIC-OUT-009` / `ANTHROPIC-TOOL-009` | `REJECT` (`UNKNOWN` on non-strict tools/MCP without `--assume-strict`) *(expanded with numeric/array/oneOf limits in `v0.1.1`)* | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | Unsupported strict schema keywords returning HTTP `400` on raw requests (SDK helpers often relocate numeric/array bounds into `"description"`): `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `minItems > 1` (only `0` and `1` are supported), `maxItems`, `uniqueItems`, `contains`, `minContains`, `maxContains`, `oneOf`, `not`, `patternProperties`, `if`/`then`/`else`, `dependentRequired`, `dependentSchemas`, `propertyNames`. | `2026-12-24` |
| `ANTHROPIC-OUT-010` / `ANTHROPIC-TOOL-010` | `UNKNOWN` | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | Bounded recursive `$ref` cycles are flagged because Anthropic documents recursive schemas as restricted/unsupported in constrained decoding. | `2026-12-08` |
| `ANTHROPIC-OUT-TRUNCATED` / `ANTHROPIC-TOOL-TRUNCATED` | `UNKNOWN` | https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs | Emitted whenever static DFS hits safety caps (`MAX_LOGICAL_DEPTH=64` or `MAX_DFS_VISITS=20000`). | `2026-12-08` |

---

## 3. Google Gemini (`gemini-interactions-2026-05`, `gemini-generate-content-legacy`)

- **Model family:** `gemini-3 / gemini-4` (Interactions API); `gemini-2.0 / gemini-2.5` (legacy `generateContent`)
- **Primary official documentation:**
  - Structured Outputs: https://ai.google.dev/gemini-api/docs/structured-output
  - Interactions API Breaking Changes (May 2026 / `Api-Revision: 2026-05-20`): https://ai.google.dev/gemini-api/docs/interactions-breaking-changes-may-2026
- **Last verified:** `2026-12-08`

| Rule Family | Class | Official Vendor Doc URL | Verified Constraint | Last Verified |
| --- | --- | --- | --- | --- |
| `GEMINI-INT-001` | `REJECT` | https://ai.google.dev/gemini-api/docs/interactions-breaking-changes-may-2026 | `Api-Revision: 2026-05-20` removed `response_mime_type`, `response_schema`, `generation_config.image_config`, and bare-object `response_format`; requires `"response_format": { "type": "text", "mime_type": "application/json", "schema": { ... } }` (or a polymorphic array of format entries). Also flags incompatible OpenAI `response_format.type = "json_schema"`, OpenAI `text.format`, and Anthropic `output_config` envelopes. | `2026-12-08` |
| `GEMINI-INT-002` / `GEMINI-LEG-003` | `SILENT_STRIP` | https://ai.google.dev/gemini-api/docs/structured-output#limitations | Verified auto-stripped keywords ignored without HTTP `400`: `minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`, `contains`, `minContains`, `maxContains` (and snake_case equivalents `min_length`, `max_length`, `min_properties`, `max_properties`, `unique_items`, `min_contains`, `max_contains`). | `2026-12-08` |
| `GEMINI-INT-003` / `GEMINI-LEG-004` | `REJECT` | https://ai.google.dev/gemini-api/docs/structured-output#simplifying-complex-schemas | Unbounded required `$ref` recursion (cycles traversing only required properties or arrays with `minItems > 0` without an optional, nullable, `const: null`, or empty-array escape). Bounded recursive `$ref` is supported on `gemini-interactions-2026-05`. | `2026-12-08` |
| `GEMINI-INT-004` / `GEMINI-LEG-005` | `REJECT` | https://ai.google.dev/gemini-api/docs/structured-output#simplifying-complex-schemas | Conservative state-machine complexity heuristic (excessive `minItems`/`maxItems` duplication, verbose property-name character budgets, large enums, or overall state-space complexity risking `400 INVALID_ARGUMENT`). | `2026-12-08` |
| `GEMINI-INT-005` | `REJECT` | https://ai.google.dev/gemini-api/docs/structured-output#tools | Combining tools with Structured Outputs requires Gemini 3 or Gemini 4 series models (`gemini-3*`, `gemini-4*`), rejecting legacy `gemini-1.x` / `gemini-2.x` model IDs. | `2026-12-08` |
| `GEMINI-INT-006` | `UNKNOWN` | https://ai.google.dev/gemini-api/docs/structured-output#tools | Combining tools with Structured Outputs when the model ID is missing or unrecognized. | `2026-12-08` |
| `GEMINI-INT-007` | `UNKNOWN` | https://ai.google.dev/gemini-api/docs/structured-output#json-schema-support | String `"format"` values outside Gemini's documented constrained-decoding formats (`date-time`, `date`, `time`). | `2026-12-08` |
| `GEMINI-INT-008` | `UNKNOWN` | https://ai.google.dev/gemini-api/docs/structured-output#json-schema-support | Conditional/dynamic JSON Schema keywords outside Gemini's documented structured-output subset (`patternProperties`, `if`/`then`/`else`, `not`, `dependentRequired`, `dependentSchemas`, `propertyNames`). | `2026-12-08` |
| `GEMINI-LEG-001` | `REJECT` | https://ai.google.dev/gemini-api/docs/structured-output | Legacy `generateContent` `Schema` proto rejects sibling keywords alongside `"anyOf"`. | `2026-12-08` |
| `GEMINI-LEG-002` | `REJECT` | https://ai.google.dev/gemini-api/docs/structured-output | Legacy `generateContent` `Schema` proto does not support JSON Schema `"type"` arrays, `"$ref"`/`"$defs"`, or `"prefixItems"`. | `2026-12-08` |
| `GEMINI-INT-TRUNCATED` / `GEMINI-LEG-TRUNCATED` | `UNKNOWN` | https://ai.google.dev/gemini-api/docs/structured-output#simplifying-complex-schemas | Emitted whenever static DFS hits safety caps (`MAX_LOGICAL_DEPTH=64` or `MAX_DFS_VISITS=20000`). | `2026-12-08` |
