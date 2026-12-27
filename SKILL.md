---
name: model-abi-diff
description: Offline static compatibility scanner and SARIF 2.1.0 CI gate for JSON Schemas, MCP tools/list manifests, and multi-feature LLM request configs across OpenAI, Anthropic, and Google Gemini.
license: MIT
---

# model-abi-diff Agent Skill

## Purpose
Catch wire-level structured-output, tool-schema, and multi-feature request breakages offline before migrating or shipping across OpenAI, Anthropic, and Google Gemini.

## Core Commands

```bash
# Self-contained offline demo against bundled fixtures (zero API keys)
model-abi-diff demo

# Scan JSON Schemas, MCP tools/list manifests, or request configs
model-abi-diff scan ./schemas --from openai --to gemini,anthropic
model-abi-diff scan ./fixtures --to all

# Strict CI gating on both REJECT and SILENT_STRIP
model-abi-diff scan ./mcp-tools.json --to gemini-interactions-2026-05 --fail-on-silent-strip
model-abi-diff scan ./mcp-tools.json --to openai-chat-strict,anthropic-tools-strict --assume-strict

# SARIF 2.1.0 for GitHub Code Scanning & PR Markdown
model-abi-diff scan ./schemas --to all --format sarif -o model-abi-diff.sarif
model-abi-diff scan ./schemas --format markdown

# Anti-rot rule freshness check
model-abi-diff check-rules --max-age-days 60
```

## Classifications & Exit Codes
- `REJECT` (exit `1`): hard HTTP 400 / grammar compilation failures (e.g., missing `additionalProperties: false`, `uniqueItems`/`contains` on strict OpenAI, numeric/array bounds or `oneOf` on raw Anthropic, unbounded recursion, `thinking` + forced `tool_choice`).
- `SILENT_STRIP` (exit `1` with `--fail-on-silent-strip`): constraints accepted with HTTP 200 but silently ignored by provider decoding (`minLength`/`maxLength` on Anthropic & Gemini; `uniqueItems`/`minProperties`/`maxProperties`/`contains` on Gemini).
- `UNKNOWN`: model-snapshot- or endpoint-dependent intersections requiring pinned verification (`default` & `minLength`/`pattern`/`format` on OpenAI, `minProperties`/`maxProperties` on Anthropic, `thinking + tools + output_config`).
- Exit `0`: compatible; exit `2`: CLI usage error or invalid JSON.

## Companion Browser Validator & Source
- Browser Wasm/JS Validator: https://sinaestavi.com/lab/tools/schema-validator/
- Source & MIT license: https://github.com/SinaEstavi/model-abi-diff
