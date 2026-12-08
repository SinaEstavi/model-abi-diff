import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');

function runCli(args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

test('CLI demo: runs offline in < 2s, exits 0, distinguishes REJECT / SILENT_STRIP / UNKNOWN with URLs', () => {
  const start = Date.now();
  const res = runCli(['demo']);
  const elapsedMs = Date.now() - start;

  assert.equal(res.status, 0, `demo failed: ${res.stderr}`);
  assert.ok(elapsedMs < 2000, `Expected demo < 2000ms, got ${elapsedMs}ms`);
  assert.match(res.stdout, /Compatibility Matrix/);
  assert.match(res.stdout, /Grammar Complexity & Cycle Analysis/);
  assert.match(res.stdout, /\[REJECT\]/);
  assert.match(res.stdout, /\[SILENT_STRIP\]/);
  assert.match(res.stdout, /\[UNKNOWN\]/);
  assert.match(res.stdout, /https:\/\/ai\.google\.dev\//);
  assert.match(res.stdout, /https:\/\/platform\.openai\.com\//);
  assert.match(res.stdout, /https:\/\/docs\.anthropic\.com\//);
  assert.match(res.stdout, /not runtime guarantees/i);
});

test('CLI check-rules: passes on current date and fails with exit code 1 when rules exceed max-age-days', () => {
  const pass = runCli(['check-rules', '--max-age-days', '60', '--reference-date', '2026-12-08']);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /Status: PASS/);

  const fail = runCli(['check-rules', '--max-age-days', '60', '--reference-date', '2027-04-01']);
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /Status: FAIL/);
});

test('CLI scan: directory recursion, --from/--to filtering, and exit code 0 vs 1 vs --fail-on-silent-strip', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-abi-diff-test-'));
  try {
    // Non-schema package.json should be silently skipped during directory scan
    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'unrelated', scripts: { test: 'echo ok' } }),
    );
    // Clean schema with ONLY a SILENT_STRIP keyword for Gemini
    fs.writeFileSync(
      path.join(tmpDir, 'strip-only.schema.json'),
      JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties: { sku: { type: 'string', minLength: 3 } },
        required: ['sku'],
      }),
    );

    const defaultExit = runCli(['scan', tmpDir, '--from', 'openai', '--to', 'gemini']);
    assert.equal(defaultExit.status, 0, `Expected exit 0 for SILENT_STRIP without flag: ${defaultExit.stderr}`);
    assert.match(defaultExit.stdout, /SILENT_STRIP=1/);

    const failStrip = runCli([
      'scan',
      tmpDir,
      '--from',
      'openai',
      '--to',
      'gemini',
      '--fail-on-silent-strip',
    ]);
    assert.equal(failStrip.status, 1, 'Expected exit 1 when --fail-on-silent-strip is set');

    // Add a REJECT fixture and write SARIF to file
    const sarifOut = path.join(tmpDir, 'out.sarif');
    fs.writeFileSync(
      path.join(tmpDir, 'broken-openai.schema.json'),
      JSON.stringify({
        type: 'object',
        properties: { a: { type: 'string' } },
      }),
    );
    const sarifRun = runCli([
      'scan',
      tmpDir,
      '--to',
      'openai,anthropic,gemini',
      '--format',
      'sarif',
      '-o',
      sarifOut,
    ]);
    assert.equal(sarifRun.status, 1);
    const sarifData = JSON.parse(fs.readFileSync(sarifOut, 'utf8'));
    assert.equal(sarifData.version, '2.1.0');
    assert.ok(sarifData.runs[0].results.length > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI error handling: returns exit code 2 for unknown command, missing path, invalid JSON, and bad flags', () => {
  assert.equal(runCli(['nonexistent-cmd']).status, 2);
  assert.equal(runCli(['scan']).status, 2);
  assert.equal(runCli(['scan', '/path/does/not/exist.json']).status, 2);
  assert.equal(runCli(['scan', 'fixtures', '--to', 'invalid-provider']).status, 2);
  assert.equal(runCli(['check-rules', '--max-age-days', 'abc']).status, 2);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-abi-diff-err-'));
  try {
    const badJson = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(badJson, '{ broken json');
    assert.equal(runCli(['scan', badJson]).status, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI runs cleanly via symlinked bin invocation (simulating npx / node_modules/.bin)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-abi-diff-bin-'));
  try {
    const linkPath = path.join(tmpDir, 'model-abi-diff');
    fs.symlinkSync(CLI_PATH, linkPath);
    const out = execFileSync(process.execPath, [linkPath, '--version'], { encoding: 'utf8' });
    assert.equal(out.trim(), '0.1.0');

    // Run demo from an unrelated working directory and verify relative fixture paths (no local path leak)
    const demoRes = runCli(['demo'], tmpDir);
    assert.equal(demoRes.status, 0, demoRes.stderr);
    assert.match(demoRes.stdout, /fixtures\/openai-ecommerce-order\.schema\.json/);
    assert.ok(!demoRes.stdout.includes(REPO_ROOT), 'Demo output must not leak absolute repo paths');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI scan: rejects malformed *.schema.json in directory scan, supports -- separator, and action.yml handles paths with spaces', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-abi-diff-edge-'));
  try {
    // 1. Malformed *.schema.json in a directory must NOT be silently skipped (must exit 2)
    const dirWithBroken = path.join(tmpDir, 'dir-broken');
    fs.mkdirSync(dirWithBroken);
    fs.writeFileSync(
      path.join(dirWithBroken, 'valid.schema.json'),
      JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties: { ok: { type: 'boolean' } },
        required: ['ok'],
      }),
    );
    fs.writeFileSync(path.join(dirWithBroken, 'broken.schema.json'), '{ invalid json');
    const brokenDirRes = runCli(['scan', dirWithBroken, '--to', 'openai']);
    assert.equal(brokenDirRes.status, 2, 'Malformed *.schema.json inside scanned dir must fail with exit 2');

    // 2. `--` separator allows scanning filenames starting with `-`
    const dashDir = path.join(tmpDir, 'dash-dir');
    fs.mkdirSync(dashDir);
    fs.writeFileSync(
      path.join(dashDir, '-leading-dash.schema.json'),
      JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties: { x: { type: 'string' } },
        required: ['x'],
      }),
    );
    const dashRes = runCli(['scan', '--to', 'openai', '--', '-leading-dash.schema.json'], dashDir);
    assert.equal(dashRes.status, 0, dashRes.stderr);

    // 3. Execute the exact embedded Node script from action.yml against a path containing spaces
    const spacedDir = path.join(tmpDir, 'my schemas');
    fs.mkdirSync(spacedDir);
    fs.writeFileSync(
      path.join(spacedDir, 'order item.schema.json'),
      JSON.stringify({
        type: 'object',
        properties: { sku: { type: 'string', minLength: 3 } },
      }),
    );
    const actionYml = fs.readFileSync(path.join(REPO_ROOT, 'action.yml'), 'utf8');
    const scriptMatch = actionYml.match(/node --input-type=module -e '([\s\S]*?)'\n\n\s+- name: Upload SARIF/);
    assert.ok(scriptMatch, 'Expected embedded scan runner script in action.yml');

    const ghOutput = path.join(tmpDir, 'github-output.txt');
    const sarifOut = path.join(tmpDir, 'action-out.sarif');
    const actionRun = spawnSync(
      'bash',
      ['-lc', `node --input-type=module -e '${scriptMatch[1]}'`],
      {
        cwd: tmpDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          ACTION_PATH: REPO_ROOT,
          INPUT_PATHS: '"my schemas/order item.schema.json"',
          INPUT_TO: 'openai,gemini',
          INPUT_FORMAT: 'table',
          INPUT_SARIF_FILE: sarifOut,
          INPUT_FAIL_ON_SILENT_STRIP: 'false',
          GITHUB_OUTPUT: ghOutput,
        },
      },
    );
    assert.equal(actionRun.status, 0, `action.yml runner failed: ${actionRun.stderr}`);
    const outText = fs.readFileSync(ghOutput, 'utf8');
    assert.match(outText, /exit-code=1/);
    assert.match(outText, /sarif-generated=true/);
    const sarifJson = JSON.parse(fs.readFileSync(sarifOut, 'utf8'));
    assert.equal(
      sarifJson.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri,
      'my%20schemas/order%20item.schema.json',
    );

    // Also verify sarif-generated=false when path does not exist (exit-code=2)
    const ghOutputErr = path.join(tmpDir, 'github-output-err.txt');
    const missingSarif = path.join(tmpDir, 'never-created.sarif');
    const errRun = spawnSync(
      'bash',
      ['-lc', `node --input-type=module -e '${scriptMatch[1]}'`],
      {
        cwd: tmpDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          ACTION_PATH: REPO_ROOT,
          INPUT_PATHS: 'does-not-exist.schema.json',
          INPUT_TO: 'openai',
          INPUT_FORMAT: 'table',
          INPUT_SARIF_FILE: missingSarif,
          INPUT_FAIL_ON_SILENT_STRIP: 'false',
          GITHUB_OUTPUT: ghOutputErr,
        },
      },
    );
    assert.equal(errRun.status, 0, errRun.stderr);
    const errOutText = fs.readFileSync(ghOutputErr, 'utf8');
    assert.match(errOutText, /exit-code=2/);
    assert.match(errOutText, /sarif-generated=false/);
    assert.equal(fs.existsSync(missingSarif), false);

    // Verify action.yml passes --assume-strict when INPUT_ASSUME_STRICT='true' and omits it when 'false'
    const mcpFixture = path.join(REPO_ROOT, 'fixtures', 'mcp-tools-list.json');
    const ghOutDefault = path.join(tmpDir, 'github-output-assume-false.txt');
    const assumeFalseRun = spawnSync(
      'bash',
      ['-lc', `node --input-type=module -e '${scriptMatch[1]}'`],
      {
        cwd: tmpDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          ACTION_PATH: REPO_ROOT,
          INPUT_PATHS: `"${mcpFixture}"`,
          INPUT_TO: 'openai-chat-strict,anthropic-tools-strict',
          INPUT_FORMAT: 'table',
          INPUT_SARIF_FILE: '',
          INPUT_FAIL_ON_SILENT_STRIP: 'false',
          INPUT_ASSUME_STRICT: 'false',
          GITHUB_OUTPUT: ghOutDefault,
        },
      },
    );
    assert.equal(assumeFalseRun.status, 0, assumeFalseRun.stderr);
    assert.match(fs.readFileSync(ghOutDefault, 'utf8'), /exit-code=0/);

    const ghOutStrict = path.join(tmpDir, 'github-output-assume-true.txt');
    const assumeTrueRun = spawnSync(
      'bash',
      ['-lc', `node --input-type=module -e '${scriptMatch[1]}'`],
      {
        cwd: tmpDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          ACTION_PATH: REPO_ROOT,
          INPUT_PATHS: `"${mcpFixture}"`,
          INPUT_TO: 'openai-chat-strict,anthropic-tools-strict',
          INPUT_FORMAT: 'table',
          INPUT_SARIF_FILE: '',
          INPUT_FAIL_ON_SILENT_STRIP: 'false',
          INPUT_ASSUME_STRICT: 'true',
          GITHUB_OUTPUT: ghOutStrict,
        },
      },
    );
    assert.equal(assumeTrueRun.status, 0, assumeTrueRun.stderr);
    assert.match(fs.readFileSync(ghOutStrict, 'utf8'), /exit-code=1/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI --assume-strict controls strict-only enforcement on MCP manifests and non-strict Chat/Anthropic tools', () => {
  const mcpPath = path.join(REPO_ROOT, 'fixtures', 'mcp-tools-list.json');

  // Without --assume-strict: openai-chat-strict and anthropic-tools-strict demote strict-only checks to UNKNOWN (exit 0)
  const defaultChatAndAnthropic = runCli([
    'scan',
    mcpPath,
    '--to',
    'openai-chat-strict,anthropic-tools-strict,anthropic-messages-output-config,gemini',
  ]);
  assert.equal(
    defaultChatAndAnthropic.status,
    0,
    `Expected exit 0 without --assume-strict, got ${defaultChatAndAnthropic.status}: ${defaultChatAndAnthropic.stdout}`,
  );
  assert.match(defaultChatAndAnthropic.stdout, /REJECT=0/);
  assert.match(defaultChatAndAnthropic.stdout, /\[UNKNOWN\]/);

  // With --assume-strict: strict-only rules enforce REJECT (exit 1)
  const assumedStrict = runCli([
    'scan',
    mcpPath,
    '--to',
    'openai-chat-strict,anthropic-tools-strict',
    '--assume-strict',
  ]);
  assert.equal(assumedStrict.status, 1, 'Expected exit 1 with --assume-strict on MCP manifest');
  assert.match(assumedStrict.stdout, /\[REJECT\]/);

  // openai-responses-strict remains REJECT even without --assume-strict
  const responsesStrict = runCli(['scan', mcpPath, '--to', 'openai-responses-strict']);
  assert.equal(
    responsesStrict.status,
    1,
    'Expected openai-responses-strict to stay REJECT on MCP manifest',
  );
});
