(() => {
  "use strict";
  // Deliberately self-contained: this adapter has no network, storage, or browser dependencies.
  const clone = value => JSON.parse(JSON.stringify(value));
  const fail = (message, status = 400, code = "TUTORIAL_VALIDATION_ERROR") => {
    throw Object.assign(new Error(message), { status, code });
  };
  const text = (value, label, max = 500) => {
    if (typeof value !== "string" || !value.trim() || value.trim().length > max) fail(`请填写有效的${label}`);
    return value.trim();
  };
  const choice = (value, choices, label) => choices.includes(value) ? value : fail(`请选择有效的${label}`);
  function dateValue(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail("请选择有效日期");
    const parsed = new Date(`${value}T12:00:00Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail("请选择有效日期");
    return value;
  }
  function amount(value) {
    if (value === "" || value == null || typeof value === "boolean" || !Number.isFinite(Number(value)) || Number(value) < 0) fail("金额需要为零或正数");
    return Number(value);
  }
  function create({ role = "member", values = {}, lessonId = "", stepIndex = 0 } = {}) {
    role = ["member", "admin", "developer"].includes(role) ? role : "member";
    values = clone(values);
    const now = new Date().toISOString();
    const fmtDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const shiftDate = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return fmtDate(d); };
    const todayDate = shiftDate(0);
    const tomorrowDate = shiftDate(1);
    const datasetMinDate = shiftDate(-29);
    const demoRoster = [
      { id: "demo-stu-1", studentName: "示例同学甲", studentNo: "20260001", employeeNo: "1001", advisorName: "示例导师甲", advisorUsername: "", degreeLevel: "博士", notes: "演示名单（全勤示例）", dates: [shiftDate(-12), shiftDate(-4), shiftDate(-2), shiftDate(-1), todayDate], passesPerDay: 2 },
      { id: "demo-stu-2", studentName: "示例同学乙", studentNo: "20260002", employeeNo: "1002", advisorName: "示例导师甲/示例导师乙", advisorUsername: "", degreeLevel: "硕士", notes: "演示名单（联合指导示例）", dates: [shiftDate(-2), todayDate], passesPerDay: 1 },
      { id: "demo-stu-3", studentName: "示例同学丙", studentNo: "20260003", employeeNo: "1003", advisorName: "示例导师乙", advisorUsername: "", degreeLevel: "硕士", notes: "演示名单（零打卡示例）", dates: [], passesPerDay: 0 }
    ];
    const demoAdvisors = ["示例导师甲", "示例导师乙"];
    const splitAdvisors = (raw) => String(raw || "").split(/[\/、,，;；]+/).map(item => item.trim()).filter(Boolean);
    function buildDateRange(from, to) {
      const dates = [];
      const cursor = new Date(`${from}T12:00:00Z`);
      const end = new Date(`${to}T12:00:00Z`);
      while (Number.isFinite(cursor.getTime()) && cursor <= end && dates.length < 62) {
        dates.push(cursor.toISOString().slice(0, 10));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
      return dates;
    }
    function buildAttendanceReport(params = {}, { allowFullLab = false } = {}) {
      let dateFrom = shiftDate(-29);
      let dateTo = todayDate;
      if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
        const [y, m] = params.month.split("-").map(Number);
        dateFrom = `${params.month}-01`;
        dateTo = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      } else {
        if (params.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(params.dateFrom)) dateFrom = params.dateFrom;
        if (params.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(params.dateTo)) dateTo = params.dateTo;
      }
      if (dateTo < dateFrom) dateTo = dateFrom;
      const dates = buildDateRange(dateFrom, dateTo);
      const dateSet = new Set(dates);
      const q = String(params.q || "").trim().toLowerCase();
      const isManager = allowFullLab || ["admin", "developer"].includes(role);
      const selectedAdvisor = !isManager
        ? demoAdvisors[0]
        : (params.advisor && demoAdvisors.includes(params.advisor) ? params.advisor : "");
      const summarize = (list) => {
        const rosterCount = list.length;
        const presentCount = list.filter(s => s.daysCount > 0).length;
        const zeroCount = rosterCount - presentCount;
        const personDays = list.reduce((sum, s) => sum + s.daysCount, 0);
        const presentRate = rosterCount ? Number(((presentCount / rosterCount) * 100).toFixed(1)) : 0;
        return { rosterCount, presentCount, zeroCount, personDays, presentRate };
      };
      const mappedAll = demoRoster.map((item) => {
        const matchedDates = item.dates.filter(d => dateSet.has(d)).sort();
        const daysCount = matchedDates.length;
        return {
          studentName: item.studentName,
          studentNo: item.studentNo,
          advisorName: item.advisorName,
          degreeLevel: item.degreeLevel,
          daysCount,
          passCount: daysCount * Math.max(1, item.passesPerDay),
          dates: matchedDates,
          datesDisplay: matchedDates.length ? matchedDates.map(d => d.slice(5)).join("、") : "—"
        };
      });
      const allAdvisorSummaries = demoAdvisors.map((advisorName) => {
        const group = mappedAll.filter(s => splitAdvisors(s.advisorName).includes(advisorName));
        return { advisorName, ...summarize(group) };
      });
      const visibleStudents = mappedAll.filter((s) => {
        if (selectedAdvisor && !splitAdvisors(s.advisorName).includes(selectedAdvisor)) return false;
        if (q && ![s.studentName, s.studentNo, s.advisorName].some(v => v.toLowerCase().includes(q))) return false;
        return true;
      });
      const summary = summarize(visibleStudents);
      const dailyPersonDays = dates.map((date) => ({ date, count: visibleStudents.filter(s => s.dates.includes(date)).length }));
      const monthBuckets = new Map();
      for (const d of dates) {
        const key = d.slice(0, 7);
        if (!monthBuckets.has(key)) monthBuckets.set(key, []);
        monthBuckets.get(key).push(d);
      }
      const months = [...monthBuckets.entries()].map(([monthKey, monthDates]) => {
        const [y, mo] = monthKey.split("-");
        const rows = visibleStudents.map((s) => {
          const cells = monthDates.map(d => s.dates.includes(d));
          return { studentName: s.studentName, cells, total: cells.filter(Boolean).length };
        });
        const dailyTotals = monthDates.map((_, idx) => rows.reduce((sum, r) => sum + (r.cells[idx] ? 1 : 0), 0));
        return {
          month: monthKey,
          label: `${y} 年 ${Number(mo)} 月`,
          days: monthDates.map(d => ({ date: d, dayLabel: String(Number(d.slice(8, 10))) })),
          rows,
          dailyTotals,
          grandTotal: dailyTotals.reduce((a, b) => a + b, 0)
        };
      });
      const availableMonths = [...new Set([datasetMinDate.slice(0, 7), todayDate.slice(0, 7)])];
      return {
        scope: selectedAdvisor ? "advisor" : "all",
        isManager,
        hasRoster: true,
        hasBoundStudents: true,
        advisorLabel: selectedAdvisor,
        defaultAdvisor: demoAdvisors[0],
        reportTitle: selectedAdvisor ? `${selectedAdvisor} · 导师分表` : "管理总表",
        range: { dateFrom, dateTo, totalCalendarDays: dates.length, matrixAvailable: true, dailyTrendAvailable: true, datasetMinDate, datasetMaxDate: todayDate, availableMonths },
        advisors: isManager ? demoAdvisors : [],
        allAdvisorSummaries: isManager ? allAdvisorSummaries : [],
        summary,
        students: visibleStudents.map(({ dates: _ignored, ...rest }) => rest),
        months,
        dailyPersonDays,
        advisorBreakdown: isManager ? allAdvisorSummaries : [],
        unmatchedPeople: []
      };
    }
    const currentUser = { id: "demo-user", username: "demo01", displayName: "演示同学", role, laboratoryId: "demo-lab", laboratoryName: "光电实验室", mustChangePassword: false, createdAt: now, updatedAt: now };
    const equipment = [
      { id: "scope", name: "数字示波器", code: "DEMO-001", metric: "100 MHz / 4 通道", icon: "∿", thumb: "thumb-orange", status: "available" },
      { id: "meter", name: "数字万用表", code: "DEMO-002", metric: "6½ 位 / 多功能测量", icon: "⌁", thumb: "thumb-blue", status: "available" },
      { id: "laser", name: "激光功率计", code: "DEMO-003", metric: "400–1100 nm / 10 mW", icon: "◇", thumb: "thumb-green", status: "maintenance" }
    ].map(item => ({ ...item, lab: "光电实验室", laboratoryId: "demo-lab", location: "教学楼 201", owner: "演示老师", createdAt: now, updatedAt: now }));
    const ownBaseline = ["orientation", "cancel"].includes(lessonId);
    const data = {
      currentUser, equipment,
      laboratories: [{ id: "demo-lab", name: "光电实验室", code: "DEMO-LAB", alias: "光电教学空间", sortOrder: 1, active: true, createdAt: now, updatedAt: now }],
      meetingRooms: [{ id: "room-a", name: "研讨室 A", code: "ROOM-A", capacity: 8, location: "教学楼 201", active: true, createdAt: now, updatedAt: now }],
      reservations: [], roomReservations: [], maintenanceRecords: [], procurementRecords: [],
      users: [currentUser], auditLogs: [],
      updateStatus: { state: "idle", currentVersion: "0.0.1", message: "演示模式：暂无升级任务，不执行真实备份或部署。" }
    };
    data.reservations.push({
      id: "demo-booking", equipmentId: ownBaseline ? "scope" : "meter", equipmentName: ownBaseline ? "数字示波器" : "数字万用表", equipmentCode: ownBaseline ? "DEMO-001" : "DEMO-002",
      date: tomorrowDate, start: "14:00", end: "15:00", startAt: new Date(`${tomorrowDate}T14:00:00+08:00`).toISOString(), endAt: new Date(`${tomorrowDate}T15:00:00+08:00`).toISOString(),
      people: 1, purpose: "课程实验练习", requesterName: ownBaseline ? currentUser.displayName : "演示老师", requesterLab: currentUser.laboratoryName, requesterUserId: ownBaseline ? currentUser.id : "demo-teacher",
      status: lessonId === "cancel" && stepIndex >= 2 ? "cancelled" : "approved", createdAt: now, updatedAt: now
    });
    const manager = () => { if (!["admin", "developer"].includes(role)) fail("本练习操作需要管理员角色", 403, "TUTORIAL_FORBIDDEN"); };
    const developer = () => { if (role !== "developer") fail("本练习操作需要开发者角色", 403, "TUTORIAL_FORBIDDEN"); };
    const find = (collection, id) => collection.find(item => item.id === id) || fail("未找到演示记录", 404, "TUTORIAL_NOT_FOUND");
    const nextId = (collection, base) => collection.some(item => item.id === base) ? `${base}-${collection.length + 1}` : base;
    function addReservation(input, room) {
      const collection = room ? data.roomReservations : data.reservations;
      const resource = find(room ? data.meetingRooms : data.equipment, room ? input.meetingRoomId : input.equipmentId);
      if (room ? !resource.active : resource.status !== "available") fail("该演示资源当前未开放预约", 409);
      const date = dateValue(input.date);
      const start = text(input.start, "开始时间"), end = text(input.end, "结束时间");
      if (![start, end].every(value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) || end <= start) fail("结束时间需要晚于开始时间");
      const startAt = new Date(`${date}T${start}:00+08:00`).toISOString(), endAt = new Date(`${date}T${end}:00+08:00`).toISOString();
      if (Date.parse(startAt) <= Date.now()) fail("预约开始时间需要晚于当前时间");
      const people = Number(input.people);
      if (!Number.isInteger(people) || people < 1 || people > (room ? resource.capacity : 12)) fail(`人数需要在 1 到 ${room ? resource.capacity : 12} 人之间`);
      const key = room ? "meetingRoomId" : "equipmentId";
      if (collection.some(item => item[key] === resource.id && item.status !== "cancelled" && item.startAt < endAt && item.endAt > startAt)) fail("该资源在所选时段已有演示预约", 409, "TUTORIAL_RESERVATION_CONFLICT");
      const record = {
        id: nextId(collection, room ? "practice-room" : "practice-booking"), date, start, end, startAt, endAt, people, purpose: text(input.purpose, "使用用途"),
        ...(room ? { meetingRoomId: resource.id, meetingRoomName: resource.name, meetingRoomCode: resource.code } : { equipmentId: resource.id, equipmentName: resource.name, equipmentCode: resource.code }),
        requesterName: currentUser.displayName, requesterLab: currentUser.laboratoryName, requesterUserId: currentUser.id, status: "approved", createdAt: now, updatedAt: now
      };
      collection.push(record); return record;
    }
    function addEquipment(input) {
      const name = text(input.name, "设备名称", 200);
      const code = text(input.code, "资产编号", 80).toUpperCase();
      const metric = text(input.metric, "性能指标", 500);
      const lab = text(input.lab, "所在实验室", 200);
      const laboratory = data.laboratories.find(item => item.name === lab && item.active);
      if (!laboratory) fail("请选择已启用的演示实验室");
      const owner = text(input.owner, "设备保管人", 200);
      const status = choice(input.status || "available", ["available", "maintenance", "disabled", "retired"], "初始状态");
      if (data.equipment.some(item => item.code.toUpperCase() === code)) fail("演示资产编号已存在", 409);
      const result = { id: nextId(data.equipment, "practice-equipment"), name, code, metric, lab, laboratoryId: laboratory.id, location: text(input.location || lab, "所在实验室", 200), owner, status, icon: "◇", thumb: "thumb-orange", createdAt: now, updatedAt: now };
      data.equipment.push(result);
      return result;
    }
    function addRecord(input, procurement) {
      const resource = find(data.equipment, input.equipmentId);
      const record = {
        id: nextId(procurement ? data.procurementRecords : data.maintenanceRecords, procurement ? "practice-procurement" : "practice-maintenance"),
        equipmentId: resource.id, equipmentName: resource.name, equipmentCode: resource.code, date: dateValue(input.date),
        createdByUserId: currentUser.id, createdByName: currentUser.displayName, createdAt: now, updatedAt: now
      };
      if (procurement) {
        Object.assign(record, { vendor: text(input.vendor, "供应商"), amount: amount(input.amount), status: choice(input.status, ["pending", "accepted", "rejected"], "验收状态"), notes: String(input.notes || "").slice(0, 2000) });
        data.procurementRecords.unshift(record);
      } else {
        Object.assign(record, { type: choice(input.type, ["repair", "maintenance"], "维护类型"), status: choice(input.status, ["open", "in_progress", "completed"], "处理状态"), cost: amount(input.cost), description: text(input.description, "维护说明", 2000) });
        data.maintenanceRecords.unshift(record);
        refreshEquipmentStatus(resource.id);
      }
      return record;
    }
    function refreshEquipmentStatus(id) {
      const resource = find(data.equipment, id);
      resource.status = data.maintenanceRecords.some(item => item.equipmentId === id && item.status !== "completed") ? "maintenance" : "available";
      resource.updatedAt = now;
      data.maintenanceRecords.filter(item => item.equipmentId === id).forEach(item => { item.equipmentStatus = resource.status; });
    }
    function saveLaboratory(input, id) {
      manager();
      const existing = id ? find(data.laboratories, id) : null;
      const name = text(input.name, "实验室名称", 100), code = text(input.code, "实验室编号", 40), alias = String(input.alias || "").trim();
      const sortOrder = Number(input.sortOrder ?? existing?.sortOrder ?? data.laboratories.length + 1);
      if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 999999) fail("排序需要为 0–999999 的整数");
      if (data.laboratories.some(item => item.id !== id && (item.code === code || item.name === name))) fail("演示实验室名称或编号已存在", 409);
      if (input.active !== undefined && typeof input.active !== "boolean") fail("请选择有效的启用状态");
      const result = { ...(existing || { id: nextId(data.laboratories, "practice-lab"), createdAt: now }), name, code, alias, sortOrder, active: input.active ?? existing?.active ?? true, updatedAt: now };
      if (existing) {
        Object.assign(existing, result);
        data.equipment.filter(item => item.laboratoryId === id).forEach(item => { item.lab = name; });
        data.users.filter(item => item.laboratoryId === id).forEach(item => { item.laboratoryName = name; });
      } else data.laboratories.push(result);
      return result;
    }
    function addUser(input) {
      manager();
      const username = text(input.username, "用户名", 40);
      if (!/^[a-z][a-z0-9]{1,39}$/.test(username)) fail("用户名需为字母开头的 2–40 位小写字母或数字");
      if (data.users.some(item => item.username === username)) fail("演示用户名已存在", 409);
      const userRole = choice(input.role, ["member", "admin"], "账号角色");
      const laboratory = input.laboratoryId ? find(data.laboratories, input.laboratoryId) : null;
      if (laboratory && !laboratory.active) fail("请选择已启用的演示实验室");
      const result = { id: nextId(data.users, "practice-member"), username, displayName: text(input.displayName, "姓名", 100), role: userRole, laboratoryId: laboratory?.id || null, laboratoryName: laboratory?.name || null, mustChangePassword: true, createdAt: now, updatedAt: now };
      data.users.push(result); return result;
    }
    function dispatch(path, method, input) {
      if (typeof path !== "string" || !/^\/[a-z][a-z0-9/?=&%_.-]*$/i.test(path)) fail("演示请求地址未开放", 404, "TUTORIAL_ROUTE_DISABLED");
      const [route, query = ""] = path.split("?");
      const params = Object.fromEntries(query.split("&").filter(Boolean).map(pair => pair.split("=").map(decodeURIComponent)));
      if (method === "GET") {
        if (route === "/auth/session") return data.currentUser;
        const lists = { "/equipment": data.equipment, "/reservations": data.reservations, "/room-reservations": data.roomReservations, "/maintenance-records": data.maintenanceRecords, "/procurement-records": data.procurementRecords };
        if (Object.hasOwn(lists, route)) return lists[route];
        if (route === "/laboratories" || route === "/meeting-rooms") {
          if (params.includeInactive === "true") manager();
          return (route === "/laboratories" ? data.laboratories : data.meetingRooms).filter(item => params.includeInactive === "true" || item.active);
        }
        if (route === "/my-reservations") return [
          ...data.reservations.map(item => ({ ...item, kind: "equipment", resourceType: "equipment", resourceId: item.equipmentId, resourceName: item.equipmentName, resourceCode: item.equipmentCode })),
          ...data.roomReservations.map(item => ({ ...item, kind: "room", resourceType: "meeting_room", resourceId: item.meetingRoomId, resourceName: item.meetingRoomName, resourceCode: item.meetingRoomCode }))
        ].filter(item => item.requesterUserId === currentUser.id);
        if (route === "/users") { manager(); return data.users; }
        if (route === "/audit-logs") {
          manager();
          const page = Math.max(1, Math.floor(Number(params.page) || 1)), pageSize = Math.min(100, Math.max(1, Math.floor(Number(params.pageSize) || 20)));
          return { items: data.auditLogs.slice((page - 1) * pageSize, page * pageSize), pagination: { page, pageSize, total: data.auditLogs.length, totalPages: Math.max(1, Math.ceil(data.auditLogs.length / pageSize)) } };
        }
        if (route === "/update/status") { developer(); return data.updateStatus; }
        if (route === "/update/check") {
          developer();
          return { currentVersion: data.updateStatus.currentVersion, latestVersion: "0.0.2", updateAvailable: data.updateStatus.currentVersion !== "0.0.2", releaseNotes: "【虚拟版本演练】练习检查更新、备份并升级与核对结果。此处不连接版本仓库，不创建真实备份，不执行部署。", checkedAt: now };
        }
        if (route === "/dashboard/summary") {
          const range = ["7d", "30d", "all"].includes(params.range) ? params.range : "30d";
          const dateFrom = range === "7d" ? shiftDate(-6) : datasetMinDate;
          const dateTo = todayDate;
          const report = buildAttendanceReport({ dateFrom, dateTo }, { allowFullLab: true });
          const selectedLab = params.laboratoryId ? data.laboratories.find(item => item.id === params.laboratoryId) : null;
          const scopedEquipment = selectedLab ? data.equipment.filter(e => e.laboratoryId === selectedLab.id) : data.equipment;
          const availableCount = scopedEquipment.filter(e => e.status === "available").length;
          const maintenanceCount = scopedEquipment.filter(e => e.status === "maintenance").length;
          const availabilityRate = scopedEquipment.length ? Number(((availableCount / scopedEquipment.length) * 100).toFixed(1)) : 0;
          const rawPassEvents = report.students.reduce((sum, s) => sum + s.passCount, 0);
          const authFailEvents = 1;
          const passRate = rawPassEvents + authFailEvents > 0 ? Number(((rawPassEvents / (rawPassEvents + authFailEvents)) * 100).toFixed(1)) : null;
          return {
            meta: { range, dateFrom, dateTo, totalCalendarDays: report.range.totalCalendarDays, dailyTrendAvailable: true, datasetMinDate, datasetMaxDate: todayDate, daysSinceLatestRecord: 0, latestImportAt: now, generatedAt: now, laboratoryId: selectedLab?.id || "", laboratoryName: selectedLab?.name || "全部实验室", hasAuthAttempts: true, hasAttendanceData: true },
            attendance: {
              scope: "all", reportTitle: "管理总表", advisorLabel: "", hasRoster: true,
              rosterSummary: report.summary, advisorBreakdown: report.advisorBreakdown, dailyPersonDays: report.dailyPersonDays,
              topStudents: [...report.students].sort((a, b) => b.daysCount - a.daysCount), unmatchedCount: 0,
              totals: { rawEvents: rawPassEvents + authFailEvents, rawPassEvents, effectivePunches: report.summary.personDays, collapsedDuplicates: Math.max(0, rawPassEvents - report.summary.personDays), uniquePeople: report.summary.presentCount, activeDays: report.dailyPersonDays.filter(d => d.count > 0).length, avgDaysPerPerson: report.summary.presentCount ? Number((report.summary.personDays / report.summary.presentCount).toFixed(1)) : 0, lateNightPunches: 0, cardPassEvents: 0, exitButtonEvents: 0, authFailEvents, deviceAlertEvents: 0, passRate, workInCount: rawPassEvents, workOutCount: 0, undefinedStateCount: 0 },
              dailyTrend: [], timeBands: [], deviceHealth: { alertBreakdown: [] }
            },
            equipment: {
              total: scopedEquipment.length, available: availableCount, maintenance: maintenanceCount, disabled: 0, retired: 0, availabilityRate,
              reservationCount: data.reservations.length, reservationHours: data.reservations.length,
              roomReservationCount: selectedLab ? 0 : data.roomReservations.length, roomReservationHours: 0,
              activeMaintenanceCount: data.maintenanceRecords.filter(r => r.status !== "completed").length,
              maintenanceCost: data.maintenanceRecords.reduce((sum, r) => sum + Number(r.cost || 0), 0),
              procurementAcceptedTotal: data.procurementRecords.filter(r => r.status === "accepted").reduce((sum, r) => sum + Number(r.amount || 0), 0),
              procurementAcceptedCount: data.procurementRecords.filter(r => r.status === "accepted").length,
              procurementPendingCount: data.procurementRecords.filter(r => r.status === "pending").length
            },
            labMatrix: data.laboratories.map((lab) => {
              const labEquip = data.equipment.filter(e => e.laboratoryId === lab.id);
              const labMaint = labEquip.filter(e => e.status === "maintenance").length;
              return { id: lab.id, code: lab.code, name: lab.name, alias: lab.alias, equipmentTotal: labEquip.length, equipmentAvailable: labEquip.filter(e => e.status === "available").length, equipmentMaintenance: labMaint, reservationCount: data.reservations.length, healthStatus: labMaint > 0 ? "attention" : "normal" };
            }),
            monitorIndicators: [
              { name: "名单到岗覆盖率", module: "人员考勤", value: String(report.summary.presentRate), unit: "%", status: "normal", note: `有到岗 ${report.summary.presentCount} 人 · 零打卡 ${report.summary.zeroCount} 人` },
              { name: "累计到岗人天", module: "人员考勤", value: String(report.summary.personDays), unit: "人天", status: "normal", note: `管理总表 · 统计 ${report.range.totalCalendarDays} 天` },
              { name: "门禁识别通过率", module: "门禁运行", value: passRate == null ? "—" : String(passRate), unit: "%", status: "normal", note: `识别失败 ${authFailEvents} 次 · 终端告警 0 次` },
              { name: "仪器设备完好可用率", module: "仪器设备", value: String(availabilityRate), unit: "%", status: maintenanceCount > 0 ? "attention" : "normal", note: `可用 ${availableCount} / 共 ${scopedEquipment.length} 台` }
            ]
          };
        }
        if (route === "/attendance/report") return buildAttendanceReport(params);
        if (route === "/attendance/roster") { manager(); return demoRoster.map(({ dates: _d, passesPerDay: _p, ...rest }) => rest); }
        if (route === "/attendance/summary") {
          manager();
          const report = buildAttendanceReport(params);
          const rawPassEvents = report.students.reduce((sum, s) => sum + s.passCount, 0);
          return { range: { dateFrom: report.range.dateFrom, dateTo: report.range.dateTo, datasetMinDate, datasetMaxDate: todayDate, latestImportAt: now }, options: { dedupe: true, excludeTest: true, sourceLabel: "", query: "" }, sources: ["3楼门禁", "4楼门禁"], totals: { rawEvents: rawPassEvents + 1, rawPassEvents, effectivePunches: report.summary.personDays, collapsedDuplicates: Math.max(0, rawPassEvents - report.summary.personDays), uniquePeople: report.summary.presentCount, activeDays: report.dailyPersonDays.filter(d => d.count > 0).length, avgDaysPerPerson: report.summary.presentCount ? Number((report.summary.personDays / report.summary.presentCount).toFixed(1)) : 0, lateNightPunches: 0, cardPassEvents: 0, exitButtonEvents: 0, authFailEvents: 1, deviceAlertEvents: 0, passRate: 92.3, workInCount: rawPassEvents, workOutCount: 0, undefinedStateCount: 0 }, dailyTrend: [], hourlyDistribution: [], timeBands: [], personSummary: [], dailyPersonDetails: [], deviceHealth: { alertBreakdown: [], recentAlerts: [] } };
        }
        if (route === "/attendance/events") {
          manager();
          const items = [
            { id: "demo-ev-1", eventTime: `${todayDate} 09:05:12`, personName: "示例同学甲", employeeNo: "1001", cardNo: "", majorType: "事件", minorType: "人脸认证通过", category: "attendance_pass", attendanceState: "上班", sourceLabel: "3楼门禁" },
            { id: "demo-ev-2", eventTime: `${todayDate} 09:18:40`, personName: "示例同学乙", employeeNo: "1002", cardNo: "", majorType: "事件", minorType: "人脸认证通过", category: "attendance_pass", attendanceState: "上班", sourceLabel: "4楼门禁" }
          ];
          return { items, pagination: { page: 1, pageSize: 20, total: items.length, totalPages: 1 } };
        }
        if (route === "/attendance/imports") { manager(); return [{ id: "demo-imp-1", fileName: "示例3楼门禁记录.xlsx", sourceLabel: "3楼门禁", insertedRows: 12, duplicateRows: 0, dateFrom: datasetMinDate, dateTo: todayDate, uploadedByName: "演示老师", createdAt: now }]; }
      }
      if (method === "POST") {
        if (route === "/equipment") return addEquipment(input);
        if (route === "/reservations" || route === "/room-reservations") return addReservation(input, route === "/room-reservations");
        if (route === "/maintenance-records" || route === "/procurement-records") return addRecord(input, route === "/procurement-records");
        if (route === "/laboratories") return saveLaboratory(input);
        if (route === "/users") return addUser(input);
        if (route === "/update") {
          developer();
          if (input.version !== "0.0.2") fail("请先检查虚拟更新版本");
          data.updateStatus = { state: "completed", currentVersion: "0.0.2", targetVersion: "0.0.2", completedAt: now, message: "演示升级已完成（模拟）：虚拟备份、测试、切换与健康检查通过，真实系统保持原状。" };
          return data.updateStatus;
        }
      }
      if (method === "PATCH") {
        const cancel = /^\/(reservations|room-reservations)\/([a-z0-9-]+)\/cancel$/.exec(route);
        if (cancel) {
          const record = find(cancel[1] === "reservations" ? data.reservations : data.roomReservations, cancel[2]);
          if (record.requesterUserId !== currentUser.id && role !== "developer") fail("仅可取消本人演示预约", 403, "TUTORIAL_FORBIDDEN");
          if (record.status !== "cancelled" && (record.status !== "approved" || Date.parse(record.startAt) <= Date.now())) fail("请取消尚未开始的演示预约", 409);
          record.status = "cancelled"; record.updatedAt = now; return record;
        }
        const recordPath = /^\/(maintenance-records|procurement-records)\/([a-z0-9-]+)$/.exec(route);
        if (recordPath) {
          const procurement = recordPath[1] === "procurement-records";
          const record = find(procurement ? data.procurementRecords : data.maintenanceRecords, recordPath[2]);
          record.status = choice(input.status, procurement ? ["pending", "accepted", "rejected"] : ["open", "in_progress", "completed"], "记录状态");
          record.updatedAt = now;
          if (!procurement) refreshEquipmentStatus(record.equipmentId);
          return record;
        }
        const labPath = /^\/laboratories\/([a-z0-9-]+)$/.exec(route);
        if (labPath) return saveLaboratory(input, labPath[1]);
      }
      fail("该操作不在当前虚拟教程开放范围内", 404, "TUTORIAL_ROUTE_DISABLED");
    }
    // Rebuild only completed lesson actions; Back/restart therefore restores earlier virtual state.
    if (values["submit:equipment"]) addEquipment(values["submit:equipment"]);
    if (values["submit:booking"]) addReservation({ ...values["submit:booking"], equipmentId: "scope" }, false);
    if (values["submit:room"]) addReservation({ ...values["submit:room"], meetingRoomId: "room-a" }, true);
    if (values["submit:maintenance"]) { const v = values["submit:maintenance"]; addRecord({ ...v, equipmentId: v.equipment, description: v.notes }, false); }
    if (values["submit:procurement"]) { const v = values["submit:procurement"]; addRecord({ ...v, equipmentId: v.equipment }, true); }
    if (values["accept:procurement"] && data.procurementRecords.length) dispatch("/procurement-records/practice-procurement", "PATCH", values["accept:procurement"]);
    if (values["submit:member"]) { const v = values["submit:member"]; addUser({ displayName: v.name, username: v.username, role: v.role, laboratoryId: v.laboratory }); }
    if (values["submit:lab"]) { const v = values["submit:lab"]; saveLaboratory({ ...v, sortOrder: v.sort }); }
    if (values["submit:lab-edit"]) {
      const v = values["submit:lab-edit"], existing = find(data.laboratories, "practice-lab");
      saveLaboratory({ ...existing, name: v.name, code: v.code ?? existing.code, alias: v.alias ?? existing.alias, sortOrder: v.sort ?? existing.sortOrder, active: v.active === "true" }, "practice-lab");
    }
    if (lessonId === "upgrade" && stepIndex >= 4) dispatch("/update", "POST", { version: "0.0.2" });
    return {
      async request(path, options = {}) {
        const method = String(options.method || "GET").toUpperCase();
        let input = {};
        if (options.body != null) {
          try { input = typeof options.body === "string" ? JSON.parse(options.body) : clone(options.body); }
          catch { fail("演示请求内容格式有误"); }
          if (!input || typeof input !== "object" || Array.isArray(input)) fail("演示请求内容应为对象");
        }
        const result = dispatch(path, method, input);
        if (method !== "GET") data.auditLogs.unshift({ id: `demo-audit-${data.auditLogs.length + 1}`, actorDisplayName: currentUser.displayName, actorUsername: currentUser.username, entityId: result.id || "demo-upgrade", entityType: "tutorial", action: "tutorial.practice", summary: {}, createdAt: now });
        return clone(result);
      },
      snapshot: () => clone(data)
    };
  }
  globalThis.TutorialAPI = Object.freeze({ create });
})();
