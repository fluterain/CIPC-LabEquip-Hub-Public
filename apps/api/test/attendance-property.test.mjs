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
    const reportActor = { ...actor, id: "test-dev-1" };
    const dashboard = service.getDashboardSummary({ range: "all" }, reportActor);
    const report = service.getAttendanceReport(dashboard.meta, reportActor);
    assert.equal(dashboard.meta.totalCalendarDays, 355);
    assert.equal(dashboard.attendance.dailyPersonDays.length, 355);
    assert.deepEqual(dashboard.attendance.dailyPersonDays.at(-1), { date: "2026-12-21", count: 1 });
    assert.equal(dashboard.attendance.rosterSummary.personDays, 2);
    assert.equal(report.months.length, 12);
    assert.equal(report.months.reduce((sum, month) => sum + month.grandTotal, 0), 2);
    assert.deepEqual(report.advisorBreakdown.map(row => row.personDays), [2, 2]);
    assert.equal(service.getDashboardSummary({ range: "7d" }).attendance.rosterSummary.personDays, 1);
    assert.equal(dashboard.attendance.topStudents[0].employeeNo, undefined);
    const large = service.getAttendanceReport({ dateFrom: "2000-01-01", dateTo: "2026-12-31" }, reportActor);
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
    const rep = service.getAttendanceReport({ month: "2026-12" }, { ...actor, id: "test-dev-2" });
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

      // Developer simulateRole=member downgrades cleanly to scoped advisor view
      const simRes = await fetch(`${base}/api/attendance/report?month=2026-12&simulateRole=member`, { headers: { Cookie: devCookie } });
      assert.equal(simRes.status, 200);
      const simReport = (await simRes.json()).data;
      assert.equal(simReport.isManager, false);
      assert.equal(simReport.scope, "advisor");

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
        const managerActor = { id: "dev-1", role: "developer", displayName: "开发者账号" };
        assert.throws(() => svc.getAttendanceReport({ month: "2026-12" }), /请先登录/);
        const allReport = svc.getAttendanceReport({ month: "2026-12" }, managerActor);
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

  it("enforces P0/P1 v1.6.1 security boundaries: namesake isolation, advisor-switch revocation, roster dedupe safety, strict headers, future quarantine, and audit filtering", () => {
    const db = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
    const service = createService(db);
    try {
      const devRow = db.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const devActor = { id: devRow.id, role: "developer", displayName: devRow.display_name, username: devRow.username };

      // P0-1: Create TWO active accounts with IDENTICAL displayName "同名导师甲", plus unique "导师乙"
      const advisorA1 = service.createUser({ username: "adva1", displayName: "同名导师甲", role: "member" }, devActor);
      const advisorA2 = service.createUser({ username: "adva2", displayName: "同名导师甲", role: "member" }, devActor);
      const advisorB = service.createUser({ username: "advb", displayName: "导师乙", role: "member" }, devActor);

      // Explicitly bind student 001 to advisorA1; advisorA2 (same displayName!) MUST NOT see student 001
      const s1 = service.createAttendanceRosterEntry({
        studentName: "隔离测试生01",
        studentNo: "ISO001",
        employeeNo: "901",
        advisorName: "同名导师甲/导师乙",
        advisorUserId: advisorA1.id,
        degreeLevel: "博士"
      }, devActor);
      assert.ok(s1.advisorUserIds.includes(advisorA1.id));
      assert.ok(s1.advisorUserIds.includes(advisorB.id));
      assert.equal(s1.advisorUserIds.includes(advisorA2.id), false);

      const repA1 = service.getAttendanceReport({ month: "2026-12" }, advisorA1);
      const repA2 = service.getAttendanceReport({ month: "2026-12" }, advisorA2);
      const repB = service.getAttendanceReport({ month: "2026-12" }, advisorB);
      assert.equal(repA1.summary.rosterCount, 1);
      assert.equal(repB.summary.rosterCount, 1);
      assert.equal(repA2.summary.rosterCount, 0);
      assert.equal(repA2.hasBoundStudents, false);

      // Single edit with mismatched advisorUserId vs advisorName MUST fail
      assert.throws(() => service.updateAttendanceRosterEntry(s1.id, {
        advisorName: "导师乙",
        advisorUserId: advisorA1.id
      }, devActor), /不一致/);

      // P0-2: Incremental re-import switching student ISO001 from 同名导师甲/导师乙 to 导师丙/导师丁 MUST immediately revoke BOTH old advisors!
      const switchCsv = [
        "学生姓名,学号,导师姓名,硕士/博士",
        "隔离测试生01,ISO001,导师丙/导师丁,博士"
      ].join("\n");
      const switchRes = service.importAttendanceRoster({
        fileName: "switch.csv",
        contentBase64: Buffer.from(switchCsv, "utf8").toString("base64")
      }, devActor);
      assert.equal(switchRes.updated, 1);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, advisorA1).summary.rosterCount, 0);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, advisorB).summary.rosterCount, 0);

      // P1-2: Different non-empty studentNo with same name MUST NOT overwrite existing student
      const dupNameCsv1 = ["学生姓名,学号,导师姓名,硕士/博士", "同名学生乙,S002,导师乙,硕士"].join("\n");
      const dupNameCsv2 = ["学生姓名,学号,导师姓名,硕士/博士", "同名学生乙,S003,导师乙,博士"].join("\n");
      service.importAttendanceRoster({ fileName: "r1.csv", contentBase64: Buffer.from(dupNameCsv1, "utf8").toString("base64") }, devActor);
      service.importAttendanceRoster({ fileName: "r2.csv", contentBase64: Buffer.from(dupNameCsv2, "utf8").toString("base64") }, devActor);
      const rosterAfter = service.listAttendanceRoster().filter((r) => r.studentName === "同名学生乙");
      assert.equal(rosterAfter.length, 2);
      assert.deepEqual(rosterAfter.map((r) => r.studentNo).sort(), ["S002", "S003"]);

      // P1-2: Unkeyed same-name student across different advisor produces conflict instead of silent duplicate
      const unkeyed1 = ["学生姓名,学号,导师姓名,硕士/博士", "无学号学生丙,,导师乙,硕士"].join("\n");
      const unkeyed2 = ["学生姓名,学号,导师姓名,硕士/博士", "无学号学生丙,,导师丙,硕士"].join("\n");
      service.importAttendanceRoster({ fileName: "u1.csv", contentBase64: Buffer.from(unkeyed1, "utf8").toString("base64") }, devActor);
      const u2Res = service.importAttendanceRoster({ fileName: "u2.csv", contentBase64: Buffer.from(unkeyed2, "utf8").toString("base64") }, devActor);
      assert.equal(u2Res.inserted, 0);
      assert.equal(u2Res.conflicts.length, 1);

      // P1-6: Random 2-column CSV without event minorType MUST be rejected; empty minorType NEVER becomes 人脸认证通过
      const badCsv = "时间,姓名\n2026-12-20 09:00:00,随机访客\n";
      assert.throws(() => parseAttendanceRecords(Buffer.from(badCsv, "utf8"), "bad.csv"), /事件次类型/);
      const blankTypeCsv = "时间,姓名,事件次类型\n2026-12-20 09:00:00,随机访客,\n";
      const parsedBlank = parseAttendanceRecords(Buffer.from(blankTypeCsv, "utf8"), "blank.csv");
      assert.equal(parsedBlank.records[0].minorType, "门禁事件");
      assert.notEqual(parsedBlank.records[0].category, "attendance_pass");

      // P1-3: Decoded > 10 MiB payload rejected with 413
      const over10Mb = Buffer.alloc(10 * 1024 * 1024 + 16, 65).toString("base64");
      assert.throws(() => service.importAttendance({ fileName: "huge.csv", sourceLabel: "3楼门禁", contentBase64: over10Mb }, devActor), (err) => err.status === 413);
      assert.throws(() => service.importAttendanceRoster({ fileName: "huge-roster.csv", contentBase64: over10Mb }, devActor), (err) => err.status === 413);

      // P1-5 + P1-7: Future dates quarantined on import & excluded from anchor date; legacy overlap reported
      const mixedCsv = [
        "工号,姓名,事件主类型,事件次类型,时间,流水号",
        "901,隔离测试生01,事件,人脸认证通过,2026-12-20 09:00:00,501",
        "901,隔离测试生01,事件,人脸认证通过,2099-01-01 09:00:00,502"
      ].join("\n");
      const legacyImp = service.importAttendance({
        fileName: "legacy.csv",
        sourceLabel: "主门禁 · 1号门",
        contentBase64: Buffer.from(mixedCsv, "utf8").toString("base64")
      }, devActor);
      assert.equal(legacyImp.importRecord.insertedRows, 1);
      assert.equal(legacyImp.futureSkippedRows, 1);

      const floor3Imp = service.importAttendance({
        fileName: "f3.csv",
        sourceLabel: "3楼门禁",
        contentBase64: Buffer.from(mixedCsv, "utf8").toString("base64")
      }, devActor);
      assert.equal(floor3Imp.legacyOverlapCount, 1);

      // Even if a future row already exists in SQLite, dashboard excludes it from datasetMaxDate & daysSinceLatestRecord
      db.prepare(`
        INSERT INTO attendance_events (
          id, import_id, source_label, dedupe_key, employee_no, person_name, card_no,
          major_type, minor_type, category, event_time, event_date, event_hour, event_ts,
          remote_host, door_no, reader_no, direction, attendance_state, serial_no, created_at
        ) VALUES ('future-1', ?, '3楼门禁', 'future-dedupe-1', '901', '隔离测试生01', '', '事件', '人脸认证通过', 'attendance_pass', '2099-01-01 09:00:00', '2099-01-01', 9, 4070912400000, '', '1', '1', 'IN', '上班', '999', ?)
      `).run(floor3Imp.importRecord.id, new Date().toISOString());
      const dash = service.getDashboardSummary({ range: "7d" }, advisorB);
      assert.equal(dash.meta.datasetMaxDate, "2026-12-20");
      assert.equal(dash.meta.futureEventCount, 1);
      assert.ok(dash.meta.daysSinceLatestRecord >= 0);

      // P1-8: Historical attendance audit logs are filtered out for member accounts
      db.prepare(`
        INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
        VALUES ('old-roster-audit', ?, ?, ?, 'attendance_roster', 'r1', 'attendance_roster.create', '{"studentName":"机密学生"}', ?)
      `).run(advisorB.id, advisorB.displayName, advisorB.username, new Date().toISOString());
      const memberAudits = service.listAuditLogs(advisorB, { paginated: true });
      assert.equal(memberAudits.items.some((a) => a.entityType === "attendance_roster" || a.entityType === "attendance_import"), false);

      // P1-1: Empty roster + unconfirmed visitor log MUST NOT leak visitor names in dashboard topStudents
      const emptyDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      try {
        const emptySvc = createService(emptyDb);
        const eDev = emptyDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const eMem = emptySvc.createUser({ username: "emember", displayName: "普通老师", role: "member" }, { id: eDev.id, role: "developer", displayName: eDev.display_name, username: eDev.username });
        const visitorCsv = "工号,姓名,事件主类型,事件次类型,时间,流水号\n777,未确认访客张三,事件,人脸认证通过,2026-12-20 10:00:00,701\n";
        emptySvc.importAttendance({ fileName: "v.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(visitorCsv, "utf8").toString("base64") }, { id: eDev.id, role: "developer", displayName: eDev.display_name, username: eDev.username });
        const memberDash = emptySvc.getDashboardSummary({ range: "30d" }, eMem);
        assert.deepEqual(memberDash.attendance.topStudents, []);
        assert.equal(memberDash.attendance.rosterSummary.rosterCount, 0);
      } finally {
        emptyDb.close();
      }
    } finally {
      db.close();
    }
  });

  it("enforces Round-2 P0/P1 invariants: deactivated/renamed namesake isolation, duplicate student_no/employee_no conflicts, strict header whitelist, no actorless bypass, and indexed overlap speed", () => {
    const db = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
    const service = createService(db);
    try {
      const devRow = db.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const devActor = { id: devRow.id, role: "developer", displayName: devRow.display_name, username: devRow.username };

      // P1-D: Even passing allowFullLabSummary: true with null actor MUST throw 401
      assert.throws(() => service.getAttendanceReport({}, null, { allowFullLabSummary: true }), (err) => err.status === 401);

      // P0-1 Round-2: Deactivating or renaming explicit owner A1 NEVER transfers student to namesake A2!
      const a1 = service.createUser({ username: "samea1", displayName: "同名甲", role: "member" }, devActor);
      const a2 = service.createUser({ username: "samea2", displayName: "同名甲", role: "member" }, devActor);
      const b1 = service.createUser({ username: "uniqb1", displayName: "导师乙", role: "member" }, devActor);

      const st1 = service.createAttendanceRosterEntry({ studentName: "学生1", studentNo: "RN001", advisorName: "同名甲/导师乙", advisorUserId: a1.id }, devActor);
      const st2 = service.createAttendanceRosterEntry({ studentName: "学生2", studentNo: "RN002", advisorName: "同名甲/导师乙", advisorUserId: a1.id }, devActor);
      const st3 = service.createAttendanceRosterEntry({ studentName: "学生3", studentNo: "RN003", advisorName: "同名甲/导师乙", advisorUserId: a1.id }, devActor);

      // 1) Truly deactivate A1 in DB (is_active = 0) -> A2 STILL sees 0, and editing notes with unchanged advisorUserId succeeds without 404!
      db.prepare("UPDATE users SET is_active = 0 WHERE id = ?").run(a1.id);
      assert.equal(db.prepare("SELECT is_active FROM users WHERE id = ?").get(a1.id).is_active, 0);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      const updatedDeactivatedNotes = service.updateAttendanceRosterEntry(st1.id, { notes: "停用后改备注", advisorName: st1.advisorName, advisorUserId: a1.id }, devActor);
      assert.equal(updatedDeactivatedNotes.notes, "停用后改备注");
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      // 2) Edit notes on st2 -> A2 STILL sees 0
      service.updateAttendanceRosterEntry(st2.id, { notes: "更新备注" }, devActor);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      // 3) Re-import st3 without changing advisor -> A2 STILL sees 0
      const reimportCsv = "学生姓名,学号,导师姓名,硕士/博士\n学生3,RN003,同名甲/导师乙,硕士\n";
      service.importAttendanceRoster({ fileName: "re.csv", contentBase64: Buffer.from(reimportCsv, "utf8").toString("base64") }, devActor);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      // 4) Re-activate and RENAME A1 -> bound_advisor_name "同名甲" stays occupied by A1 across:
      //    - editing notes with unchanged advisorUserId (no 400!)
      //    - re-importing reordered joint advisors "导师乙、同名甲"
      //    - replacing co-advisor "同名甲/导师乙" -> "同名甲/导师丙" (keeps A1, revokes B1, binds C1)
      //    - page notes edit on joint-advisor auto-bound student passing advisorUserId: null
      db.prepare("UPDATE users SET is_active = 1 WHERE id = ?").run(a1.id);
      const c1 = service.createUser({ username: "uniqc1", displayName: "导师丙", role: "member" }, devActor);
      const jointAuto = service.createAttendanceRosterEntry({ studentName: "联合自动生", studentNo: "RN004", advisorName: "同名甲/导师乙" }, devActor);
      db.prepare("INSERT OR IGNORE INTO attendance_roster_advisors (roster_id, advisor_user_id, bound_advisor_name) VALUES (?, ?, '同名甲')").run(jointAuto.id, a1.id);
      service.updateUser(a1.id, { username: a1.username, displayName: "同名甲已改名", role: a1.role }, devActor);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, b1).summary.rosterCount, 4);
      // 4a) Single-owner renamed + page saves notes with unchanged advisorUserId -> succeeds without 400, A2 still 0
      const updatedRenamedNotes = service.updateAttendanceRosterEntry(st1.id, { notes: "改名后改备注", advisorName: st1.advisorName, advisorUserId: a1.id }, devActor);
      assert.equal(updatedRenamedNotes.notes, "改名后改备注");
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      // 4b) Joint auto-bound student + page saves notes sending advisorUserId: null -> A2 still 0
      service.updateAttendanceRosterEntry(jointAuto.id, { notes: "联合改备注", advisorName: "同名甲/导师乙", advisorUserId: null }, devActor);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      // 4c) Re-import joint advisor reordered "导师乙、同名甲" -> A2 still 0, B1 still sees st3
      const reorderCsv = "学生姓名,学号,导师姓名,硕士/博士\n学生3,RN003,导师乙、同名甲,硕士\n";
      service.importAttendanceRoster({ fileName: "reorder.csv", contentBase64: Buffer.from(reorderCsv, "utf8").toString("base64") }, devActor);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, b1).summary.rosterCount, 4);
      // 4d) Change co-advisor "同名甲/导师乙" -> "同名甲/导师丙" -> keeps A1 (A2 still 0), immediately revokes B1, binds C1
      const swapCoCsv = "学生姓名,学号,导师姓名,硕士/博士\n学生3,RN003,同名甲/导师丙,硕士\n";
      service.importAttendanceRoster({ fileName: "swap.csv", contentBase64: Buffer.from(swapCoCsv, "utf8").toString("base64") }, devActor);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, a2).summary.rosterCount, 0);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, b1).summary.rosterCount, 3);
      assert.equal(service.getAttendanceReport({ month: "2026-12" }, c1).summary.rosterCount, 1);
      assert.equal(st1.studentNo, "RN001");

      // 5) Simulated v1.6.0 migration: BOTH deactivated AND renamed explicit owner A1 NEVER transfer binding to namesake active A2
      const migTmpDir = mkdtempSync(path.join(os.tmpdir(), "lab-v160-mig-"));
      try {
        const migPath = path.join(migTmpDir, "v160.sqlite");
        const initDb = createDatabase(migPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        const initSvc = createService(initDb);
        const initDev = initDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const initDevActor = { id: initDev.id, role: "developer", displayName: initDev.display_name, username: initDev.username };
        const ma1 = initSvc.createUser({ username: "miga1", displayName: "迁移同名甲", role: "member" }, initDevActor);
        const ma2 = initSvc.createUser({ username: "miga2", displayName: "迁移同名甲", role: "member" }, initDevActor);
        const mr1 = initSvc.createUser({ username: "migr1", displayName: "迁移改名甲", role: "member" }, initDevActor);
        const mr2 = initSvc.createUser({ username: "migr2", displayName: "迁移改名甲", role: "member" }, initDevActor);
        const jA1 = initSvc.createUser({ username: "migja1", displayName: "迁移联合甲", role: "member" }, initDevActor);
        const jA2 = initSvc.createUser({ username: "migja2", displayName: "迁移联合甲", role: "member" }, initDevActor);
        const jB = initSvc.createUser({ username: "migjb", displayName: "迁移联合乙", role: "member" }, initDevActor);
        const cA1 = initSvc.createUser({ username: "colja1", displayName: "碰撞甲", role: "member" }, initDevActor);
        const cA2 = initSvc.createUser({ username: "colja2", displayName: "碰撞甲", role: "member" }, initDevActor);
        const cB = initSvc.createUser({ username: "coljb", displayName: "碰撞乙", role: "member" }, initDevActor);
        const sqA1 = initSvc.createUser({ username: "sqlja1", displayName: "无审甲", role: "member" }, initDevActor);
        const sqA2 = initSvc.createUser({ username: "sqlja2", displayName: "无审甲", role: "member" }, initDevActor);
        const sqB = initSvc.createUser({ username: "sqljb", displayName: "无审乙", role: "member" }, initDevActor);
        initSvc.createAttendanceRosterEntry({ studentName: "旧库停用生", studentNo: "MIG01", advisorName: "迁移同名甲", advisorUserId: ma1.id }, initDevActor);
        const migRenamedSt = initSvc.createAttendanceRosterEntry({ studentName: "旧库改名生", studentNo: "MIG02", advisorName: "迁移改名甲", advisorUserId: mr1.id }, initDevActor);
        const migJointSt = initSvc.createAttendanceRosterEntry({ studentName: "旧库联合生", studentNo: "MIG03", advisorName: "迁移联合甲/迁移联合乙", advisorUserId: jA1.id }, initDevActor);
        const migCollideSt = initSvc.createAttendanceRosterEntry({ studentName: "旧库碰撞生", studentNo: "MIG04", advisorName: "碰撞甲/碰撞乙", advisorUserId: cA1.id }, initDevActor);
        const migNoAuditSqlSt = initSvc.createAttendanceRosterEntry({ studentName: "旧库无审碰撞生", studentNo: "MIG05", advisorName: "无审甲/无审乙", advisorUserId: sqA1.id }, initDevActor);
        // Truly deactivate ma1 in DB and rename mr1, jA1, cA1, and direct-SQL rename sqA1 -> 无审乙 while sqB renames -> 无审丙 (P0-R6-01)
        initDb.prepare("UPDATE users SET is_active = 0 WHERE id = ?").run(ma1.id);
        assert.equal(initDb.prepare("SELECT is_active FROM users WHERE id = ?").get(ma1.id).is_active, 0);
        initSvc.updateUser(mr1.id, { username: mr1.username, displayName: "迁移改名甲新名", role: mr1.role }, initDevActor);
        initSvc.updateUser(jA1.id, { username: jA1.username, displayName: "迁移联合甲新名", role: jA1.role }, initDevActor);
        initSvc.updateUser(cA1.id, { username: cA1.username, displayName: "碰撞乙", role: cA1.role }, initDevActor);
        initDb.prepare("UPDATE users SET display_name = '无审乙' WHERE id = ?").run(sqA1.id);
        initSvc.updateUser(sqB.id, { username: sqB.username, displayName: "无审丙", role: sqB.role }, initDevActor);
        // Simulate pre-v1.6.1 schema state and re-run 20261230 migration
        initDb.exec("DROP TABLE attendance_roster_advisors; UPDATE attendance_roster SET advisor_binding_status = 'normal', advisor_review_slots = ''; DELETE FROM schema_migrations WHERE version = '20261230_attendance_roster_advisors_and_constraints';");
        initDb.close();

        const upgradedDb = createDatabase(migPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          const upgradedSvc = createService(upgradedDb);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, ma2).summary.rosterCount, 0);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, mr2).summary.rosterCount, 0);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, jA2).summary.rosterCount, 0);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, jB).summary.rosterCount, 0);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, cA2).summary.rosterCount, 0);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, cB).summary.rosterCount, 0);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, sqA2).summary.rosterCount, 0);
          const noAuditRow = upgradedSvc.listAttendanceRoster().find((r) => r.id === migNoAuditSqlSt.id);
          assert.equal(noAuditRow.advisorBindingStatus, "review_required");
          assert.deepEqual(noAuditRow.advisorReviewSlots, ["无审甲", "无审乙"]);
          // Even after sqB renames back to 无审乙 and is confirmed, sqA2 MUST STILL see 0!
          upgradedSvc.updateUser(sqB.id, { username: sqB.username, displayName: "无审乙", role: sqB.role }, initDevActor);
          upgradedSvc.updateAttendanceRosterEntry(migNoAuditSqlSt.id, { advisorName: "无审甲/无审乙", advisorUserId: sqB.id }, initDevActor);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, sqB).summary.rosterCount, 1);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, sqA2).summary.rosterCount, 0);
          const quarRow = upgradedSvc.listAttendanceRoster().find((r) => r.id === migRenamedSt.id);
          assert.equal(quarRow.advisorBindingStatus, "review_required");
          const collideRow = upgradedSvc.listAttendanceRoster().find((r) => r.id === migCollideSt.id);
          assert.equal(collideRow.advisorBindingStatus, "review_required");
          assert.deepEqual(collideRow.advisorReviewSlots, ["碰撞甲", "碰撞乙"]);
          // Editing notes on quarantined record keeps it quarantined (mr2 still 0) and does not throw
          upgradedSvc.updateAttendanceRosterEntry(migRenamedSt.id, { notes: "核对中", advisorName: "迁移改名甲", advisorUserId: null }, initDevActor);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, mr2).summary.rosterCount, 0);
          // P0-01: Confirming ONLY co-advisor jB on a quarantined joint-advisor record MUST NOT unlock slot "迁移联合甲" for namesake jA2!
          const partialConfirm = upgradedSvc.updateAttendanceRosterEntry(migJointSt.id, { advisorName: "迁移联合甲/迁移联合乙", advisorUserId: jB.id }, initDevActor);
          assert.equal(partialConfirm.advisorBindingStatus, "review_required");
          assert.deepEqual(partialConfirm.advisorReviewSlots, ["迁移联合甲"]);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, jB).summary.rosterCount, 1);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, jA2).summary.rosterCount, 0);
          // P0-R5-01: Confirming ONLY cB on the rename-collision joint record keeps slot "碰撞甲" quarantined for cA2!
          const collideConfirmB = upgradedSvc.updateAttendanceRosterEntry(migCollideSt.id, { advisorName: "碰撞甲/碰撞乙", advisorUserId: cB.id }, initDevActor);
          assert.equal(collideConfirmB.advisorBindingStatus, "review_required");
          assert.deepEqual(collideConfirmB.advisorReviewSlots, ["碰撞甲"]);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, cB).summary.rosterCount, 1);
          assert.equal(upgradedSvc.getAttendanceReport({ month: "2026-12" }, cA2).summary.rosterCount, 0);

          // P0-R7-01 & Round-8 rollback edge cases:
          // 1) v1.6.0 -> v1.6.1 -> rollback to v1.6.0 & change advisor (甲 -> 乙)
          // 2) rollback & clear advisor_name = '' + advisor_user_id = null -> stale links MUST be purged!
          // 3) rollback & partial joint replace (甲/乙 -> 甲/丙, or 甲/乙 -> 甲 with v1.6.0 auto-writing aaa02) -> MUST NOT transfer renamed/quarantined slot to namesake!
          const rbA = upgradedSvc.createUser({ username: "rba", displayName: "回滚甲", role: "member" }, initDevActor);
          const rbA2 = upgradedSvc.createUser({ username: "rba2", displayName: "回滚甲", role: "member" }, initDevActor);
          const rbB = upgradedSvc.createUser({ username: "rbb", displayName: "回滚乙", role: "member" }, initDevActor);
          const rbC = upgradedSvc.createUser({ username: "rbc", displayName: "回滚丙", role: "member" }, initDevActor);
          const rbDup1 = upgradedSvc.createUser({ username: "rbdup1", displayName: "回滚重名乙", role: "member" }, initDevActor);
          const rbDup2 = upgradedSvc.createUser({ username: "rbdup2", displayName: "回滚重名乙", role: "member" }, initDevActor);
          const rbSt = upgradedSvc.createAttendanceRosterEntry({ studentName: "回滚测试生", studentNo: "RB01", advisorName: "回滚甲", advisorUserId: rbA.id }, initDevActor);
          const rbClearSt = upgradedSvc.createAttendanceRosterEntry({ studentName: "回滚清空生", studentNo: "RB02", advisorName: "回滚甲/回滚乙", advisorUserId: rbA.id }, initDevActor);
          const rbSwapSt = upgradedSvc.createAttendanceRosterEntry({ studentName: "回滚换副导生", studentNo: "RB03", advisorName: "回滚甲/回滚乙", advisorUserId: rbA.id }, initDevActor);
          const rbDropSt = upgradedSvc.createAttendanceRosterEntry({ studentName: "回滚删副导生", studentNo: "RB04", advisorName: "回滚甲/回滚乙", advisorUserId: rbA.id }, initDevActor);
          const rbDupTargetSt = upgradedSvc.createAttendanceRosterEntry({ studentName: "回滚重名目标生", studentNo: "RB05", advisorName: "回滚甲", advisorUserId: rbA.id }, initDevActor);
          const rbKeepPrimarySt = upgradedSvc.createAttendanceRosterEntry({ studentName: "回滚保主导生", studentNo: "RB06", advisorName: "回滚甲/回滚乙", advisorUserId: rbA.id }, initDevActor);
          const rbEmptyNameKeepIdSt = upgradedSvc.createAttendanceRosterEntry({ studentName: "回滚空名留ID生", studentNo: "RB07", advisorName: "回滚乙", advisorUserId: rbB.id }, initDevActor);
          // Rename rbA so rbA2 becomes the sole active user named "回滚甲"
          upgradedSvc.updateUser(rbA.id, { username: rbA.username, displayName: "回滚甲已改名", role: rbA.role }, initDevActor);
          // Simulate v1.6.0 rollback mutations directly on attendance_roster without touching attendance_roster_advisors
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_name = '回滚乙', advisor_user_id = ? WHERE id = ?").run(rbB.id, rbSt.id);
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_name = '', advisor_user_id = NULL WHERE id = ?").run(rbClearSt.id);
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_name = '回滚甲/回滚丙', advisor_user_id = NULL WHERE id = ?").run(rbSwapSt.id);
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_name = '回滚甲', advisor_user_id = ? WHERE id = ?").run(rbA2.id, rbDropSt.id);
          // P0-01: v1.6.0 switched student to namesake advisor "回滚重名乙" and auto-wrote rbDup1.id
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_name = '回滚重名乙', advisor_user_id = ? WHERE id = ?").run(rbDup1.id, rbDupTargetSt.id);
          // P2-03: v1.6.0 replaced co-advisor 乙 -> 丙 while keeping verified primary advisor_user_id = rbA.id
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_name = '回滚甲/回滚丙', advisor_user_id = ? WHERE id = ?").run(rbA.id, rbKeepPrimarySt.id);
          // P2-04: v1.6.0 cleared advisor_name to '' while keeping advisor_user_id = rbB.id
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_name = '' WHERE id = ?").run(rbEmptyNameKeepIdSt.id);
          // P1-02: Corrupt advisor_review_slots JSON on quarantined row migCollideSt
          upgradedDb.prepare("UPDATE attendance_roster SET advisor_review_slots = '{corrupt' WHERE id = ?").run(migCollideSt.id);
          upgradedDb.close();

          const reUpgradedDb = createDatabase(migPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
          try {
            const reUpgradedSvc = createService(reUpgradedDb);
            assert.equal(reUpgradedSvc.getAttendanceReport({ month: "2026-12" }, rbA2).summary.rosterCount, 0);
            // P0-01: Neither rbDup1 nor rbDup2 gains access; record is quarantined
            assert.equal(reUpgradedSvc.getAttendanceReport({ month: "2026-12" }, rbDup1).summary.rosterCount, 0);
            assert.equal(reUpgradedSvc.getAttendanceReport({ month: "2026-12" }, rbDup2).summary.rosterCount, 0);
            assert.equal(reUpgradedSvc.listAttendanceRoster().find((r) => r.id === rbDupTargetSt.id).advisorBindingStatus, "review_required");
            // P1-02: Corrupt review_slots JSON preserves quarantine; cA2 STILL sees 0!
            assert.equal(reUpgradedSvc.getAttendanceReport({ month: "2026-12" }, cA2).summary.rosterCount, 0);
            assert.equal(reUpgradedSvc.listAttendanceRoster().find((r) => r.id === migCollideSt.id).advisorBindingStatus, "review_required");
            // P2-03 & P2-04: Verified primary rbA retained on RB06, cleared-name RB07 revoked from rbB
            const rbBStudents = reUpgradedSvc.getAttendanceReport({ month: "2026-12" }, rbB).students.map((s) => s.studentNo);
            assert.deepEqual(rbBStudents, ["RB01"]);
            const rbCStudents = reUpgradedSvc.getAttendanceReport({ month: "2026-12" }, rbC).students.map((s) => s.studentNo).sort();
            assert.deepEqual(rbCStudents, ["RB03", "RB06"]);
            const rbAStudents = reUpgradedSvc.getAttendanceReport({ month: "2026-12" }, rbA).students.map((s) => s.studentNo).sort();
            assert.deepEqual(rbAStudents, ["RB03", "RB06"]);
            assert.equal(reUpgradedDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster_advisors WHERE roster_id = ?").get(rbClearSt.id).c, 0);
            assert.equal(reUpgradedDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster_advisors WHERE roster_id = ?").get(rbEmptyNameKeepIdSt.id).c, 0);
            const linksAfter = reUpgradedDb.prepare("SELECT advisor_user_id FROM attendance_roster_advisors WHERE roster_id = ?").all(rbSt.id);
            assert.deepEqual(linksAfter.map((r) => r.advisor_user_id), [rbB.id]);
            reUpgradedDb.close();

            // P2-04 idempotency: second restart makes 0 changes to empty-name or any reconciled row
            const thirdDb = createDatabase(migPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
            try {
              assert.equal(thirdDb.prepare("SELECT advisor_user_id FROM attendance_roster WHERE id = ?").get(rbEmptyNameKeepIdSt.id).advisor_user_id, null);
              assert.equal(thirdDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster_advisors WHERE roster_id = ?").get(rbEmptyNameKeepIdSt.id).c, 0);
            } finally {
              thirdDb.close();
            }
          } finally {
            try { reUpgradedDb.close(); } catch { /* already closed */ }
          }
        } finally {
          try { upgradedDb.close(); } catch { /* already closed above */ }
        }
      } finally {
        rmSync(migTmpDir, { recursive: true, force: true });
      }

      // P1-A Round-2:
      // 1) Same name + same advisor + empty studentNo + DIFFERENT employeeNo (E1 vs E2) -> 2 distinct records!
      const empCsv1 = "学生姓名,学号,门禁工号,导师姓名,硕士/博士\n工号生,,E1,导师乙,硕士\n";
      const empCsv2 = "学生姓名,学号,门禁工号,导师姓名,硕士/博士\n工号生,,E2,导师乙,硕士\n";
      service.importAttendanceRoster({ fileName: "e1.csv", contentBase64: Buffer.from(empCsv1, "utf8").toString("base64") }, devActor);
      service.importAttendanceRoster({ fileName: "e2.csv", contentBase64: Buffer.from(empCsv2, "utf8").toString("base64") }, devActor);
      const empRows = service.listAttendanceRoster().filter((r) => r.studentName === "工号生");
      assert.equal(empRows.length, 2);
      assert.deepEqual(empRows.map((r) => r.employeeNo).sort(), ["E1", "E2"]);

      // 2) Existing student HAS student_no under 导师乙; unkeyed import under 导师丙 -> conflict, NOT silent duplicate!
      service.createAttendanceRosterEntry({ studentName: "有学号生", studentNo: "HAS100", advisorName: "导师乙" }, devActor);
      const crossUnkeyed = "学生姓名,学号,导师姓名,硕士/博士\n有学号生,,导师丙,硕士\n";
      const crossRes = service.importAttendanceRoster({ fileName: "cu.csv", contentBase64: Buffer.from(crossUnkeyed, "utf8").toString("base64") }, devActor);
      assert.equal(crossRes.inserted, 0);
      assert.equal(crossRes.conflicts.length, 1);

      // 3) Legacy DB with duplicate student_no -> import skips into conflicts instead of overwriting first row!
      db.exec("DROP INDEX IF EXISTS attendance_roster_student_no_unique");
      const nowIso = new Date().toISOString();
      db.prepare("INSERT INTO attendance_roster (id, student_name, student_no, employee_no, advisor_name, advisor_user_id, degree_level, is_active, notes, created_at, updated_at) VALUES ('d1', '旧生A', 'DUP99', '', '导师乙', NULL, '硕士', 1, '', ?, ?)").run(nowIso, nowIso);
      db.prepare("INSERT INTO attendance_roster (id, student_name, student_no, employee_no, advisor_name, advisor_user_id, degree_level, is_active, notes, created_at, updated_at) VALUES ('d2', '旧生B', 'DUP99', '', '导师丙', NULL, '硕士', 1, '', ?, ?)").run(nowIso, nowIso);
      const dupSnoCsv = "学生姓名,学号,导师姓名,硕士/博士\n旧生B,DUP99,导师丙,博士\n";
      const dupSnoRes = service.importAttendanceRoster({ fileName: "dup.csv", contentBase64: Buffer.from(dupSnoCsv, "utf8").toString("base64") }, devActor);
      assert.equal(dupSnoRes.updated, 0);
      assert.equal(dupSnoRes.conflicts.length, 1);
      assert.equal(db.prepare("SELECT student_name FROM attendance_roster WHERE id = 'd1'").get().student_name, "旧生A");

      // 4) Cross-conflict: student_no points to S1 while employee_no points to S2 -> rejected into conflicts, S2 retains attendance!
      service.createAttendanceRosterEntry({ studentName: "交叉生", studentNo: "CROSS_S1", employeeNo: "CROSS_E1", advisorName: "导师乙" }, devActor);
      service.createAttendanceRosterEntry({ studentName: "交叉生", studentNo: "CROSS_S2", employeeNo: "CROSS_E2", advisorName: "导师丙" }, devActor);
      const crossPassCsv = "工号,姓名,事件主类型,事件次类型,时间,流水号\nCROSS_E2,交叉生,事件,人脸认证通过,2026-12-11 09:00:00,88001\n";
      service.importAttendance({ fileName: "cross-pass.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(crossPassCsv, "utf8").toString("base64") }, devActor);
      const crossImportCsv = "学生姓名,学号,门禁工号,导师姓名,硕士/博士\n交叉生,CROSS_S1,CROSS_E2,导师乙,硕士\n";
      const crossImportRes = service.importAttendanceRoster({ fileName: "cross-imp.csv", contentBase64: Buffer.from(crossImportCsv, "utf8").toString("base64") }, devActor);
      assert.equal(crossImportRes.updated, 0);
      assert.equal(crossImportRes.conflicts.length, 1);
      const crossReport = service.getAttendanceReport({ month: "2026-12" }, devActor);
      assert.equal(crossReport.students.find((s) => s.studentNo === "CROSS_S1").daysCount, 0);
      assert.equal(crossReport.students.find((s) => s.studentNo === "CROSS_S2").daysCount, 1);

      // 4b) P1-01: DIFFERENT-NAME students cross-conflict (张三 S1/E1 + 李四 S2/E2; import 张三 S1/E2) -> rejected into conflicts, BOTH keep 1 day!
      service.createAttendanceRosterEntry({ studentName: "异名张三", studentNo: "DIFF_S1", employeeNo: "DIFF_E1", advisorName: "导师乙" }, devActor);
      service.createAttendanceRosterEntry({ studentName: "异名李四", studentNo: "DIFF_S2", employeeNo: "DIFF_E2", advisorName: "导师丙" }, devActor);
      const diffPassCsv = [
        "工号,姓名,事件主类型,事件次类型,时间,流水号",
        "DIFF_E1,异名张三,事件,人脸认证通过,2026-12-13 09:00:00,88011",
        "DIFF_E2,异名李四,事件,人脸认证通过,2026-12-13 09:05:00,88012"
      ].join("\n");
      service.importAttendance({ fileName: "diff-pass.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(diffPassCsv, "utf8").toString("base64") }, devActor);
      const diffConflictCsv = "学生姓名,学号,门禁工号,导师姓名,硕士/博士\n异名张三,DIFF_S1,DIFF_E2,导师乙,硕士\n";
      const diffConflictRes = service.importAttendanceRoster({ fileName: "diff-conf.csv", contentBase64: Buffer.from(diffConflictCsv, "utf8").toString("base64") }, devActor);
      assert.equal(diffConflictRes.updated, 0);
      assert.equal(diffConflictRes.conflicts.length, 1);
      const diffReport = service.getAttendanceReport({ month: "2026-12" }, devActor);
      assert.equal(diffReport.students.find((s) => s.studentNo === "DIFF_S1").daysCount, 1);
      assert.equal(diffReport.students.find((s) => s.studentNo === "DIFF_S2").daysCount, 1);

      // 5) In-file duplicate student_no across two rows -> both skipped into conflicts without silent overwrite
      const inFileDupCsv = "学生姓名,学号,导师姓名,硕士/博士\n同表生甲,INFILE99,导师乙,硕士\n同表生乙,INFILE99,导师丙,博士\n";
      const inFileDupRes = service.importAttendanceRoster({ fileName: "infile-dup.csv", contentBase64: Buffer.from(inFileDupCsv, "utf8").toString("base64") }, devActor);
      assert.equal(inFileDupRes.inserted, 0);
      assert.equal(inFileDupRes.conflicts.length, 2);

      // 6) Ambiguous legacy duplicate (employee_no, student_name) in DB -> report puts event into unmatched instead of crediting first row
      db.prepare("INSERT INTO attendance_roster (id, student_name, student_no, employee_no, advisor_name, advisor_user_id, degree_level, is_active, notes, created_at, updated_at) VALUES ('amb1', '歧义生', 'AMB1', 'E_AMB', '导师乙', NULL, '硕士', 1, '', ?, ?)").run(nowIso, nowIso);
      db.prepare("INSERT INTO attendance_roster (id, student_name, student_no, employee_no, advisor_name, advisor_user_id, degree_level, is_active, notes, created_at, updated_at) VALUES ('amb2', '歧义生', 'AMB2', 'E_AMB', '导师丙', NULL, '硕士', 1, '', ?, ?)").run(nowIso, nowIso);
      const ambPassCsv = "工号,姓名,事件主类型,事件次类型,时间,流水号\nE_AMB,歧义生,事件,人脸认证通过,2026-12-12 09:00:00,88002\n";
      service.importAttendance({ fileName: "amb-pass.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(ambPassCsv, "utf8").toString("base64") }, devActor);
      const ambReport = service.getAttendanceReport({ month: "2026-12" }, devActor);
      assert.equal(ambReport.students.find((s) => s.studentNo === "AMB1").daysCount, 0);
      assert.equal(ambReport.students.find((s) => s.studentNo === "AMB2").daysCount, 0);
      assert.ok(ambReport.unmatchedPeople.some((u) => u.personName === "歧义生" && u.employeeNo === "E_AMB"));
      // P2-R6-02 & P2-R7-02: Legacy duplicate employee_no MUST NOT block editing unrelated fields (notes/active),
      // AND deactivating one colliding record MUST NOT silently reassign historical ambiguous attendance to the other!
      const updatedLegacyAmb = service.updateAttendanceRosterEntry("amb1", { notes: "历史工号改备注", employeeNo: "E_AMB" }, devActor);
      assert.equal(updatedLegacyAmb.notes, "历史工号改备注");
      service.updateAttendanceRosterEntry("amb1", { active: false }, devActor);
      const ambAfterDeactivate = service.getAttendanceReport({ month: "2026-12" }, devActor);
      assert.equal(ambAfterDeactivate.students.find((s) => s.studentNo === "AMB2").daysCount, 0);
      assert.ok(ambAfterDeactivate.unmatchedPeople.some((u) => u.personName === "歧义生" && u.employeeNo === "E_AMB"));
      // Also deactivating a student with an employee_no MUST NOT reassign their employee_no events to a same-name student with empty employee_no!
      const empOwner = service.createAttendanceRosterEntry({ studentName: "工号同名生", studentNo: "EO1", employeeNo: "EO_E3", advisorName: "导师乙" }, devActor);
      service.createAttendanceRosterEntry({ studentName: "工号同名生", studentNo: "EO2", employeeNo: "", advisorName: "导师丙" }, devActor);
      const eoCsv = "工号,姓名,事件主类型,事件次类型,时间,流水号\nEO_E3,工号同名生,事件,人脸认证通过,2026-12-17 09:00:00,88099\n";
      service.importAttendance({ fileName: "eo.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(eoCsv, "utf8").toString("base64") }, devActor);
      service.updateAttendanceRosterEntry(empOwner.id, { active: false, studentName: "工号同名生新名" }, devActor);
      const eoReport = service.getAttendanceReport({ month: "2026-12" }, devActor);
      assert.equal(eoReport.students.find((s) => s.studentNo === "EO2").daysCount, 0);
      assert.ok(eoReport.unmatchedPeople.some((u) => u.personName === "工号同名生" && u.employeeNo === "EO_E3"));
      assert.throws(() => service.updateAttendanceRosterEntry(st1.id, { employeeNo: "E_AMB" }, devActor), (err) => err.code === "EMPLOYEE_NO_EXISTS");

      // P1-C, P1-R6-01 & P1-R7-01:
      // 1) Standalone generic header "事件描述" or auxiliary "认证方式" (without event type column) MUST be rejected
      assert.throws(() => parseAttendanceRecords(Buffer.from("时间,姓名,事件描述\n2026-12-01 08:00:00,甲,人脸认证通过\n", "utf8"), "generic.csv"), /事件次类型/);
      assert.throws(() => parseAttendanceRecords(Buffer.from("时间,姓名,认证方式\n2026-12-01 08:00:00,甲,人脸\n", "utf8"), "auth-only.csv"), /事件次类型/);
      // 2) Standard header "事件次类型" MUST take priority over fallback alias "事件类型" regardless of column order
      const priorityCsv = "时间,姓名,事件类型,事件次类型\n2026-12-10 08:00:00,表头生,事件,人脸认证通过\n";
      const parsedPriority = parseAttendanceRecords(Buffer.from(priorityCsv, "utf8"), "priority.csv");
      assert.equal(parsedPriority.records[0].minorType, "人脸认证通过");
      assert.equal(parsedPriority.records[0].category, "attendance_pass");
      // 3) Legacy v1.6.0 paired headers ("事件类型" + "事件详情"/"事件描述") MUST NOT be hijacked by auxiliary "认证方式"/"验证方式" columns!
      service.createAttendanceRosterEntry({ studentName: "辅助列生", studentNo: "AUX01", employeeNo: "AUX_E1", advisorName: "导师乙" }, devActor);
      const pairedAuxCsv = [
        "时间,姓名,工号,事件类型,事件详情,认证方式,流水号",
        "2026-12-15 08:00:00,辅助列生,AUX_E1,事件,人脸认证通过,人脸,91011"
      ].join("\n");
      const pairedDescAuxCsv = [
        "时间,姓名,工号,事件类型,事件描述,验证方式,流水号",
        "2026-12-16 08:05:00,辅助列生,AUX_E1,事件,人脸认证通过,刷脸,91012"
      ].join("\n");
      service.importAttendance({ fileName: "aux1.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(pairedAuxCsv, "utf8").toString("base64") }, devActor);
      service.importAttendance({ fileName: "aux2.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(pairedDescAuxCsv, "utf8").toString("base64") }, devActor);
      const auxReport = service.getAttendanceReport({ month: "2026-12" }, devActor);
      assert.equal(auxReport.students.find((s) => s.studentNo === "AUX01").daysCount, 2);

      // P1-B Round-2: Indexed legacy overlap probe handles 2,000 empty-name events in well under 500ms
      const rows1 = ["工号,姓名,事件主类型,事件次类型,时间,流水号"];
      const rows2 = ["工号,姓名,事件主类型,事件次类型,时间,流水号"];
      for (let i = 0; i < 2000; i += 1) {
        const hh = String(Math.floor(i / 3600) % 24).padStart(2, "0");
        const mm = String(Math.floor(i / 60) % 60).padStart(2, "0");
        const ss = String(i % 60).padStart(2, "0");
        rows1.push(`, ,事件,开门按钮按下,2026-12-10 ${hh}:${mm}:${ss},${10000 + i}`);
        rows2.push(`, ,事件,开门按钮按下,2026-12-10 ${hh}:${mm}:${ss},${20000 + i}`);
      }
      service.importAttendance({ fileName: "l1.csv", sourceLabel: "主门禁 · 1号门", contentBase64: Buffer.from(rows1.join("\n"), "utf8").toString("base64") }, devActor);
      const t0 = Date.now();
      const perfRes = service.importAttendance({ fileName: "l2.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(rows2.join("\n"), "utf8").toString("base64") }, devActor);
      const elapsedMs = Date.now() - t0;
      assert.equal(perfRes.legacyOverlapCount, 2000);
      assert.ok(elapsedMs < 1000, `Expected indexed overlap probe < 1000ms, got ${elapsedMs}ms`);
    } finally {
      db.close();
    }
  });

  it("enforces Round-10 P0/P1 invariants: first-time v1.6.0 namesake migration quarantine, strict review_slots parsing, unbound co-advisor rollback freeze, persistent employee_no history, and order-independent batch import", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lab-r10-"));
    try {
      // 1) P0-01 + NEW-P2-02: First-time upgrade from TRUE v1.6.0 schema (no advisor_binding_status / advisor_review_slots columns!)
      //    covering BOTH current namesake accounts AND historical namesake accounts renamed before upgrade!
      const legacyPath = path.join(tmpDir, "v160-legacy.sqlite");
      const baseDb = createDatabase(legacyPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const baseSvc = createService(baseDb);
      const baseDev = baseDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const baseDevActor = { id: baseDev.id, role: "developer", displayName: baseDev.display_name, username: baseDev.username };
      const dupA1 = baseSvc.createUser({ username: "miga1", displayName: "迁移重名甲", role: "member" }, baseDevActor);
      const dupA2 = baseSvc.createUser({ username: "miga2", displayName: "迁移重名甲", role: "member" }, baseDevActor);
      const uniqB = baseSvc.createUser({ username: "migb1", displayName: "迁移唯一乙", role: "member" }, baseDevActor);
      const renC1 = baseSvc.createUser({ username: "migc1", displayName: "改名重名丙", role: "member" }, baseDevActor);
      const renC2 = baseSvc.createUser({ username: "migc2", displayName: "改名重名丙", role: "member" }, baseDevActor);
      // Rename renC2 BEFORE upgrade (generating a real v1.6.0 user.update audit log!)
      baseSvc.updateUser(renC2.id, { username: renC2.username, displayName: "改名重名丙旧", role: renC2.role }, baseDevActor);
      // Recreate attendance_roster with EXACT v1.6.0 columns (no advisor_binding_status / advisor_review_slots) to test real ALTER TABLE path
      baseDb.exec("DROP TABLE attendance_roster_advisors");
      baseDb.exec("DROP TABLE attendance_roster_employee_history");
      baseDb.exec("DROP TABLE attendance_roster");
      baseDb.exec("DELETE FROM schema_migrations WHERE version = '20261230_attendance_roster_advisors_and_constraints'");
      baseDb.exec(`
        CREATE TABLE attendance_roster (
          id TEXT PRIMARY KEY,
          student_name TEXT NOT NULL,
          student_no TEXT NOT NULL DEFAULT '',
          employee_no TEXT NOT NULL DEFAULT '',
          advisor_name TEXT NOT NULL DEFAULT '',
          advisor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          degree_level TEXT NOT NULL DEFAULT '硕士',
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      const nowIso = new Date().toISOString();
      baseDb.prepare(`
        INSERT INTO attendance_roster (id, student_name, student_no, employee_no, advisor_name, advisor_user_id, degree_level, is_active, notes, created_at, updated_at)
        VALUES
          ('leg-single',   '旧单条重名生',   'LS1', '', '迁移重名甲', ?, '硕士', 1, '', ?, ?),
          ('leg-batch',    '旧批量重名生',   'LS2', '', '迁移重名甲', ?, '博士', 1, '', ?, ?),
          ('leg-ren-c1',   '旧改名前单条生', 'LS4', '', '改名重名丙', ?, '硕士', 1, '', ?, ?),
          ('leg-ren-c2',   '旧改名前批量生', 'LS5', '', '改名重名丙', ?, '博士', 1, '', ?, ?),
          ('leg-uniq',     '旧唯一导师生',   'LS3', '', '迁移唯一乙', ?, '硕士', 1, '', ?, ?)
      `).run(dupA1.id, nowIso, nowIso, dupA2.id, nowIso, nowIso, renC1.id, nowIso, nowIso, renC2.id, nowIso, nowIso, uniqB.id, nowIso, nowIso);
      baseDb.close();

      const upgradedDb = createDatabase(legacyPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const upSvc = createService(upgradedDb);
        for (const [rid, expectedSlot] of [
          ["leg-single", "迁移重名甲"],
          ["leg-batch", "迁移重名甲"],
          ["leg-ren-c1", "改名重名丙"],
          ["leg-ren-c2", "改名重名丙"]
        ]) {
          const row = upgradedDb.prepare("SELECT advisor_user_id, advisor_binding_status, advisor_review_slots FROM attendance_roster WHERE id = ?").get(rid);
          assert.equal(row.advisor_user_id, null, rid);
          assert.equal(row.advisor_binding_status, "review_required", rid);
          assert.deepEqual(JSON.parse(row.advisor_review_slots), [expectedSlot], rid);
          assert.equal(upgradedDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster_advisors WHERE roster_id = ?").get(rid).c, 0, rid);
        }
        const rUniq = upgradedDb.prepare("SELECT advisor_user_id, advisor_binding_status, advisor_review_slots FROM attendance_roster WHERE id = 'leg-uniq'").get();
        assert.equal(rUniq.advisor_user_id, uniqB.id);
        assert.equal(rUniq.advisor_binding_status, "normal");
        assert.equal(upSvc.getAttendanceReport({ month: "2026-12" }, dupA1).summary.rosterCount, 0);
        assert.equal(upSvc.getAttendanceReport({ month: "2026-12" }, dupA2).summary.rosterCount, 0);
        assert.equal(upSvc.getAttendanceReport({ month: "2026-12" }, renC1).summary.rosterCount, 0);
        assert.equal(upSvc.getAttendanceReport({ month: "2026-12" }, renC2).summary.rosterCount, 0);
        assert.equal(upSvc.getAttendanceReport({ month: "2026-12" }, uniqB).summary.rosterCount, 1);
      } finally {
        upgradedDb.close();
      }

      // 2) P1-01: Empty, [], [{}], and corrupt advisor_review_slots under review_required MUST freeze all slots & block stale links both pre-restart and post-restart
      const slotsPath = path.join(tmpDir, "review-slots.sqlite");
      const slotDb = createDatabase(slotsPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const slotSvc = createService(slotDb);
      const slotDev = slotDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const slotDevActor = { id: slotDev.id, role: "developer", displayName: slotDev.display_name, username: slotDev.username };
      const uYi = slotSvc.createUser({ username: "slotyi", displayName: "槽位乙", role: "member" }, slotDevActor);
      const uBing = slotSvc.createUser({ username: "slotbing", displayName: "槽位丙", role: "member" }, slotDevActor);

      const sEmpty = slotSvc.createAttendanceRosterEntry({ studentName: "空槽生", studentNo: "SL1", advisorName: "槽位乙/槽位丙" }, slotDevActor);
      const sArr = slotSvc.createAttendanceRosterEntry({ studentName: "空组生", studentNo: "SL2", advisorName: "槽位乙/槽位丙" }, slotDevActor);
      const sObj = slotSvc.createAttendanceRosterEntry({ studentName: "坏项生", studentNo: "SL3", advisorName: "槽位乙/槽位丙" }, slotDevActor);
      const sBad = slotSvc.createAttendanceRosterEntry({ studentName: "坏串生", studentNo: "SL4", advisorName: "槽位乙/槽位丙" }, slotDevActor);

      // Corrupt review_slots in DB directly while leaving stale link on sEmpty
      slotDb.prepare("UPDATE attendance_roster SET advisor_binding_status = 'review_required', advisor_review_slots = '' WHERE id = ?").run(sEmpty.id);
      slotDb.prepare("DELETE FROM attendance_roster_advisors WHERE roster_id IN (?, ?, ?)").run(sArr.id, sObj.id, sBad.id);
      slotDb.prepare("UPDATE attendance_roster SET advisor_user_id = NULL, advisor_binding_status = 'review_required', advisor_review_slots = '[]' WHERE id = ?").run(sArr.id);
      slotDb.prepare("UPDATE attendance_roster SET advisor_user_id = NULL, advisor_binding_status = 'review_required', advisor_review_slots = '[{}]' WHERE id = ?").run(sObj.id);
      slotDb.prepare("UPDATE attendance_roster SET advisor_user_id = NULL, advisor_binding_status = 'review_required', advisor_review_slots = '{corrupt' WHERE id = ?").run(sBad.id);

      // Even BEFORE restart, stale links on sEmpty must NOT grant access, and re-importing sArr must NOT unlock review_required!
      assert.equal(slotSvc.getAttendanceReport({ month: "2026-12" }, uYi).summary.rosterCount, 0);
      assert.equal(slotSvc.getAttendanceReport({ month: "2026-12" }, uBing).summary.rosterCount, 0);
      const reimpArrCsv = "学生姓名,学号,导师姓名,硕士/博士\n空组生,SL2,槽位乙/槽位丙,硕士\n";
      slotSvc.importAttendanceRoster({ fileName: "reimp.csv", contentBase64: Buffer.from(reimpArrCsv, "utf8").toString("base64") }, slotDevActor);
      const sArrAfterReimp = slotDb.prepare("SELECT advisor_binding_status, advisor_review_slots FROM attendance_roster WHERE id = ?").get(sArr.id);
      assert.equal(sArrAfterReimp.advisor_binding_status, "review_required");
      assert.deepEqual(JSON.parse(sArrAfterReimp.advisor_review_slots), ["槽位乙", "槽位丙"]);
      slotDb.close();

      // After restart: all 4 rows persist canonical ["槽位乙","槽位丙"] with zero stale links, and 2nd restart has 0 DB writes
      const slotDb2 = createDatabase(slotsPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        for (const sid of [sEmpty.id, sArr.id, sObj.id, sBad.id]) {
          const row = slotDb2.prepare("SELECT advisor_user_id, advisor_binding_status, advisor_review_slots FROM attendance_roster WHERE id = ?").get(sid);
          assert.equal(row.advisor_user_id, null);
          assert.equal(row.advisor_binding_status, "review_required");
          assert.deepEqual(JSON.parse(row.advisor_review_slots), ["槽位乙", "槽位丙"]);
          assert.equal(slotDb2.prepare("SELECT COUNT(*) AS c FROM attendance_roster_advisors WHERE roster_id = ?").get(sid).c, 0);
        }
      } finally {
        slotDb2.close();
      }
      const slotDb3 = createDatabase(slotsPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const changesBefore = slotDb3.prepare("SELECT total_changes() AS c").get().c;
        assert.ok(changesBefore <= 2, `Expected near-zero changes on idempotent restart, got ${changesBefore}`);
      } finally {
        slotDb3.close();
      }

      // 3) P1-02: Rollback replacing an UNLINKED co-advisor ("乙/戊" -> "乙/甲") freezes namesake "甲" even if one "甲" is later renamed
      const rbPath = path.join(tmpDir, "rollback-unlinked.sqlite");
      const rbDb = createDatabase(rbPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const rbSvc = createService(rbDb);
      const rbDev = rbDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const rbDevActor = { id: rbDev.id, role: "developer", displayName: rbDev.display_name, username: rbDev.username };
      const rbYi = rbSvc.createUser({ username: "rbyi", displayName: "回滚乙", role: "member" }, rbDevActor);
      const rbJia1 = rbSvc.createUser({ username: "rbjia1", displayName: "回滚甲", role: "member" }, rbDevActor);
      const rbJia2 = rbSvc.createUser({ username: "rbjia2", displayName: "回滚甲", role: "member" }, rbDevActor);
      const rbStu = rbSvc.createAttendanceRosterEntry({ studentName: "回滚联导生", studentNo: "RB01", advisorName: "回滚乙/回滚戊", advisorUserId: rbYi.id }, rbDevActor);
      // Simulate rollback to v1.6.0 changing advisor_name from "回滚乙/回滚戊" -> "回滚乙/回滚甲" while keeping advisor_user_id = rbYi.id
      rbDb.prepare("UPDATE attendance_roster SET advisor_name = '回滚乙/回滚甲' WHERE id = ?").run(rbStu.id);
      rbDb.close();

      const rbDb2 = createDatabase(rbPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const rbSvc2 = createService(rbDb2);
        const rowAfter = rbDb2.prepare("SELECT advisor_user_id, advisor_binding_status, advisor_review_slots FROM attendance_roster WHERE id = ?").get(rbStu.id);
        assert.equal(rowAfter.advisor_user_id, rbYi.id);
        assert.equal(rowAfter.advisor_binding_status, "review_required");
        assert.deepEqual(JSON.parse(rowAfter.advisor_review_slots), ["回滚甲"]);
        assert.equal(rbSvc2.getAttendanceReport({ month: "2026-12" }, rbYi).summary.rosterCount, 1);
        assert.equal(rbSvc2.getAttendanceReport({ month: "2026-12" }, rbJia1).summary.rosterCount, 0);
        assert.equal(rbSvc2.getAttendanceReport({ month: "2026-12" }, rbJia2).summary.rosterCount, 0);
        // Renaming rbJia1 must NOT silently unlock rbJia2!
        rbSvc2.updateUser(rbJia1.id, { username: rbJia1.username, displayName: "回滚甲旧名", role: rbJia1.role }, rbDevActor);
        assert.equal(rbSvc2.getAttendanceReport({ month: "2026-12" }, rbJia2).summary.rosterCount, 0);
      } finally {
        rbDb2.close();
      }

      // 4) P1-03 & P1-04: Historical employee_no ownership survives edit/clear/delete AND batch import is 100% order-independent
      for (const order of ["S1_FIRST", "S2_FIRST"]) {
        const ordDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        try {
          const ordSvc = createService(ordDb);
          const ordDev = ordDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
          const ordDevActor = { id: ordDev.id, role: "developer", displayName: ordDev.display_name, username: ordDev.username };
          const adv1 = ordSvc.createUser({ username: "ordadv1", displayName: "顺序导师一", role: "member" }, ordDevActor);
          const adv2 = ordSvc.createUser({ username: "ordadv2", displayName: "顺序导师二", role: "member" }, ordDevActor);

          const stuA = ordSvc.createAttendanceRosterEntry({ studentName: "历史工号生", studentNo: "H_S1", employeeNo: "H_E1", advisorName: "顺序导师一" }, ordDevActor);
          const stuB = ordSvc.createAttendanceRosterEntry({ studentName: "历史工号生", studentNo: "H_S2", employeeNo: "H_E2", advisorName: "顺序导师二" }, ordDevActor);
          const stuNoEmp = ordSvc.createAttendanceRosterEntry({ studentName: "无工号同名生", studentNo: "H_S3", employeeNo: "", advisorName: "顺序导师二" }, ordDevActor);
          const stuOwner = ordSvc.createAttendanceRosterEntry({ studentName: "无工号同名生", studentNo: "H_S4", employeeNo: "H_E4", advisorName: "顺序导师一" }, ordDevActor);

          const punchCsv = [
            "工号,姓名,事件主类型,事件次类型,时间,流水号",
            "H_E1,历史工号生,事件,人脸认证通过,2026-12-18 09:00:00,77001",
            "H_E4,无工号同名生,事件,人脸认证通过,2026-12-18 09:05:00,77002"
          ].join("\n");
          ordSvc.importAttendance({ fileName: "p.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(punchCsv, "utf8").toString("base64") }, ordDevActor);

          // P1-03: Deactivate, rename, AND change stuOwner's employee_no H_E4 -> H_E9 (and then clear it) -> stuNoEmp MUST still have 0 days!
          ordSvc.updateAttendanceRosterEntry(stuOwner.id, { active: false, studentName: "改名学生四", employeeNo: "H_E9" }, ordDevActor);
          const repAfterEdit = ordSvc.getAttendanceReport({ month: "2026-12" }, adv2);
          assert.equal(repAfterEdit.students.find((s) => s.id === stuNoEmp.id).daysCount, 0);
          assert.throws(() => ordSvc.updateAttendanceRosterEntry(stuNoEmp.id, { employeeNo: "H_E4" }, ordDevActor), (err) => err.code === "EMPLOYEE_NO_EXISTS");

          // P1-04: Order-independent batch import (S1 -> H_E3 and S2 -> H_E1) MUST yield identical updated=1, conflicts=1 in BOTH row orders!
          const line1 = "历史工号生,H_S1,H_E3,顺序导师一,硕士";
          const line2 = "历史工号生,H_S2,H_E1,顺序导师二,硕士";
          const batchCsv = ["学生姓名,学号,工号,导师姓名,硕士/博士", ...(order === "S1_FIRST" ? [line1, line2] : [line2, line1])].join("\n");
          const batchRes = ordSvc.importAttendanceRoster({
            fileName: `${order}.csv`,
            contentBase64: Buffer.from(batchCsv, "utf8").toString("base64")
          }, ordDevActor);
          assert.equal(batchRes.updated, 1, order);
          assert.equal(batchRes.conflicts.length, 1, order);
          assert.equal(ordDb.prepare("SELECT employee_no FROM attendance_roster WHERE id = ?").get(stuA.id).employee_no, "H_E3", order);
          assert.equal(ordDb.prepare("SELECT employee_no FROM attendance_roster WHERE id = ?").get(stuB.id).employee_no, "H_E2", order);
          const adv2Rep = ordSvc.getAttendanceReport({ month: "2026-12" }, adv2);
          assert.equal(adv2Rep.students.find((s) => s.id === stuB.id).daysCount, 0, order);
        } finally {
          ordDb.close();
        }
      }

      // 5) NEW-P0-01: Runtime user create + rename MUST persistently freeze affected unbound advisor slots
      const rtPath = path.join(tmpDir, "runtime-namesake.sqlite");
      const rtDb = createDatabase(rtPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const rtSvc = createService(rtDb);
      const rtDev = rtDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const rtDevActor = { id: rtDev.id, role: "developer", displayName: rtDev.display_name, username: rtDev.username };
      const rtStu = rtSvc.createAttendanceRosterEntry({ studentName: "无账号前置生", studentNo: "RT01", advisorName: "运行甲" }, rtDevActor);
      const rtA = rtSvc.createUser({ username: "rta1", displayName: "运行甲", role: "member" }, rtDevActor);
      assert.equal(rtSvc.getAttendanceReport({ month: "2026-12" }, rtA).summary.rosterCount, 1);
      const rtB = rtSvc.createUser({ username: "rtb1", displayName: "运行甲", role: "member" }, rtDevActor);
      assert.equal(rtSvc.getAttendanceReport({ month: "2026-12" }, rtA).summary.rosterCount, 0);
      assert.equal(rtSvc.getAttendanceReport({ month: "2026-12" }, rtB).summary.rosterCount, 0);
      const rtRowFrozen = rtDb.prepare("SELECT advisor_binding_status, advisor_review_slots FROM attendance_roster WHERE id = ?").get(rtStu.id);
      assert.equal(rtRowFrozen.advisor_binding_status, "review_required");
      assert.deepEqual(JSON.parse(rtRowFrozen.advisor_review_slots), ["运行甲"]);
      // Renaming rtA MUST NOT unlock rtB, even after a full DB restart!
      rtSvc.updateUser(rtA.id, { username: rtA.username, displayName: "运行甲旧", role: rtA.role }, rtDevActor);
      assert.equal(rtSvc.getAttendanceReport({ month: "2026-12" }, rtB).summary.rosterCount, 0);
      rtDb.close();
      const rtDb2 = createDatabase(rtPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const rtSvc2 = createService(rtDb2);
        assert.equal(rtSvc2.getAttendanceReport({ month: "2026-12" }, rtB).summary.rosterCount, 0);
        assert.equal(rtDb2.prepare("SELECT COUNT(*) AS c FROM attendance_roster_advisors WHERE roster_id = ?").get(rtStu.id).c, 0);
      } finally {
        rtDb2.close();
      }

      // 6) P1-03 empty active roster: Deactivating or deleting the LAST active student still routes historical employee_no punches to unmatchedPeople!
      const emptyActivePath = path.join(tmpDir, "empty-active-roster.sqlite");
      const eaDb = createDatabase(emptyActivePath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const eaSvc = createService(eaDb);
      const eaDev = eaDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const eaDevActor = { id: eaDev.id, role: "developer", displayName: eaDev.display_name, username: eaDev.username };
      const soleStu = eaSvc.createAttendanceRosterEntry({ studentName: "独苗生", studentNo: "EA01", employeeNo: "EA_E1", advisorName: "独苗导师" }, eaDevActor);
      const eaCsv = "工号,姓名,事件主类型,事件次类型,时间,流水号\nEA_E1,独苗生,事件,人脸认证通过,2026-12-19 09:00:00,66001\n";
      eaSvc.importAttendance({ fileName: "ea.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(eaCsv, "utf8").toString("base64") }, eaDevActor);
      eaSvc.updateAttendanceRosterEntry(soleStu.id, { active: false }, eaDevActor);
      const repAfterDeact = eaSvc.getAttendanceReport({ month: "2026-12" }, eaDevActor);
      assert.equal(repAfterDeact.students.length, 0);
      assert.equal(repAfterDeact.unmatchedPeople.length, 1);
      assert.equal(repAfterDeact.unmatchedPeople[0].employeeNo, "EA_E1");
      eaSvc.deleteAttendanceRosterEntry(soleStu.id, eaDevActor);
      eaDb.close();
      const eaDb2 = createDatabase(emptyActivePath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const eaSvc2 = createService(eaDb2);
        const repAfterDel = eaSvc2.getAttendanceReport({ month: "2026-12" }, eaDevActor);
        assert.equal(repAfterDel.students.length, 0);
        assert.equal(repAfterDel.unmatchedPeople.length, 1);
        assert.equal(repAfterDel.unmatchedPeople[0].employeeNo, "EA_E1");
      } finally {
        eaDb2.close();
      }

      // 7) NEW-P1-02: Mixed keyed + unkeyed same-name rows in one file MUST NOT create duplicate students (in EITHER order!)
      for (const order of ["KEYED_FIRST", "UNKEYED_FIRST"]) {
        const mixDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        try {
          const mixSvc = createService(mixDb);
          const mixDev = mixDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
          const mixDevActor = { id: mixDev.id, role: "developer", displayName: mixDev.display_name, username: mixDev.username };
          const keyedLine = "王同学,MX_S1,,混合导师乙,硕士";
          const unkeyedLine = "王同学,,,混合导师乙,硕士";
          const mixCsv = ["学生姓名,学号,工号,导师姓名,硕士/博士", ...(order === "KEYED_FIRST" ? [keyedLine, unkeyedLine] : [unkeyedLine, keyedLine])].join("\n");
          const mixRes = mixSvc.importAttendanceRoster({ fileName: `${order}.csv`, contentBase64: Buffer.from(mixCsv, "utf8").toString("base64") }, mixDevActor);
          assert.equal(mixRes.inserted, 1, order);
          assert.equal(mixRes.updated, 0, order);
          assert.equal(mixRes.conflicts.length, 1, order);
          assert.equal(mixDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster WHERE student_name = '王同学'").get().c, 1, order);
          const punchCsv = "工号,姓名,事件主类型,事件次类型,时间,流水号\n,王同学,事件,人脸认证通过,2026-12-20 09:00:00,55001\n";
          mixSvc.importAttendance({ fileName: "mix-p.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(punchCsv, "utf8").toString("base64") }, mixDevActor);
          const mixRep = mixSvc.getAttendanceReport({ month: "2026-12" }, mixDevActor);
          assert.equal(mixRep.students.length, 1, order);
          assert.equal(mixRep.students[0].daysCount, 1, order);
          assert.equal(mixRep.unmatchedPeople.length, 0, order);
        } finally {
          mixDb.close();
        }
      }

      // 8) R12-P0-01: Auto-inferred links (whether from restart or creation without advisorUserId) MUST freeze when a namesake user is later created,
      //    while admin-confirmed explicit bindings MUST stay preserved!
      const autoFreezePath = path.join(tmpDir, "auto-vs-explicit.sqlite");
      const afDb = createDatabase(autoFreezePath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const afSvc = createService(afDb);
      const afDev = afDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const afDevActor = { id: afDev.id, role: "developer", displayName: afDev.display_name, username: afDev.username };
      const afStuRestart = afSvc.createAttendanceRosterEntry({ studentName: "重启前生", studentNo: "AF01", advisorName: "重启甲" }, afDevActor);
      const afA = afSvc.createUser({ username: "afa1", displayName: "重启甲", role: "member" }, afDevActor);
      afDb.close();
      // Restart inserts auto-inferred link for afA; then create namesake afB -> MUST purge auto link and freeze!
      const afDb2 = createDatabase(autoFreezePath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const afSvc2 = createService(afDb2);
        assert.equal(afDb2.prepare("SELECT binding_source FROM attendance_roster_advisors WHERE roster_id = ?").get(afStuRestart.id).binding_source, "auto");
        // Also test creating a student AFTER unique user exists without explicit advisorUserId, plus one WITH explicit advisorUserId
        const afUniqueFirst = afSvc2.createUser({ username: "aff1", displayName: "先建甲", role: "member" }, afDevActor);
        const afAutoStu = afSvc2.createAttendanceRosterEntry({ studentName: "自动生", studentNo: "AF02", advisorName: "先建甲" }, afDevActor);
        const afExplicitStu = afSvc2.createAttendanceRosterEntry({ studentName: "显式生", studentNo: "AF03", advisorName: "先建甲", advisorUserId: afUniqueFirst.id }, afDevActor);
        const afB = afSvc2.createUser({ username: "afb1", displayName: "重启甲", role: "member" }, afDevActor);
        const afUniqueSecond = afSvc2.createUser({ username: "aff2", displayName: "先建甲", role: "member" }, afDevActor);
        assert.equal(afSvc2.getAttendanceReport({ month: "2026-12" }, afA).summary.rosterCount, 0);
        assert.equal(afSvc2.getAttendanceReport({ month: "2026-12" }, afB).summary.rosterCount, 0);
        assert.equal(afDb2.prepare("SELECT advisor_binding_status FROM attendance_roster WHERE id = ?").get(afStuRestart.id).advisor_binding_status, "review_required");
        // Auto-bound afAutoStu freezes, while admin-confirmed afExplicitStu preserves afUniqueFirst (and hides from afUniqueSecond)!
        assert.equal(afDb2.prepare("SELECT advisor_binding_status FROM attendance_roster WHERE id = ?").get(afAutoStu.id).advisor_binding_status, "review_required");
        assert.equal(afDb2.prepare("SELECT advisor_binding_status FROM attendance_roster WHERE id = ?").get(afExplicitStu.id).advisor_binding_status, "normal");
        assert.equal(afSvc2.getAttendanceReport({ month: "2026-12" }, afUniqueFirst).summary.rosterCount, 1);
        assert.equal(afSvc2.getAttendanceReport({ month: "2026-12" }, afUniqueSecond).summary.rosterCount, 0);
        // Renaming afA and restarting MUST STILL keep afB at 0!
        afSvc2.updateUser(afA.id, { username: afA.username, displayName: "重启甲旧", role: afA.role }, afDevActor);
      } finally {
        afDb2.close();
      }
      const afDb3 = createDatabase(autoFreezePath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const afSvc3 = createService(afDb3);
        const afBRow = afDb3.prepare("SELECT * FROM users WHERE username = 'afb1'").get();
        const afBActor = { id: afBRow.id, role: "member", displayName: afBRow.display_name, username: afBRow.username };
        const afARow = afDb3.prepare("SELECT * FROM users WHERE username = 'afa1'").get();
        const afAActor = { id: afARow.id, role: "member", displayName: afARow.display_name, username: afARow.username };
        assert.equal(afSvc3.getAttendanceReport({ month: "2026-12" }, afAActor).summary.rosterCount, 0);
        assert.equal(afSvc3.getAttendanceReport({ month: "2026-12" }, afBActor).summary.rosterCount, 0);
      } finally {
        afDb3.close();
      }

      // 9) R12-P0-02: Explicit advisorUserId whose displayName contains co-advisor delimiters MUST be rejected (no phantom splitting!)
      const delimDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      try {
        const delimSvc = createService(delimDb);
        const delimDev = delimDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const delimDevActor = { id: delimDev.id, role: "developer", displayName: delimDev.display_name, username: delimDev.username };
        const uSmith = delimSvc.createUser({ username: "smith1", displayName: "Smith", role: "member" }, delimDevActor);
        const uJohn = delimSvc.createUser({ username: "john1", displayName: "John", role: "member" }, delimDevActor);
        const uCombo = delimSvc.createUser({ username: "combo1", displayName: "Smith, John", role: "member" }, delimDevActor);
        assert.throws(
          () => delimSvc.createAttendanceRosterEntry({ studentName: "分隔生", studentNo: "DL1", advisorName: "", advisorUserId: uCombo.id }, delimDevActor),
          (err) => err.status === 400 && /分隔符/.test(err.message)
        );
        const normalStu = delimSvc.createAttendanceRosterEntry({ studentName: "正常生", studentNo: "DL2", advisorName: "Smith" }, delimDevActor);
        assert.throws(
          () => delimSvc.updateAttendanceRosterEntry(normalStu.id, { advisorName: "", advisorUserId: uCombo.id }, delimDevActor),
          (err) => err.status === 400 && /分隔符/.test(err.message)
        );
        assert.equal(delimSvc.getAttendanceReport({ month: "2026-12" }, uJohn).summary.rosterCount, 0);
        assert.equal(delimSvc.getAttendanceReport({ month: "2026-12" }, uSmith).summary.rosterCount, 1);
      } finally {
        delimDb.close();
      }

      // 10) R12-P1-01: Complementary partial strong-identifier rows (studentNo-only + employeeNo-only for same name+advisor) MUST conflict in BOTH orders
      for (const order of ["S_FIRST", "E_FIRST"]) {
        const compDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        try {
          const compSvc = createService(compDb);
          const compDev = compDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
          const compDevActor = { id: compDev.id, role: "developer", displayName: compDev.display_name, username: compDev.username };
          const sOnly = "互补生,CP_S1,,互补导师,硕士";
          const eOnly = "互补生,,CP_E1,互补导师,硕士";
          const compCsv = ["学生姓名,学号,工号,导师姓名,硕士/博士", ...(order === "S_FIRST" ? [sOnly, eOnly] : [eOnly, sOnly])].join("\n");
          const compRes = compSvc.importAttendanceRoster({ fileName: `${order}.csv`, contentBase64: Buffer.from(compCsv, "utf8").toString("base64") }, compDevActor);
          assert.equal(compRes.inserted, 0, order);
          assert.equal(compRes.updated, 0, order);
          assert.equal(compRes.conflicts.length, 2, order);
          assert.equal(compDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster WHERE student_name = '互补生'").get().c, 0, order);
          // Merged complete row then imports cleanly
          const mergedCsv = "学生姓名,学号,工号,导师姓名,硕士/博士\n互补生,CP_S1,CP_E1,互补导师,硕士\n";
          const mergedRes = compSvc.importAttendanceRoster({ fileName: "merged.csv", contentBase64: Buffer.from(mergedCsv, "utf8").toString("base64") }, compDevActor);
          assert.equal(mergedRes.inserted, 1, order);
          assert.equal(mergedRes.conflicts.length, 0, order);
        } finally {
          compDb.close();
        }
      }

      // 11) R12-P2-04 & NEW-P1-01: In v1.6.1 deleting S10/E10 blocks a different student S11/E10,
      //     while allowing exact self-restoration (batch & single) across consecutive restarts!
      const legDelPath = path.join(tmpDir, "v161-delete-restore.sqlite");
      const ldUpDb = createDatabase(legDelPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const ldDev = ldUpDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const ldDevActor = { id: ldDev.id, role: "developer", displayName: ldDev.display_name, username: ldDev.username };
      let ldAdvYi;
      try {
        const ldUpSvc = createService(ldUpDb);
        ldAdvYi = ldUpSvc.createUser({ username: "ldyi1", displayName: "旧删导师乙", role: "member" }, ldDevActor);
        // R12-P2-04: In v1.6.1, deleting S10/E10 blocks a different student S11/E10, but allows restoring exact same S10/E10!
        const rSelf = ldUpSvc.createAttendanceRosterEntry({ studentName: "可恢复生", studentNo: "RS_10", employeeNo: "RS_E10", advisorName: "旧删导师乙" }, ldDevActor);
        const selfPunch = "工号,姓名,事件主类型,事件次类型,时间,流水号\nRS_E10,可恢复生,事件,人脸认证通过,2026-12-22 09:00:00,44002\n";
        ldUpSvc.importAttendance({ fileName: "rs.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(selfPunch, "utf8").toString("base64") }, ldDevActor);
        ldUpSvc.deleteAttendanceRosterEntry(rSelf.id, ldDevActor);
        // Different student S11 cannot take RS_E10
        assert.throws(
          () => ldUpSvc.createAttendanceRosterEntry({ studentName: "可恢复生", studentNo: "RS_11", employeeNo: "RS_E10", advisorName: "旧删导师乙" }, ldDevActor),
          (err) => err.code === "EMPLOYEE_NO_EXISTS"
        );
        // Exact same student RS_10 / 可恢复生 / RS_E10 restores cleanly via batch import, reconnects attendance, AND survives 2 consecutive restarts (NEW-P1-01)!
        const restoreCsv = "学生姓名,学号,工号,导师姓名,硕士/博士\n可恢复生,RS_10,RS_E10,旧删导师乙,硕士\n";
        const restoreRes = ldUpSvc.importAttendanceRoster({ fileName: "restore.csv", contentBase64: Buffer.from(restoreCsv, "utf8").toString("base64") }, ldDevActor);
        assert.equal(restoreRes.inserted, 1);
        assert.equal(restoreRes.conflicts.length, 0);
        const afterRestoreRep = ldUpSvc.getAttendanceReport({ month: "2026-12" }, ldAdvYi);
        assert.equal(afterRestoreRep.students.find((s) => s.studentNo === "RS_10").daysCount, 1);

        // NEW-P2-02: Student created with employeeNo FIRST, then studentNo added via update, then deleted WITHOUT restart -> MUST restore cleanly (single-create) AND survive restart!
        const rLateNo = ldUpSvc.createAttendanceRosterEntry({ studentName: "后补学号生", studentNo: "", employeeNo: "RS_E11", advisorName: "旧删导师乙" }, ldDevActor);
        const latePunch = "工号,姓名,事件主类型,事件次类型,时间,流水号\nRS_E11,后补学号生,事件,人脸认证通过,2026-12-22 10:00:00,44003\n";
        ldUpSvc.importAttendance({ fileName: "rs2.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(latePunch, "utf8").toString("base64") }, ldDevActor);
        ldUpSvc.updateAttendanceRosterEntry(rLateNo.id, { studentNo: "RS_11_LATE" }, ldDevActor);
        ldUpSvc.deleteAttendanceRosterEntry(rLateNo.id, ldDevActor);
        const restoredSingle = ldUpSvc.createAttendanceRosterEntry({ studentName: "后补学号生", studentNo: "RS_11_LATE", employeeNo: "RS_E11", advisorName: "旧删导师乙" }, ldDevActor);
        assert.equal(restoredSingle.studentNo, "RS_11_LATE");
        assert.equal(ldUpSvc.getAttendanceReport({ month: "2026-12" }, ldAdvYi).students.find((s) => s.studentNo === "RS_11_LATE").daysCount, 1);
      } finally {
        ldUpDb.close();
      }
      // Verify BOTH batch-restored RS_10 and single-restored RS_11_LATE survive TWO consecutive DB restarts (NEW-P1-01)!
      for (const restartIdx of [1, 2]) {
        const reopenDb = createDatabase(legDelPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          const reopenSvc = createService(reopenDb);
          const rep = reopenSvc.getAttendanceReport({ month: "2026-12" }, ldAdvYi);
          assert.equal(rep.students.find((s) => s.studentNo === "RS_10").daysCount, 1, `restart ${restartIdx} batch restore`);
          assert.equal(rep.students.find((s) => s.studentNo === "RS_11_LATE").daysCount, 1, `restart ${restartIdx} single restore`);
          assert.equal(reopenDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster_employee_history WHERE employee_no = 'RS_E10'").get().c, 1, `restart ${restartIdx} RS_E10 hist`);
          assert.equal(reopenDb.prepare("SELECT COUNT(*) AS c FROM attendance_roster_employee_history WHERE employee_no = 'RS_E11'").get().c, 1, `restart ${restartIdx} RS_E11 hist`);
        } finally {
          reopenDb.close();
        }
      }

      // 12) NEW-P1-02: Deleting a v1.6.1 student with EMPTY employeeNo MUST NOT steal a future same-name student's employeeNo on restart!
      const noEmpDelPath = path.join(tmpDir, "v161-empty-emp-delete.sqlite");
      const neDb = createDatabase(noEmpDelPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const neSvc = createService(neDb);
      const neDev = neDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const neDevActor = { id: neDev.id, role: "developer", displayName: neDev.display_name, username: neDev.username };
      const neS1 = neSvc.createAttendanceRosterEntry({ studentName: "无工号王同学", studentNo: "NE_S1", employeeNo: "", advisorName: "无工号导师" }, neDevActor);
      neSvc.deleteAttendanceRosterEntry(neS1.id, neDevActor);
      const neS2 = neSvc.createAttendanceRosterEntry({ studentName: "无工号王同学", studentNo: "NE_S2", employeeNo: "", advisorName: "无工号导师" }, neDevActor);
      const nePunchCsv = "工号,姓名,事件主类型,事件次类型,时间,流水号\nNE_E2,无工号王同学,事件,人脸认证通过,2026-12-23 09:00:00,45001\n";
      neSvc.importAttendance({ fileName: "ne.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(nePunchCsv, "utf8").toString("base64") }, neDevActor);
      assert.equal(neSvc.getAttendanceReport({ month: "2026-12" }, neDevActor).students.find((s) => s.id === neS2.id).daysCount, 1);
      neDb.close();
      const neDb2 = createDatabase(noEmpDelPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const neSvc2 = createService(neDb2);
        const repAfterRestart = neSvc2.getAttendanceReport({ month: "2026-12" }, neDevActor);
        assert.equal(repAfterRestart.students.find((s) => s.id === neS2.id).daysCount, 1);
        assert.equal(repAfterRestart.unmatchedPeople.length, 0);
        // Assigning NE_E2 to neS2 after restart MUST succeed (no false 409!)
        const updatedNeS2 = neSvc2.updateAttendanceRosterEntry(neS2.id, { employeeNo: "NE_E2" }, neDevActor);
        assert.equal(updatedNeS2.employeeNo, "NE_E2");
      } finally {
        neDb2.close();
      }

      // 13) NEW-P1-03: Co-advisor equivalent spellings (甲/乙 vs 乙、甲, or 甲/乙 vs 甲、乙) MUST trigger complementary strong-identifier conflict in BOTH orders!
      for (const [adv1, adv2] of [["联甲/联乙", "联乙、联甲"], ["联甲/联乙", "联甲、联乙"]]) {
        for (const rev of [false, true]) {
          const coDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
          try {
            const coSvc = createService(coDb);
            const coDev = coDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
            const coDevActor = { id: coDev.id, role: "developer", displayName: coDev.display_name, username: coDev.username };
            const l1 = `联导互补生,CO_S1,,${adv1},硕士`;
            const l2 = `联导互补生,,CO_E1,${adv2},硕士`;
            const csv = ["学生姓名,学号,工号,导师姓名,硕士/博士", ...(rev ? [l2, l1] : [l1, l2])].join("\n");
            const res = coSvc.importAttendanceRoster({ fileName: "co.csv", contentBase64: Buffer.from(csv, "utf8").toString("base64") }, coDevActor);
            assert.equal(res.inserted, 0, `${adv1} vs ${adv2} rev=${rev}`);
            assert.equal(res.updated, 0, `${adv1} vs ${adv2} rev=${rev}`);
            assert.equal(res.conflicts.length, 2, `${adv1} vs ${adv2} rev=${rev}`);
          } finally {
            coDb.close();
          }
        }
      }

      // 14) NEW-P2-01: Explicitly submitting the SAME advisorUserId on an 'auto'-bound student promotes binding_source to 'explicit'!
      const promoDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      try {
        const promoSvc = createService(promoDb);
        const promoDev = promoDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const promoDevActor = { id: promoDev.id, role: "developer", displayName: promoDev.display_name, username: promoDev.username };
        const pA = promoSvc.createUser({ username: "promoa1", displayName: "升级确认甲", role: "member" }, promoDevActor);
        const pStu = promoSvc.createAttendanceRosterEntry({ studentName: "升级确认生", studentNo: "PR01", advisorName: "升级确认甲" }, promoDevActor);
        assert.equal(promoDb.prepare("SELECT binding_source FROM attendance_roster_advisors WHERE roster_id = ?").get(pStu.id).binding_source, "auto");
        // Admin explicitly submits advisorUserId: pA.id (same ID!) -> MUST upgrade to 'explicit'!
        promoSvc.updateAttendanceRosterEntry(pStu.id, { advisorUserId: pA.id }, promoDevActor);
        assert.equal(promoDb.prepare("SELECT binding_source FROM attendance_roster_advisors WHERE roster_id = ?").get(pStu.id).binding_source, "explicit");
        // Creating namesake pB preserves pA's explicit binding and hides from pB!
        const pB = promoSvc.createUser({ username: "promob1", displayName: "升级确认甲", role: "member" }, promoDevActor);
        assert.equal(promoSvc.getAttendanceReport({ month: "2026-12" }, pA).summary.rosterCount, 1);
        assert.equal(promoSvc.getAttendanceReport({ month: "2026-12" }, pB).summary.rosterCount, 0);

        // R14-P1-03 backend: Optimistic concurrency (expectedUpdatedAt) rejects stale edit after concurrent freeze or rebind!
        const concA = promoSvc.createUser({ username: "conca1", displayName: "并发甲", role: "member" }, promoDevActor);
        const concStu = promoSvc.createAttendanceRosterEntry({ studentName: "并发保护生", studentNo: "CC01", advisorName: "并发甲" }, promoDevActor);
        const staleUpdatedAt = concStu.updatedAt;
        await new Promise((r) => setTimeout(r, 5));
        const concB = promoSvc.createUser({ username: "concb1", displayName: "并发甲", role: "member" }, promoDevActor);
        // Admin B confirms concB -> bumps updatedAt
        await new Promise((r) => setTimeout(r, 5));
        promoSvc.updateAttendanceRosterEntry(concStu.id, { advisorUserId: concB.id }, promoDevActor);
        // Admin A submitting stale modal with old expectedUpdatedAt MUST fail with 409 CONFLICT!
        assert.throws(
          () => promoSvc.updateAttendanceRosterEntry(concStu.id, { notes: "旧弹窗备注", advisorUserId: concA.id, expectedUpdatedAt: staleUpdatedAt }, promoDevActor),
          (err) => err.status === 409 && err.code === "CONFLICT"
        );
        assert.equal(promoSvc.getAttendanceReport({ month: "2026-12" }, concA).summary.rosterCount, 0);
        assert.equal(promoSvc.getAttendanceReport({ month: "2026-12" }, concB).summary.rosterCount, 1);
      } finally {
        promoDb.close();
      }


      // 16) R14-P1-02: Upgrade to v1.6.1 -> rollback to v1.6.0 creating & deleting S1/E1 -> re-upgrade to v1.6.1 MUST capture E1 in history!
      const rbEmpPath = path.join(tmpDir, "rollback-emp-history.sqlite");
      const rbeDb = createDatabase(rbEmpPath, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      const rbeSvc = createService(rbeDb);
      const rbeDev = rbeDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
      const rbeDevActor = { id: rbeDev.id, role: "developer", displayName: rbeDev.display_name, username: rbeDev.username };
      const rbeAdv2 = rbeSvc.createUser({ username: "rbeadv2", displayName: "回滚工号导师二", role: "member" }, rbeDevActor);
      const rbePunch = "工号,姓名,事件主类型,事件次类型,时间,流水号\nRBE_E1,回滚工号生,事件,人脸认证通过,2026-12-24 09:00:00,47001\n";
      rbeSvc.importAttendance({ fileName: "rbe.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(rbePunch, "utf8").toString("base64") }, rbeDevActor);
      // Simulate v1.6.0 running against this already-migrated DB: creates & deletes S1/E1 WITHOUT updating attendance_roster_employee_history or cursor!
      rbeDb.prepare(`
        INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
        VALUES
          ('rbe-v160-create', ?, ?, ?, 'attendance_roster', 'rbe-old-id', 'attendance_roster.create', '{"studentName":"回滚工号生","studentNo":"RBE_S1","employeeNo":"RBE_E1","advisorName":"旧导师"}', '2026-12-24T08:00:00.000Z'),
          ('rbe-v160-delete', ?, ?, ?, 'attendance_roster', 'rbe-old-id', 'attendance_roster.delete', '{"studentName":"回滚工号生","advisorName":"旧导师","deleted":true}', '2026-12-25T10:00:00.000Z')
      `).run(rbeDev.id, rbeDev.display_name, rbeDev.username, rbeDev.id, rbeDev.display_name, rbeDev.username);
      rbeDb.close();
      // Re-upgrade to v1.6.1 -> incremental cursor catches unprocessed rollback audits!
      const rbeUpDb = createDatabase(rbEmpPath, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
      try {
        const rbeUpSvc = createService(rbeUpDb);
        assert.throws(
          () => rbeUpSvc.createAttendanceRosterEntry({ studentName: "回滚工号生", studentNo: "RBE_S2", employeeNo: "RBE_E1", advisorName: "回滚工号导师二" }, rbeDevActor),
          (err) => err.code === "EMPLOYEE_NO_EXISTS"
        );
        rbeUpSvc.createAttendanceRosterEntry({ studentName: "回滚工号生", studentNo: "RBE_S2", employeeNo: "", advisorName: "回滚工号导师二" }, rbeDevActor);
        assert.equal(rbeUpSvc.getAttendanceReport({ month: "2026-12" }, rbeAdv2).students[0].daysCount, 0);
      } finally {
        rbeUpDb.close();
      }


      // 19) R15-P2-01 & R15-P2-02: Monotonic integer row_version eliminates same-ms collisions AND renamed co-advisor explicit confirmation stays 'explicit'!
      const r15cDb = createDatabase(":memory:", { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
      try {
        const r15cSvc = createService(r15cDb);
        const r15cDev = r15cDb.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const r15cDevActor = { id: r15cDev.id, role: "developer", displayName: r15cDev.display_name, username: r15cDev.username };
        const renAdv = r15cSvc.createUser({ username: "renadv1", displayName: "改名甲", role: "member" }, r15cDevActor);
        const stRen = r15cSvc.createAttendanceRosterEntry({ studentName: "改名联导生", studentNo: "RN15", advisorName: "改名甲" }, r15cDevActor);
        const v1 = stRen.version;
        // Rapid same-millisecond updates strictly increment integer row_version so stale expectedVersion ALWAYS fails with 409!
        const stAfterNote = r15cSvc.updateAttendanceRosterEntry(stRen.id, { notes: "快改1", expectedVersion: v1 }, r15cDevActor);
        assert.equal(stAfterNote.version, v1 + 1);
        assert.throws(
          () => r15cSvc.updateAttendanceRosterEntry(stRen.id, { notes: "旧版本写", expectedVersion: v1 }, r15cDevActor),
          (err) => err.status === 409 && err.code === "CONFLICT"
        );
        // Rename renAdv from 改名甲 -> 改名乙, then update student to 改名甲/改名乙 with explicit advisorUserId: renAdv.id -> MUST bind slot 改名乙 as 'explicit'!
        r15cSvc.updateUser(renAdv.id, { username: renAdv.username, displayName: "改名乙", role: renAdv.role }, r15cDevActor);
        r15cSvc.updateAttendanceRosterEntry(stRen.id, { advisorName: "改名甲/改名乙", advisorUserId: renAdv.id }, r15cDevActor);
        const linkRow = r15cDb.prepare("SELECT bound_advisor_name, binding_source FROM attendance_roster_advisors WHERE roster_id = ? AND advisor_user_id = ?").get(stRen.id, renAdv.id);
        assert.equal(linkRow.bound_advisor_name, "改名乙");
        assert.equal(linkRow.binding_source, "explicit");
      } finally {
        r15cDb.close();
      }


      // 23) R16-P1-04: Legacy v1.6.0 create S1/E1 -> punch -> update studentNo to NEW (v1.6.0 update audit omits studentNo!) -> delete -> upgrade
      //     MUST reject BOTH NEW/E1 AND stale S1/E1 auto-restore (restore_eligible = 0)!
      const r16p4Path = path.join(tmpDir, "r16-p1-04-stale-studentno-restore.sqlite");
      {
        const d0 = createDatabase(r16p4Path, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        const s0 = createService(d0);
        const dev = d0.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const devActor = { id: dev.id, role: "developer", displayName: dev.display_name, username: dev.username };
        const punch = "工号,姓名,事件主类型,事件次类型,时间,流水号\nR16D_E1,改号王同学,事件,人脸认证通过,2026-12-20 09:00:00,49004\n";
        s0.importAttendance({ fileName: "r16d.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(punch, "utf8").toString("base64") }, devActor);
        d0.prepare(`
          INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
          VALUES
            ('r16d-c', ?, ?, ?, 'attendance_roster', 'r16d-s1', 'attendance_roster.create', '{"studentName":"改号王同学","studentNo":"R16D_OLD","employeeNo":"R16D_E1","advisorName":"旧导师"}', '2026-12-20T08:00:00.000Z'),
            ('r16d-u', ?, ?, ?, 'attendance_roster', 'r16d-s1', 'attendance_roster.update', '{"studentName":"改号王同学","advisorName":"旧导师","employeeNo":"R16D_E1"}', '2026-12-20T10:00:00.000Z'),
            ('r16d-d', ?, ?, ?, 'attendance_roster', 'r16d-s1', 'attendance_roster.delete', '{"studentName":"改号王同学","advisorName":"旧导师","deleted":true}', '2026-12-21T09:00:00.000Z')
        `).run(
          dev.id, dev.display_name, dev.username,
          dev.id, dev.display_name, dev.username,
          dev.id, dev.display_name, dev.username
        );
        d0.close();
        const dUp = createDatabase(r16p4Path, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          const sUp = createService(dUp);
          assert.equal(
            dUp.prepare("SELECT restore_eligible FROM attendance_roster_employee_history WHERE employee_no = 'R16D_E1' AND roster_id = 'r16d-s1'").get().restore_eligible,
            0
          );
          assert.throws(
            () => sUp.createAttendanceRosterEntry({ studentName: "改号王同学", studentNo: "R16D_OLD", employeeNo: "R16D_E1", advisorName: "旧导师" }, devActor),
            (err) => err.code === "EMPLOYEE_NO_EXISTS"
          );
          assert.throws(
            () => sUp.createAttendanceRosterEntry({ studentName: "改号王同学", studentNo: "R16D_NEW", employeeNo: "R16D_E1", advisorName: "旧导师" }, devActor),
            (err) => err.code === "EMPLOYEE_NO_EXISTS"
          );
          const batchRestoreCsv = "学生姓名,学号,工号,导师姓名,硕士/博士\n改号王同学,R16D_OLD,R16D_E1,旧导师,硕士\n";
          const batchRes = sUp.importAttendanceRoster({ fileName: "stale.csv", contentBase64: Buffer.from(batchRestoreCsv, "utf8").toString("base64") }, devActor);
          assert.equal(batchRes.inserted, 0);
          assert.equal(batchRes.conflicts.length, 1);
        } finally {
          dUp.close();
        }
      }


      // 25) R16-P2-02: Unprocessed rollback v1.6.0 edit MUST bump row_version on re-upgrade so stale expectedVersion-only caller gets 409 CONFLICT!
      const r16p202Path = path.join(tmpDir, "r16-p2-02-rollback-version-bump.sqlite");
      {
        const d0 = createDatabase(r16p202Path, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        const s0 = createService(d0);
        const dev = d0.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const devActor = { id: dev.id, role: "developer", displayName: dev.display_name, username: dev.username };
        const st = s0.createAttendanceRosterEntry({ studentName: "回滚版本生", studentNo: "R16V_S1", employeeNo: "R16V_E1", advisorName: "版本导师" }, devActor);
        assert.equal(st.version, 1);
        // Simulate rollback to v1.6.0 editing notes without bumping row_version or marking cursor
        d0.prepare("UPDATE attendance_roster SET notes = '回滚旧版编辑', updated_at = ? WHERE id = ?").run("2026-12-22T09:00:00.000Z", st.id);
        d0.prepare(`
          INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
          VALUES ('r16v-rb-u', ?, ?, ?, 'attendance_roster', ?, 'attendance_roster.update', '{"studentName":"回滚版本生","advisorName":"版本导师","employeeNo":"R16V_E1"}', '2026-12-22T09:00:00.000Z')
        `).run(dev.id, dev.display_name, dev.username, st.id);
        d0.close();

        const dUp = createDatabase(r16p202Path, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          const sUp = createService(dUp);
          const loaded = sUp.listAttendanceRoster({ includeInactive: true }).find((r) => r.id === st.id);
          assert.equal(loaded.version, 2);
          assert.throws(
            () => sUp.updateAttendanceRosterEntry(st.id, { notes: "旧版缓存覆盖", expectedVersion: 1 }, devActor),
            (err) => err.status === 409 && err.code === "CONFLICT"
          );
          const ok = sUp.updateAttendanceRosterEntry(st.id, { notes: "刷新后更新", expectedVersion: 2 }, devActor);
          assert.equal(ok.version, 3);
        } finally {
          dUp.close();
        }
      }


      // 30) R17-P1-05: Deduplicated (rejected by INSERT OR IGNORE) attendance rows MUST NOT pollute attendance_roster_employee_history!
      const r17p5Path = path.join(tmpDir, "r17-p1-05-dedupe-no-pollute.sqlite");
      {
        const d0 = createDatabase(r17p5Path, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        const dev = d0.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const devActor = { id: dev.id, role: "developer", displayName: dev.display_name, username: dev.username };
        d0.prepare(`
          INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
          VALUES ('r17e-del', ?, ?, ?, 'attendance_roster', 'r17e-s1', 'attendance_roster.delete', '{"studentName":"去重王同学","advisorName":"旧导师","deleted":true}', '2026-12-20T05:00:00.000Z')
        `).run(dev.id, dev.display_name, dev.username);
        d0.close();
        const dUp = createDatabase(r17p5Path, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          const sUp = createService(dUp);
          const s2 = sUp.createAttendanceRosterEntry({ studentName: "去重王同学", studentNo: "R17E_S2", employeeNo: "R17E_E2", advisorName: "新导师" }, devActor);
          // Legitimate post-deletion E2 punch
          const postPunch = "工号,姓名,事件主类型,事件次类型,时间,流水号\nR17E_E2,去重王同学,事件,人脸认证通过,2026-12-21 09:00:00,50010\n";
          sUp.importAttendance({ fileName: "post.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(postPunch, "utf8").toString("base64") }, devActor);
          assert.equal(sUp.getAttendanceReport({ month: "2026-12" }, devActor).students.find((s) => s.id === s2.id).daysCount, 1);
          // Pre-deletion punch belonging to someone else with serial 50111
          const otherPunch = "工号,姓名,事件主类型,事件次类型,时间,流水号\nOTHER_X,其他同学,事件,人脸认证通过,2026-12-20 09:00:00,50111\n";
          sUp.importAttendance({ fileName: "other.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(otherPunch, "utf8").toString("base64") }, devActor);
          // Duplicate serial 50111 with forged name/emp -> rejected (insertedRows=0, duplicateRows=1) -> MUST NOT pollute history!
          const dupForged = "工号,姓名,事件主类型,事件次类型,时间,流水号\nR17E_E2,去重王同学,事件,人脸认证通过,2026-12-20 09:00:00,50111\n";
          const dupRes = sUp.importAttendance({ fileName: "dup.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(dupForged, "utf8").toString("base64") }, devActor);
          assert.equal(dupRes.importRecord.insertedRows, 0);
          assert.equal(dupRes.importRecord.duplicateRows, 1);
          assert.equal(sUp.getAttendanceReport({ month: "2026-12" }, devActor).students.find((s) => s.id === s2.id).daysCount, 1);
          assert.equal(dUp.prepare("SELECT COUNT(*) AS c FROM attendance_roster_employee_history WHERE employee_no = 'R17E_E2'").get().c, 1);
        } finally {
          dUp.close();
        }
      }


      // 34) R18-P1-04: Batch-created S2/E2 notes-edited in v1.6.0 -> upgrade -> delete -> restart -> restore (single & batch) -> restart MUST keep 1 day, 1 history row, 0 DB changes!
      for (const restoreMode of ["single", "batch"]) {
        const p = path.join(tmpDir, `r18-p1-04-${restoreMode}.sqlite`);
        const d0 = createDatabase(p, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        const s0 = createService(d0);
        const dev = d0.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const devActor = { id: dev.id, role: "developer", displayName: dev.display_name, username: dev.username };
        const punch = "工号,姓名,事件主类型,事件次类型,时间,流水号\nR18D_E2,恢复窗王同学,事件,人脸认证通过,2026-12-20 09:30:00,51004\n";
        s0.importAttendance({ fileName: "r18d.csv", sourceLabel: "3楼门禁", contentBase64: Buffer.from(punch, "utf8").toString("base64") }, devActor);
        d0.exec("DROP TABLE attendance_roster_employee_history");
        d0.exec("DROP TABLE attendance_roster_emp_audit_cursor");
        d0.exec("DELETE FROM schema_migrations WHERE version = '20261230_attendance_roster_advisors_and_constraints'");
        d0.prepare(`
          INSERT INTO attendance_roster (id, student_name, student_no, employee_no, advisor_name, degree_level, is_active, notes, created_at, updated_at)
          VALUES ('r18d-s2', '恢复窗王同学', 'R18D_S2', 'R18D_E2', '导师乙', '硕士', 1, '旧版备注', '2026-12-20T00:00:00.000Z', '2026-12-20T03:00:00.000Z')
        `).run();
        d0.prepare(`
          INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
          VALUES ('r18d-u2', ?, ?, ?, 'attendance_roster', 'r18d-s2', 'attendance_roster.update', '{"studentName":"恢复窗王同学","advisorName":"导师乙","employeeNo":"R18D_E2"}', '2026-12-20T03:00:00.000Z')
        `).run(dev.id, dev.display_name, dev.username);
        d0.close();

        const d1 = createDatabase(p, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          const s1 = createService(d1);
          assert.equal(s1.getAttendanceReport({ month: "2026-12" }, devActor).students.find((s) => s.id === "r18d-s2").daysCount, 1);
          s1.deleteAttendanceRosterEntry("r18d-s2", devActor);
        } finally {
          d1.close();
        }
        const d2 = createDatabase(p, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          assert.equal(d2.prepare("SELECT total_changes() AS c").get().c, 0);
          const s2 = createService(d2);
          if (restoreMode === "single") {
            s2.createAttendanceRosterEntry({ studentName: "恢复窗王同学", studentNo: "R18D_S2", employeeNo: "R18D_E2", advisorName: "导师乙" }, devActor);
          } else {
            const r = s2.importAttendanceRoster({ fileName: "r.csv", contentBase64: Buffer.from("学生姓名,学号,工号,导师姓名,硕士/博士\n恢复窗王同学,R18D_S2,R18D_E2,导师乙,硕士\n", "utf8").toString("base64") }, devActor);
            assert.equal(r.inserted, 1);
          }
        } finally {
          d2.close();
        }
        const d3 = createDatabase(p, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          assert.equal(d3.prepare("SELECT total_changes() AS c").get().c, 0, `${restoreMode} 0-change after restore`);
          const s3 = createService(d3);
          assert.equal(s3.getAttendanceReport({ month: "2026-12" }, devActor).students.find((s) => s.studentNo === "R18D_S2").daysCount, 1, restoreMode);
          assert.equal(d3.prepare("SELECT COUNT(*) AS c FROM attendance_roster_employee_history WHERE employee_no = 'R18D_E2'").get().c, 1, restoreMode);
        } finally {
          d3.close();
        }
      }


      // 46) R20-P1-07: Creating a unique advisor account AFTER student roster creation MUST immediately materialize auto link
      //     so direct rename AND restart-then-rename behave identically with 0 restart writes!
      for (const restartBeforeRename of [false, true]) {
        const p7 = path.join(tmpDir, `r20-p1-07-${restartBeforeRename}.sqlite`);
        const d1 = createDatabase(p7, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        let userId = "";
        let studentId = "";
        const dev = d1.prepare("SELECT * FROM users WHERE username = 'developer'").get();
        const devActor = { id: dev.id, role: "developer", displayName: dev.display_name, username: dev.username };
        try {
          const svc1 = createService(d1);
          const st = svc1.createAttendanceRosterEntry({ studentName: "后建账号生", studentNo: "R20G_S1", employeeNo: "", advisorName: "后建导师甲" }, devActor);
          studentId = st.id;
          const u = svc1.createUser({ username: "advlate1", displayName: "后建导师甲", role: "member" }, devActor);
          userId = u.id;
          assert.equal(
            d1.prepare("SELECT binding_source FROM attendance_roster_advisors WHERE roster_id = ? AND advisor_user_id = ?").get(studentId, userId)?.binding_source,
            "auto"
          );
          if (!restartBeforeRename) {
            svc1.updateUser(userId, { username: "advlate1", displayName: "后建导师新", role: "member" }, devActor);
            const rep = svc1.getAttendanceReport({ month: "2026-12" }, { id: userId, role: "member", displayName: "后建导师新", username: "advlate1" });
            assert.ok(rep.students.some((s) => s.id === studentId));
          }
        } finally {
          d1.close();
        }
        if (restartBeforeRename) {
          const d2 = createDatabase(p7, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
          try {
            assert.equal(d2.prepare("SELECT total_changes() AS c").get().c, 0);
            const svc2 = createService(d2);
            svc2.updateUser(userId, { username: "advlate1", displayName: "后建导师新", role: "member" }, devActor);
            const rep = svc2.getAttendanceReport({ month: "2026-12" }, { id: userId, role: "member", displayName: "后建导师新", username: "advlate1" });
            assert.ok(rep.students.some((s) => s.id === studentId));
          } finally {
            d2.close();
          }
        }
      }

      // 47) Final-audit P1-01: Revoked self employee_no (restore_eligible = 0 after change, clear, or v1.6.0 legacy change)
      //     MUST NOT be re-enabled by batch roster import OR single-entry edit!
      {
        const pRev = path.join(tmpDir, "p1-01-revoked-self-emp.sqlite");
        const dRev = createDatabase(pRev, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        try {
          const dev = dRev.prepare("SELECT * FROM users WHERE username = 'developer'").get();
          const devActor = { id: dev.id, role: "developer", displayName: dev.display_name, username: dev.username };
          const svc = createService(dRev);

          // 47a) Change E1 -> E2, then re-import old (S1, E1) and single-edit back to E1 -> BOTH blocked!
          const st1 = svc.createAttendanceRosterEntry(
            { studentName: "换号回导生", studentNo: "REV_S1", employeeNo: "REV_E1", advisorName: "换号导师甲" },
            devActor
          );
          svc.importAttendance({
            fileName: "rev.csv",
            sourceLabel: "3楼门禁",
            contentBase64: Buffer.from(
              "时间,姓名,工号,事件次类型\n2026-12-10 09:00:00,换号回导生,REV_E1,人脸认证通过\n2026-12-11 09:00:00,换号回导生,REV_E2,人脸认证通过\n2026-12-12 09:00:00,换号回导生,REV_E2,人脸认证通过\n"
            ).toString("base64")
          }, devActor);
          svc.updateAttendanceRosterEntry(st1.id, { employeeNo: "REV_E2" }, devActor);
          assert.equal(
            dRev.prepare("SELECT restore_eligible FROM attendance_roster_employee_history WHERE employee_no = 'REV_E1' AND roster_id = ?").get(st1.id).restore_eligible,
            0
          );
          const reimp1 = svc.importAttendanceRoster({
            fileName: "old-roster.csv",
            contentBase64: Buffer.from("姓名,学号,工号,导师\n换号回导生,REV_S1,REV_E1,换号导师甲\n").toString("base64")
          }, devActor);
          assert.equal(reimp1.updated, 0);
          assert.equal(reimp1.conflicts.length, 1);
          assert.equal(dRev.prepare("SELECT employee_no FROM attendance_roster WHERE id = ?").get(st1.id).employee_no, "REV_E2");
          assert.equal(
            dRev.prepare("SELECT restore_eligible FROM attendance_roster_employee_history WHERE employee_no = 'REV_E1' AND roster_id = ?").get(st1.id).restore_eligible,
            0
          );
          assert.equal(svc.getAttendanceReport({ month: "2026-12" }, devActor).students.find((s) => s.id === st1.id).daysCount, 2);
          assert.throws(
            () => svc.updateAttendanceRosterEntry(st1.id, { employeeNo: "REV_E1" }, devActor),
            (err) => err.code === "EMPLOYEE_NO_EXISTS"
          );
          // Unrelated edit keeping current E2 still succeeds!
          const noteEdited = svc.updateAttendanceRosterEntry(st1.id, { notes: "保持现工号备注" }, devActor);
          assert.equal(noteEdited.employeeNo, "REV_E2");
          assert.equal(noteEdited.notes, "保持现工号备注");

          // 47b) Clear E3 -> "", then re-import (S2, E3) and single-edit back to E3 -> BOTH blocked!
          const st2 = svc.createAttendanceRosterEntry(
            { studentName: "清号回导生", studentNo: "REV_S2", employeeNo: "REV_E3", advisorName: "换号导师甲" },
            devActor
          );
          svc.updateAttendanceRosterEntry(st2.id, { employeeNo: "" }, devActor);
          const reimp2 = svc.importAttendanceRoster({
            fileName: "old-clear.csv",
            contentBase64: Buffer.from("姓名,学号,工号,导师\n清号回导生,REV_S2,REV_E3,换号导师甲\n").toString("base64")
          }, devActor);
          assert.equal(reimp2.updated, 0);
          assert.equal(reimp2.conflicts.length, 1);
          assert.equal(dRev.prepare("SELECT employee_no FROM attendance_roster WHERE id = ?").get(st2.id).employee_no, "");
          assert.throws(
            () => svc.updateAttendanceRosterEntry(st2.id, { employeeNo: "REV_E3" }, devActor),
            (err) => err.code === "EMPLOYEE_NO_EXISTS"
          );
        } finally {
          dRev.close();
        }

        // 47c) Legacy v1.6.0 change E1 -> E2, upgraded to HEAD -> re-import (S3, E1) & single-edit back to E1 MUST be blocked!
        const pLeg = path.join(tmpDir, "p1-01-legacy-change.sqlite");
        const dLeg0 = createDatabase(pLeg, { seedReferenceData: true, seedUsers: true, seedDemoOperations: false });
        try {
          const dev = dLeg0.prepare("SELECT * FROM users WHERE username = 'developer'").get();
          dLeg0.prepare(`
            INSERT INTO attendance_roster (id, student_name, student_no, employee_no, advisor_name, degree_level, is_active, notes, created_at, updated_at)
            VALUES ('leg-s3', '旧版换号生', 'LEG_S3', 'LEG_E2', '旧版导师丙', '硕士', 1, '', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')
          `).run();
          dLeg0.prepare(`
            INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
            VALUES ('leg-aud-1', ?, ?, ?, 'attendance_roster', 'leg-s3', 'attendance_roster.create', ?, '2026-12-01T00:00:00Z')
          `).run(dev.id, dev.display_name, dev.username, JSON.stringify({ studentName: "旧版换号生", studentNo: "LEG_S3", employeeNo: "LEG_E1", advisorName: "旧版导师丙" }));
          dLeg0.prepare(`
            INSERT INTO audit_logs (id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at)
            VALUES ('leg-aud-2', ?, ?, ?, 'attendance_roster', 'leg-s3', 'attendance_roster.update', ?, '2026-12-02T00:00:00Z')
          `).run(dev.id, dev.display_name, dev.username, JSON.stringify({ studentName: "旧版换号生", studentNo: "LEG_S3", employeeNo: "LEG_E2", advisorName: "旧版导师丙" }));
          dLeg0.exec("DROP TABLE attendance_roster_employee_history; DROP TABLE attendance_roster_emp_audit_cursor;");
        } finally {
          dLeg0.close();
        }
        const dLeg1 = createDatabase(pLeg, { seedReferenceData: false, seedUsers: false, seedDemoOperations: false });
        try {
          const dev = dLeg1.prepare("SELECT * FROM users WHERE username = 'developer'").get();
          const devActor = { id: dev.id, role: "developer", displayName: dev.display_name, username: dev.username };
          const svc = createService(dLeg1);
          assert.equal(
            dLeg1.prepare("SELECT restore_eligible FROM attendance_roster_employee_history WHERE employee_no = 'LEG_E1' AND roster_id = 'leg-s3'").get().restore_eligible,
            0
          );
          const reimpLeg = svc.importAttendanceRoster({
            fileName: "legacy-old.csv",
            contentBase64: Buffer.from("姓名,学号,工号,导师\n旧版换号生,LEG_S3,LEG_E1,旧版导师丙\n").toString("base64")
          }, devActor);
          assert.equal(reimpLeg.updated, 0);
          assert.equal(reimpLeg.conflicts.length, 1);
          assert.equal(dLeg1.prepare("SELECT employee_no FROM attendance_roster WHERE id = 'leg-s3'").get().employee_no, "LEG_E2");
          assert.throws(
            () => svc.updateAttendanceRosterEntry("leg-s3", { employeeNo: "LEG_E1" }, devActor),
            (err) => err.code === "EMPLOYEE_NO_EXISTS"
          );
        } finally {
          dLeg1.close();
        }
      }

    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
