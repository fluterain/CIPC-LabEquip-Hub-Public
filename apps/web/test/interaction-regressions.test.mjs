import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
function functionSource(name) {
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(source);
  assert.ok(match, `production function ${name} exists`);
  return source.slice(match.index, source.indexOf("\n}", match.index) + 2);
}
function handlerSource(selector, event = "submit") {
  let start = source.indexOf(`document.querySelector("${selector}").addEventListener("${event}"`);
  if (start === -1) start = source.indexOf(`document.querySelector("${selector}")?.addEventListener("${event}"`);
  assert.notEqual(start, -1, `production handler ${selector} exists`);
  return source.slice(start, source.indexOf("\n});", start) + 4);
}
function harness(overrides = {}) {
  const nodes = new Map(), calls = [], toasts = [], closed = [];
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: "example", disabled: false, hidden: false, isConnected: true, dataset: {}, textContent: "",
      addEventListener(event, handler) { this[event] = handler; },
      reset() { this.resetCount = (this.resetCount || 0) + 1; }, focus() {}, setAttribute() {}, removeAttribute() {},
      classList: { add() {}, remove() {}, toggle() {} }
    });
    return nodes.get(selector);
  }
  const context = vm.createContext({
    document: { querySelector: node, querySelectorAll: () => [], body: { classList: { add() {}, remove() {} } } },
    window: { requestAnimationFrame: (fn) => fn(), confirm: () => true },
    disposed: false, tutorial: false, authEpoch: 0, logoutPending: false, logoutRequest: null, pendingAuthRequests: new Set(),
    resetPasswordRequestId: 0, auditRequestId: 0, reservationRefreshId: 0, managerDataLoadedRole: null, applicationDataLoadId: 0, updateStatusEpoch: 0, updateStatusInFlight: false, updateStatusInFlightToken: null, buttonLockOwners: new WeakMap(),
    logoutStorageKey: "lab-resource-logout-pending", localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    authScreen: node("#auth-screen"), passwordChangeScreen: node("#password-change-screen"),
    currentUser: { id: "me", role: "developer", username: "tester" }, currentRole: "developer",
    equipment: [], reservations: [], roomReservations: [], meetingRooms: [], laboratories: [], users: [], attendanceReport: null,
    maintenanceRecords: [], procurementRecords: [], myReservations: [], reservationKind: "room",
    editingEquipment: { id: "scope" }, editingMeetingRoom: null, editingLaboratory: null, editingUser: { id: "other" }, resettingUser: { id: "other" },
    drawerEquipment: { id: "scope", status: "available" }, modal: {}, currentDate: "2099-01-01",
    apiRequest: async (path, options) => {
      calls.push({ path, options });
      if (!options?.method || options.method === "GET") throw new Error("injected refresh failure");
      return { id: "saved", username: "new-member", displayName: "成员", date: "2099-01-02", start: "09:00", status: "completed", temporaryPassword: "reset-secret" };
    },
    refreshAuditLogs: async () => { throw new Error("injected refresh failure"); },
    refreshReservationViews: async () => { throw new Error("injected refresh failure"); },
    renderAll() {}, renderAccessData() {}, renderProcurementRecords() {}, renderLaboratoryOptions() {}, renderMyReservations() {},
    renderUpcoming() {}, renderFullCalendar() {}, renderStats() {}, renderNotifications() {}, renderMeetingRooms() {}, renderEquipmentBooking() {},
    renderEquipmentActivity() {}, refreshReservationOptions() {}, applyMaintenanceRecord() {}, applyRoleView() {},
    openEquipmentDetail() {}, equipmentRowAction() {}, setDrawer() {}, stopGreetingRefresh() {}, stopUpdateStatusPolling() {},
    setGuideModal() {}, updateDateLabels() {}, showPasswordChange() {}, scheduleGreetingRefresh() {},
    setManagedDialog() {}, validateReservationWindow: () => true,
    reservationFormInput: () => ({ date: "2099-01-02", start: "09:00", end: "10:00", purpose: "练习", people: 1 }),
    setAuthError(element, message = "") { element.textContent = message; element.hidden = !message; },
    showToast(message, tone) { toasts.push({ message, tone }); },
    ...Object.fromEntries(["Modal", "MaintenanceModal", "ProcurementModal", "EquipmentModal", "MeetingRoomModal", "LaboratoryModal", "MemberModal", "EditMemberModal", "EditEquipmentModal", "SelfPasswordModal"].map(name => [`set${name}`, (open) => { if (!open) closed.push(name); }])),
    ...overrides
  });
  if (source.includes("function lockActionButton(")) vm.runInContext(functionSource("lockActionButton"), context);
  if (source.includes("function unlockActionButton(")) vm.runInContext(functionSource("unlockActionButton"), context);
  if (source.includes("function releaseActionButton(")) vm.runInContext(functionSource("releaseActionButton"), context);
  if (source.includes("function captureSessionContext(")) vm.runInContext(functionSource("captureSessionContext"), context);
  if (source.includes("function isSessionCurrent(")) vm.runInContext(functionSource("isSessionCurrent"), context);
  if (source.includes("function refreshAfterMutation(")) vm.runInContext(functionSource("refreshAfterMutation"), context);
  return { context, node, calls, toasts, closed, run: text => vm.runInContext(text, context) };
}

test("login loads only daily and role-specific data and opens running statistics for all roles", async () => {
  for (const role of ["member", "admin", "developer"]) {
    const calls = [];
    const h = harness({
      currentUser: { role }, auditPagination: { pageSize: 20 }, updateStatus: null,
      resetStatistics() {}, stopUpdateStatusPolling() {}, readStoredRole: () => role,
      apiRequest: async (path) => {
        calls.push(path);
        if (path === "/users") return [{ id: "staff" }];
        if (path.startsWith("/audit-logs")) return { items: [{ id: "audit" }] };
        if (path === "/update/status") return { state: "idle" };
        return [];
      }
    });
    const selected = [];
    h.node(".workspace-button > span:first-child").lastChild = {};
    for (const view of ["overview", "cockpit"]) h.node(`[data-view="${view}"]`).click = () => selected.push(view);
    h.run(functionSource("loadApplicationData"));
    h.run(functionSource("enterApplication"));
    await h.context.enterApplication();
    assert.deepEqual(selected, ["cockpit"]);
    assert.equal(calls.some(path => /^\/(dashboard|attendance)\//.test(path)), false);
    assert.equal(h.context.users[0]?.id, role === "member" ? undefined : "staff");
    assert.equal(h.context.auditLogs[0]?.id, role === "member" ? undefined : "audit");
    assert.equal(h.context.updateStatus?.state, role === "developer" ? "idle" : undefined);
  }
});

test("statistics request only the active tab, with no raw events for an attendance report", async () => {
  const calls = [];
  const h = harness({
    URLSearchParams, cockpitRange: "7d", cockpitLabId: "lab1", activeAttendanceCategory: "",
    attendanceEventsPagination: { page: 1, pageSize: 20 },
    attendanceReportParams: () => new URLSearchParams({ dateFrom: "2026-12-15" }),
    attendanceFilterParams: () => new URLSearchParams(),
    apiRequest: async path => { calls.push(path); }
  });
  h.run(functionSource("requestStatistics"));
  await h.context.requestStatistics("cockpit");
  await h.context.requestStatistics("attendance", "report");
  assert.deepEqual(calls, ["/dashboard/summary?range=7d&laboratoryId=lab1", "/attendance/report?dateFrom=2026-12-15"]);
  await h.context.requestStatistics("attendance", "roster");
  assert.equal(calls.at(-1), "/attendance/roster");
  await h.context.requestStatistics("attendance", "events");
  assert.deepEqual(calls.slice(3).map(path => path.split("?")[0]), ["/attendance/summary", "/attendance/events", "/attendance/imports"]);
});

test("slow, failed and signed-out statistics requests cannot replace newer results", async () => {
  const pending = [];
  const rendered = [];
  const h = harness({
    statsRequestId: 0, activeAttendanceTab: "report",
    requestStatistics: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    renderCockpit: () => rendered.push(h.context.cockpitSummary),
    updateCockpitRangeButtons() {}, scheduleCockpitChartResize() {}
  });
  h.node(".nav-item.active").dataset.view = "cockpit";
  h.node("#cockpit-view").querySelector = h.node;
  h.node("#cockpit-view").querySelectorAll = () => [];
  h.node(".stats-load-status").querySelector = h.node;
  h.run(functionSource("refreshStatistics"));
  const first = h.context.refreshStatistics();
  const latest = h.context.refreshStatistics();
  pending[1].resolve("latest");
  await latest;
  pending[0].resolve("stale");
  await first;
  const failed = h.context.refreshStatistics();
  pending[2].reject(new Error("unavailable"));
  await failed;
  assert.equal(h.node("button").hidden, false);
  const retry = h.context.refreshStatistics();
  h.context.authEpoch += 1;
  pending[3].resolve("previous user");
  await retry;
  assert.deepEqual(rendered, ["latest"]);
});

test("jumping from cockpit to attendance report resets residual advisor, month, and search filters and carries dates", () => {
  let switchedTab = "";
  let clickedNav = false;
  const h = harness({
    cockpitSummary: { meta: { dateFrom: "2026-11-23", dateTo: "2026-12-22" } },
    selectedAttendanceAdvisor: "示例导师甲",
    setAttendanceTab(tab) { switchedTab = tab; }
  });
  h.node("#att-report-month").value = "2026-11";
  h.node("#att-report-advisor").value = "示例导师甲";
  h.node("#att-report-search").value = "残留关键词";
  h.node('[data-view="attendance"]').click = () => { clickedNav = true; };
  h.run(handlerSource("#cockpit-jump-attendance", "click"));
  h.node("#cockpit-jump-attendance").click();
  assert.equal(switchedTab, "report");
  assert.equal(h.context.selectedAttendanceAdvisor, "");
  assert.equal(h.node("#att-report-month").value, "");
  assert.equal(h.node("#att-report-advisor").value, "");
  assert.equal(h.node("#att-report-search").value, "");
  assert.equal(h.node("#att-report-date-from").value, "2026-11-23");
  assert.equal(h.node("#att-report-date-to").value, "2026-12-22");
  assert.equal(clickedNav, true);
});

test("member jumping from cockpit to attendance lands on own advisor view and never requests manager roster/events", async () => {
  let switchedTab = "";
  const calls = [];
  const h = harness({
    currentRole: "member",
    currentUser: { id: "u-mem", role: "member", username: "teacher01" },
    URLSearchParams,
    cockpitSummary: { meta: { dateFrom: "2026-12-01", dateTo: "2026-12-20" } },
    selectedAttendanceAdvisor: "其他导师",
    attendanceReportParams: () => new URLSearchParams({ dateFrom: "2026-12-01" }),
    attendanceFilterParams: () => new URLSearchParams(),
    setAttendanceTab(tab) { switchedTab = tab; },
    apiRequest: async (path) => { calls.push(path); return {}; }
  });
  h.node('[data-view="attendance"]').click = () => {};
  h.run(handlerSource("#cockpit-jump-attendance", "click"));
  h.node("#cockpit-jump-attendance").click();
  assert.equal(switchedTab, "advisor");
  assert.equal(h.context.selectedAttendanceAdvisor, "");
  h.run(functionSource("requestStatistics"));
  await h.context.requestStatistics("attendance", "roster");
  await h.context.requestStatistics("attendance", "events");
  assert.deepEqual(calls, ["/attendance/report?dateFrom=2026-12-01", "/attendance/report?dateFrom=2026-12-01"]);
});

// Execute the actual DOM handlers, retaining state between the two booking paths.
test("room booking then equipment drawer submits an equipment reservation", async () => {
  const h = harness();
  h.run(functionSource("setModal"));
  h.run(functionSource("setReservationKind"));
  h.run(handlerSource("#reserve-from-drawer", "click"));
  h.run(handlerSource("#reservation-form"));
  h.node("#reservation-room").value = "room-a";
  h.context.setReservationKind("room"); h.context.setModal(true); h.context.setModal(false);
  h.node("#reserve-from-drawer").click();
  await h.node("#reservation-form").submit({ preventDefault() {}, submitter: {}, target: h.node("#reservation-form") });
  assert.equal(h.calls[0].path, "/reservations");
  assert.equal(JSON.parse(h.calls[0].options.body).equipmentId, "scope");
  assert.match(h.node("#modal-title").textContent, /设备/);
  h.context.setReservationKind("room"); h.context.setModal(true);
  await h.node("#reservation-form").submit({ preventDefault() {}, submitter: {}, target: h.node("#reservation-form") });
  assert.equal(h.calls[1].path, "/room-reservations");
});

for (const [selector, modal, success] of [
  ["#procurement-form", "ProcurementModal", /采购记录已保存/],
  ["#maintenance-form", "MaintenanceModal", /维修保养记录已保存/],
  ["#equipment-form", "EquipmentModal", /设备已保存/],
  ["#reservation-form", "Modal", /预约已成功提交/],
  ["#meeting-room-form", "MeetingRoomModal", /会议室已创建/],
  ["#member-form", "MemberModal", /账号 .*已创建/],
  ["#edit-member-form", "EditMemberModal", /成员账号 .*已更新/],
  ["#edit-equipment-form", "EditEquipmentModal", /设备信息已更新/]
]) test(`${selector}: committed save closes form before failed follow-up refresh`, async () => {
  const h = harness(); h.run(handlerSource(selector));
  const submitter = { isConnected: true };
  await h.node(selector).submit({ preventDefault() {}, submitter, target: h.node(selector) });
  assert.ok(h.closed.includes(modal), "the committed form is no longer available for resubmit");
  assert.equal(h.calls.filter(call => call.options?.method === "POST" || call.options?.method === "PATCH").length, 1);
  assert.ok(h.toasts.some(toast => success.test(toast.message) && /刷新失败/.test(toast.message)), JSON.stringify(h.toasts));
  assert.equal(submitter.disabled, false);
});

test("password reset exposes the committed temporary password despite refresh failure, without another reset", async () => {
  const h = harness(); h.run(handlerSource("#reset-password-form"));
  const event = { preventDefault() {}, submitter: {} };
  await h.node("#reset-password-form").submit(event);
  assert.equal(h.node("#temporary-password-value").textContent, "reset-secret");
  assert.equal(h.node("#temporary-password").hidden, false);
  await h.node("#reset-password-form").submit(event);
  assert.equal(h.calls.filter(call => call.options?.method === "POST").length, 1);
});

function authHarness(storage, failures = { logout: true }, overrides = {}) {
  const h = harness({
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    apiRequest: async (path) => {
      h.calls.push({ path });
      if (path === "/auth/logout" && failures.logout) throw new Error("HTTP 503");
      if (path === "/auth/session") return { id: "still-valid", role: "member" };
      return {};
    },
    enterApplication: async () => { h.context.entered = true; },
    ...overrides
  });
  for (const name of ["readPendingLogout", "setPendingLogout", "showLogin", "logout", "initializeApp"]) h.run(functionSource(name));
  h.context.logoutPending = h.context.readPendingLogout();
  return h;
}

test("HTTP logout failure persists locked intent across reload, then clears only after server success", async () => {
  const storage = new Map(), failures = { logout: true };
  const first = authHarness(storage, failures);
  assert.equal(await first.context.logout(), false);
  assert.equal(first.context.currentUser, null);
  assert.match(first.node("#login-error").textContent, /退出尚未完成/);
  assert.equal(first.node("#logout-retry").hidden, false);
  assert.equal(first.node("#login-username").disabled, true);
  const reloaded = authHarness(storage, failures);
  await reloaded.context.initializeApp();
  assert.equal(reloaded.context.entered, undefined);
  assert.equal(reloaded.calls.some(call => call.path === "/auth/session"), false);
  failures.logout = false;
  assert.equal(await reloaded.context.logout(), true);
  assert.equal(storage.size, 0);
  assert.equal(reloaded.node("#logout-retry").hidden, true);
  assert.equal(reloaded.node("#login-username").disabled, false);
});

test("stale session response cannot reopen the app after logout", async () => {
  let resolveSession;
  const storage = new Map();
  const h = authHarness(storage, { logout: false }, { apiRequest: path => path === "/auth/session" ? new Promise(resolve => { resolveSession = resolve; }) : Promise.resolve({}) });
  const starting = h.context.initializeApp();
  await h.context.logout();
  resolveSession({ id: "old-session", role: "member" });
  await starting;
  assert.equal(h.context.entered, undefined);
  assert.equal(h.context.currentUser, null);
});

for (const [name, collection, label] of [
  ["updateMaintenanceRecordStatus", "maintenanceRecords", "maintenanceRecordId"],
  ["updateProcurementRecordStatus", "procurementRecords", "procurementRecordId"]
]) test(`${name}: audit refresh failure never rolls back the committed selector`, async () => {
  const h = harness({ maintenanceStatusLabel: status => status, procurementStatusLabel: status => status });
  h.context[collection] = [{ id: "record", status: "open" }];
  h.run(functionSource(name));
  const select = { value: "completed", dataset: { [label]: "record" } };
  await h.context[name](select);
  assert.equal(select.value, "completed");
  assert.ok(h.toasts.some(toast => /已更新.*刷新失败/.test(toast.message)));
});

test("laboratory save closes before derived-data refresh failure", async () => {
  const h = harness({ loadApplicationData: async () => { throw new Error("unavailable"); } });
  h.run(handlerSource("#laboratory-form"));
  await h.node("#laboratory-form").submit({ preventDefault() {}, submitter: {} });
  assert.ok(h.closed.includes("LaboratoryModal"));
  assert.ok(h.toasts.some(toast => /实验室已创建.*刷新失败/.test(toast.message)));
});

test("first password change hides and clears committed credentials before failed app loading", async () => {
  const h = harness({ enterApplication: async () => { throw new Error("unavailable"); }, showLogin: message => h.toasts.push({ message }) });
  h.run(handlerSource("#password-change-form"));
  await h.node("#password-change-form").submit({ preventDefault() {}, submitter: {} });
  assert.equal(h.context.passwordChangeScreen.hidden, true);
  assert.equal(h.node("#password-change-form").resetCount, 1);
  assert.ok(h.toasts.some(toast => /密码已更新.*刷新失败/.test(toast.message)));
});

test("pending logout blocks login until server confirms logout", async () => {
  const storage = new Map([["lab-resource-logout-pending", "1"]]);
  const h = authHarness(storage);
  h.run(handlerSource("#login-form"));
  await h.node("#login-form").submit({ preventDefault() {}, submitter: {} });
  assert.deepEqual(h.calls.map(call => call.path), ["/auth/logout"]);
  assert.equal(h.context.entered, undefined);
});

test("stale initial data load cannot reenter after a completed logout", async () => {
  let finishLoading;
  const h = authHarness(new Map(), { logout: false }, { loadApplicationData: () => new Promise(resolve => { finishLoading = resolve; }) });
  h.run(functionSource("enterApplication"));
  const opening = h.context.enterApplication();
  await h.context.logout();
  finishLoading();
  await opening;
  assert.equal(h.context.authScreen.hidden, false);
});

for (const tagName of ["v1.4.13", "1.4.13"]) test(`manual upgrade works without a current Git checkout (${tagName})`, () => {
  const h = harness({ updateInfo: { updateAvailable: true, latestVersion: "1.4.13", tagName, repository: "lab-team/custom-releases" }, updateStatus: null });
  h.run(functionSource("renderUpdateCenter")); h.context.renderUpdateCenter();
  const command = h.node("#update-manual-command").textContent;
  assert.ok(command.startsWith(`VERSION=${tagName}\n`));
  assert.match(command, /curl -fL --retry 3/);
  assert.ok(command.includes("UPDATE_REPOSITORY='lab-team/custom-releases'"));
  assert.ok(command.includes("raw.githubusercontent.com/$UPDATE_REPOSITORY/$VERSION/"));
  assert.ok(command.includes('&&\nsudo env UPDATE_REPOSITORY="$UPDATE_REPOSITORY" bash')); // Only run the script after a successful fetch.
  assert.doesNotMatch(command, /git (?:fetch|show)|cd \/opt/);
  assert.equal(h.node("#update-manual-copy").disabled, false);
});

test("manual upgrade command rejects mismatched or shell-bearing tags", () => {
  for (const tagName of ["v1.4.12", "v1.4.13; echo unexpected"]) {
    const h = harness({ updateInfo: { updateAvailable: true, latestVersion: "1.4.13", tagName, repository: "lab-team/custom-releases" }, updateStatus: null });
    h.run(functionSource("renderUpdateCenter")); h.context.renderUpdateCenter();
    assert.equal(h.node("#update-manual-copy").disabled, true);
    assert.doesNotMatch(h.node("#update-manual-command").textContent, /VERSION=/);
  }
});

test("manual upgrade requires a valid source repository", () => {
  for (const repository of [undefined, "missing-owner", "lab/team'"]) {
    const h = harness({ updateInfo: { updateAvailable: true, latestVersion: "1.4.13", tagName: "v1.4.13", repository }, updateStatus: null });
    h.run(functionSource("renderUpdateCenter")); h.context.renderUpdateCenter();
    assert.equal(h.node("#update-manual-copy").disabled, true);
    assert.doesNotMatch(h.node("#update-manual-command").textContent, /curl/);
  }
});

for (const path of ["/auth/login", "/auth/change-password"]) test(`logout waits for late ${path} Set-Cookie before revoking the session`, async () => {
  let completeAuth, sessionCookie = null;
  const events = [];
  const h = authHarness(new Map(), { logout: false }, {
    performApiRequest: async (requestPath) => {
      if (requestPath === path) {
        await new Promise(resolve => { completeAuth = resolve; });
        sessionCookie = "late-new-session";
        events.push("Set-Cookie");
        return { id: "user", role: "member" };
      }
      assert.equal(requestPath, "/auth/logout");
      events.push("logout"); sessionCookie = null;
      return {};
    }
  });
  h.run(functionSource("apiRequest"));
  const inFlight = h.context.apiRequest(path, { method: "POST" });
  const loggingOut = h.context.logout();
  assert.equal(h.context.logoutPending, true);
  assert.deepEqual(events, []);
  await assert.rejects(h.context.apiRequest("/auth/login", { method: "POST" }), /先完成退出/);
  completeAuth();
  await inFlight; await loggingOut;
  assert.deepEqual(events, ["Set-Cookie", "logout"]);
  assert.equal(sessionCookie, null, "reload has no late authenticated cookie to restore");
  assert.equal(h.context.logoutPending, false);
});

test("cancelled reservation stays cancelled in My Reservations when refresh fails", async () => {
  const h = harness({
    CSS: { escape: value => value },
    myReservations: [{ id: "saved", kind: "equipment", status: "approved" }],
    reservations: [{ id: "saved", status: "approved" }],
    apiRequest: async () => ({ id: "saved", status: "cancelled" })
  });
  h.run(functionSource("myReservationType")); h.run(functionSource("cancelReservation"));
  await h.context.cancelReservation("saved");
  assert.equal(h.context.myReservations[0].status, "cancelled");
  assert.ok(h.toasts.some(toast => /预约已取消.*刷新失败/.test(toast.message)));
});

test("equipment status success remains reflected despite failed audit refresh", async () => {
  const h = harness({ equipment: [{ id: "saved" }], statusLabels: { completed: "完成" } });
  h.run(handlerSource("#equipment-status-form"));
  await h.node("#equipment-status-form").submit({ preventDefault() {}, submitter: { isConnected: true } });
  assert.equal(h.context.drawerEquipment.status, "completed");
  assert.ok(h.toasts.some(toast => /设备状态已更新.*刷新失败/.test(toast.message)));
});

test("equipment deletion removes local records even when audit refresh fails", async () => {
  const h = harness({
    equipment: [{ id: "scope" }], reservations: [{ equipmentId: "scope" }], myReservations: [{ equipmentId: "scope" }],
    selectedCalendarResourceKey: "equipment:scope"
  });
  h.run(handlerSource("#remove-equipment", "click"));
  await h.node("#remove-equipment").click();
  assert.equal(h.context.equipment.length, 0);
  assert.equal(h.context.myReservations.length, 0);
  assert.equal(h.context.drawerEquipment, null);
  assert.ok(h.toasts.some(toast => /设备已从台账移除.*刷新失败/.test(toast.message)));
});

test("a rejected business write remains editable and is not described as saved", async () => {
  const h = harness({ apiRequest: async () => { throw new Error("write rejected"); } });
  h.run(handlerSource("#procurement-form"));
  const submitter = {};
  await h.node("#procurement-form").submit({ preventDefault() {}, submitter });
  assert.equal(h.closed.length, 0);
  assert.equal(submitter.disabled, false);
  assert.equal(h.toasts[0].message, "write rejected");
  assert.doesNotMatch(h.toasts[0].message, /已保存/);
});

test("logout scrubs manager attendance DOM, editing state, selected files, and equipment booking filters", () => {
  const doorConfigs = [{ key: "3f", label: "3楼门禁" }, { key: "4f", label: "4楼门禁" }];
  const selectedDoorFiles = { "3f": { name: "3f.xlsx" }, "4f": { name: "4f.xlsx" } };
  const h = harness({
    statsRequestId: 0,
    attendanceUploadTaskId: 0,
    attendanceUploadAbort: null,
    attendanceUploadInFlight: false,
    attendanceDoorConfigs: doorConfigs,
    selectedAttendanceDoorFiles: selectedDoorFiles,
    selectedRosterFile: { name: "roster.xlsx" },
    editingRoster: { id: "r1", studentName: "机密学生" },
    rosterUploadTaskId: 0,
    rosterUploadAbort: null,
    rosterUploadInFlight: false,
    auditRequestId: 0,
    reservationRefreshId: 0,
    reservationStatusTimer: null,
    cockpitSummary: { meta: {} },
    attendanceReport: { scope: "all" },
    attendanceSummary: { totals: {} },
    attendanceRoster: [{ id: "r1" }],
    attendanceImports: [{ id: "i1" }],
    attendanceEvents: [{ id: "e1" }],
    attendanceEventsPagination: { page: 2, pageSize: 20, total: 50, totalPages: 3 },
    cockpitLabId: "lab-1",
    activeAttendanceCategory: "auth_fail",
    selectedAttendanceAdvisor: "导师甲",
    cockpitRange: "7d",
    activeEquipBookingFilter: "unavailable",
    auditLogs: [{ id: "a1" }],
    auditPagination: { page: 2, pageSize: 20, total: 30, totalPages: 2 },
    users: [{ id: "u1" }],
    attendanceImportModal: { classList: { contains: () => false } },
    rosterModal: { classList: { contains: () => false } },
    rosterImportModal: { classList: { contains: () => false } },
    drawer: { classList: { contains: () => false } },
    memberModal: { classList: { contains: () => false } },
    editMemberModal: { classList: { contains: () => false } },
    modal: { classList: { contains: () => false } },
    setAttendanceTab() {},
    updateSelectedDoorFile(key, file) { selectedDoorFiles[key] = file; }
  });
  h.node("#attendance-events-body").innerHTML = "<tr><td>机密流水</td></tr>";
  h.node("#attendance-roster-body").innerHTML = "<tr><td>机密名单</td></tr>";
  h.node("#attendance-imports-list").innerHTML = "<div>批次记录</div>";
  h.node("#att-unmatched-banner").textContent = "未匹配：张三";
  h.node("#att-unmatched-banner").hidden = false;
  h.node("#temporary-password-value").textContent = "TempPass#999";
  h.node("#temporary-password").hidden = false;
  h.node("#equipment-booking-search").value = "示波器";
  h.node("#equipment-booking-lab-filter").value = "低空通信";
  for (const fn of ["stopReservationStatusRefresh", "setAttendanceUploadLocked", "cancelActiveAttendanceUpload", "setRosterUploadLocked", "cancelActiveRosterUpload", "setAttendanceImportModal", "setRosterModal", "setRosterImportModal", "clearAttendanceReportDom", "scrubManagerAttendanceDom", "resetEquipmentBookingFilters", "resetStatistics", "clearSensitiveSessionState", "showLogin"]) {
    h.run(functionSource(fn));
  }
  h.context.showLogin();
  assert.equal(h.node("#attendance-events-body").innerHTML, "");
  assert.equal(h.node("#attendance-roster-body").innerHTML, "");
  assert.equal(h.node("#attendance-imports-list").innerHTML, "");
  assert.equal(h.node("#att-unmatched-banner").textContent, "");
  assert.equal(h.node("#att-unmatched-banner").hidden, true);
  assert.equal(h.node("#temporary-password-value").textContent, "");
  assert.equal(h.node("#temporary-password").hidden, true);
  assert.equal(h.context.editingRoster, null);
  assert.equal(h.context.selectedRosterFile, null);
  assert.equal(selectedDoorFiles["3f"], null);
  assert.equal(selectedDoorFiles["4f"], null);
  assert.equal(h.context.activeEquipBookingFilter, "all");
  assert.equal(h.node("#equipment-booking-search").value, "");
  assert.equal(h.node("#equipment-booking-lab-filter").value, "all");
});

test("late audit, reservation, and roster-import responses after logout/account switch never repopulate state or DOM", async () => {
  let resolveAudit, resolveReservations, resolveRosterImport;
  const h = harness({
    AbortController,
    AbortSignal: {},
    DOMException,
    setTimeout,
    clearTimeout,
    browserWindow: { btoa: (s) => Buffer.from(s, "binary").toString("base64") },
    auditRequestId: 0,
    reservationRefreshId: 0,
    rosterUploadTaskId: 0,
    rosterUploadAbort: null,
    rosterUploadInFlight: false,
    auditLogs: [],
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    selectedRosterFile: { name: "r.csv", size: 100, arrayBuffer: async () => new Uint8Array([65, 66]).buffer },
    rosterImportModal: { classList: { contains: () => true } },
    auditSearchParams: () => new URLSearchParams(),
    renderAuditLogs() {},
    refreshStatistics: async () => true,
    apiRequest: async (path) => {
      if (path.startsWith("/audit-logs")) return new Promise((r) => { resolveAudit = r; });
      if (path === "/reservations" || path === "/room-reservations" || path === "/my-reservations") {
        return new Promise((r) => { if (path === "/my-reservations") resolveReservations = r; else r([{ id: "userA-res" }]); });
      }
      if (path === "/attendance/roster/import") return new Promise((r) => { resolveRosterImport = r; });
      return {};
    }
  });
  for (const fn of ["createUploadSignal", "arrayBufferToBase64", "setRosterUploadLocked", "cancelActiveRosterUpload", "setRosterImportModal", "refreshAuditLogs", "refreshReservationViews"]) {
    h.run(functionSource(fn));
  }
  h.run(handlerSource("#roster-import-form"));

  const auditPromise = h.context.refreshAuditLogs();
  const resPromise = h.context.refreshReservationViews();
  const rosterPromise = h.node("#roster-import-form").submit({ preventDefault() {} });
  await new Promise((r) => setTimeout(r, 15));

  // Simulate logout + another user logging in (authEpoch increments, currentUser changes)
  h.context.authEpoch += 1;
  h.context.currentUser = { id: "userB", role: "member", username: "teacherb" };
  h.context.cancelActiveRosterUpload({ silent: true });

  resolveAudit({ items: [{ id: "secret-audit" }], pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 } });
  resolveReservations([{ id: "userA-my-res" }]);
  resolveRosterImport({ inserted: 0, updated: 0, conflicts: [{ studentName: "机密学生甲", reason: "冲突" }] });
  await Promise.all([auditPromise, resPromise, rosterPromise]);

  assert.deepEqual(h.context.auditLogs, []);
  assert.deepEqual(h.context.myReservations, []);
  assert.equal(h.node("#roster-import-error").textContent, "");
});

test("performApiRequest triggers showLogin cleanup on 401 session expiration for business endpoints", async () => {
  const loginMessages = [];
  const h = harness({
    tutorial: false,
    AbortSignal,
    DOMException,
    showLogin: (msg) => loginMessages.push(msg),
    fetch: async () => ({
      status: 401,
      ok: false,
      headers: { get: () => "application/json" },
      json: async () => ({ error: { code: "AUTH_REQUIRED", message: "会话已过期" } })
    })
  });
  h.run(functionSource("performApiRequest"));
  await assert.rejects(() => h.context.performApiRequest("/equipment"), (err) => err.status === 401);
  assert.equal(loginMessages.length, 1);
  assert.match(loginMessages[0], /会话已失效/);
});

test("createUploadSignal falls back to timer-based abort when AbortSignal.any is unavailable", async () => {
  const h = harness({ AbortController, AbortSignal: {}, DOMException, setTimeout, clearTimeout });
  h.run(functionSource("createUploadSignal"));
  const parent = new AbortController();
  const handle = h.context.createUploadSignal(parent, 25);
  assert.equal(handle.signal.aborted, false);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(handle.signal.aborted, true);
  handle.cleanup();
});

test("renderMyReservations filters and displays live effectiveReservationStatus when start time passes", () => {
  const h = harness({
    escapeHtml: (v) => String(v ?? ""),
    reservationStatusLabels: { approved: "未开始", in_use: "使用中", completed: "已完成", cancelled: "已取消" },
    activeMyReservationFilter: "in_use",
    myReservations: [
      { id: "m1", kind: "equipment", resourceId: "eq1", resourceName: "示波器", resourceCode: "EQ1", date: "2099-01-01", start: "08:00", end: "12:00", startAt: new Date(Date.now() - 300_000).toISOString(), endAt: new Date(Date.now() + 3_600_000).toISOString(), people: 1, purpose: "测试", requesterUserId: "me", status: "approved" }
    ]
  });
  h.node("#my-reservations-list").querySelectorAll = () => [];
  for (const fn of ["reservationStartMs", "reservationEndMs", "effectiveReservationStatus", "canCancelReservation", "reservationStatusBadge", "myReservationType", "myReservationResourceKey", "renderMyReservations"]) {
    h.run(functionSource(fn));
  }
  h.context.renderMyReservations();
  assert.match(h.node("#my-reservations-list").innerHTML, /使用中/);
  assert.doesNotMatch(h.node("#my-reservations-list").innerHTML, /取消预约/);
});

test("cancelling dual-door import modal mid-flight aborts and prevents second file submission", async () => {
  const uploadedLabels = [];
  let resolveFirst;
  const doorConfigs = [{ key: "3f", label: "3楼门禁" }, { key: "4f", label: "4楼门禁" }];
  const selectedDoorFiles = {
    "3f": { name: "3f.csv", size: 120, arrayBuffer: async () => new Uint8Array([65, 66]).buffer },
    "4f": { name: "4f.csv", size: 120, arrayBuffer: async () => new Uint8Array([67, 68]).buffer }
  };
  const h = harness({
    AbortController,
    AbortSignal,
    browserWindow: { btoa: (s) => Buffer.from(s, "binary").toString("base64") },
    attendanceDoorConfigs: doorConfigs,
    selectedAttendanceDoorFiles: selectedDoorFiles,
    attendanceUploadTaskId: 0,
    attendanceUploadAbort: null,
    attendanceUploadInFlight: false,
    attendanceImportModal: { classList: { contains: () => true } },
    refreshStatistics: async () => true,
    apiRequest: async (path, options) => {
      const body = JSON.parse(options.body);
      uploadedLabels.push(body.sourceLabel);
      await new Promise((resolve) => { resolveFirst = resolve; });
      return { importRecord: { insertedRows: 1, duplicateRows: 0 }, uniquePeopleCount: 1 };
    }
  });
  for (const fn of ["captureSessionContext", "isSessionCurrent", "updateSelectedDoorFile", "arrayBufferToBase64", "createUploadSignal", "setAttendanceUploadLocked", "cancelActiveAttendanceUpload", "setAttendanceImportModal"]) {
    h.run(functionSource(fn));
  }
  h.run(handlerSource("#attendance-import-form"));
  const pending = h.node("#attendance-import-form").submit({ preventDefault() {} });
  // Wait for first file to enter apiRequest
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(uploadedLabels, ["3楼门禁"]);
  // User closes modal while 1st upload is in flight
  h.context.setAttendanceImportModal(false);
  resolveFirst();
  await pending;
  // Second file (4楼门禁) MUST NEVER be submitted
  assert.deepEqual(uploadedLabels, ["3楼门禁"]);
  assert.equal(h.context.attendanceUploadInFlight, false);
});

test("performApiRequest translates non-JSON HTTP 413 into a clear 10 MB upload limit message", async () => {
  const h = harness({
    tutorial: false,
    AbortSignal,
    DOMException,
    fetch: async () => ({
      status: 413,
      ok: false,
      headers: { get: () => "text/html" }
    })
  });
  h.run(functionSource("performApiRequest"));
  await assert.rejects(
    () => h.context.performApiRequest("/attendance/import", { method: "POST", body: "{}" }),
    (err) => err.status === 413 && /10 MB/.test(err.message)
  );
});

test("renderEquipmentBooking renders real cards, filters accurately, respects startAt cancel cutoff, and resets calendar filters on schedule jump", () => {
  const clickedCal = [];
  const calendarModeCalls = [];
  const filterPills = [
    { dataset: { calendarResourceFilter: "all" }, classList: { toggle() {} }, setAttribute() {} },
    { dataset: { calendarResourceFilter: "room" }, classList: { toggle() {} }, setAttribute() {} }
  ];
  const h = harness({
    escapeHtml: (v) => String(v ?? ""),
    statusClasses: { available: "status-available", maintenance: "status-maintenance" },
    statusLabels: { available: "可用", maintenance: "维修中" },
    reservationStatusLabels: { approved: "未开始", in_use: "使用中", completed: "已完成", cancelled: "已取消" },
    activeEquipBookingFilter: "available",
    calendarResourceFilter: "room",
    selectedCalendarResourceKey: "",
    equipment: [
      { id: "eq1", name: "高速示波器", code: "EQ-01", lab: "实验室一", owner: "管理员", metric: "4 GHz", status: "available" },
      { id: "eq2", name: "故障电源", code: "EQ-02", lab: "实验室一", owner: "管理员", metric: "30V", status: "maintenance" }
    ],
    reservations: [
      // Already started 10 min ago -> live status in_use -> NOT cancellable!
      { id: "res-started", equipmentId: "eq1", date: "2099-01-01", start: "08:00", end: "12:00", startAt: new Date(Date.now() - 600_000).toISOString(), endAt: new Date(Date.now() + 3_600_000).toISOString(), requesterName: "张三", requesterUserId: "me", people: 1, status: "approved" }
    ],
    setCalendarMode: (m) => calendarModeCalls.push(m)
  });
  h.context.document.querySelectorAll = (sel) => (sel === "[data-calendar-resource-filter]" ? filterPills : []);
  const listNode = h.node("#equipment-booking-list");
  const calBtnHandlers = [];
  listNode.querySelectorAll = (sel) => {
    if (sel === ".equip-booking-calendar") {
      const btn = { dataset: { equipmentId: "eq1" }, addEventListener(_e, fn) { calBtnHandlers.push(fn); } };
      return [btn];
    }
    return [];
  };
  h.node("#equipment-booking-search").value = "";
  h.node("#equipment-booking-lab-filter").value = "all";
  h.node("#calendar-resource-search").value = "会议室";
  h.node('[data-view="calendar"]').click = () => clickedCal.push("calendar");
  for (const fn of ["reservationStartMs", "reservationEndMs", "effectiveReservationStatus", "canCancelReservation", "reservationStatusBadge", "renderEquipmentBooking"]) {
    h.run(functionSource(fn));
  }
  h.context.renderEquipmentBooking();
  assert.match(listNode.innerHTML, /高速示波器/);
  assert.doesNotMatch(listNode.innerHTML, /故障电源/);
  assert.match(listNode.innerHTML, /使用中/);
  assert.doesNotMatch(listNode.innerHTML, /取消预约/);
  assert.equal(calBtnHandlers.length, 1);
  calBtnHandlers[0]();
  assert.equal(h.context.calendarResourceFilter, "all");
  assert.equal(h.node("#calendar-resource-search").value, "");
  assert.equal(h.context.selectedCalendarResourceKey, "equipment:eq1");
  assert.deepEqual(clickedCal, ["calendar"]);
  assert.deepEqual(calendarModeCalls, ["resource"]);
});

test("late reset-password, member-create, and stale 401 responses after logout/account switch never leak secrets, mutate new user collections, or log out new user", async () => {
  let resolveReset;
  let resolveMember;
  let resolveStale401;
  let showLoginCalls = 0;
  const h = harness({
    tutorial: false,
    AbortSignal,
    DOMException,
    authEpoch: 1,
    currentRole: "admin",
    currentUser: { id: "admin-1", role: "admin", displayName: "管理员甲" },
    users: [{ id: "u-target", username: "target", displayName: "目标成员", role: "member" }],
    resettingUser: { id: "u-target", username: "target", displayName: "目标成员", role: "member" },
    resetPasswordRequestId: 0,
    auditRequestId: 0,
    reservationRefreshId: 0,
    myReservations: [{ id: "my-1" }],
    auditLogs: [{ id: "a-1" }],
    auditPagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
    resetPasswordModal: { classList: { toggle() {}, contains: () => false } },
    memberModal: { classList: { toggle() {}, contains: () => false } },
    renderAccessData() {},
    resetStatistics() {},
    resetEquipmentBookingFilters() {},
    setMemberModal() {},
    showLogin() { showLoginCalls += 1; },
    fetch: (url) => new Promise((resolve) => {
      if (url === "/api/stale-check") {
        resolveStale401 = () => resolve({
          status: 401,
          ok: false,
          headers: { get: () => "application/json" },
          json: async () => ({ error: { message: "expired" } })
        });
      } else {
        resolve({
          status: 401,
          ok: false,
          headers: { get: () => "application/json" },
          json: async () => ({ error: { message: "expired" } })
        });
      }
    }),
    apiRequest: (path) => new Promise((resolve) => {
      if (path.includes("/reset-password")) resolveReset = resolve;
      else if (path === "/users") resolveMember = resolve;
      else resolve({});
    })
  });
  h.node("#temporary-password").hidden = true;
  h.node("#temporary-password-value").textContent = "";
  h.node("#my-reservations-list").innerHTML = "<div>old reservation</div>";
  h.node("#audit-log-list").innerHTML = "<div>old audit</div>";
  h.node("#new-member-name").value = "新成员";
  h.node("#new-member-username").value = "newuser";
  h.node("#new-member-role").value = "member";
  h.node("#new-member-laboratory").value = "";
  for (const fn of ["captureSessionContext", "isSessionCurrent", "performApiRequest", "clearSensitiveSessionState"]) {
    h.run(functionSource(fn));
  }
  h.run(handlerSource("#reset-password-form"));
  h.run(handlerSource("#member-form"));

  const resetSubmit = { disabled: false, isConnected: true };
  const memberSubmit = { disabled: false, isConnected: true };
  const pendingReset = h.node("#reset-password-form").submit({ preventDefault() {}, submitter: resetSubmit });
  const pendingMember = h.node("#member-form").submit({ preventDefault() {}, submitter: memberSubmit });
  const pendingStale401 = h.context.performApiRequest("/stale-check").catch((err) => err);

  // Admin logs out and Member B logs in BEFORE those three requests return
  h.context.authEpoch += 1;
  h.context.clearSensitiveSessionState();
  assert.equal(h.context.myReservations.length, 0);
  assert.equal(h.node("#my-reservations-list").innerHTML, "");
  assert.equal(h.node("#audit-log-list").innerHTML, "");
  h.context.authEpoch += 1;
  h.context.currentUser = { id: "member-b", role: "member", displayName: "普通用户乙" };
  h.context.currentRole = "member";
  h.context.users = [];

  // Now all three late responses from Admin A arrive
  resolveReset({ user: { id: "u-target", displayName: "目标成员" }, temporaryPassword: "T_SECRET_PLAINTEXT_9" });
  resolveMember({ id: "u-leaked", username: "newuser", displayName: "新成员", role: "member" });
  resolveStale401();
  const staleErr = await pendingStale401;
  await Promise.all([pendingReset, pendingMember]);

  assert.equal(staleErr.status, 401);
  assert.equal(showLoginCalls, 0);
  assert.equal(h.context.currentUser.id, "member-b");
  assert.equal(h.node("#temporary-password-value").textContent, "");
  assert.equal(h.node("#temporary-password").hidden, true);
  assert.equal(h.context.users.length, 0);

  // Confirm Member B's OWN 401 DOES still trigger showLogin
  await assert.rejects(() => h.context.performApiRequest("/own-check"), (err) => err.status === 401);
  assert.equal(showLoginCalls, 1);
});

test("renderEquipmentActivity computes live effectiveReservationStatus and 60s refresh timer updates stats, notifications, and open drawer", () => {
  let intervalCb = null;
  const calls = [];
  const h = harness({
    escapeHtml: (v) => String(v ?? ""),
    reservationStatusLabels: { approved: "未开始", in_use: "使用中", completed: "已完成", cancelled: "已取消" },
    maintenanceStatusLabel: (s) => s,
    procurementStatusLabel: (s) => s,
    formatCurrency: (v) => `¥${v}`,
    reservationStatusTimer: null,
    drawerEquipment: { id: "eq-live" },
    drawer: { classList: { contains: (c) => c === "open" } },
    reservations: [
      { id: "r-in-use", equipmentId: "eq-live", date: "2099-01-01", start: "09:00", end: "11:00", startAt: new Date(Date.now() - 300_000).toISOString(), endAt: new Date(Date.now() + 300_000).toISOString(), requesterName: "甲", purpose: "测试", status: "approved" },
      { id: "r-done", equipmentId: "eq-live", date: "2020-01-01", start: "08:00", end: "09:00", startAt: new Date(Date.now() - 7_200_000).toISOString(), endAt: new Date(Date.now() - 3_600_000).toISOString(), requesterName: "乙", purpose: "旧实验", status: "approved" }
    ],
    maintenanceRecords: [],
    procurementRecords: [],
    renderUpcoming: () => calls.push("upcoming"),
    renderStats: () => calls.push("stats"),
    renderNotifications: () => calls.push("notifications"),
    renderEquipmentBooking: () => calls.push("booking"),
    renderMeetingRooms: () => calls.push("rooms"),
    renderMyReservations: () => calls.push("mine"),
    renderFullCalendar: () => calls.push("calendar"),
    window: {
      setInterval: (cb) => { intervalCb = cb; return 42; },
      clearInterval() {}
    }
  });
  for (const fn of ["reservationStartMs", "reservationEndMs", "effectiveReservationStatus", "renderEquipmentActivity", "stopReservationStatusRefresh", "startReservationStatusRefresh"]) {
    h.run(functionSource(fn));
  }
  h.context.renderEquipmentActivity("eq-live");
  const html = h.node("#drawer-activity-list").innerHTML;
  assert.match(html, /使用中/);
  assert.match(html, /已完成/);
  assert.doesNotMatch(html, /未开始/);

  h.context.startReservationStatusRefresh();
  assert.equal(typeof intervalCb, "function");
  intervalCb();
  assert.ok(calls.includes("stats"));
  assert.ok(calls.includes("notifications"));
  assert.ok(calls.includes("upcoming"));
});

test("roster edit form omits unchanged advisorUserId so editing notes does not trigger backend binding rebuild", async () => {
  const sent = [];
  const h = harness({
    currentRole: "admin",
    currentUser: { id: "admin-1", role: "admin" },
    editingRoster: { id: "r-1", studentName: "学生甲", advisorName: "同名甲/导师乙", advisorUserId: null },
    editingRosterInitial: { advisorUserId: "" },
    setRosterModal() {},
    refreshStatistics: async () => true,
    apiRequest: async (path, options) => {
      sent.push({ path, method: options.method, body: JSON.parse(options.body) });
      return {};
    }
  });
  h.node("#roster-student-name").value = "学生甲";
  h.node("#roster-student-no").value = "S01";
  h.node("#roster-employee-no").value = "";
  h.node("#roster-advisor-name").value = "同名甲/导师乙";
  h.node("#roster-advisor-user").value = "";
  h.node("#roster-degree-level").value = "硕士";
  h.node("#roster-notes").value = "仅修改备注";
  for (const fn of ["captureSessionContext", "isSessionCurrent"]) {
    h.run(functionSource(fn));
  }
  h.run(handlerSource("#roster-form"));
  await h.node("#roster-form").submit({ preventDefault() {}, submitter: { disabled: false } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "PATCH");
  assert.equal("advisorUserId" in sent[0].body, false);
  assert.equal(sent[0].body.notes, "仅修改备注");
});

test("first password change late 401 after account switch never logs out new user, while current session /auth/change-password 401 SESSION_EXPIRED cleans up", async () => {
  let rejectEnterApp;
  let showLoginCalls = 0;
  const h = harness({
    tutorial: false,
    AbortSignal,
    DOMException,
    authEpoch: 2,
    currentUser: { id: "user-a", role: "member", username: "usera" },
    currentRole: "member",
    showLogin() { showLoginCalls += 1; },
    enterApplication: () => new Promise((_resolve, reject) => { rejectEnterApp = reject; }),
    apiRequest: async (path) => {
      if (path === "/auth/change-password") return { id: "user-a", role: "member", username: "usera" };
      return {};
    },
    fetch: async (url) => {
      if (url === "/api/auth/change-password") {
        return {
          status: 401,
          ok: false,
          headers: { get: () => "application/json" },
          json: async () => ({ error: { code: "SESSION_EXPIRED", message: "会话已失效" } })
        };
      }
      return {
        status: 400,
        ok: false,
        headers: { get: () => "application/json" },
        json: async () => ({ error: { code: "INVALID_PASSWORD", message: "当前密码错误" } })
      };
    }
  });
  h.node("#new-password").value = "NewPass123!";
  h.node("#confirm-password").value = "NewPass123!";
  h.node("#current-password").value = "123456";
  h.run(functionSource("performApiRequest"));
  h.run(handlerSource("#password-change-form"));

  // 1) P1-02: User A completes first password change, enters app; before load finishes, User B logs in
  const pendingChange = h.node("#password-change-form").submit({ preventDefault() {}, submitter: { disabled: false } });
  await new Promise((r) => setTimeout(r, 10));
  h.context.authEpoch = 4;
  h.context.currentUser = { id: "user-b", role: "member", username: "userb" };
  rejectEnterApp(Object.assign(new Error("expired"), { status: 401 }));
  await pendingChange;
  assert.equal(showLoginCalls, 0);
  assert.equal(h.context.currentUser.id, "user-b");

  // 2) P1-03: Current user B hits 401 SESSION_EXPIRED on /auth/change-password -> triggers showLogin() cleanup
  await assert.rejects(
    () => h.context.performApiRequest("/auth/change-password", { method: "POST", body: "{}" }),
    (err) => err.status === 401 && err.code === "SESSION_EXPIRED"
  );
  assert.equal(showLoginCalls, 1);
});

test("simulated member view blocks audit log repopulation and late reset-password completion never unlocks a new session's in-flight submit button", async () => {
  let resolveAudit;
  let resolveResetA;
  let resolveResetB;
  let resetCallCount = 0;
  let auditCallCount = 0;
  const h = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者" },
    currentRole: "developer",
    auditLogs: [],
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    auditSearchParams: () => "page=1&pageSize=20",
    resettingUser: { id: "u1", displayName: "成员甲" },
    users: [{ id: "u1", displayName: "成员甲" }],
    apiRequest: (path) => new Promise((resolve) => {
      if (path.startsWith("/audit-logs")) {
        auditCallCount += 1;
        if (auditCallCount === 1) resolveAudit = resolve;
        else resolve({ items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 } });
      } else if (path.includes("/reset-password")) {
        resetCallCount += 1;
        if (resetCallCount === 1) resolveResetA = resolve;
        else resolveResetB = resolve;
      } else resolve({});
    })
  });
  h.node("#audit-log-list").innerHTML = "";
  h.node("#audit-summary").textContent = "";
  h.node("#temporary-password").hidden = true;
  h.node("#temporary-password-value").textContent = "";
  h.run(functionSource("renderAuditLogs"));
  h.run(functionSource("refreshAuditLogs"));
  h.run(handlerSource("#reset-password-form"));

  // P2-01: In-flight audit refresh started in developer view resolves AFTER switching to simulated member view
  const pendingAudit = h.context.refreshAuditLogs();
  h.context.currentRole = "member";
  resolveAudit({ items: [{ id: "secret-audit", action: "user.create", actorDisplayName: "管理员", createdAt: "2026-12-30T00:00:00Z" }], pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 } });
  await pendingAudit;
  assert.equal(h.context.auditLogs.length, 0);
  assert.equal(h.node("#audit-log-list").innerHTML, "");
  // Subsequent refreshAuditLogs() in simulated member view does not even fetch
  await h.context.refreshAuditLogs();
  assert.equal(h.context.auditLogs.length, 0);

  // P2-02: Session A starts reset -> logout -> Session B starts reset on SAME button -> A settles -> button stays disabled for B!
  const sharedSubmit = { disabled: false, isConnected: true };
  h.context.currentRole = "admin";
  h.context.currentUser = { id: "admin-a", role: "admin", displayName: "管甲" };
  const reqA = h.node("#reset-password-form").submit({ preventDefault() {}, submitter: sharedSubmit });
  assert.equal(sharedSubmit.disabled, true);

  // Logout & Session B opens modal and starts its own reset
  h.context.authEpoch += 1;
  h.context.releaseActionButton(sharedSubmit);
  h.context.currentUser = { id: "admin-b", role: "admin", displayName: "管乙" };
  h.context.resettingUser = { id: "u2", displayName: "成员乙" };
  const reqB = h.node("#reset-password-form").submit({ preventDefault() {}, submitter: sharedSubmit });
  assert.equal(sharedSubmit.disabled, true);

  // Late response from A settles while B is still in flight -> button MUST stay locked!
  resolveResetA({ user: { id: "u1", displayName: "成员甲" }, temporaryPassword: "OLD_SECRET" });
  await reqA;
  assert.equal(sharedSubmit.disabled, true);
  assert.equal(h.node("#temporary-password-value").textContent, "");

  // Now B finishes cleanly
  resolveResetB({ user: { id: "u2", displayName: "成员乙" }, temporaryPassword: "NEW_SECRET_B" });
  await reqB;
  assert.equal(h.node("#temporary-password-value").textContent, "NEW_SECRET_B");
  assert.equal(h.node("#temporary-password").hidden, false);
});

test("showLogin scrubs first-password-change inputs on 401 SESSION_EXPIRED, login button preserves request ownership lock, and roster table shows remaining review slots alongside bound accounts", async () => {
  // 1) P1-R5-01: Real showLogin() triggered by /auth/change-password 401 clears password DOM inputs completely
  const h1 = harness({
    tutorial: false,
    AbortSignal,
    DOMException,
    authEpoch: 1,
    currentUser: { id: "u-exp", role: "member", username: "expired" },
    currentRole: "member",
    resetStatistics() {},
    resetEquipmentBookingFilters() {},
    fetch: async () => ({
      status: 401,
      ok: false,
      headers: { get: () => "application/json" },
      json: async () => ({ error: { code: "SESSION_EXPIRED", message: "会话已失效" } })
    })
  });
  h1.node("#current-password").value = "OldSecret123";
  h1.node("#new-password").value = "NewSecret456";
  h1.node("#confirm-password").value = "NewSecret456";
  h1.node("#password-change-username").value = "expired";
  h1.node("#self-current-password").value = "SelfOld";
  h1.node("#self-new-password").value = "SelfNew";
  h1.node("#self-confirm-password").value = "SelfNew";
  h1.run(functionSource("clearSensitiveSessionState"));
  h1.run(functionSource("showLogin"));
  h1.run(functionSource("performApiRequest"));
  await assert.rejects(() => h1.context.performApiRequest("/auth/change-password", { method: "POST", body: "{}" }), (e) => e.status === 401);
  assert.equal(h1.context.currentUser, null);
  assert.equal(h1.node("#current-password").value, "");
  assert.equal(h1.node("#new-password").value, "");
  assert.equal(h1.node("#confirm-password").value, "");
  assert.equal(h1.node("#password-change-username").value, "");
  assert.equal(h1.node("#self-current-password").value, "");
  assert.equal(h1.node("#self-new-password").value, "");
  assert.equal(h1.node("#self-confirm-password").value, "");

  // 2) P2-R5-01: Login button uses request-ownership lock so User A's late enterApplication() failure never unlocks User B's in-flight login button
  let rejectEnterA;
  let resolveLoginB;
  let loginCalls = 0;
  const h2 = harness({
    readPendingLogout: () => false,
    logout: async () => {},
    enterApplication: () => new Promise((_res, rej) => { rejectEnterA = rej; }),
    apiRequest: (path) => {
      if (path === "/auth/login") {
        loginCalls += 1;
        if (loginCalls === 1) return Promise.resolve({ id: "user-a", role: "member", mustChangePassword: false });
        return new Promise((resolve) => { resolveLoginB = resolve; });
      }
      return Promise.resolve({});
    }
  });
  h2.run(handlerSource("#login-form"));
  const loginBtn = { disabled: false, isConnected: true };
  h2.node("#login-username").value = "usera";
  h2.node("#login-password").value = "passa";
  const loginA = h2.node("#login-form").submit({ preventDefault() {}, submitter: loginBtn });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(loginBtn.disabled, true);
  // Cross-tab logout resets button lock, then User B submits login on the SAME button
  h2.context.authEpoch += 1;
  h2.context.releaseActionButton(loginBtn);
  h2.node("#login-username").value = "userb";
  const loginB = h2.node("#login-form").submit({ preventDefault() {}, submitter: loginBtn });
  assert.equal(loginBtn.disabled, true);
  // User A's late enterApplication() rejects -> User B's login button MUST stay disabled!
  rejectEnterA(Object.assign(new Error("401"), { status: 401 }));
  await loginA;
  assert.equal(loginBtn.disabled, true);
  resolveLoginB({ id: "user-b", role: "member", mustChangePassword: true });
  await loginB;
  assert.equal(loginBtn.disabled, false);

  // 3) P2-R5-02: renderAttendanceRoster displays BOTH bound username AND remaining review slots
  const h3 = harness({
    escapeHtml: (v) => String(v ?? ""),
    attendanceRoster: [{
      id: "r-partial",
      studentName: "联合生",
      studentNo: "S99",
      employeeNo: "",
      advisorName: "甲/乙",
      advisorUsername: "b01",
      advisorBindingStatus: "review_required",
      advisorReviewSlots: ["甲"],
      degreeLevel: "硕士",
      notes: ""
    }]
  });
  h3.node("#roster-search").value = "";
  h3.run(functionSource("renderAttendanceRoster"));
  h3.context.renderAttendanceRoster();
  const rowHtml = h3.node("#attendance-roster-body").innerHTML;
  assert.match(rowHtml, /@b01/);
  assert.match(rowHtml, /待核对：甲/);

  // 4) P2-R6-03 & P2-R6-04: Refresh button ownership lock + no stale toast on account switch, and renderAccessData scrubs members in member view
  let resolveMyRefresh;
  const h4 = harness({
    authEpoch: 1,
    currentUser: { id: "user-a", role: "developer", displayName: "甲" },
    currentRole: "developer",
    users: [{ id: "u1", displayName: "成员一", username: "m1", role: "member" }],
    laboratories: [],
    escapeHtml: (v) => String(v ?? ""),
    resetStatistics() {},
    resetEquipmentBookingFilters() {},
    refreshReservationViews: () => new Promise((resolve) => { resolveMyRefresh = resolve; })
  });
  h4.run(functionSource("clearSensitiveSessionState"));
  h4.run(functionSource("renderAccessData"));
  h4.run(handlerSource("#my-reservations-refresh", "click"));
  const refreshBtn = h4.node("#my-reservations-refresh");
  const pendingRefresh = refreshBtn.click({ currentTarget: refreshBtn });
  assert.equal(refreshBtn.disabled, true);
  // Logout releases button for User B, then User B logs in
  h4.context.authEpoch += 1;
  h4.context.clearSensitiveSessionState();
  assert.equal(refreshBtn.disabled, false);
  h4.context.currentUser = { id: "user-b", role: "member", displayName: "乙" };
  h4.context.currentRole = "member";
  resolveMyRefresh();
  await pendingRefresh;
  assert.equal(h4.toasts.length, 0);
  // Member view never populates #members-list DOM
  h4.context.users = [{ id: "u-leaked", displayName: "不该出现", username: "leaked", role: "member" }];
  h4.context.renderAccessData();
  assert.equal(h4.node("#members-list").innerHTML, "");

  // 5) P2-R7-03: loadApplicationData() in simulated member view never requests /users or /audit-logs, and closing member modals clears member DOM
  const fetchedInSimMember = [];
  const h5 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者" },
    currentRole: "member",
    users: [],
    auditLogs: [],
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    updateStatus: null,
    editMemberModal: {},
    resetPasswordModal: {},
    apiRequest: async (path) => {
      fetchedInSimMember.push(path);
      if (path === "/users") return [{ id: "should-not-load" }];
      return [];
    }
  });
  h5.node("#edit-member-name").value = "旧成员名";
  h5.node("#edit-member-username").value = "olduser";
  h5.node("#reset-member-name").textContent = "旧重置成员";
  h5.node("#reset-member-username").textContent = "oldreset";
  h5.node("#reset-member-avatar").textContent = "旧";
  h5.run(functionSource("loadApplicationData"));
  h5.run(functionSource("setEditMemberModal"));
  h5.run(functionSource("setResetPasswordModal"));
  await h5.context.loadApplicationData();
  assert.equal(fetchedInSimMember.includes("/users"), false);
  assert.equal(fetchedInSimMember.some((p) => p.startsWith("/audit-logs")), false);
  assert.equal(h5.context.users.length, 0);
  h5.context.setEditMemberModal(false);
  h5.context.setResetPasswordModal(false);
  assert.equal(h5.node("#edit-member-name").value, "");
  assert.equal(h5.node("#edit-member-username").value, "");
  assert.equal(h5.node("#reset-member-name").textContent, "");
  assert.equal(h5.node("#reset-member-username").textContent, "");
  assert.equal(h5.node("#reset-member-avatar").textContent, "");

  // 6) P2-02: enterApplication() restoring saved simulated member view sets currentRole BEFORE loadApplicationData(), avoiding /users, /audit-logs, /update/status fetches
  const initialRestoredCalls = [];
  const h6 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者" },
    currentRole: "developer",
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    updateStatus: null,
    readStoredRole: () => "member",
    resetStatistics() {},
    stopUpdateStatusPolling() {},
    apiRequest: async (path) => {
      initialRestoredCalls.push(path);
      return [];
    }
  });
  h6.node(".workspace-button > span:first-child").lastChild = {};
  h6.node('[data-view="cockpit"]').click = () => {};
  h6.node('[data-view="overview"]').click = () => {};
  h6.run(functionSource("loadApplicationData"));
  h6.run(functionSource("enterApplication"));
  await h6.context.enterApplication();
  assert.equal(h6.context.currentRole, "member");
  assert.equal(initialRestoredCalls.includes("/users"), false);
  assert.equal(initialRestoredCalls.some((p) => p.startsWith("/audit-logs")), false);
  assert.equal(initialRestoredCalls.includes("/update/status"), false);

  // 7) P1-05: Switching from restored simulated member view back to developer reloads full manager data (incl. inactive labs/rooms + update/status),
  // AND setEditMemberModal preserves an unloaded/inactive laboratoryId instead of submitting null!
  const reloadedPaths = [];
  const memberSelectOptions = [];
  const h7 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者", username: "developer" },
    currentRole: "member",
    managerDataLoadedRole: null,
    applicationDataLoadId: 0,
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    updateStatus: null,
    laboratories: [{ id: "lab-active", name: "光学实验室", alias: "A101", active: true }],
    users: [],
    auditLogs: [],
    activeAttendanceTab: "advisor",
    selectedAttendanceAdvisor: "",
    roleDefinitions: {
      developer: { label: "开发者权限", avatar: "D", views: ["overview", "members", "update"] },
      admin: { label: "系统管理员", avatar: "管", views: ["overview", "members"] },
      member: { label: "普通用户", avatar: "用", views: ["overview"] }
    },
    roleSwitcher: { disabled: false, querySelector: () => ({ hidden: false }) },
    roleMenu: { hidden: true },
    editMemberModal: {},
    escapeHtml: (v) => String(v ?? ""),
    clearGuidePractice() {},
    updatePageGreeting() {},
    updateRoleGuide() {},
    setAttendanceTab() {},
    scrubManagerAttendanceDom() {},
    clearAttendanceReportDom() {},
    resetEquipmentBookingFilters() {},
    setResetPasswordModal() {},
    setAttendanceImportModal() {},
    setRosterModal() {},
    setRosterImportModal() {},
    startUpdateStatusPolling() {},
    stopUpdateStatusPolling() {},
    apiRequest: async (path, options) => {
      reloadedPaths.push({ path, method: options?.method || "GET", body: options?.body ? JSON.parse(options.body) : null });
      if (path === "/laboratories?includeInactive=true") {
        return [
          { id: "lab-active", name: "光学实验室", alias: "A101", active: true },
          { id: "lab-inactive", name: "旧实验间", alias: "B202", active: false }
        ];
      }
      if (path === "/meeting-rooms?includeInactive=true") return [{ id: "room-old", active: false }];
      if (path === "/users") return [{ id: "u-old-lab", displayName: "旧室成员", username: "oldlab", role: "member", laboratoryId: "lab-inactive", laboratoryName: "旧实验间" }];
      if (path.startsWith("/audit-logs")) return { items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 } };
      if (path === "/update/status") return { state: "idle" };
      if (path.startsWith("/users/") && options?.method === "PATCH") {
        return { id: "u-old-lab", displayName: "新姓名", username: "oldlab", role: "member", laboratoryId: JSON.parse(options.body).laboratoryId };
      }
      return [];
    }
  });
  h7.context.document.body.dataset = {};
  h7.node('[data-view="overview"]').click = () => {};
  const editLabNode = h7.node("#edit-member-laboratory");
  editLabNode.insertAdjacentHTML = (_pos, html) => memberSelectOptions.push(html);
  editLabNode.querySelector = (sel) => memberSelectOptions.find((html) => html.includes(sel.replace(/^option\[value="|"]$/g, ""))) || null;
  // Simulate opening edit-member modal BEFORE inactive labs have loaded -> fallback option preserves lab-inactive!
  h7.run(functionSource("ensureLaboratoryOption"));
  h7.run(functionSource("ensureFallbackLaboratoryOption"));
  h7.run(functionSource("setEditMemberModal"));
  h7.run(handlerSource("#edit-member-form"));
  const oldLabUser = { id: "u-old-lab", displayName: "旧室成员", username: "oldlab", role: "member", laboratoryId: "lab-inactive", laboratoryName: "旧实验间" };
  h7.context.setEditMemberModal(true, oldLabUser);
  assert.equal(editLabNode.value, "lab-inactive");
  assert.ok(memberSelectOptions.some((html) => html.includes('value="lab-inactive"')));
  h7.node("#edit-member-name").value = "新姓名";
  await h7.node("#edit-member-form").submit({ preventDefault() {}, submitter: { disabled: false, isConnected: true } });
  const patchReq = reloadedPaths.find((r) => r.method === "PATCH");
  assert.equal(patchReq.body.laboratoryId, "lab-inactive");
  // Now test switching from member view back to developer triggers full manager reload (incl. inactive labs & rooms & update/status)
  reloadedPaths.length = 0;
  h7.run(functionSource("loadApplicationData"));
  h7.run(functionSource("applyRoleView"));
  h7.context.applyRoleView("developer");
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(reloadedPaths.some((r) => r.path === "/laboratories?includeInactive=true"));
  assert.ok(reloadedPaths.some((r) => r.path === "/meeting-rooms?includeInactive=true"));
  assert.ok(reloadedPaths.some((r) => r.path === "/users"));
  assert.ok(reloadedPaths.some((r) => r.path.startsWith("/audit-logs")));
  assert.ok(reloadedPaths.some((r) => r.path === "/update/status"));
  assert.equal(h7.context.managerDataLoadedRole, "developer");
  assert.ok(h7.context.laboratories.some((l) => l.id === "lab-inactive" && !l.active));

  // 8) NEW-P2-01: Non-critical /update/status failure MUST NOT block core manager data restoration, and core load failure MUST show error toast!
  const h8 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者", username: "developer" },
    currentRole: "member",
    managerDataLoadedRole: null,
    applicationDataLoadId: 0,
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    updateStatus: null,
    laboratories: [],
    users: [],
    auditLogs: [],
    activeAttendanceTab: "advisor",
    selectedAttendanceAdvisor: "",
    roleDefinitions: {
      developer: { label: "开发者权限", avatar: "D", views: ["overview", "members", "update"] },
      member: { label: "普通用户", avatar: "用", views: ["overview"] }
    },
    roleSwitcher: { disabled: false, querySelector: () => ({ hidden: false }) },
    roleMenu: { hidden: true },
    clearGuidePractice() {},
    updatePageGreeting() {},
    updateRoleGuide() {},
    setAttendanceTab() {},
    scrubManagerAttendanceDom() {},
    clearAttendanceReportDom() {},
    resetEquipmentBookingFilters() {},
    setResetPasswordModal() {},
    setAttendanceImportModal() {},
    setRosterModal() {},
    setRosterImportModal() {},
    startUpdateStatusPolling() {},
    stopUpdateStatusPolling() {},
    apiRequest: async (path) => {
      if (path === "/update/status") throw new Error("update service down");
      if (path === "/users") return [{ id: "u1", displayName: "成员一", username: "u1", role: "member" }];
      if (path === "/laboratories?includeInactive=true") return [{ id: "lab-old", name: "旧室", active: false }];
      if (path.startsWith("/audit-logs")) return { items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 } };
      return [];
    }
  });
  h8.context.document.body.dataset = {};
  h8.node('[data-view="overview"]').click = () => {};
  h8.run(functionSource("loadApplicationData"));
  h8.run(functionSource("applyRoleView"));
  h8.context.applyRoleView("developer");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h8.context.managerDataLoadedRole, "developer");
  assert.equal(h8.context.users.length, 1);
  assert.equal(h8.context.laboratories.length, 1);
  // Now test core failure surfaces an error toast instead of silently staying empty
  h8.context.managerDataLoadedRole = null;
  h8.context.apiRequest = async (path) => {
    if (path === "/users") throw new Error("core users failed");
    return [];
  };
  h8.toasts.length = 0;
  h8.context.applyRoleView("developer");
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(h8.toasts.some((t) => t.tone === "error" && /管理数据加载失败/.test(t.message)));

  // 9) R12-P2-02 & R12-P2-03: Hanging /update/status MUST NOT block core manager data restoration,
  //    AND switching back to developer clears stale member attendanceReport and renders roster tab immediately!
  let resolveSlowUpdate;
  let rosterRenderCalls = 0;
  const h9 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者", username: "developer" },
    currentRole: "member",
    managerDataLoadedRole: null,
    applicationDataLoadId: 0,
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    updateStatus: null,
    laboratories: [],
    meetingRooms: [],
    users: [],
    auditLogs: [],
    attendanceReport: { isManager: false, scope: "advisor", advisorLabel: "普通视角" },
    activeAttendanceTab: "roster",
    selectedAttendanceAdvisor: "普通视角",
    roleDefinitions: {
      developer: { label: "开发者权限", avatar: "D", views: ["overview", "attendance", "members", "update"] },
      member: { label: "普通用户", avatar: "用", views: ["overview", "attendance"] }
    },
    roleSwitcher: { disabled: false, querySelector: () => ({ hidden: false }) },
    roleMenu: { hidden: true },
    clearGuidePractice() {},
    updatePageGreeting() {},
    updateRoleGuide() {},
    setAttendanceTab() {},
    scrubManagerAttendanceDom() {},
    clearAttendanceReportDom() {},
    resetEquipmentBookingFilters() {},
    setResetPasswordModal() {},
    setAttendanceImportModal() {},
    setRosterModal() {},
    setRosterImportModal() {},
    startUpdateStatusPolling() {},
    stopUpdateStatusPolling() {},
    renderUpdateCenter() {},
    renderAttendanceRoster() { rosterRenderCalls += 1; },
    renderAttendanceEvents() {},
    apiRequest: (path) => {
      if (path === "/update/status") return new Promise((resolve) => { resolveSlowUpdate = resolve; });
      if (path === "/users") return Promise.resolve([{ id: "u1", displayName: "成员一", username: "u1", role: "member" }]);
      if (path === "/laboratories?includeInactive=true") return Promise.resolve([{ id: "lab-old", name: "旧室", active: false }]);
      if (path === "/meeting-rooms?includeInactive=true") return Promise.resolve([{ id: "rm-old", active: false }]);
      if (path.startsWith("/audit-logs")) return Promise.resolve({ items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 } });
      return Promise.resolve([]);
    }
  });
  h9.context.document.body.dataset = {};
  h9.node('[data-view="overview"]').click = () => {};
  h9.run(functionSource("loadApplicationData"));
  h9.run(functionSource("applyRoleView"));
  h9.run(functionSource("renderAttendance"));
  // Even BEFORE applyRoleView clears attendanceReport, renderAttendance on roster tab in developer role renders roster!
  h9.context.currentRole = "developer";
  h9.context.renderAttendance();
  assert.equal(rosterRenderCalls, 1);
  // Reset back to member with stale member report, switch to developer -> stale report cleared AND slow /update/status does NOT block core data!
  h9.context.currentRole = "member";
  h9.context.attendanceReport = { isManager: false, scope: "advisor" };
  h9.context.applyRoleView("developer");
  assert.equal(h9.context.attendanceReport, null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h9.context.managerDataLoadedRole, "developer");
  assert.equal(h9.context.users.length, 1);
  assert.equal(h9.context.laboratories.length, 1);
  assert.equal(h9.context.meetingRooms.length, 1);
  assert.equal(h9.context.updateStatus, null);
  // Late /update/status resolution updates updateStatus cleanly afterwards
  resolveSlowUpdate({ state: "idle", currentVersion: "1.6.1" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h9.context.updateStatus?.state, "idle");

  // 10) NEW-P2-04: Late initial /update/status ("idle") MUST NOT overwrite a newer submitted POST /update ("queued")!
  let resolveStaleStatus;
  let pollingStarted = 0;
  let pollingStopped = 0;
  const h10 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者", username: "developer" },
    currentRole: "developer",
    managerDataLoadedRole: null,
    applicationDataLoadId: 0,
    updateStatusEpoch: 0,
    updateInfo: { updateAvailable: true, latestVersion: "1.6.2" },
    updateStatus: null,
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    renderUpdateCenter() {},
    startUpdateStatusPolling() { pollingStarted += 1; },
    stopUpdateStatusPolling() { pollingStopped += 1; },
    apiRequest: (path, options) => {
      if (path === "/update/status") return new Promise((resolve) => { resolveStaleStatus = resolve; });
      if (path === "/update" && options?.method === "POST") return Promise.resolve({ state: "queued", targetVersion: "1.6.2" });
      if (path.startsWith("/audit-logs")) return Promise.resolve({ items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 } });
      return Promise.resolve([]);
    }
  });
  h10.run(functionSource("loadApplicationData"));
  h10.run(handlerSource("#update-apply", "click"));
  await h10.context.loadApplicationData();
  await h10.node("#update-apply").click({});
  assert.equal(h10.context.updateStatus?.state, "queued");
  assert.equal(pollingStarted, 1);
  pollingStopped = 0;
  // Now stale initial /update/status returns "idle" -> MUST be ignored!
  resolveStaleStatus({ state: "idle", currentVersion: "1.6.1" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h10.context.updateStatus?.state, "queued");
  assert.equal(pollingStopped, 0);

  // 11) R14-P1-03 frontend: Plain note edit on an 'auto'-bound student MUST omit advisorUserId (and send expectedUpdatedAt);
  //     only explicitly checking #roster-confirm-advisor sends advisorUserId to confirm 'auto' -> 'explicit'!
  const rosterPayloads = [];
  const h11 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者", username: "developer" },
    currentRole: "developer",
    users: [{ id: "u-a", displayName: "甲", username: "usera", active: true }],
    rosterModal: {},
    editingRoster: null,
    editingRosterInitial: null,
    escapeHtml: (v) => String(v ?? ""),
    refreshStatistics: async () => true,
    refreshAuditLogs: async () => {},
    apiRequest: async (_path, options) => {
      rosterPayloads.push(JSON.parse(options.body));
      return {};
    }
  });
  h11.run(functionSource("setRosterModal"));
  h11.run(handlerSource("#roster-form"));
  const autoRecord = {
    id: "r-auto",
    studentName: "确认生",
    studentNo: "S1",
    employeeNo: "",
    advisorName: "甲",
    advisorUserId: "u-a",
    advisorUsers: [{ id: "u-a", bindingSource: "auto" }],
    degreeLevel: "硕士",
    notes: "原备注",
    updatedAt: "2026-12-30T08:00:00.000Z"
  };
  h11.context.setRosterModal(true, autoRecord);
  assert.equal(h11.node("#roster-confirm-advisor-wrap").hidden, false);
  assert.equal(h11.node("#roster-confirm-advisor").checked, false);
  // Plain note edit (checkbox NOT checked) -> MUST omit advisorUserId and include expectedUpdatedAt!
  h11.node("#roster-notes").value = "只改备注";
  await h11.node("#roster-form").submit({ preventDefault() {}, submitter: { disabled: false, isConnected: true } });
  assert.equal(Object.hasOwn(rosterPayloads[0], "advisorUserId"), false);
  assert.equal(rosterPayloads[0].expectedUpdatedAt, "2026-12-30T08:00:00.000Z");
  // Explicit confirmation checkbox checked -> sends advisorUserId: "u-a" AND expectedUpdatedAt!
  h11.context.setRosterModal(true, autoRecord);
  h11.node("#roster-confirm-advisor").checked = true;
  await h11.node("#roster-form").submit({ preventDefault() {}, submitter: { disabled: false, isConnected: true } });
  assert.equal(rosterPayloads[1].advisorUserId, "u-a");
  assert.equal(rosterPayloads[1].expectedUpdatedAt, "2026-12-30T08:00:00.000Z");
  // Already explicit binding hides confirmation checkbox and omits unchanged advisorUserId
  h11.context.setRosterModal(true, { ...autoRecord, id: "r-exp", advisorUsers: [{ id: "u-a", bindingSource: "explicit" }] });
  assert.equal(h11.node("#roster-confirm-advisor-wrap").hidden, true);
  await h11.node("#roster-form").submit({ preventDefault() {}, submitter: { disabled: false, isConnected: true } });
  assert.equal(Object.hasOwn(rosterPayloads[2], "advisorUserId"), false);

  // 12) R14-P2-01 & R15-P2-03: Slow /update/status polling (>3s) MUST NOT self-cancel across 5 overlapping ticks,
  //     AND a stale /update/status from loadApplicationData() MUST NOT overwrite terminal state already received by polling!
  let intervalCb = null;
  let clearedInterval = 0;
  let pollResolves = [];
  let pollCount = 0;
  const h12 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-1", role: "developer", displayName: "开发者", username: "developer" },
    currentRole: "developer",
    updateStatusTimer: null,
    updateStatusEpoch: 5,
    updateStatusInFlight: false,
    updateStatus: { state: "queued" },
    auditPagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    renderUpdateCenter() {},
    apiRequest: (path) => {
      if (path === "/update/status") {
        pollCount += 1;
        return new Promise((resolve) => { pollResolves.push(resolve); });
      }
      if (path.startsWith("/audit-logs")) return Promise.resolve({ items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 } });
      return Promise.resolve([]);
    }
  });
  h12.context.window.setInterval = (fn) => { intervalCb = fn; return 42; };
  h12.context.window.clearInterval = () => { clearedInterval += 1; };
  h12.context.window.clearTimeout = () => {};
  h12.run(functionSource("stopUpdateStatusPolling"));
  h12.run(functionSource("startUpdateStatusPolling"));
  h12.run(functionSource("refreshUpdateStatus"));
  h12.run(functionSource("loadApplicationData"));
  h12.context.startUpdateStatusPolling();
  assert.equal(typeof intervalCb, "function");
  // Start a loadApplicationData() status request (#1, slow "running"), THEN trigger slow poll tick (#2, "succeeded"),
  // plus 4 extra interval ticks while poll #2 is still in flight -> ticks 3..6 are skipped without bumping epoch!
  await h12.context.loadApplicationData();
  const tick1 = intervalCb();
  for (let i = 0; i < 4; i += 1) await intervalCb();
  assert.equal(pollCount, 2);
  const epochAfterTick1 = h12.context.updateStatusEpoch;
  assert.equal(epochAfterTick1, 7);
  // Poll #2 resolves first with terminal "succeeded" -> accepted cleanly, polling interval cleared!
  pollResolves[1]({ state: "succeeded", targetVersion: "1.6.2" });
  await tick1;
  assert.equal(h12.context.updateStatus?.state, "succeeded");
  assert.equal(clearedInterval, 1);
  // Now earlier loadApplicationData() request (#1) resolves late with stale "running" -> MUST be discarded!
  pollResolves[0]({ state: "running", targetVersion: "1.6.2" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h12.context.updateStatus?.state, "succeeded");
  assert.equal(h12.context.updateStatusTimer, null);

  // 13) Final-audit P2-01: Cross-session late /update/status resolution MUST NOT release the new session's updateStatusInFlight lock!
  const crossResolves = [];
  let crossPollCount = 0;
  const h13 = harness({
    authEpoch: 1,
    currentUser: { id: "dev-old", role: "developer", displayName: "旧开发者", username: "dev_old" },
    currentRole: "developer",
    updateStatusTimer: null,
    updateStatusEpoch: 1,
    updateStatusInFlight: false,
    updateStatusInFlightToken: null,
    updateStatus: { state: "running" },
    renderUpdateCenter() {},
    resetStatistics() {},
    resetEquipmentBookingFilters() {},
    apiRequest: (path) => {
      if (path === "/update/status") {
        crossPollCount += 1;
        return new Promise((resolve) => { crossResolves.push(resolve); });
      }
      return Promise.resolve([]);
    }
  });
  h13.context.window.setInterval = () => 99;
  h13.context.window.clearInterval = () => {};
  h13.context.window.clearTimeout = () => {};
  h13.run(functionSource("stopUpdateStatusPolling"));
  h13.run(functionSource("startUpdateStatusPolling"));
  h13.run(functionSource("refreshUpdateStatus"));
  h13.run(functionSource("clearSensitiveSessionState"));

  // Old session starts poll #1
  const oldPollPromise = h13.context.refreshUpdateStatus();
  assert.equal(crossPollCount, 1);
  assert.equal(h13.context.updateStatusInFlight, true);
  // Old session logs out -> clears in-flight lock & bumps authEpoch
  h13.context.authEpoch += 1;
  h13.context.clearSensitiveSessionState();
  assert.equal(h13.context.updateStatusInFlight, false);
  // New developer logs in and starts poll #2
  h13.context.currentUser = { id: "dev-new", role: "developer", displayName: "新开发者", username: "dev_new" };
  h13.context.currentRole = "developer";
  const newPollPromise = h13.context.refreshUpdateStatus();
  assert.equal(crossPollCount, 2);
  assert.equal(h13.context.updateStatusInFlight, true);
  // Old session's poll #1 resolves late -> MUST NOT clear new session's lock OR overwrite updateStatus!
  crossResolves[0]({ state: "failed", message: "stale-old-session" });
  await oldPollPromise;
  assert.equal(h13.context.updateStatus, null);
  assert.equal(h13.context.updateStatusInFlight, true);
  // An overlapping poll attempt in new session MUST be skipped (still only 2 requests total!)
  await h13.context.refreshUpdateStatus();
  assert.equal(crossPollCount, 2);
  // Now new session's poll #2 resolves cleanly -> updates state and releases lock!
  crossResolves[1]({ state: "succeeded", targetVersion: "1.6.1" });
  await newPollPromise;
  assert.equal(h13.context.updateStatus?.state, "succeeded");
  assert.equal(h13.context.updateStatusInFlight, false);
  assert.equal(h13.context.updateStatusInFlightToken, null);
});
