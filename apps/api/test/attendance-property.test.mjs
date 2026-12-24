import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deflateRawSync } from "node:zlib";
import { createDatabase } from "../lib/database.mjs";
import { createService } from "../lib/service.mjs";
import { createApp } from "../server.mjs";
import { parseAttendanceRecords, parseRosterRecords, excelSerialToDateTime } from "../lib/spreadsheet.mjs";
import { runImportAttendanceRosterCli } from "../../../scripts/import-attendance-roster.mjs";

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(files) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const compBuf = deflateRawSync(rawBuf);
    const sum = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localChunks.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(sum, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    centralChunks.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function buildHikvisionXlsx(rows) {
  const strings = [];
  const strIdx = (text) => {
    const idx = strings.indexOf(text);
    if (idx >= 0) return idx;
    strings.push(text);
    return strings.length - 1;
  };
  const colName = (i) => String.fromCharCode(65 + i);
  const xmlRows = rows.map((row, rIdx) => {
    const cells = row.map((val, cIdx) => {
      const ref = `${colName(cIdx)}${rIdx + 1}`;
      if (val === "" || val === null || val === undefined) return "";
      if (typeof val === "number") return `<c r="${ref}"><v>${val}</v></c>`;
      return `<c r="${ref}" t="s"><v>${strIdx(String(val))}</v></c>`;
    }).join("");
    return `<row r="${rIdx + 1}">${cells}</row>`;
  }).join("");
  const sstXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</t></si>`).join("")}</sst>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xmlRows}</sheetData></worksheet>`;
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="事件列表" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  return buildMinimalZip({
    "xl/workbook.xml": workbookXml,
    "xl/_rels/workbook.xml.rels": relsXml,
    "xl/sharedStrings.xml": sstXml,
    "xl/worksheets/sheet1.xml": sheetXml
  });
}

const sampleHikvisionRows = [
  ["工号", "姓名", "卡号", "事件主类型", "事件次类型", "时间", "远程主机地址", "门编号", "读卡器编号", "进出门", "考勤状态", "佩戴口罩", "佩戴安全帽", "二维码URL", "流水号"],
  ["1", "测试", "10001", "事件", "人脸认证通过", "2026/12/20 12:48:17", "", 1, 1, "IN", "上班", "否", "未知", "", 1],
  ["101", "示例甲", "", "事件", "人脸认证通过", "2026/12/21 08:30:10", "", 1, 1, "IN", "上班", "否", "未知", "", 2],
  ["101", "示例甲", "", "事件", "人脸认证通过", "2026/12/21 08:30:12", "", 1, 1, "IN", "上班", "否", "未知", "", 3],
  ["101", "示例甲", "", "事件", "人脸认证通过", "2026/12/21 23:15:00", "", 1, 1, "IN", "下班", "否", "未知", "", 4],
  ["102", "示例乙", "", "事件", "人脸认证通过", "2026/12/22 09:10:00", "", 1, 1, "IN", "上班", "否", "未知", "", 5],
  ["", "", "9990001", "事件", "合法卡认证通过", "2026/12/22 10:00:00", "", 1, 1, "IN", "未定义", "", "", "", 6],
  ["", "", "", "事件", "人脸认证失败", "2026/12/22 11:00:00", "", 1, 1, "IN", "未定义", "否", "未知", "", 7],
  ["", "", "", "报警", "设备防拆报警", "2026/12/22 11:05:00", "", "", "", "", "未定义", "", "", "", 8],
  ["", "", "", "事件", "开门按钮按下", "2026/12/22 17:30:00", "", 1, "", "", "未定义", "", "", "", 9]
];

describe("spreadsheet parser, attendance analytics, facility records, and cockpit summary", () => {
  it("parses compressed Hikvision XLSX and CSV files without external dependencies", () => {
    const xlsxBuffer = buildHikvisionXlsx(sampleHikvisionRows);
    const parsed = parseAttendanceRecords(xlsxBuffer, "hikvision.xlsx");
    assert.equal(parsed.sheetName, "事件列表");
    assert.equal(parsed.records.length, 9);
    assert.equal(parsed.records[1].personName, "示例甲");
    assert.equal(parsed.records[1].category, "attendance_pass");
    assert.equal(parsed.records[5].category, "card_pass");
    assert.equal(parsed.records[6].category, "auth_fail");
    assert.equal(parsed.records[7].category, "device_alert");
    assert.equal(parsed.records[8].category, "exit_button");
    assert.equal(excelSerialToDateTime(46378.5).slice(0, 10), "2026-12-22");

    const csv = `\ufeff工号,姓名,事件主类型,事件次类型,时间,考勤状态,流水号\r\n103,示例丙,事件,人脸认证通过,2026-12-22 14:20:05,上班,100\r\n`;
    const csvParsed = parseAttendanceRecords(Buffer.from(csv, "utf8"), "export.csv");
    assert.equal(csvParsed.records.length, 1);
    assert.equal(csvParsed.records[0].eventTime, "2026-12-22 14:20:05");
  });

  it("never seeds demo attendance or roster data when seedDemoOperations is false", () => {
    const db = createDatabase(":memory:", { seedUsers: false });
    const service = createService(db);
    assert.equal(service.listAttendanceImports().length, 0);
    assert.equal(service.listAttendanceRoster().length, 0);
    db.close();
  });

  it("imports, deduplicates, summarizes attendance, and serves cockpit summary over HTTP", async () => {
    const db = createDatabase(":memory:", { seedUsers: true });
    const service = createService(db);
    const app = createApp(service);
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    const { port } = app.address();
    const base = `http://127.0.0.1:${port}`;

    async function login(username, password) {
      let res = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
      });
      let cookie = res.headers.get("set-cookie").split(";")[0];
      const user = (await res.json()).data;
      if (user.mustChangePassword) {
        res = await fetch(`${base}/api/auth/change-password`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ currentPassword: password, newPassword: "Password123" })
        });
        cookie = res.headers.get("set-cookie").split(";")[0];
      }
      return cookie;
    }

    try {
      const devCookie = await login("developer", "123456");
      const memberCookie = await login("member01", "123456");
      const xlsxBase64 = buildHikvisionXlsx(sampleHikvisionRows).toString("base64");

      // Unauthenticated requests are rejected, while member and developer share full attendance import capability
      const unauth = await fetch(`${base}/api/attendance/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: "events.xlsx", contentBase64: xlsxBase64 })
      });
      assert.equal(unauth.status, 401);

      // Member imports XLSX cleanly (unified capability across all authenticated roles)
      const firstImportRes = await fetch(`${base}/api/attendance/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: memberCookie },
        body: JSON.stringify({ fileName: "events.xlsx", sourceLabel: "1号门", contentBase64: xlsxBase64 })
      });
      assert.equal(firstImportRes.status, 201);
      const firstImport = (await firstImportRes.json()).data;
      assert.equal(firstImport.importRecord.insertedRows, 9);
      assert.equal(firstImport.importRecord.duplicateRows, 0);

      // Re-importing same file deduplicates cleanly
      const secondImportRes = await fetch(`${base}/api/attendance/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: devCookie },
        body: JSON.stringify({ fileName: "events.xlsx", sourceLabel: "1号门", contentBase64: xlsxBase64 })
      });
      assert.equal(secondImportRes.status, 201);
      const secondImport = (await secondImportRes.json()).data;
      assert.equal(secondImport.importRecord.insertedRows, 0);
      assert.equal(secondImport.importRecord.duplicateRows, 9);

      // Attendance summary excludes 测试 and collapses 2s burst by default
      const summaryRes = await fetch(`${base}/api/attendance/summary`, { headers: { Cookie: memberCookie } });
      assert.equal(summaryRes.status, 200);
      const summary = (await summaryRes.json()).data;
      assert.equal(summary.totals.uniquePeople, 2);
      assert.equal(summary.totals.effectivePunches, 3);
      assert.equal(summary.totals.collapsedDuplicates, 1);
      assert.equal(summary.totals.lateNightPunches, 1);
      assert.equal(summary.totals.cardPassEvents, 1);
      assert.equal(summary.totals.authFailEvents, 1);
      assert.equal(summary.totals.deviceAlertEvents, 1);

      // Cockpit summary integrates attendance, equipment, reservations, maintenance, and procurement
      const cockpitRes = await fetch(`${base}/api/dashboard/summary?range=7d`, { headers: { Cookie: devCookie } });
      assert.equal(cockpitRes.status, 200);
      const cockpit = (await cockpitRes.json()).data;
      assert.equal(cockpit.attendance.totals.effectivePunches, 3);
      assert.equal(cockpit.property, undefined);
      assert.ok(cockpit.labMatrix.length >= 1);
      assert.equal(cockpit.monitorIndicators.length, 8);
      assert.match(cockpit.monitorIndicators[7].value, /间实验室 · \d+ 间会议室/);

      // Roster import & Wu-style monthly report + server-side advisor scoping
      const member01Row = db.prepare("SELECT id, display_name FROM users WHERE username = 'member01'").get();
      const rosterCsv = `\ufeff姓名,学号,门禁工号,导师,层次\r\n示例甲,S101,101,${member01Row.display_name},博士\r\n示例零打卡,S109,109,${member01Row.display_name},硕士\r\n示例乙,S102,,其他导师,硕士\r\n`;
      const rosterImp = await fetch(`${base}/api/attendance/roster/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: devCookie },
        body: JSON.stringify({ fileName: "roster.csv", contentBase64: Buffer.from(rosterCsv, "utf8").toString("base64") })
      });
      assert.equal(rosterImp.status, 201);
      assert.equal((await rosterImp.json()).data.inserted, 3);

      // Manager sees full 管理总表 with 3 students (2 present, 1 zero), 2 person-days (1+1), and unmatched 测试
      const managerReportRes = await fetch(`${base}/api/attendance/report?month=2026-12`, { headers: { Cookie: devCookie } });
      assert.equal(managerReportRes.status, 200);
      const managerReport = (await managerReportRes.json()).data;
      assert.equal(managerReport.reportTitle, "管理总表");
      assert.equal(managerReport.summary.rosterCount, 3);
      assert.equal(managerReport.summary.presentCount, 2);
      assert.equal(managerReport.summary.zeroCount, 1);
      assert.equal(managerReport.summary.personDays, 2);
      // 示例甲 had 3 face passes on 2026-12-21 -> counts as 1 day, 3 passes
      const studentA = managerReport.students.find((s) => s.studentName === "示例甲");
      assert.equal(studentA.daysCount, 1);
      assert.equal(studentA.passCount, 3);
      // Unmatched 测试 appears in unmatchedPeople
      assert.ok(managerReport.unmatchedPeople.some((u) => u.personName === "测试"));
      // Monthly matrix covers 2026-12 with 31 days and grandTotal 2
      assert.equal(managerReport.months.length, 1);
      assert.equal(managerReport.months[0].days.length, 31);
      assert.equal(managerReport.months[0].grandTotal, 2);

      // Member sees full 管理总表 identically AND can view any advisor's 导师分表 (with own defaultAdvisor hint)
      const memberAllRes = await fetch(`${base}/api/attendance/report?month=2026-12`, { headers: { Cookie: memberCookie } });
      assert.equal(memberAllRes.status, 200);
      const memberAll = (await memberAllRes.json()).data;
      assert.equal(memberAll.scope, "all");
      assert.equal(memberAll.reportTitle, "管理总表");
      assert.equal(memberAll.summary.rosterCount, 3);
      assert.equal(memberAll.defaultAdvisor, member01Row.display_name);
      assert.equal(memberAll.allAdvisorSummaries.length, 2);

      const advisorReportRes = await fetch(`${base}/api/attendance/report?month=2026-12&advisor=${encodeURIComponent(member01Row.display_name)}`, { headers: { Cookie: memberCookie } });
      assert.equal(advisorReportRes.status, 200);
      const advisorReport = (await advisorReportRes.json()).data;
      assert.equal(advisorReport.scope, "advisor");
      assert.equal(advisorReport.summary.rosterCount, 2);
      assert.equal(advisorReport.summary.presentCount, 1);
      assert.equal(advisorReport.summary.zeroCount, 1);
      assert.equal(advisorReport.unmatchedPeople.length, 0);
      assert.ok(advisorReport.students.every((s) => s.advisorName === member01Row.display_name));

      const otherAdvisorRes = await fetch(`${base}/api/attendance/report?month=2026-12&advisor=${encodeURIComponent("其他导师")}`, { headers: { Cookie: memberCookie } });
      assert.equal(otherAdvisorRes.status, 200);
      const otherAdvisor = (await otherAdvisorRes.json()).data;
      assert.equal(otherAdvisor.scope, "advisor");
      assert.equal(otherAdvisor.summary.rosterCount, 1);
      assert.equal(otherAdvisor.students[0].studentName, "示例乙");

      // Delete first import cascades its events
      const delImp = await fetch(`${base}/api/attendance/imports/${firstImport.importRecord.id}`, { method: "DELETE", headers: { Cookie: devCookie } });
      assert.equal(delImp.status, 200);
      assert.equal((await delImp.json()).data.deletedEvents, 9);
    } finally {
      app.close();
      db.close();
    }
  });

  it("parses four-column student roster template with co-advisors and imports safely via CLI script", () => {
    const fourColRows = [
      ["学生姓名", "学号", "导师姓名", "硕士/博士"],
      ["合成学生甲", "", "合成导师一", "博士"],
      ["合成学生乙", "", "合成导师一/合成导师二", "硕士"],
      ["合成学生丙", "2026003", "合成导师二", "博士"]
    ];
    const xlsxBuf = buildHikvisionXlsx(fourColRows);
    const parsed = parseRosterRecords(xlsxBuf, "学生总名单_四列模板.xlsx");
    assert.equal(parsed.records.length, 3);
    assert.equal(parsed.records[0].studentName, "合成学生甲");
    assert.equal(parsed.records[0].studentNo, "");
    assert.equal(parsed.records[0].advisorName, "合成导师一");
    assert.equal(parsed.records[0].degreeLevel, "博士");
    assert.equal(parsed.records[1].advisorName, "合成导师一/合成导师二");
    assert.equal(parsed.records[1].degreeLevel, "硕士");

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lab-roster-cli-"));
    try {
      const dbPath = path.join(tmpDir, "existing-prod.sqlite");
      const xlsxPath = path.join(tmpDir, "学生总名单_四列模板.xlsx");
      writeFileSync(xlsxPath, xlsxBuf);

      // Simulate an existing production database with equipment and users already present
      const existingDb = createDatabase(dbPath, { seedUsers: true, seedDemoOperations: false });
      const existingEquipmentCount = existingDb.prepare("SELECT COUNT(*) AS c FROM equipment").get().c;
      const existingUserCount = existingDb.prepare("SELECT COUNT(*) AS c FROM users").get().c;
      existingDb.close();

      // Dry-run does not modify database
      const dryOutcome = runImportAttendanceRosterCli([xlsxPath, "--db", dbPath, "--dry-run"]);
      assert.equal(dryOutcome.exitCode, 0);
      assert.equal(dryOutcome.summary.total, 3);
      assert.deepEqual(dryOutcome.summary.advisors, ["合成导师二", "合成导师一"].sort((a, b) => a.localeCompare(b, "zh-CN")));

      // Real import adds 3 students without touching existing equipment/users
      const firstRun = runImportAttendanceRosterCli([xlsxPath, "--db", dbPath]);
      assert.equal(firstRun.exitCode, 0);
      assert.equal(firstRun.result.inserted, 3);
      assert.equal(firstRun.result.updated, 0);

      // Re-running is idempotent (updates 3, inserts 0)
      const secondRun = runImportAttendanceRosterCli([xlsxPath, "--db", dbPath]);
      assert.equal(secondRun.exitCode, 0);
      assert.equal(secondRun.result.inserted, 0);
      assert.equal(secondRun.result.updated, 3);

      // Verify existing data untouched AND co-advisor scoping works for BOTH advisors
      const checkDb = createDatabase(dbPath, { seedUsers: false, seedDemoOperations: false });
      try {
        assert.equal(checkDb.prepare("SELECT COUNT(*) AS c FROM equipment").get().c, existingEquipmentCount);
        assert.equal(checkDb.prepare("SELECT COUNT(*) AS c FROM users").get().c, existingUserCount);
        const svc = createService(checkDb);
        const allReport = svc.getAttendanceReport({ month: "2026-12" });
        assert.equal(allReport.summary.rosterCount, 3);
        assert.deepEqual(allReport.advisors, ["合成导师二", "合成导师一"].sort((a, b) => a.localeCompare(b, "zh-CN")));

        const adv1Report = svc.getAttendanceReport({ month: "2026-12", advisor: "合成导师一" }, { id: "u1", role: "member", displayName: "合成导师一" });
        assert.equal(adv1Report.scope, "advisor");
        assert.equal(adv1Report.defaultAdvisor, "合成导师一");
        assert.equal(adv1Report.summary.rosterCount, 2);
        assert.ok(adv1Report.students.some((s) => s.studentName === "合成学生乙"));

        const adv2Report = svc.getAttendanceReport({ month: "2026-12", advisor: "合成导师二" }, { id: "u2", role: "member", displayName: "合成导师二" });
        assert.equal(adv2Report.scope, "advisor");
        assert.equal(adv2Report.defaultAdvisor, "合成导师二");
        assert.equal(adv2Report.summary.rosterCount, 2);
        assert.ok(adv2Report.students.some((s) => s.studentName === "合成学生乙"));
      } finally {
        checkDb.close();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
