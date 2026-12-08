# Changelog

All notable changes to `model-abi-diff` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-08

### Added

- Zero-runtime-dependency, 100% offline TypeScript/Node (`>=22.13`) CLI and library (`model-abi-diff`).
- Three-class diagnostic model separating `REJECT`, `SILENT_STRIP`, and `UNKNOWN` across six version-pinned API surfaces:
  - OpenAI: `openai-responses-strict`, `openai-chat-strict`
  - Anthropic: `anthropic-messages-output-config`, `anthropic-tools-strict`
  - Google Gemini: `gemini-interactions-2026-05`, `gemini-generate-content-legacy`
- Rule provenance metadata (`id`, `provider`, `apiSurface`, `modelFamily`, `classification`, `sourceUrl`, `lastVerified`, `message`, `suggestion`) on every rule, documented in `docs/RULE-EVIDENCE.md`.
- Built-in `model-abi-diff check-rules --max-age-days 60` staleness check for CI governance.
- Non-strict tool handling for Chat Completions, Anthropic tools, and MCP manifests (demoting strict-only checks to `UNKNOWN` unless `strict: true` or `--assume-strict`).
- Auto-detecting parsers for standalone JSON Schema (Draft 7 / 2020-12), MCP `tools/list` manifests (including `outputSchema`), and provider request configs with recursive directory scanning.
- Deterministic grammar complexity estimator, bounded vs unbounded `$ref` recursion cycle analyzer, and explicit `*-TRUNCATED` `UNKNOWN` diagnostics if safety caps are reached.
- Output reporters for ASCII Table, Markdown, JSON, and OASIS SARIF 2.1.0 (ready for GitHub Code Scanning).
- Offline `model-abi-diff demo` command with three bundled realistic fixtures.
- Composite GitHub Action (`action.yml`) with optional SARIF upload and CI/release workflows.
