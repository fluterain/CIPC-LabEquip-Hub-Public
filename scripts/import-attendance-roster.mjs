#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase } from "../apps/api/lib/database.mjs";
import { createService } from "../apps/api/lib/service.mjs";
import { parseRosterRecords } from "../apps/api/lib/spreadsheet.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function printUsage() {
  console.log(`用法：
  node scripts/import-attendance-roster.mjs <名单文件.xlsx|名单文件.csv> [选项]

选项：
  --db <路径>     指定目标 SQLite 数据库路径（默认读取 DATABASE_PATH，否则优先使用 apps/api/data/production.sqlite）
  --dry-run       仅解析文件并预览将新增/更新的学生人数，不写入数据库
  --help, -h      显示帮助信息

说明：
  - 兼容四列模板表头（学生姓名 / 学号 / 导师姓名 / 硕士/博士），也支持门禁工号、备注列。
  - 安全增量导入：仅更新/新增 attendance_roster 表，不会改动现有设备、预约、账号或历史门禁记录。
  - 联合指导导师（如“导师甲/导师乙”）会自动同时归入两位导师的分表统计。`);
}

function parseCliArgs(argv) {
  let filePath = "";
  let dbPath = "";
  let dryRun = false;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--db") {
      dbPath = argv[++i] || "";
    } else if (arg.startsWith("--db=")) {
      dbPath = arg.slice(5);
    } else if (!arg.startsWith("-") && !filePath) {
      filePath = arg;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { filePath, dbPath, dryRun, help };
}

function resolveDatabasePath(explicitPath) {
  if (explicitPath) return path.resolve(explicitPath);
  if (process.env.DATABASE_PATH) return path.resolve(process.env.DATABASE_PATH);
  const prodPath = path.join(rootDir, "apps/api/data/production.sqlite");
  if (existsSync(prodPath)) return prodPath;
  return path.join(rootDir, "apps/api/data/development.sqlite");
}

function splitAdvisorNames(value) {
  return String(value || "")
    .split(/[/／、,，;；]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function runImportAttendanceRosterCli(argv = process.argv.slice(2)) {
  const { filePath, dbPath, dryRun, help } = parseCliArgs(argv);
  if (help || !filePath) {
    printUsage();
    return { exitCode: help ? 0 : 1 };
  }

  const resolvedFile = path.resolve(filePath);
  if (!existsSync(resolvedFile)) {
    throw new Error(`找不到名单文件：${resolvedFile}`);
  }
  const resolvedDb = resolveDatabasePath(dbPath);
  const buffer = readFileSync(resolvedFile);
  const fileName = path.basename(resolvedFile);
  const parsed = parseRosterRecords(buffer, fileName);
  const advisors = [...new Set(parsed.records.flatMap((r) => splitAdvisorNames(r.advisorName)))].sort((a, b) => a.localeCompare(b, "zh-CN"));

  if (dryRun) {
    const summary = {
      dryRun: true,
      fileName,
      sheetName: parsed.sheetName,
      dbPath: resolvedDb,
      total: parsed.records.length,
      skipped: parsed.skippedInvalid,
      advisorCount: advisors.length,
      advisors
    };
    console.log(`[预检完成] 文件：${fileName}（工作表：${parsed.sheetName}）`);
    console.log(`目标数据库：${resolvedDb}`);
    console.log(`解析有效学生：${summary.total} 人（跳过空行 ${summary.skipped} 行），涉及导师 ${summary.advisorCount} 位：${advisors.join("、") || "无"}`);
    console.log("当前为 --dry-run 预检模式，未写入数据库。去掉 --dry-run 即可正式导入。");
    return { exitCode: 0, summary };
  }

  if (!existsSync(resolvedDb)) {
    throw new Error(`目标数据库不存在：${resolvedDb}（请用 --db 指定正在运行的 SQLite 文件路径）`);
  }

  const db = createDatabase(resolvedDb, { seedUsers: false, seedDemoOperations: false });
  try {
    const service = createService(db, { sessionTtlMs: 3600_000, cookieSecure: false });
    const result = service.importAttendanceRoster(
      { fileName, contentBase64: buffer.toString("base64") },
      { id: null, username: "cli-import", displayName: "命令行导入", role: "admin" }
    );
    const conflicts = Array.isArray(result.conflicts) ? result.conflicts : [];
    console.log(`[导入成功] 数据库：${resolvedDb}`);
    console.log(`文件：${result.fileName} · 总计 ${result.total} 人 · 新增 ${result.inserted} 人 · 更新 ${result.updated} 人 · 跳过空行 ${result.skipped} 行 · 冲突跳过 ${conflicts.length} 条`);
    console.log(`涉及导师（${advisors.length} 位）：${advisors.join("、") || "无"}`);
    if (conflicts.length) {
      console.warn("[警告] 以下记录存在标识冲突或歧义，已自动跳过，请补填学号或手动核对：");
      for (const item of conflicts) {
        console.warn(`  - ${item.studentName}（目标导师：${item.advisorName || "未填"}）：${item.reason}`);
      }
    }
    return { exitCode: 0, result };
  } finally {
    db.close();
  }
}

function isDirectMainModule(argvPath = process.argv[1], moduleUrl = import.meta.url) {
  if (!argvPath) return false;
  const target = fileURLToPath(moduleUrl);
  const resolved = path.resolve(argvPath);
  if (resolved === target) return true;
  try {
    return realpathSync(resolved) === realpathSync(target);
  } catch {
    return false;
  }
}

if (isDirectMainModule()) {
  try {
    const outcome = runImportAttendanceRosterCli();
    process.exitCode = outcome.exitCode;
  } catch (error) {
    console.error(`[导入失败] ${error.message || error}`);
    process.exitCode = 1;
  }
}
