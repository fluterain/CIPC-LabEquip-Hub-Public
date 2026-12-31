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
    if (process.env.FAULT_PS_FAIL === "1" || (process.env.FAULT_PS_ROLLBACK_FAIL === "1" && st.upCount > 0)) {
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
  if (process.env.FAULT_STOP_ROLLBACK_FAIL === "1" && st.upCount > 0) {
    writeState(st);
    console.error("simulated rollback stop failure");
    process.exit(1);
  }
  if (process.env.FAULT_STOP_ROLLBACK_STILL_RUNNING === "1" && st.upCount > 0) {
    writeState(st);
    process.exit(0);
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
  // Read-only reminder when existing nginx.conf.template lacks client_max_body_size
  assert.match(res.stdout, /client_max_body_size 16m/);
  f.assertStackFilesAndDbIntact();
});

test("aborts before switching runtime when DOCKGE_RELEASE_SHA256 does not match tarball", async (t) => {
  const f = await setupDockgeFixture(t, {
    extraEnv: { DOCKGE_RELEASE_SHA256: "0".repeat(64) }
  });
  const res = await f.run();
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /SHA-256 校验失败/);
  assert.equal(f.runtimeVersion(), "1.5.0");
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

test("nginx.conf.template client_max_body_size quick checker handles standard templates, server inheritance, overrides, comments, and envsubst placeholders", (t) => {
  const scriptText = fs.readFileSync(UPGRADE_SCRIPT, "utf8");
  const match = scriptText.match(/python3 - "\$\{STACK_DIR\}\/nginx\.conf\.template" <<'PY'\n([\s\S]*?)\nPY/);
  assert.ok(match, "Expected embedded Python Nginx checker in upgrade-dockge.sh");
  const pyCode = match[1];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-nginx-check-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const cases = [
    ["valid in location /api/", "server {\n  location /api/ {\n    client_max_body_size 16m;\n    proxy_pass http://api:3000;\n  }\n}\n", 0],
    ["valid inherited from server", "server {\n  client_max_body_size 20m;\n  location /api/ {\n    proxy_pass http://api:3000;\n  }\n}\n", 0],
    ["valid unlimited 0 in location /api/", "server {\n  location /api/ {\n    client_max_body_size 0;\n  }\n}\n", 0],
    ["rejects 16m only in /static/", "server {\n  location /static/ {\n    client_max_body_size 16m;\n  }\n  location /api/ {\n    proxy_pass http://api:3000;\n  }\n}\n", 1],
    ["rejects server 16m overridden to 1m in /api/", "server {\n  client_max_body_size 16m;\n  location /api/ {\n    client_max_body_size 1m;\n  }\n}\n", 1],
    ["rejects nested /api/attendance/ 1m inside /api/ 16m", "server {\n  location /api/ {\n    client_max_body_size 16m;\n    location /api/attendance/ {\n      client_max_body_size 1m;\n    }\n  }\n}\n", 1],
    ["allows nested /api/attendance/ inheriting /api/ 16m", "server {\n  location /api/ {\n    client_max_body_size 16m;\n    location /api/attendance/ {\n      proxy_pass http://api:3000;\n    }\n  }\n}\n", 0],
    ["rejects server 1m when only = /api/health has 16m", "server {\n  client_max_body_size 1m;\n  location / {\n    proxy_pass http://api:3000;\n  }\n  location = /api/health {\n    client_max_body_size 16m;\n  }\n}\n", 1],
    ["rejects unexpanded include inside /api/ block", "server {\n  client_max_body_size 16m;\n  location /api/ {\n    include /etc/nginx/snippets/limits.conf;\n  }\n}\n", 1],
    ["rejects outer unexpanded include alongside 16m server block", "include /etc/nginx/conf.d/*.conf;\nserver {\n  client_max_body_size 16m;\n  location /api/ {\n    proxy_pass http://api:3000;\n  }\n}\n", 1],
    ["ignores include inside unrelated /static/ location when /api/ is 16m", "server {\n  location /static/ {\n    include /etc/nginx/mime.types;\n  }\n  location /api/ {\n    client_max_body_size 16m;\n  }\n}\n", 0],
    ["allows envsubst ${LAB_IP} and ${LAB_WIFI_CIDR} in standard templates", "server {\n  listen ${LAB_IP}:5255;\n  allow ${LAB_WIFI_CIDR};\n  location /api/ {\n    client_max_body_size 16m;\n  }\n}\n", 0],
    ["rejects commented out 16m", "server {\n  location /api/ {\n    # client_max_body_size 16m;\n    proxy_pass http://api:3000;\n  }\n}\n", 1]
  ];

  for (const [label, conf, expectedExit] of cases) {
    const confPath = path.join(tmpDir, "nginx.conf.template");
    fs.writeFileSync(confPath, conf, "utf8");
    const res = spawnSync("python3", ["-c", pyCode, confPath], { encoding: "utf8" });
    assert.equal(res.status, expectedExit, `${label}: expected exit ${expectedExit}, got ${res.status} (${res.stderr})`);
  }

  for (const relPath of ["deploy/dockge/nginx.conf.template", "deploy/lan/nginx.conf", "deploy/vps/nginx.conf"]) {
    const res = spawnSync("python3", ["-c", pyCode, path.join(REPO_ROOT, relPath)], { encoding: "utf8" });
    assert.equal(res.status, 0, `Real deployment template ${relPath} should pass quick check (${res.stderr})`);
  }
});

test("manual recovery validator enforces strict SemVer 2.0.0, mandatory oldVersion, and path boundary identically in script and guide", (t) => {
  const guidePath = path.join(REPO_ROOT, "docs", "TEACHER_UPGRADE_GUIDE_v1.6.2.md");
  const guideText = fs.readFileSync(guidePath, "utf8");
  const docMatch = guideText.match(/python3 - "\$STACK_DIR" "\$STATE_FILE" <<'PY'\n([\s\S]*?)\nPY/);
  assert.ok(docMatch, "Expected recovery validator Python snippet in TEACHER_UPGRADE_GUIDE_v1.6.2.md");
  const docPy = docMatch[1];

  // Expand print_manual_recovery_guide through real bash to verify unquoted heredoc escaping!
  const scriptText = fs.readFileSync(UPGRADE_SCRIPT, "utf8");
  const fnMatch = scriptText.match(/print_manual_recovery_guide\(\) \{[\s\S]*?\n\}/);
  assert.ok(fnMatch, "Expected print_manual_recovery_guide in upgrade-dockge.sh");
  const expandRes = spawnSync("bash", ["-c", `
    docker() { echo "mock-ps"; }
    STAGE="simulated"
    BACKUP_BASENAME=""
    BACKUP_HOST_DIR=""
    BACKUP_CONTAINER_PATH=""
    FAILED_RUNTIME=""
    STACK_DIR="/opt/stacks/cipc-labequip"
    STATE_FILE="/opt/stacks/cipc-labequip/.upgrade-dockge-state"
    PREV_RUNTIME="/opt/stacks/cipc-labequip/runtime.prev-1.6.0-20261230T000000Z"
    API_HEALTH_URL="http://127.0.0.1:4000/api/health"
    WEB_HEALTH_URL="http://127.0.0.1:5255/healthz"
    DATA_HOST_FILE="/var/lib/cipc-labequip-dockge/data/production.sqlite"
    LOCK_DIR="/opt/stacks/cipc-labequip/.upgrade-dockge.lock"
    ${fnMatch[0]}
    print_manual_recovery_guide "simulated"
  `], { encoding: "utf8" });
  assert.equal(expandRes.status, 0, expandRes.stderr);
  const scriptMatch = expandRes.stderr.match(/python3 - "\$STACK_DIR" "\$STATE_FILE" <<'PY'\n([\s\S]*?)\nPY/);
  assert.ok(scriptMatch, "Expected expanded recovery validator Python snippet in print_manual_recovery_guide output");
  assert.equal(scriptMatch[1], docPy, "Expanded script validator and guide validator MUST match byte-for-byte");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-recovery-val-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const prevDir = path.join(tmpDir, "runtime.prev-1.6.0-test");
  fs.mkdirSync(prevDir);
  const statePath = path.join(tmpDir, ".upgrade-dockge-state");

  const runValidator = (stateObj, pkgVersion) => {
    fs.writeFileSync(statePath, JSON.stringify(stateObj), "utf8");
    if (pkgVersion === null) {
      fs.rmSync(path.join(prevDir, "package.json"), { force: true });
    } else {
      fs.writeFileSync(path.join(prevDir, "package.json"), JSON.stringify({ version: pkgVersion }), "utf8");
    }
    return spawnSync("python3", ["-c", docPy, tmpDir, statePath], { encoding: "utf8" });
  };

  for (const validVer of ["1.6.0", "1.6.0-rc.1", "1.6.0+build.1", "1.6.0-rc.1+build.1"]) {
    const r = runValidator({ prevRuntime: prevDir, oldVersion: validVer }, validVer);
    assert.equal(r.status, 0, `valid ${validVer}: ${r.stderr}`);
  }
  for (const badVer of ["1.6.0.1", "01.2.3", "1.02.3", "1.6.0-01", "v1.6.0", " 1.6.0 ", "1.6.0\n", "1.6.0 "]) {
    const r = runValidator({ prevRuntime: prevDir, oldVersion: badVer }, "1.6.0");
    assert.notEqual(r.status, 0, `should reject invalid oldVersion ${JSON.stringify(badVer)}`);
    const r2 = runValidator({ prevRuntime: prevDir, oldVersion: badVer }, badVer);
    assert.notEqual(r2.status, 0, `should reject invalid SemVer ${JSON.stringify(badVer)}`);
  }
  assert.notEqual(runValidator({ prevRuntime: prevDir }, "1.6.0").status, 0, "should reject missing oldVersion");
  assert.notEqual(runValidator({ prevRuntime: prevDir, oldVersion: "" }, "1.6.0").status, 0, "should reject empty oldVersion");
  assert.notEqual(runValidator({ prevRuntime: prevDir, oldVersion: "1.6.0" }, "1.6.1").status, 0, "should reject mismatched version");
  assert.notEqual(runValidator({ prevRuntime: path.join(tmpDir, "..", "runtime.prev-escape"), oldVersion: "1.6.0" }, "1.6.0").status, 0, "should reject parent escape");

  // P2-02: Both guide and print_manual_recovery_guide MUST document Branch A (intact runtime, no prevRuntime yet)
  assert.match(guideText, /情况 A（尚未移动旧版目录或旧版已归位/);
  assert.match(expandRes.stderr, /情况 A（尚未移动旧版目录或旧版已归位/);
  const branchAMatch = guideText.match(/python3 -c '([^']+)'/);
  assert.ok(branchAMatch, "Expected Branch A runtime version check command in guide");
  const rtDir = path.join(tmpDir, "runtime");
  fs.mkdirSync(rtDir);
  fs.writeFileSync(statePath, JSON.stringify({ stage: "ALL_STOPPED", oldVersion: "1.6.0" }), "utf8");
  fs.writeFileSync(path.join(rtDir, "package.json"), JSON.stringify({ version: "1.6.0" }), "utf8");
  const branchAOk = spawnSync("python3", ["-c", branchAMatch[1], statePath, path.join(rtDir, "package.json")], { encoding: "utf8" });
  assert.equal(branchAOk.status, 0, branchAOk.stderr);
  assert.match(branchAOk.stdout, /OK v1\.6\.0/);
  fs.writeFileSync(path.join(rtDir, "package.json"), JSON.stringify({ version: "1.6.1" }), "utf8");
  const branchABad = spawnSync("python3", ["-c", branchAMatch[1], statePath, path.join(rtDir, "package.json")], { encoding: "utf8" });
  assert.notEqual(branchABad.status, 0, "Branch A check must fail when runtime version mismatches oldVersion");
});

test("stopped-api rollback verifies containers actually stopped and enters ROLLBACK_FAILED if stop or ps check fails", async (t) => {
  // 1) Normal stopped-api rollback succeeds when stop succeeds and containers are confirmed stopped
  const okFixture = await setupDockgeFixture(t, {
    apiRunning: false,
    webRunning: false,
    extraEnv: { FAULT_HEALTH_NEW_TIMEOUT: "1" }
  });
  const okRes = await okFixture.run(["v1.5.1", "--allow-stopped-api"]);
  assert.notEqual(okRes.status, 0);
  assert.match(okRes.stderr, /【结果：升级失败，旧版代码已恢复（服务保持原停止状态）】/);
  assert.match(okRes.stderr, /已确认 api 与 web 容器均处于停止状态/);
  assert.equal(okFixture.runtimeVersion(), "1.5.0");
  assert.equal(okFixture.readMockState().apiRunning, false);
  assert.equal(okFixture.readMockState().webRunning, false);
  assert.equal(fs.existsSync(path.join(okFixture.stackDir, ".upgrade-dockge-state")), false);

  // 2) Fault cases: stop fails, containers remain running after stop, or ps fails -> MUST NOT clear state or report stopped!
  for (const [label, fault] of [
    ["stop returns non-zero", { FAULT_HEALTH_NEW_TIMEOUT: "1", FAULT_STOP_ROLLBACK_FAIL: "1" }],
    ["containers remain running after stop", { FAULT_HEALTH_NEW_TIMEOUT: "1", FAULT_STOP_ROLLBACK_STILL_RUNNING: "1" }],
    ["docker compose ps fails after stop", { FAULT_HEALTH_NEW_TIMEOUT: "1", FAULT_PS_ROLLBACK_FAIL: "1" }]
  ]) {
    const f = await setupDockgeFixture(t, { apiRunning: false, webRunning: false, extraEnv: fault });
    const res = await f.run(["v1.5.1", "--allow-stopped-api"]);
    assert.notEqual(res.status, 0, label);
    assert.doesNotMatch(res.stderr, /【结果：升级失败，旧版代码已恢复（服务保持原停止状态）】/, label);
    assert.match(res.stderr, /【结果：自动恢复失败，需要人工介入】/, label);
    assert.equal(fs.existsSync(path.join(f.stackDir, ".upgrade-dockge-state")), true, label);
    const st = JSON.parse(fs.readFileSync(path.join(f.stackDir, ".upgrade-dockge-state"), "utf8"));
    assert.equal(st.stage, "ROLLBACK_FAILED", label);
    f.assertStackFilesAndDbIntact();
  }
});
