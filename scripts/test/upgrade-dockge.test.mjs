import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createDatabase } from "../../apps/api/lib/database.mjs";
import { createService } from "../../apps/api/lib/service.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const UPGRADE_SCRIPT = path.join(REPO_ROOT, "scripts/upgrade-dockge.sh");
const BACKUP_SCRIPT_SRC = path.join(REPO_ROOT, "scripts/backup-db.mjs");

function writeFakeReleaseTree(dir, version) {
  fs.mkdirSync(path.join(dir, "apps/api/lib"), { recursive: true });
  fs.mkdirSync(path.join(dir, "apps/web"), { recursive: true });
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "cipc-labequip-hub", version }, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "apps/api/server.mjs"), `// mock server ${version}\n`);
  fs.writeFileSync(path.join(dir, "apps/api/lib/database.mjs"), `// mock db ${version}\n`);
  for (const webFile of ["index.html", "app.js", "styles.css", "favicon.svg", "tutorial.html", "tutorial.js", "tutorial-api.js"]) {
    const content = webFile === "index.html"
      ? `<!doctype html><html><head><link href="styles.css?v=${version}"></head><body><script src="app.js?v=${version}"></script></body></html>\n`
      : `/* ${webFile} ${version} */\n`;
    fs.writeFileSync(path.join(dir, "apps/web", webFile), content);
  }
  fs.copyFileSync(BACKUP_SCRIPT_SRC, path.join(dir, "scripts/backup-db.mjs"));
  for (const scriptName of ["bootstrap-admin", "restore-drill", "operations-check", "import-attendance-roster"]) {
    fs.writeFileSync(path.join(dir, "scripts", `${scriptName}.mjs`), `// ${scriptName} ${version}\n`);
  }
}

function buildReleaseTarball(rootDir, version) {
  const srcRoot = path.join(rootDir, `tar-src-${version}`);
  const pkgDir = path.join(srcRoot, `CIPC-LabEquip-Hub-Public-${version}`);
  writeFakeReleaseTree(pkgDir, version);
  const tarball = path.join(rootDir, `release-v${version}.tar.gz`);
  execFileSync("tar", ["-czf", tarball, "-C", srcRoot, `CIPC-LabEquip-Hub-Public-${version}`]);
  return tarball;
}

function createFakeDockerScript(binDir) {
  const scriptPath = path.join(binDir, "docker");
  const code = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const stateFile = process.env.MOCK_DOCKER_STATE;
const stackDir = process.env.MOCK_STACK_DIR;
const dataFile = process.env.MOCK_DATA_FILE;
const backupDir = process.env.MOCK_BACKUP_DIR;
const realNode = process.env.MOCK_NODE_BIN;

function readState() {
  return JSON.parse(fs.readFileSync(stateFile, "utf8"));
}
function writeState(st) {
  fs.writeFileSync(stateFile, JSON.stringify(st, null, 2));
}
function readRuntimeVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(stackDir, "runtime/package.json"), "utf8")).version || "";
  } catch {
    return "";
  }
}
function readRuntimeIndex() {
  try {
    return fs.readFileSync(path.join(stackDir, "runtime/apps/web/index.html"), "utf8");
  } catch {
    return "";
  }
}

const args = process.argv.slice(2);
if (args[0] !== "compose") {
  console.error("Unsupported docker command:", args.join(" "));
  process.exit(1);
}
const sub = args[1];
const st = readState();
st.calls.push(args.join(" "));

if (sub === "ps") {
  if (args.includes("--status") && args.includes("running") && args.includes("--services")) {
    if (process.env.FAULT_PS_FAIL === "1") {
      writeState(st);
      console.error("Cannot connect to the Docker daemon at unix:///var/run/docker.sock");
      process.exit(1);
    }
    const out = [];
    if (st.apiRunning) out.push("api");
    if (st.webRunning) out.push("web");
    writeState(st);
    if (out.length) console.log(out.join("\\n"));
    process.exit(0);
  }
  writeState(st);
  console.log(\`api \${st.apiRunning ? "running" : "exited"} (\${st.mountedApiVersion})\\nweb \${st.webRunning ? "running" : "exited"}\`);
  process.exit(0);
}

if (sub === "stop") {
  const targets = args.slice(2);
  if (targets.includes("web") && process.env.FAULT_STOP_WEB_FAIL === "1" && !st.stopWebFailedOnce) {
    st.stopWebFailedOnce = true;
    writeState(st);
    console.error("simulated stop web failure");
    process.exit(1);
  }
  if (targets.includes("api") && process.env.FAULT_STOP_API_FAIL === "1" && !st.stopApiFailedOnce) {
    st.stopApiFailedOnce = true;
    writeState(st);
    console.error("simulated stop api failure");
    process.exit(1);
  }
  if (targets.includes("web")) st.webRunning = false;
  if (targets.includes("api")) st.apiRunning = false;
  writeState(st);
  process.exit(0);
}

if (sub === "up") {
  const hasApi = args.includes("api");
  const hasWeb = args.includes("web");
  const ver = readRuntimeVersion();
  const isTargetNew = ver === process.env.MOCK_TARGET_VERSION;
  const isRollback = !isTargetNew && st.upCount > 0;
  st.upCount += 1;
  if (isTargetNew && process.env.FAULT_UP_NEW_FAIL === "1") {
    writeState(st);
    console.error("simulated new container start failure");
    process.exit(1);
  }
  if (isRollback && process.env.FAULT_UP_ROLLBACK_FAIL === "1") {
    writeState(st);
    console.error("simulated old container rollback start failure");
    process.exit(1);
  }
  if (hasApi) {
    st.apiRunning = true;
    st.mountedApiVersion = (isTargetNew && process.env.FAULT_HEALTH_NEW_WRONG_VER === "1") ? "0.0.0-wrong" : ver;
  }
  if (hasWeb) {
    st.webRunning = true;
    st.mountedWebIndex = (isTargetNew && process.env.FAULT_WEB_STALE_ASSET === "1")
      ? st.mountedWebIndex
      : readRuntimeIndex();
  }
  writeState(st);
  process.exit(0);
}

if (sub === "exec" || sub === "run") {
  const serviceIdx = args.indexOf("api");
  const cmdArgs = args.slice(serviceIdx + 1);
  const joined = cmdArgs.join(" ");

  if (joined.includes("backup-db.mjs")) {
    if (process.env.FAULT_BACKUP_FAIL === "1") {
      writeState(st);
      console.error("SQLITE_BUSY: simulated backup failure");
      process.exit(1);
    }
    if (process.env.FAULT_BACKUP_REUSE_OLD === "1") {
      const existing = fs.readdirSync(backupDir).filter((n) => n.endsWith(".sqlite")).sort()[0];
      writeState(st);
      console.log(\`Verified SQLite backup: /backups/\${existing}\`);
      process.exit(0);
    }
    const res = spawnSync(realNode, [path.join(stackDir, "runtime/scripts/backup-db.mjs"), "--data", dataFile, "--output-dir", backupDir, "--keep", "14"], { encoding: "utf8" });
    if (res.status !== 0) {
      writeState(st);
      process.stderr.write(res.stderr || res.stdout);
      process.exit(res.status || 1);
    }
    const line = res.stdout.trim();
    const hostFile = line.replace(/^Verified SQLite backup:\\s*/, "");
    const baseName = path.basename(hostFile);
    if (process.env.FAULT_BACKUP_CORRUPT === "1") {
      fs.writeFileSync(hostFile, "corrupted-not-sqlite");
    }
    writeState(st);
    console.log(\`Verified SQLite backup: /backups/\${baseName}\`);
    process.exit(0);
  }

  // Handle node -e scripts (list backups, verify backup, read /app/package.json)
  const eIdx = args.indexOf("-e");
  if (eIdx >= 0) {
    let inline = args[eIdx + 1];
    const extraArgs = args.slice(eIdx + 2).map((a) => a.startsWith("/backups/") ? path.join(backupDir, path.basename(a)) : a);
    if (inline.includes("/app/package.json")) {
      writeState(st);
      process.stdout.write(st.mountedApiVersion || "");
      process.exit(0);
    }
    inline = inline.replaceAll("/backups", backupDir);
    const res = spawnSync(realNode, ["-e", inline, ...extraArgs], { encoding: "utf8" });
    writeState(st);
    process.stdout.write(res.stdout);
    process.stderr.write(res.stderr);
    process.exit(res.status || 0);
  }
}

writeState(st);
console.error("Unhandled mock docker args:", args.join(" "));
process.exit(1);
`;
  fs.writeFileSync(scriptPath, code, { mode: 0o755 });
  return scriptPath;
}

function createFakeMvWrapper(binDir) {
  const realMv = execFileSync("which", ["mv"], { encoding: "utf8" }).trim();
  const wrapperPath = path.join(binDir, "mv");
  const code = `#!/usr/bin/env bash
set -euo pipefail
src="$1"
dst="$2"
if [[ "\${FAULT_MV_FAIL_ON:-}" == "old" && "$src" == */runtime && "$dst" == */runtime.prev-* ]]; then
  echo "mv: simulated failure moving old runtime" >&2
  exit 1
fi
if [[ "\${FAULT_MV_FAIL_ON:-}" == "new" && "$src" == */.runtime-stage-* && "$dst" == */runtime ]]; then
  echo "mv: simulated failure installing new runtime" >&2
  exit 1
fi
exec "${realMv}" "$@"
`;
  fs.writeFileSync(wrapperPath, code, { mode: 0o755 });
  return wrapperPath;
}

async function setupDockgeFixture(t, { oldVersion = "1.5.0", targetVersion = "1.5.1", apiRunning = true, webRunning = true, preExistingBackup = true, extraEnv = {} } = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "dockge-upgrade-test-"));
  const stackDir = path.join(rootDir, "stack");
  const dataDir = path.join(rootDir, "data");
  const backupDir = path.join(rootDir, "backups");
  const binDir = path.join(rootDir, "bin");
  fs.mkdirSync(stackDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const envSentinel = "LAB_IP=192.168.10.20\nLAB_WIFI_CIDR=192.168.10.0/24\nEXTRA_ORIGINS=\n";
  const composeSentinel = "services:\n  api: {}\n  web: {}\n";
  const nginxSentinel = "server { listen 192.168.10.20:5255; }\n";
  fs.writeFileSync(path.join(stackDir, ".env"), envSentinel);
  fs.writeFileSync(path.join(stackDir, "compose.yaml"), composeSentinel);
  fs.writeFileSync(path.join(stackDir, "nginx.conf.template"), nginxSentinel);

  writeFakeReleaseTree(path.join(stackDir, "runtime"), oldVersion);
  const tarball = buildReleaseTarball(rootDir, targetVersion);

  // Create real synthetic SQLite database
  const dataFile = path.join(dataDir, "production.sqlite");
  const db = createDatabase(dataFile, { seedUsers: false, seedDemoOperations: false });
  const svc = createService(db);
  const firstLab = svc.listLaboratories()[0];
  svc.createEquipment({
    name: "示波器测试机",
    code: "SENT-001",
    lab: firstLab.name,
    owner: "合成保管人",
    metric: "1GHz",
    status: "available"
  }, { id: null, username: "test", displayName: "合成测试员", role: "developer" });
  db.close();

  if (preExistingBackup) {
    fs.copyFileSync(dataFile, path.join(backupDir, "cipc-labequip-20261201T000000Z-deadbeef.sqlite"));
  }

  const stateFile = path.join(rootDir, "mock-docker-state.json");
  const initialIndex = fs.readFileSync(path.join(stackDir, "runtime/apps/web/index.html"), "utf8");
  fs.writeFileSync(stateFile, JSON.stringify({
    apiRunning,
    webRunning,
    mountedApiVersion: oldVersion,
    mountedWebIndex: initialIndex,
    upCount: 0,
    calls: []
  }, null, 2));

  createFakeDockerScript(binDir);
  createFakeMvWrapper(binDir);

  // Real local HTTP health & index server controlled by mock docker state
  const server = http.createServer((req, res) => {
    const st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    const isNewMounted = st.mountedApiVersion === targetVersion;
    const isRollbackRun = !isNewMounted && st.upCount > 0;

    if (req.url === "/api/health") {
      if (!st.apiRunning) { res.writeHead(503); res.end('{"status":"down"}'); return; }
      if (isNewMounted && extraEnv.FAULT_HEALTH_NEW_TIMEOUT === "1") { res.writeHead(503); res.end('{"status":"starting"}'); return; }
      if (isRollbackRun && extraEnv.FAULT_HEALTH_ROLLBACK_TIMEOUT === "1") { res.writeHead(503); res.end('{"status":"broken"}'); return; }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", checkedAt: new Date().toISOString() }));
      return;
    }
    if (req.url === "/healthz") {
      if (!st.webRunning || !st.apiRunning) { res.writeHead(503); res.end("down"); return; }
      if (isNewMounted && extraEnv.FAULT_HEALTH_NEW_TIMEOUT === "1") { res.writeHead(503); res.end("down"); return; }
      if (isRollbackRun && extraEnv.FAULT_HEALTH_ROLLBACK_TIMEOUT === "1") { res.writeHead(503); res.end("down"); return; }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (req.url === "/") {
      if (!st.webRunning) { res.writeHead(503); res.end("down"); return; }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(st.mountedWebIndex || "");
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  t.after(() => {
    server.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  const env = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH}`,
    DOCKGE_STACK_DIR: stackDir,
    DOCKGE_API_HEALTH_URL: `http://127.0.0.1:${port}/api/health`,
    DOCKGE_WEB_HEALTH_URL: `http://127.0.0.1:${port}/healthz`,
    DOCKGE_WEB_INDEX_URL: `http://127.0.0.1:${port}/`,
    DOCKGE_BACKUP_HOST_DIR: backupDir,
    DOCKGE_DATA_HOST_FILE: dataFile,
    DOCKGE_RELEASE_TARBALL: tarball,
    DOCKGE_HEALTH_TIMEOUT: "2",
    DOCKGE_HEALTH_INTERVAL: "0",
    DOCKGE_CURL_CONNECT_TIMEOUT: "1",
    DOCKGE_CURL_MAX_TIME: "1",
    MOCK_DOCKER_STATE: stateFile,
    MOCK_STACK_DIR: stackDir,
    MOCK_DATA_FILE: dataFile,
    MOCK_BACKUP_DIR: backupDir,
    MOCK_NODE_BIN: process.execPath,
    MOCK_TARGET_VERSION: targetVersion,
    ...extraEnv
  };

  function run(cliArgs = [`v${targetVersion}`], overrideEnv = {}) {
    return new Promise((resolveRun, rejectRun) => {
      const child = spawn("bash", [UPGRADE_SCRIPT, ...cliArgs], { env: { ...env, ...overrideEnv }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
      child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
      child.on("error", rejectRun);
      child.on("close", (status, signal) => resolveRun({ status, signal, stdout, stderr }));
    });
  }

  function assertStackFilesAndDbIntact() {
    assert.equal(fs.readFileSync(path.join(stackDir, ".env"), "utf8"), envSentinel);
    assert.equal(fs.readFileSync(path.join(stackDir, "compose.yaml"), "utf8"), composeSentinel);
    assert.equal(fs.readFileSync(path.join(stackDir, "nginx.conf.template"), "utf8"), nginxSentinel);
    const checkDb = createDatabase(dataFile, { seed: false, seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
    try {
      assert.equal(checkDb.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      const eq = checkDb.prepare("SELECT code, name FROM equipment WHERE code = 'SENT-001'").get();
      assert.deepEqual({ ...eq }, { code: "SENT-001", name: "示波器测试机" });
    } finally {
      checkDb.close();
    }
  }

  function readMockState() {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
  }

  function runtimeVersion() {
    return JSON.parse(fs.readFileSync(path.join(stackDir, "runtime/package.json"), "utf8")).version;
  }

  return { rootDir, stackDir, dataFile, backupDir, env, run, assertStackFilesAndDbIntact, readMockState, runtimeVersion };
}

test("normal Dockge upgrade creates verified fresh backup, swaps runtime, preserves config/DB, and validates running version", async (t) => {
  const f = await setupDockgeFixture(t);
  const res = await f.run();
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /升级完成.*v1\.5\.1/);
  assert.equal(f.runtimeVersion(), "1.5.1");
  assert.equal(f.readMockState().apiRunning, true);
  assert.equal(f.readMockState().webRunning, true);
  assert.equal(f.readMockState().mountedApiVersion, "1.5.1");
  assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), false);
  assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge.lock")), false);
  // A fresh verified backup exists alongside the pre-existing backup
  const backups = fs.readdirSync(f.backupDir).filter((n) => n.endsWith(".sqlite"));
  assert.equal(backups.length, 2);
  // Recovery point directory preserved with unique name
  const prevDirs = fs.readdirSync(f.stackDir).filter((n) => n.startsWith("runtime.prev-1.5.0-"));
  assert.equal(prevDirs.length, 1);
  f.assertStackFilesAndDbIntact();
});

test("aborts before touching stack when docker compose ps status check fails", async (t) => {
  const f = await setupDockgeFixture(t, { extraEnv: { FAULT_PS_FAIL: "1" } });
  const res = await f.run();
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /【结果：升级前中止】.*无法检查 Docker Compose 运行状态/);
  assert.equal(f.runtimeVersion(), "1.5.0");
  assert.equal(f.readMockState().apiRunning, true);
  assert.equal(f.readMockState().webRunning, true);
  assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), false);
  f.assertStackFilesAndDbIntact();
});

test("aborts before touching stack when api container is stopped without explicit opt-in", async (t) => {
  const f = await setupDockgeFixture(t, { apiRunning: false, webRunning: false });
  const res = await f.run();
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /【结果：升级前中止】.*api 容器当前未运行/);
  assert.equal(f.runtimeVersion(), "1.5.0");
  assert.equal(f.readMockState().apiRunning, false);
  f.assertStackFilesAndDbIntact();

  // With explicit --allow-stopped-api, still requires verified cold backup and succeeds cleanly
  const optIn = await f.run(["v1.5.1", "--allow-stopped-api"]);
  assert.equal(optIn.status, 0, optIn.stderr);
  assert.equal(f.runtimeVersion(), "1.5.1");
  assert.equal(fs.readdirSync(f.backupDir).filter((n) => n.endsWith(".sqlite")).length, 2);
  f.assertStackFilesAndDbIntact();
});

test("aborts and restores web when backup fails, reuses old backup, or produces corrupted backup", async (t) => {
  for (const [label, fault] of [
    ["command failure", { FAULT_BACKUP_FAIL: "1" }],
    ["stale old backup masquerading as new", { FAULT_BACKUP_REUSE_OLD: "1" }],
    ["corrupted backup failing PRAGMA integrity_check", { FAULT_BACKUP_CORRUPT: "1" }]
  ]) {
    const f = await setupDockgeFixture(t, { extraEnv: fault });
    const res = await f.run();
    assert.notEqual(res.status, 0, label);
    assert.match(res.stderr, /【结果：升级前中止】/, label);
    assert.equal(f.runtimeVersion(), "1.5.0", label);
    assert.equal(f.readMockState().apiRunning, true, label);
    assert.equal(f.readMockState().webRunning, true, label);
    assert.equal(f.readMockState().mountedApiVersion, "1.5.0", label);
    assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), false, label);
    f.assertStackFilesAndDbIntact();
  }
});

test("recovers cleanly when stopping web or api fails before swap", async (t) => {
  for (const fault of [{ FAULT_STOP_WEB_FAIL: "1" }, { FAULT_STOP_API_FAIL: "1" }]) {
    const f = await setupDockgeFixture(t, { extraEnv: fault });
    const res = await f.run();
    assert.notEqual(res.status, 0);
    assert.equal(f.runtimeVersion(), "1.5.0");
    assert.equal(f.readMockState().apiRunning, true);
    assert.equal(f.readMockState().webRunning, true);
    assert.equal(f.readMockState().mountedApiVersion, "1.5.0");
    assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), false);
    f.assertStackFilesAndDbIntact();
  }
});

test("recovers cleanly when either the first or second directory mv fails", async (t) => {
  for (const phase of ["old", "new"]) {
    const f = await setupDockgeFixture(t, { extraEnv: { FAULT_MV_FAIL_ON: phase } });
    const res = await f.run();
    assert.notEqual(res.status, 0, `mv fail on ${phase}`);
    assert.match(res.stderr, /【结果：升级失败，旧版已恢复】/, `mv fail on ${phase}`);
    assert.match(res.stderr, /新版本容器尚未启动/, `mv fail on ${phase}`);
    assert.equal(f.runtimeVersion(), "1.5.0", `mv fail on ${phase}`);
    assert.equal(f.readMockState().apiRunning, true, `mv fail on ${phase}`);
    assert.equal(f.readMockState().webRunning, true, `mv fail on ${phase}`);
    assert.equal(f.readMockState().mountedApiVersion, "1.5.0", `mv fail on ${phase}`);
    assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), false, `mv fail on ${phase}`);
    f.assertStackFilesAndDbIntact();
  }
});

test("rolls back with non-zero exit when new container startup, health timeout, wrong running version, or stale web asset fails", async (t) => {
  for (const [label, fault] of [
    ["new up failure", { FAULT_UP_NEW_FAIL: "1" }],
    ["new health timeout", { FAULT_HEALTH_NEW_TIMEOUT: "1" }],
    ["wrong container version", { FAULT_HEALTH_NEW_WRONG_VER: "1" }],
    ["stale web index asset version", { FAULT_WEB_STALE_ASSET: "1" }]
  ]) {
    const f = await setupDockgeFixture(t, { extraEnv: fault });
    const res = await f.run();
    assert.notEqual(res.status, 0, label);
    assert.match(res.stderr, /【结果：升级失败，旧版已恢复】/, label);
    assert.match(res.stderr, /已验证恢复版本： v1\.5\.0/, label);
    assert.match(res.stderr, /仅回滚了代码，未覆盖现库/, label);
    assert.equal(f.runtimeVersion(), "1.5.0", label);
    assert.equal(f.readMockState().apiRunning, true, label);
    assert.equal(f.readMockState().webRunning, true, label);
    assert.equal(f.readMockState().mountedApiVersion, "1.5.0", label);
    const failedDirs = fs.readdirSync(f.stackDir).filter((n) => n.startsWith("runtime.failed-1.5.1-"));
    assert.equal(failedDirs.length, 1, label);
    assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), false, label);
    f.assertStackFilesAndDbIntact();
  }
});

test("never falsely claims rollback succeeded when old container startup or health verification fails", async (t) => {
  for (const [label, fault] of [
    ["rollback container up failure", { FAULT_HEALTH_NEW_TIMEOUT: "1", FAULT_UP_ROLLBACK_FAIL: "1" }],
    ["rollback health timeout", { FAULT_HEALTH_NEW_TIMEOUT: "1", FAULT_HEALTH_ROLLBACK_TIMEOUT: "1" }]
  ]) {
    const f = await setupDockgeFixture(t, { extraEnv: fault });
    const res = await f.run();
    assert.notEqual(res.status, 0, label);
    assert.doesNotMatch(res.stderr, /【结果：升级失败，旧版已恢复】/, label);
    assert.match(res.stderr, /【结果：自动恢复失败，需要人工介入】/, label);
    assert.match(res.stderr, /人工恢复步骤/, label);
    assert.match(res.stderr, /严禁在未保护现库前直接用旧备份覆盖/, label);
    // State file is preserved on disk for manual inspection
    assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), true, label);
    const state = JSON.parse(fs.readFileSync(path.join(f.stackDir, ".upgrade-dockge-state"), "utf8"));
    assert.equal(state.stage, "ROLLBACK_FAILED", label);
    f.assertStackFilesAndDbIntact();
  }
});

test("blocks concurrent upgrade via atomic lock and refuses to run over an unclean prior state file", async (t) => {
  const f = await setupDockgeFixture(t);

  // 1) Pre-held lock simulates active concurrent upgrade
  const lockDir = path.join(f.stackDir, ".upgrade-dockge.lock");
  fs.mkdirSync(lockDir);
  fs.writeFileSync(path.join(lockDir, "owner"), `pid=${process.pid}\ntarget=v1.5.1\n`);
  const concurrent = await f.run();
  assert.equal(concurrent.status, 75);
  assert.match(concurrent.stderr, /【结果：升级前中止】.*并发升级/);
  assert.equal(fs.existsSync(lockDir), true); // Did not steal or remove another process's lock
  assert.equal(f.runtimeVersion(), "1.5.0");
  fs.rmSync(lockDir, { recursive: true, force: true });

  // 2) Pre-existing state file simulates power loss / kill -9 interruption
  const stateFile = path.join(f.stackDir, ".upgrade-dockge-state");
  fs.writeFileSync(stateFile, JSON.stringify({ stage: "OLD_MOVED", oldVersion: "1.5.0", targetVersion: "1.5.1" }));
  const unclean = await f.run();
  assert.notEqual(unclean.status, 0);
  assert.match(unclean.stderr, /【结果：升级前中止】.*上次升级未正常结束/);
  assert.equal(fs.existsSync(stateFile), true);
  assert.equal(f.runtimeVersion(), "1.5.0");
  f.assertStackFilesAndDbIntact();
});
