# Contributing to `model-abi-diff`

Thank you for contributing to `model-abi-diff`.

## Development Setup

Requires Node.js `>=22.13.0` (`0` runtime dependencies).

```bash
npm ci
npm run typecheck
npm test
npm run demo
npm run check-rules
```

## Updating or Adding Provider Rules

Every rule in `src/rules/{openai,anthropic,gemini}.ts` must maintain strict provenance:

1. **Official documentation or verifiable API behavior:** attach an `https://` `sourceUrl` and update `lastVerified` (`YYYY-MM-DD`) **only** for rules you personally verified.
2. **Accurate three-way classification:** distinguish `REJECT` (HTTP `400` / grammar compile failure), `SILENT_STRIP` (HTTP `200` with dropped constraint), and `UNKNOWN` (snapshot/endpoint/fine-tuning variance).
3. **Update `docs/RULE-EVIDENCE.md`:** document the exact vendor evidence alongside any rule change.
4. **Keep browser-safe subpaths pure:** `src/parse-object.ts`, `src/rules/*`, `src/complexity.ts`, `src/json-pointer.ts`, and `src/reporters.ts` must never import `node:*` modules or reference Node globals (`process`, `Buffer`, `require`).
5. **Preserve DoS & prototype-pollution invariants:** use `Object.hasOwn()` on untrusted schema objects, bound preview output with `formatJsonPreview()`, and add regression tests in `tests/`.

## Pull Request Checklist

- Use only synthetic schemas/fixtures — never real customer data, API keys, or proprietary manifests.
- Confirm `npm run typecheck`, `npm test`, and `npm run demo` pass with `0` failures.
- Keep `package.json` `"files"` free of binary images (tarball must stay `< 120 KB`).
- Report security issues privately via [`SECURITY.md`](./SECURITY.md) rather than public issues or PRs.
