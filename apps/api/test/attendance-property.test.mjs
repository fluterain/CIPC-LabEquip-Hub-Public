import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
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

  it("keeps summary, daily trend and monthly totals aligned beyond 186 days", (t) => {
    const db = createDatabase(":memory:", { seedUsers: false });
    t.after(() => db.close());
    const service = createService(db);
    const actor = { role: "developer", displayName: "演示用户" };
    service.createAttendanceRosterEntry({ studentName: "示例甲", studentNo: "S101", employeeNo: "101", advisorName: "导师甲/导师乙/导师甲", degreeLevel: "硕士" }, actor);
    const rows = [sampleHikvisionRows[0], ...sampleHikvisionRows.slice(2, 5).map((row, i) => {
      const copy = [...row];
      if (!i) copy[5] = "2026/01/01 08:30:10";
      return copy;
    })];
    service.importAttendance({ fileName: "year.xlsx", contentBase64: buildHikvisionXlsx(rows).toString("base64") }, actor);
    const dashboard = service.getDashboardSummary({ range: "all" }, actor);
    const report = service.getAttendanceReport(dashboard.meta, actor);
    assert.equal(dashboard.meta.totalCalendarDays, 355);
    assert.equal(dashboard.attendance.dailyPersonDays.length, 355);
    assert.deepEqual(dashboard.attendance.dailyPersonDays.at(-1), { date: "2026-12-21", count: 1 });
    assert.equal(dashboard.attendance.rosterSummary.personDays, 2);
    assert.equal(report.months.length, 12);
    assert.equal(report.months.reduce((sum, month) => sum + month.grandTotal, 0), 2);
    assert.deepEqual(report.advisorBreakdown.map(row => row.personDays), [2, 2]);
    assert.equal(service.getDashboardSummary({ range: "7d" }).attendance.rosterSummary.personDays, 1);
    assert.equal(dashboard.attendance.topStudents[0].employeeNo, undefined);
    const large = service.getAttendanceReport({ dateFrom: "2000-01-01", dateTo: "2026-12-31" });
    assert.equal(large.range.matrixAvailable, false);
    assert.equal(large.summary.personDays, 2);
    assert.equal(large.months.length, 0);
  });

  it("does not attribute shared meeting rooms to the selected equipment lab", (t) => {
    const db = createDatabase(":memory:", { seedUsers: false });
    t.after(() => db.close());
    const service = createService(db);
    const actor = { role: "developer", displayName: "演示用户" };
    const lab = service.listLaboratories()[0];
    const room = service.createMeetingRoom({ name: "演示会议室", code: "DEMO-01", capacity: 4 }, actor);
    service.createRoomReservation({ meetingRoomId: room.id, date: "2099-01-01", start: "10:00", end: "11:30", people: 2, purpose: "演示" }, actor);
    assert.equal(service.getDashboardSummary().equipment.roomReservationHours, 1.5);
    const scoped = service.getDashboardSummary({ laboratoryId: lab.id });
    assert.equal(scoped.equipment.roomReservationHours, 0);
    assert.equal(scoped.equipment.roomReservationCount, 0);
    assert.match(scoped.monitorIndicators[4].note, /不含会议室/);
    assert.equal(scoped.meta.hasAuthAttempts, false);
    assert.equal(scoped.monitorIndicators[2].value, "—");
    assert.equal(scoped.monitorIndicators[0].value, "—");
    assert.equal(scoped.monitorIndicators[0].status, "empty");
    assert.equal(scoped.attendance.totals.passRate, null);
    assert.equal(scoped.equipment.availabilityRate, null);
  });

  it("matches 3 equipment reservations + 1 shared room reservation (4h total, 3h single lab) and handles ambiguous same-name students", (t) => {
    const db = createDatabase(":memory:", { seedUsers: false });
    t.after(() => db.close());
    const service = createService(db);
    const actor = { id: null, username: "dev", role: "developer", displayName: "演示用户" };
    const lab = service.listLaboratories()[0];
    const eq = service.createEquipment({ name: "频谱仪A", code: "SPEC-A", lab: lab.name, owner: "保管甲", metric: "26GHz", status: "available" }, actor);
    for (const [start, end] of [["09:00", "10:00"], ["10:00", "11:00"], ["14:00", "15:00"]]) {
      service.createReservation({ equipmentId: eq.id, date: "2099-02-01", start, end, people: 2, purpose: "测试预约" }, actor);
    }
    const room = service.createMeetingRoom({ name: "共享会议室", code: "SHARE-01", capacity: 10 }, actor);
    service.createRoomReservation({ meetingRoomId: room.id, date: "2099-02-01", start: "15:00", end: "16:00", people: 4, purpose: "组会" }, actor);

    const allDash = service.getDashboardSummary({}, actor);
    assert.equal(allDash.equipment.reservationHours, 3);
    assert.equal(allDash.equipment.roomReservationHours, 1);
    assert.equal(Number((allDash.equipment.reservationHours + allDash.equipment.roomReservationHours).toFixed(1)), 4);

    const labDash = service.getDashboardSummary({ laboratoryId: lab.id }, actor);
    assert.equal(labDash.equipment.reservationHours, 3);
    assert.equal(labDash.equipment.roomReservationHours, 0);
    assert.equal(Number((labDash.equipment.reservationHours + labDash.equipment.roomReservationHours).toFixed(1)), 3);

    // Same-name students without employeeNo must not be ambiguously matched; one with matching employeeNo matches unambiguously
    service.createAttendanceRosterEntry({ studentName: "同名学生", studentNo: "S201", employeeNo: "201", advisorName: "导师一", degreeLevel: "硕士" }, actor);
    service.createAttendanceRosterEntry({ studentName: "同名学生", studentNo: "S202", employeeNo: "", advisorName: "导师二", degreeLevel: "博士" }, actor);
    service.createAttendanceRosterEntry({ studentName: "唯一学生", studentNo: "S203", employeeNo: "", advisorName: "导师一/导师二", degreeLevel: "硕士" }, actor);
    const rows = [
      sampleHikvisionRows[0],
      ["201", "同名学生", "", "事件", "人脸认证通过", "2026/12/20 09:00:00", "", 1, 1, "IN", "上班", "", "", "", 501],
      ["999", "同名学生", "", "事件", "人脸认证通过", "2026/12/20 09:05:00", "", 1, 1, "IN", "上班", "", "", "", 502],
      ["", "唯一学生", "", "事件", "人脸认证通过", "2026/12/20 09:10:00", "", 1, 1, "IN", "上班", "", "", "", 503],
      ["", "唯一学生", "", "事件", "人脸认证通过", "2026/12/20 18:10:00", "", 1, 1, "IN", "下班", "", "", "", 504]
    ];
    service.importAttendance({ fileName: "same-name.xlsx", contentBase64: buildHikvisionXlsx(rows).toString("base64") }, actor);
    const rep = service.getAttendanceReport({ month: "2026-12" }, actor);
    const matched201 = rep.students.find((s) => s.studentNo === "S201");
    const unmatched202 = rep.students.find((s) => s.studentNo === "S202");
    const uniqueStu = rep.students.find((s) => s.studentNo === "S203");
    assert.equal(matched201.daysCount, 1);
    assert.equal(unmatched202.daysCount, 0);
    assert.equal(uniqueStu.daysCount, 1);
    assert.equal(uniqueStu.passCount, 2);
    assert.equal(rep.summary.personDays, 2);
    assert.equal(rep.unmatchedPeople.length, 1);
    assert.equal(rep.unmatchedPeople[0].employeeNo, "999");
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

      // Unauthenticated requests are rejected with 401
      const unauth = await fetch(`${base}/api/attendance/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: "events.xlsx", contentBase64: xlsxBase64 })
      });
      assert.equal(unauth.status, 401);

      // Regular member cannot import attendance, manage roster, or query raw events/imports/summary
      for (const [method, endpoint, body] of [
        ["POST", "/api/attendance/import", { fileName: "events.xlsx", sourceLabel: "3楼门禁", contentBase64: xlsxBase64 }],
        ["GET", "/api/attendance/roster", null],
        ["POST", "/api/attendance/roster", { studentName: "越权测试", advisorName: "测试" }],
        ["POST", "/api/attendance/roster/import", { fileName: "r.csv", contentBase64: Buffer.from("姓名,学号,导师,层次\n甲,1,乙,硕士", "utf8").toString("base64") }],
        ["GET", "/api/attendance/summary", null],
        ["GET", "/api/attendance/events", null],
        ["GET", "/api/attendance/events.csv", null],
        ["GET", "/api/attendance/imports", null]
      ]) {
        const res = await fetch(`${base}${endpoint}`, {
          method,
          headers: { ...(body ? { "Content-Type": "application/json" } : {}), Cookie: memberCookie },
          ...(body ? { body: JSON.stringify(body) } : {})
        });
        assert.equal(res.status, 403, `member should be rejected on ${method} ${endpoint}`);
      }

      // Manager/developer imports 3楼门禁 XLSX cleanly
      const firstImportRes = await fetch(`${base}/api/attendance/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: devCookie },
        body: JSON.stringify({ fileName: "3f-events.xlsx", sourceLabel: "3楼门禁", contentBase64: xlsxBase64 })
      });
      assert.equal(firstImportRes.status, 201);
      const firstImport = (await firstImportRes.json()).data;
      assert.equal(firstImport.importRecord.insertedRows, 9);
      assert.equal(firstImport.importRecord.duplicateRows, 0);

      // Re-importing same 3楼门禁 file deduplicates cleanly
      const secondImportRes = await fetch(`${base}/api/attendance/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: devCookie },
        body: JSON.stringify({ fileName: "3f-events.xlsx", sourceLabel: "3楼门禁", contentBase64: xlsxBase64 })
      });
      assert.equal(secondImportRes.status, 201);
      const secondImport = (await secondImportRes.json()).data;
      assert.equal(secondImport.importRecord.insertedRows, 0);
      assert.equal(secondImport.importRecord.duplicateRows, 9);

      // Importing 4楼门禁 merges into the same report while keeping per-door batch separation
      const fourFloorRes = await fetch(`${base}/api/attendance/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: devCookie },
        body: JSON.stringify({ fileName: "4f-events.xlsx", sourceLabel: "4楼门禁", contentBase64: xlsxBase64 })
      });
      assert.equal(fourFloorRes.status, 201);
      const fourFloorImport = (await fourFloorRes.json()).data;
      assert.equal(fourFloorImport.importRecord.insertedRows, 9);
      // Clean up 4楼门禁 batch right after verifying cross-door merge later, or check single-door summary first
      const summary3fRes = await fetch(`${base}/api/attendance/summary?sourceLabel=${encodeURIComponent("3楼门禁")}`, { headers: { Cookie: devCookie } });
      assert.equal(summary3fRes.status, 200);
      const summary = (await summary3fRes.json()).data;
      assert.equal(summary.totals.uniquePeople, 2);
      assert.equal(summary.totals.effectivePunches, 3);
      assert.equal(summary.totals.collapsedDuplicates, 1);
      assert.equal(summary.totals.lateNightPunches, 1);
      assert.equal(summary.totals.cardPassEvents, 1);
      assert.equal(summary.totals.authFailEvents, 1);
      assert.equal(summary.totals.deviceAlertEvents, 1);

      // Cockpit summary integrates attendance, equipment, reservations, maintenance, and procurement for BOTH dev and member
      for (const cookie of [devCookie, memberCookie]) {
        const cockpitRes = await fetch(`${base}/api/dashboard/summary?range=7d`, { headers: { Cookie: cookie } });
        assert.equal(cockpitRes.status, 200);
        const cockpit = (await cockpitRes.json()).data;
        assert.equal(cockpit.property, undefined);
        assert.ok(cockpit.labMatrix.length >= 1);
        assert.equal(cockpit.monitorIndicators.length, 8);
        assert.match(cockpit.monitorIndicators[7].value, /间实验室 · \d+ 间会议室/);
        assert.equal(typeof cockpit.meta.daysSinceLatestRecord, "number");
      }

      // Member without any roster yet sees empty bound report, NEVER leaking raw face-pass logs
      const memberBeforeRosterRes = await fetch(`${base}/api/attendance/report?month=2026-12`, { headers: { Cookie: memberCookie } });
      assert.equal(memberBeforeRosterRes.status, 200);
      const memberBeforeRoster = (await memberBeforeRosterRes.json()).data;
      assert.equal(memberBeforeRoster.isManager, false);
      assert.equal(memberBeforeRoster.hasBoundStudents, false);
      assert.equal(memberBeforeRoster.students.length, 0);
      assert.equal(memberBeforeRoster.unmatchedPeople.length, 0);

      // Roster import & Wu-style monthly report + strict server-side advisor scoping
      const member01Row = db.prepare("SELECT id, display_name FROM users WHERE username = 'member01'").get();
      const rosterCsv = `\ufeff姓名,学号,门禁工号,导师,层次\r\n示例甲,S101,101,${member01Row.display_name},博士\r\n示例零打卡,S109,109,${member01Row.display_name},硕士\r\n示例乙,S102,,其他导师,硕士\r\n`;
      const rosterImp = await fetch(`${base}/api/attendance/roster/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: devCookie },
        body: JSON.stringify({ fileName: "roster.csv", contentBase64: Buffer.from(rosterCsv, "utf8").toString("base64") })
      });
      assert.equal(rosterImp.status, 201);
      assert.equal((await rosterImp.json()).data.inserted, 3);

      // Manager sees full 管理总表 with 3 students (2 present, 1 zero), 2 person-days (cross-door same-day deduped!)
      const managerReportRes = await fetch(`${base}/api/attendance/report?month=2026-12`, { headers: { Cookie: devCookie } });
      assert.equal(managerReportRes.status, 200);
      const managerReport = (await managerReportRes.json()).data;
      assert.equal(managerReport.isManager, true);
      assert.equal(managerReport.reportTitle, "管理总表");
      assert.equal(managerReport.summary.rosterCount, 3);
      assert.equal(managerReport.summary.presentCount, 2);
      assert.equal(managerReport.summary.zeroCount, 1);
      assert.equal(managerReport.summary.personDays, 2);
      // 示例甲 had 3 face passes at 3楼门禁 + 3 at 4楼门禁 on 2026-12-21 -> STILL counts as 1 day!
      const studentA = managerReport.students.find((s) => s.studentName === "示例甲");
      assert.equal(studentA.daysCount, 1);
      assert.equal(studentA.passCount, 6);
      assert.ok(managerReport.unmatchedPeople.some((u) => u.personName === "测试"));
      assert.equal(managerReport.months.length, 1);
      assert.equal(managerReport.months[0].days.length, 31);
      assert.equal(managerReport.months[0].grandTotal, 2);

      // Member is strictly locked to their own bound students — cannot see 管理总表 or other advisors even with ?advisor=...
      for (const querySuffix of ["", `&advisor=${encodeURIComponent(member01Row.display_name)}`, `&advisor=${encodeURIComponent("其他导师")}`]) {
        const res = await fetch(`${base}/api/attendance/report?month=2026-12${querySuffix}`, { headers: { Cookie: memberCookie } });
        assert.equal(res.status, 200);
        const scoped = (await res.json()).data;
        assert.equal(scoped.isManager, false);
        assert.equal(scoped.scope, "advisor");
        assert.equal(scoped.hasBoundStudents, true);
        assert.equal(scoped.summary.rosterCount, 2);
        assert.equal(scoped.summary.presentCount, 1);
        assert.equal(scoped.summary.zeroCount, 1);
        assert.equal(scoped.advisors.length, 0);
        assert.equal(scoped.allAdvisorSummaries.length, 0);
        assert.equal(scoped.unmatchedPeople.length, 0);
        assert.ok(scoped.students.every((s) => s.advisorName === member01Row.display_name));
        assert.equal(scoped.students.some((s) => s.studentName === "示例乙"), false);
      }

      // Manager can still inspect any other advisor's sub-report
      const otherAdvisorRes = await fetch(`${base}/api/attendance/report?month=2026-12&advisor=${encodeURIComponent("其他导师")}`, { headers: { Cookie: devCookie } });
      assert.equal(otherAdvisorRes.status, 200);
      const otherAdvisor = (await otherAdvisorRes.json()).data;
      assert.equal(otherAdvisor.scope, "advisor");
      assert.equal(otherAdvisor.summary.rosterCount, 1);
      assert.equal(otherAdvisor.students[0].studentName, "示例乙");

      // Member cannot delete import batch; developer deletes both door batches cleanly
      const delForbidden = await fetch(`${base}/api/attendance/imports/${firstImport.importRecord.id}`, { method: "DELETE", headers: { Cookie: memberCookie } });
      assert.equal(delForbidden.status, 403);
      const delImp = await fetch(`${base}/api/attendance/imports/${firstImport.importRecord.id}`, { method: "DELETE", headers: { Cookie: devCookie } });
      assert.equal(delImp.status, 200);
      assert.equal((await delImp.json()).data.deletedEvents, 9);
      const delImp4f = await fetch(`${base}/api/attendance/imports/${fourFloorImport.importRecord.id}`, { method: "DELETE", headers: { Cookie: devCookie } });
      assert.equal(delImp4f.status, 200);
      assert.equal((await delImp4f.json()).data.deletedEvents, 9);
    } finally {
      app.close();
      db.close();
    }
  });

  it("parses four-column student roster template with co-advisors and imports safely via CLI script", async () => {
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
      // Verify symlink invocation of import-attendance-roster.mjs executes identically to direct invocation
      const linkRoot = path.join(tmpDir, "current-link");
      const realRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
      const { symlinkSync } = await import("node:fs");
      const { spawnSync } = await import("node:child_process");
      symlinkSync(realRoot, linkRoot);
      const symlinkDry = spawnSync(process.execPath, [path.join(linkRoot, "scripts/import-attendance-roster.mjs"), xlsxPath, "--db", dbPath, "--dry-run"], { encoding: "utf8" });
      assert.equal(symlinkDry.status, 0, symlinkDry.stderr);
      assert.match(symlinkDry.stdout, /解析有效学生：3 人/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
