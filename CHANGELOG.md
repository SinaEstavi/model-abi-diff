# Changelog

All notable changes to `model-abi-diff` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-26

### Fixed

- Backported `10/64` corrected OpenAI and Anthropic rule classifications (`lastVerified: 2026-12-24`; remaining `54/64` rules keep `lastVerified: 2026-12-08`):
  - `OPENAI-RESP-004` / `OPENAI-CHAT-004`: reclassified `"default"` from `REJECT` to `UNKNOWN` (undocumented in OpenAI strict docs; observed accepted on OpenAI's API and reported refused on Azure).
  - `OPENAI-RESP-008` / `OPENAI-CHAT-008`: reclassified unsupported strict limit keywords (`minProperties`, `maxProperties`, `uniqueItems`, `contains`, `minContains`, `maxContains`) from `SILENT_STRIP` to `REJECT` (HTTP `400`; demoted to `UNKNOWN` on non-strict Chat/MCP tools without `--assume-strict`).
  - `OPENAI-RESP-009` / `OPENAI-CHAT-009`: moved `minLength` and `maxLength` into nuanced `UNKNOWN` constraints (supported on standard OpenAI models, unsupported on fine-tuned models, snapshot-dependent).
  - `ANTHROPIC-OUT-004` / `ANTHROPIC-TOOL-004`: narrowed `SILENT_STRIP` to `minLength` and `maxLength` (accepted without enforcement) and split undocumented `minProperties`/`maxProperties` to `UNKNOWN`.
  - `ANTHROPIC-OUT-009` / `ANTHROPIC-TOOL-009`: moved raw HTTP `400` numeric/array/combinator limits (`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `minItems > 1`, `maxItems`, `uniqueItems`, `contains`, `minContains`, `maxContains`, `oneOf`) into `REJECT` (demoted to `UNKNOWN` on non-strict tools/MCP without `--assume-strict`).

### Changed

- Split `check-rules --max-age-days 60` out of the `push`/`pull_request` CI job into a dedicated `schedule` (weekly) + `workflow_dispatch` `freshness` job in `.github/workflows/ci.yml` so pull requests are never blocked by calendar drift.
- Slimmed the npm package tarball (`< 75 KB`, `0` binary images) by replacing `"docs"` in `package.json` `"files"` with explicit text docs, excluding `docs/architecture-blueprint.webp` (`188 KB`).
- Hardened `.github/workflows/release.yml` with SHA-pinned actions, `environment: npm`, `npm >= 11.5.1` OIDC verification, `< 120 KB` & no-image tarball guard, and automatic `gh release create`.
- Added GitHub Actions Marketplace `branding:` (`layers`, `blue`) to `action.yml`.

### Added

- Community, security, and agent-discovery files: `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CITATION.cff`, `agents.json`, `llms.txt`, `.github/ISSUE_TEMPLATE/{bug_report.yml,config.yml}`, `.github/dependabot.yml`, and `.github/FUNDING.yml`.
- Updated `README.md` with live `v0.1.1` demo output and a `64`-rule per-surface coverage table, plus updated `docs/RULE-EVIDENCE.md`.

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
