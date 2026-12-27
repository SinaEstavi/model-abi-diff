Briefing Doc: model-abi-diff Static Compatibility Linter & Cross-Provider ABI Analysis
Executive Summary
The assumption that standard JSON Schema (Draft 7 or Draft 2020-12) acts as a portable wire application binary interface (ABI) across LLM providers is inaccurate. In production, OpenAI, Anthropic, and Google Gemini compile JSON Schema inputs into proprietary constrained-decoding state machines with vastly different structural requirements, size caps, keyword support, and silent normalization behaviors.
model-abi-diff is an open-source (MIT), zero-dependency, 100% offline static compatibility linter authored by Sina Estavi (London, UK). Operating via Node.js (>= 22.13), CLI, browser/edge runtimes, and GitHub Actions, it checks JSON Schemas, Model Context Protocol (MCP) tools/list manifests, and multi-feature LLM request configurations across six API surfaces. The project is accessible via its canonical hub at https://sinaestavi.com/lab/model-abi-diff/ and includes an interactive, zero-backend browser validator at https://sinaestavi.com/lab/tools/schema-validator/.
Critical Takeaways:
Static Heuristics vs. Runtime Validation: model-abi-diff delivers version-pinned static compatibility heuristics derived strictly from official vendor documentation—it does not provide runtime guarantees. Because provider constrained-decoding engines evolve across model snapshots, static linting must be paired with pinned model deployments and runtime application-layer validation libraries (such as Zod or Pydantic) to enforce critical invariants.
Three Diagnostic Classes: Findings are categorized into REJECT (fail-fast HTTP 400 compilation errors), SILENT_STRIP (HTTP 200 responses where constraints are dropped, introducing silent production validation drift), and UNKNOWN (snapshot-dependent or multi-turn interaction nuances requiring explicit testing).
Major Provider Divergences:
OpenAI Strict Mode: Demands "additionalProperties": false on every object node and requires every property listed under properties to also be explicitly listed in required (optional fields must be represented as nullable unions). Nesting depth is capped at 10.
Anthropic Strict Tools & Output Config: Demands "additionalProperties": false but natively permits optional properties omitted from required (flagging only undeclared keys listed in required). Extended thinking cannot be paired with forced tool_choice.
Google Gemini (Interactions API May 2026 Revision): Deprecated response_mime_type and response_schema in favor of response_format. Gemini natively supports bounded recursive $ref structures, but silently strips array, string length, and uniqueness constraints (minLength, maxLength, minProperties, maxProperties, uniqueItems, contains).
Governance and Security: Integrates an anti-rot CI check (check-rules --max-age-days 60) enforcing vendor documentation provenance across 64 rules, along with a DoS-hardened traversal engine (50 core tests + 12 security regression tests) capping schema depth and node visits.
1. Architectural Foundation & Problem Space
The Myth of Portable JSON Schema
When engineering teams build multi-model failover gateways, routing layers, or cross-provider MCP tool registries, they frequently treat JSON Schema as a universal serialization format. However, LLM providers do not evaluate schemas using standard JSON Schema validators; instead, they translate schema constraints into state machines that guide token-by-token decoding.
+-----------------------------------------------------------------------------------+
|                            Source Artifact / Schema                               |
|       (Standalone JSON Schema, MCP tools/list Manifest, or Request Config)        |
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
|                           model-abi-diff Linter Core                              |
|   Static Analysis | Provenance Rules Engine (64 Rules) | Depth/DFS Bounds Safety   |
+-----------------------------------------------------------------------------------+
       |                                  |                                  |
       v                                  v                                  v
+---------------+                +----------------+                 +----------------+
|  OpenAI API   |                | Anthropic API  |                 | Google Gemini  |
| (Responses &  |                |  (Messages &   |                 | (Interactions  |
|     Chat)     |                | Strict Tools)  |                 | & Legacy Proto)|
+---------------+                +----------------+                 +----------------+
| Strict reqs:  |                | Native optional|                 | Native bounded |
| All props in  |                | props allowed; |                 | recursive $ref;|
| `required`;   |                | thinking +     |                 | silent strip of|
| depth <= 10.  |                | forced tools = |                 | length/bounds  |
|               |                | REJECT.        |                 | constraints.   |
+---------------+                +----------------+                 +----------------+

Because each provider imposes distinct structural constraints, maximum complexity budgets, and schema-simplification rules, an unvalidated schema migrating across providers can trigger catastrophic failover outages or silent data corruption.
Project Resources & Artifacts
The canonical resources supporting model-abi-diff comprise:
Canonical Lab Hub: https://sinaestavi.com/lab/model-abi-diff/
Interactive Zero-Backend Browser Validator: https://sinaestavi.com/lab/tools/schema-validator/
Systems Research Paper: https://sinaestavi.com/lab/research/cross-provider-structured-output-abi/
Public GitHub Repository (MIT): https://github.com/SinaEstavi/model-abi-diff
Hosted Agent Skill Contract: https://sinaestavi.com/lab/skills/model-abi-diff.md
2. Static Heuristics vs. Runtime Validation
A core operational guardrail of model-abi-diff is the distinction between static linter heuristics and runtime execution guarantees.
+------------------------------------------------------------------------------------+
|                                    DEFENSE-IN-DEPTH                                |
+--------------------------------------------------+---------------------------------+
|               STATIC LINTER PHASE                |         RUNTIME PHASE           |
|                (model-abi-diff)                  |        (Zod / Pydantic)        |
+--------------------------------------------------+---------------------------------+
| • Pre-commit & CI/CD Pipeline Linter             | • Executes in application code  |
| • Checks 64 version-pinned vendor rules          |   post-generation               |
| • Detects structural REJECT & SILENT_STRIP risk  | • Enforces stripped invariants  |
| • 100% offline, zero API keys, zero telemetry    |   (e.g. minLength, regex)       |
| • Blocks breaking schema merges prior to deploy  | • Guarantees runtime safety     |
+--------------------------------------------------+---------------------------------+

Key Principles:
Version-Pinned Static Heuristics: model-abi-diff inspects static schema syntax against vendor-documented constraints verified as of specific snapshot dates (e.g., December 2026). It does not issue network calls or guarantee that an upstream provider will accept a payload during live inference.
Dynamic Engine Evolution: Provider decoding engines change across model deployment snapshots. Static compliance does not eliminate the necessity of pinning specific model identifiers in production environments.
Application-Layer Validation: When a provider silently strips validation keywords (such as minLength, maxLength, minProperties, or uniqueItems), the provider returns an HTTP 200 status code but may emit non-conforming JSON payloads. Applications must enforce these critical business invariants at runtime using validation libraries like Zod or Pydantic after the LLM payload is received.
3. Diagnostic Classification System
model-abi-diff categorizes all findings into three operational risk classes:
Classification
	
Runtime Outcome
	
Operational Impact & Mitigation


REJECT
	
Immediate fail-fast with HTTP 400 or schema compilation failure.
	
High Outage Risk: Fails immediately during failover or SDK upgrade. Requires schema structural modification before deployment.


SILENT_STRIP
	
Provider returns HTTP 200 but silently drops schema constraints.
	
Silent Data Drift: Downstream processing pipelines receive invalid payloads. Requires runtime validation (Zod/Pydantic) to enforce invariants.


UNKNOWN
	
Behavior depends on model snapshot, multi-turn state, or static limits.
	
Unpredictable Behavior: Triggered by features like thinking + tools + output_config, non-strict tools without --assume-strict, or *-TRUNCATED safety caps. Requires manual verification against a pinned model snapshot.
Linter Exit Code Contracts
Exit Code 0: Schema is fully compatible across target surfaces (no REJECT findings; all rules verified fresh).
Exit Code 1: Schema contains one or more REJECT findings (or SILENT_STRIP when invoked with --fail-on-silent-strip, UNKNOWN when invoked with --fail-on-unknown, or a stale rule in check-rules).
Exit Code 2: CLI usage error, unreadable path, or malformed JSON syntax.
4. Cross-Provider Surface Analysis & Compatibility Rules
model-abi-diff evaluates schemas across six target API surfaces across OpenAI, Anthropic, and Google Gemini.
                                    +-----------------------+
                                    | Supported Target APIs |
                                    +-----------------------+
                                                |
        +---------------------------------------+---------------------------------------+
        |                                       |                                       |
        v                                       v                                       v
+-------------------------------+   +-------------------------------+   +-------------------------------+
|          OpenAI (28)          |   |        Anthropic (21)         |   |       Google Gemini (15)      |
+-------------------------------+   +-------------------------------+   +-------------------------------+
| • openai-responses-strict     |   | • anthropic-messages-         |   | • gemini-interactions-2026-05 |
| • openai-chat-strict          |   |   output-config               |   | • gemini-generate-content-    |
|                               |   | • anthropic-tools-strict      |   |   legacy                      |
+-------------------------------+   +-------------------------------+   +-------------------------------+

1. OpenAI Surfaces (openai-responses-strict, openai-chat-strict)
Verified against OpenAI Structured Outputs, Function Calling, and Reasoning guide documentation.
Strict Mode Rules (OPENAI-RESP-001 / OPENAI-CHAT-001 to 007):
Object nodes must set "additionalProperties": false.
Every declared key in properties must be explicitly listed in the required array. Optional fields must be constructed using nullable unions (e.g., type: ["string", "null"]).
Root schema must resolve to type: "object".
Disallowed keywords: oneOf (must use anyOf), allOf, not, patternProperties, if/then/else, dependentRequired, dependentSchemas, propertyNames, and unsupported strict limit keywords (minProperties, maxProperties, uniqueItems, contains, minContains, maxContains — HTTP 400).
$ref nodes cannot carry sibling keywords (except root $schema, $defs, definitions).
Official Limits (OPENAI-RESP-006, OPENAI-RESP-011):
Nesting Depth: Maximum 10 nesting levels of objects/arrays.
Total Property Cap: Up to 5,000 total object properties.
Enum Values Cap: Up to 1,000 total enum values.
Total String Budget: Maximum 120,000 total string characters across property names, definition names, enum values, and const values.
Large Enum String Budget: For any single string enum with > 250 values, at most 15,000 combined string characters.
Reasoning Model Restrictions (OPENAI-CHAT-012, OPENAI-CHAT-013):
Chat Completions rejects nested reasoning objects (which belong to Responses API; use top-level reasoning_effort).
Reasoning configurations combined with forced tool_choice or non-default temperature trigger API rejection (REJECT).
Unsupported Limits & Unknowns (OPENAI-RESP-004, 008, 009):
minProperties, maxProperties, uniqueItems, contains, minContains, and maxContains fail with HTTP 400 in strict schemas (REJECT; demoted to UNKNOWN on non-strict Chat/MCP tools).
default is undocumented in strict mode (observed accepted on OpenAI's API, reported refused on Azure; flagged UNKNOWN).
minLength, maxLength, pattern, format, minimum, maximum, and multipleOf are documented as supported on standard models (not fine-tuned models) with snapshot-dependent semantics (UNKNOWN).
2. Anthropic Surfaces (anthropic-messages-output-config, anthropic-tools-strict)
Verified against Anthropic Messages API, Tool Use, and Extended Thinking guides.
Key Divergence on Optional Properties (ANTHROPIC-OUT-002):
Unlike OpenAI, Anthropic natively permits optional properties. Declared properties omitted from the required array pass cleanly without requiring nullable unions. Only schemas that list undeclared keys in required are rejected (REJECT).
Strict Schema Rules (ANTHROPIC-OUT-001, 009):
Requires explicit "additionalProperties": false.
Disallows raw requests containing unsupported keywords (minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, minItems > 1, maxItems, uniqueItems, contains, minContains, maxContains, oneOf, not, patternProperties, if/then/else, dependentRequired, dependentSchemas, propertyNames — HTTP 400; SDK helpers often strip numeric/array bounds into "description"). Note: minItems: 0 and minItems: 1 are directly enforced.
Extended Thinking & Multi-Turn Interactions (ANTHROPIC-OUT-005, 006):
Enabling extended thinking (thinking) combined with forced tool_choice ("any", "required", or a specific tool) results in a hard REJECT.
Combining thinking + tools + output_config requires preserving unmodified thinking blocks across multi-turn tool calls (UNKNOWN).
Silent Stripping & Grammar Limits (ANTHROPIC-OUT-003, 004, 010):
Accepts without enforcing minLength and maxLength (SILENT_STRIP); minProperties and maxProperties are undocumented (UNKNOWN).
Bounded recursive $ref cycles trigger an UNKNOWN advisory because Anthropic documentation marks recursive schemas as restricted/unsupported in constrained decoding.
3. Google Gemini Surfaces (gemini-interactions-2026-05, gemini-generate-content-legacy)
Verified against Gemini API Structured Output guidelines and May 2026 Interactions API breaking changes (Api-Revision: 2026-05-20).
Interactions API Breaking Envelope Changes (GEMINI-INT-001):
Api-Revision: 2026-05-20 removed top-level response_mime_type, response_schema, generation_config.image_config, and bare-object response_format.
Requires "response_format": { "type": "text", "mime_type": "application/json", "schema": { ... } } or a polymorphic array of format entries.
Rejects OpenAI text.format, OpenAI response_format.type = "json_schema", and Anthropic output_config envelopes.
Recursion & Tool Compatibility (GEMINI-INT-003, GEMINI-INT-005):
Recursion: Supports bounded recursive $ref/$defs (when escaped via optional, nullable, const: null, or empty-array branches). Rejects unbounded required $ref recursion cycles (REJECT).
Tool Constraints: Combining tools with Structured Outputs is supported only on Gemini 3 or Gemini 4 series models (gemini-3*, gemini-4*). Legacy gemini-1.x and gemini-2.x IDs are rejected (REJECT).
Verified Auto-Stripped Keywords (GEMINI-INT-002, GEMINI-LEG-003):
Gemini silently ignores: minLength, maxLength, minProperties, maxProperties, uniqueItems, contains, minContains, maxContains (and snake_case equivalents min_length, max_length, min_properties, max_properties, unique_items, min_contains, max_contains).
Supported Subset Features: Natively supports object/polymorphic array response_format, type: ["string", "null"], prefixItems, minItems, maxItems, minimum, maximum, format (date-time, date, time), enum, and additionalProperties.
Legacy Proto Limitations (GEMINI-LEG-001, 002):
generateContent legacy Schema proto rejects sibling keywords alongside anyOf, and does not support JSON Schema type arrays, $ref/$defs, or prefixItems.
5. Summary Matrix of Target Surfaces
Surface ID
	
Vendor
	
Structural Envelope Requirements
	
Required Array Behavior
	
Recursive $ref Support
	
Auto-Stripped Keywords (SILENT_STRIP)


openai-responses-strict
	
OpenAI
	
text.format (type: "json_schema")
	
Strict: Every property must be listed in required.
	
Rejected (REJECT).
	
None (minProperties, maxProperties, uniqueItems, contains/minContains/maxContains are REJECT; minLength, maxLength, default are UNKNOWN).


openai-chat-strict
	
OpenAI
	
response_format (type: "json_schema")
	
Strict: Every property must be listed in required.
	
Rejected (REJECT).
	
None (same as openai-responses-strict; strict-only tool rules demote to UNKNOWN unless strict: true or --assume-strict).


anthropic-messages-output-config
	
Anthropic
	
output_config.format (type: "json_schema")
	
Native: Optional properties permitted (omission is valid).
	
Flagged as restricted (UNKNOWN).
	
minLength, maxLength (numeric/array limits & oneOf are REJECT on raw requests; minProperties, maxProperties are UNKNOWN).


anthropic-tools-strict
	
Anthropic
	
Tool-level strict: true
	
Native: Optional properties permitted (omission is valid).
	
Flagged as restricted (UNKNOWN).
	
Same as anthropic-messages-output-config.


gemini-interactions-2026-05
	
Google Gemini
	
response_format with type: "text", mime_type: "application/json"
	
Native: Standard schema optionality permitted.
	
Bounded recursive $ref supported; unbounded required $ref rejected.
	
minLength, maxLength, minProperties, maxProperties, uniqueItems, contains, minContains, maxContains (+ snake_case).


gemini-generate-content-legacy
	
Google Gemini
	
response_schema + response_mime_type
	
Legacy Schema proto requirements.
	
$ref not supported (REJECT).
	
Same as gemini-interactions-2026-05.
6. Execution Modes, CLI, & Anti-Rot Governance
CLI Command Patterns
model-abi-diff provides CLI utilities for scanning artifacts, generating reports, and auditing rule freshness:
# Execute standard offline 60-second demo against bundled fixtures
model-abi-diff demo

# Scan directory migrating from OpenAI to Gemini and Anthropic
model-abi-diff scan ./schemas --from openai --to gemini,anthropic

# Scan across all six supported API surfaces
model-abi-diff scan ./fixtures --to all

# Enforce strict CI gating (fail on REJECT and SILENT_STRIP)
model-abi-diff scan ./mcp-tools.json --to gemini-interactions-2026-05 --fail-on-silent-strip

# Evaluate non-strict Chat/Anthropic/MCP manifests under strict assumptions
model-abi-diff scan ./mcp-tools.json --to openai-chat-strict,anthropic-tools-strict --assume-strict

# Output SARIF 2.1.0 for GitHub Code Scanning integration
model-abi-diff scan ./schemas --to all --format sarif -o model-abi-diff.sarif

# Output Markdown for Pull Request summaries
model-abi-diff scan ./schemas --format markdown

# Enforce rule anti-rot governance in CI pipelines
model-abi-diff check-rules --max-age-days 60

Non-Strict Tool Semantics & --assume-strict
Tools in OpenAI Chat Completions, Anthropic Messages, and standard MCP manifests default to non-strict evaluation (strict: false).
Under default non-strict settings, model-abi-diff demotes strict-only checks to UNKNOWN to avoid false positives. Passing --assume-strict forces the linter to evaluate non-strict manifests against strict-mode requirements.
Subpath Imports for Browser & Edge Environments
To support zero-backend browser tools (such as https://sinaestavi.com/lab/tools/schema-validator/) and Cloudflare Workers/Vercel Edge runtimes that lack standard node:fs or node:path modules, model-abi-diff exposes direct subpath entrypoints:
import { parseArtifactObject } from 'model-abi-diff/parse-object';
import { evaluateArtifact, resolveTargetSurfaces } from 'model-abi-diff/rules';

const artifact = parseArtifactObject(mySchema, 'order.schema.json');
if (artifact) {
  const report = evaluateArtifact(artifact, resolveTargetSurfaces('openai,anthropic,gemini'));
  console.log(report.diagnostics);
}

GitHub Action Integration
The composite GitHub Action enables native SARIF upload into GitHub Code Scanning workflows:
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

Rule Anti-Rot Governance
Every rule defined in model-abi-diff carries strict metadata metadata linking it to official vendor documentation URLs (sourceUrl) and a verification timestamp (lastVerified).
+------------------------------------------------------------------------------------+
|                         CI RULE ANTI-ROT GOVERNANCE                                |
+------------------------------------------------------------------------------------+
| Command: model-abi-diff check-rules --max-age-days 60                              |
|                                                                                    |
|  [ Rule Metadata ]               [ Staleness Evaluation ]        [ Action ]        |
|  • Rule ID                       • Reads `lastVerified` date     • If Age > 60 days|
|  • Provider / Surface            • Compares against system clock   => Exit Code 1    |
|  • Official Source URL           • Evaluates threshold             • Forces developer|
|  • `lastVerified` (e.g. Dec 2026)                                  to re-verify docs |
+------------------------------------------------------------------------------------+

Running model-abi-diff check-rules --max-age-days 60 in CI prevents static rules from silently degrading as provider documentation updates over time.
7. DoS Hardening, Traversal Limits, & Security Architecture
Following the December 19, 2026 security update (PR #2 merged on main), model-abi-diff incorporates defense mechanisms against Denial of Service (DoS) and prototype-pollution attacks when processing complex or untrusted JSON schemas. The test suite maintains 62/62 automated passing tests (50 core functionality tests + 12 DoS hardening regression tests) running natively on node:test.
Hardened Execution & Safety Limits:
Bounded Schema Traversal (src/complexity.ts): To prevent stack overflow errors, recursive cycle locks, and algorithmic complexity blowups when parsing deeply nested or cyclical schemas, the traversal engine enforces explicit structural boundaries:
MAX_WALK_DEPTH = 512
MAX_WALK_NODES = 50,000
MAX_ESCAPE_STEPS = 4,096
MAX_TOTAL_ESCAPE_STEPS = 32,768
MAX_LOGICAL_DEPTH = 64
MAX_DFS_VISITS = 20,000 When static traversal encounters any of these thresholds, the engine fails closed and propagates a dedicated *-TRUNCATED UNKNOWN diagnostic across all affected API surfaces.
Prototype-Pollution Prevention (src/json-pointer.ts): Replaces standard in keyword checks with explicit Object.hasOwn() invocations. This blocks #/$defs/__proto__ resolution attempts from polluting Object.prototype or traversing sparse array holes.
Diagnostic String Amplification Protection (src/rules/*): Diagnostic details are serialized via a lazy, cycle-safe, UTF-16 surrogate-pair-safe formatJsonPreview() utility. This prevents malicious or deeply nested schemas from generating multi-megabyte diagnostic string amplification vectors during CLI or SARIF reporting.
