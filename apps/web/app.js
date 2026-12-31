// The classroom mounts this same application against an isolated document and data adapter.
// Production uses the normal browser environment; tutorial mode never falls back to HTTP.
function mountLabApplication(document, options = {}) {
const tutorial = options.tutorial === true;
if (tutorial && typeof options.request !== "function") throw new TypeError("Tutorial mode requires an in-memory request adapter");
const requestAdapter = options.request;
const browserWindow = document.defaultView;
let disposed = false;
const tutorialTimeouts = new Set();
const tutorialIntervals = new Set();
const tutorialFrames = new Set();
const tutorialStorage = new Map();
// Run tutorial callbacks in the trusted host; child CSP prohibits its own scripts.
const tutorialWindow = tutorial ? {
  setTimeout(callback, delay, ...args) {
    if (disposed) return null;
    const id = globalThis.setTimeout(() => {
      tutorialTimeouts.delete(id);
      if (!disposed) callback(...args);
    }, delay);
    tutorialTimeouts.add(id);
    return id;
  },
  clearTimeout(id) { tutorialTimeouts.delete(id); globalThis.clearTimeout(id); },
  setInterval(callback, delay, ...args) {
    if (disposed) return null;
    const id = globalThis.setInterval(() => { if (!disposed) callback(...args); }, delay);
    tutorialIntervals.add(id);
    return id;
  },
  clearInterval(id) { tutorialIntervals.delete(id); globalThis.clearInterval(id); },
  requestAnimationFrame(callback) {
    if (disposed) return null;
    const id = globalThis.requestAnimationFrame((time) => {
      tutorialFrames.delete(id);
      if (!disposed) callback(time);
    });
    tutorialFrames.add(id);
    return id;
  },
  cancelAnimationFrame(id) { tutorialFrames.delete(id); globalThis.cancelAnimationFrame(id); },
  confirm(message) { return !disposed && (options.confirm ? Boolean(options.confirm(message)) : true); }
} : null;
const window = tutorial ? new Proxy(browserWindow, {
  get(target, key) {
    if (Object.hasOwn(tutorialWindow, key)) return tutorialWindow[key];
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }
}) : browserWindow;
const HTMLElement = browserWindow.HTMLElement;
const localStorage = tutorial ? {
  getItem(key) { return tutorialStorage.get(String(key)) ?? null; },
  setItem(key, value) { tutorialStorage.set(String(key), String(value)); },
  removeItem(key) { tutorialStorage.delete(String(key)); }
} : {
  getItem(key) { return browserWindow.localStorage.getItem(key); },
  setItem(key, value) { browserWindow.localStorage.setItem(key, value); },
  removeItem(key) { browserWindow.localStorage.removeItem(key); }
};
const navigator = tutorial ? { clipboard: { async writeText() { throw new Error("演示中不访问剪贴板"); } } } : browserWindow.navigator;
const fetch = tutorial
  ? async () => { throw new Error("演示中不发送网络请求"); }
  : browserWindow.fetch.bind(browserWindow);
const statusClasses = { available: "status-available", maintenance: "status-maintenance", disabled: "status-disabled", retired: "status-retired" };
const statusLabels = { available: "可用", maintenance: "维修中", disabled: "已停用", retired: "已报废" };
const reservationStatusLabels = { approved: "未开始", in_use: "使用中", completed: "已完成", cancelled: "已取消" };
const viewMap = { cockpit: "cockpit-view", overview: "overview-view", "equipment-booking": "equipment-booking-view", attendance: "attendance-view", equipment: "equipment-view", calendar: "calendar-view-page", "my-reservations": "my-reservations-view", "meeting-rooms": "meeting-rooms-view", maintenance: "maintenance-view", records: "records-view", members: "members-view", audit: "audit-view", update: "update-view" };
const viewLabels = { cockpit: "运行统计", overview: "日常工作台", "equipment-booking": "设备预约", attendance: "考勤统计", equipment: "设备台账", calendar: "预约日历", "my-reservations": "我的预约", "meeting-rooms": "会议室预约", maintenance: "维修与保养", records: "采购记录", members: "成员与权限", audit: "操作审计", update: "系统升级" };
const roleDefinitions = {
  developer: { label: "开发者权限", avatar: "D", views: ["cockpit", "overview", "equipment-booking", "attendance", "calendar", "my-reservations", "meeting-rooms", "equipment", "maintenance", "records", "members", "audit", "update"], guideSections: ["practice", "start", "equipment", "reservation", "records", "statistics", "access", "upgrade", "faq"] },
  admin: { label: "系统管理员", avatar: "管", views: ["cockpit", "overview", "equipment-booking", "attendance", "calendar", "my-reservations", "meeting-rooms", "equipment", "maintenance", "records", "members", "audit"], guideSections: ["practice", "start", "equipment", "reservation", "records", "statistics", "access", "faq"] },
  member: { label: "普通用户", avatar: "用", views: ["cockpit", "overview", "equipment-booking", "attendance", "calendar", "my-reservations", "meeting-rooms", "equipment", "maintenance", "records"], guideSections: ["practice", "start", "equipment", "reservation", "records", "statistics", "faq"] }
};
const roleGuideContent = {
  developer: `<p class="guide-eyebrow">DEVELOPER VIEW</p><h3>开发者工作指南</h3><p class="guide-lead">开发者负责版本发布、升级验证、权限边界检查和高风险数据操作。日常使用建议遵循“先检查、再备份、后操作”的顺序。</p><div class="guide-status-list"><div><span class="pill-dot green"></span><strong>日常巡检</strong><p>登录后默认进入运行统计，结合日常工作台、考勤数据、系统升级状态和操作审计，确认 API 与页面数据正常。</p></div><div><span class="pill-dot orange"></span><strong>模拟视图</strong><p>左下角角色切换只改变界面展示，不会改变真实服务端权限；测试完成后切回开发者视图。</p></div><div><span class="pill-dot blue"></span><strong>升级纪律</strong><p>正式发布前必须通过测试；升级前确认备份成功，升级后检查 API、Web、数据库和定时任务。</p></div></div><ol class="guide-steps"><li><span>1</span><div><strong>检查系统状态</strong><p>查看运行统计、日常工作台、考勤统计、操作审计和系统升级页；发现网络错误时先刷新，不要连续重复提交。</p></div></li><li><span>2</span><div><strong>验证业务变更</strong><p>新增或编辑实验室、设备、会议室、考勤名单和成员后，检查下拉选项、统计报表与审计记录是否同步。</p></div></li><li><span>3</span><div><strong>执行版本升级</strong><p>在系统升级页检查稳定版，阅读版本说明后点击升级；若升级服务不可用，使用页面提供的手动命令。</p></div></li><li><span>4</span><div><strong>保留回滚证据</strong><p>记录升级版本、时间、数据库快照和上一 release 路径；数据恢复与代码回滚分开处理。</p></div></li></ol><div class="guide-note warning"><strong>高风险操作</strong><p>强制删除设备、删除考勤导入批次、重置密码、修改成员角色和停用实验室前，先核对对象、关联记录和备份状态。</p></div><div class="guide-actions"><button class="secondary-button guide-view-link" data-target-view="update" type="button">打开系统升级</button><button class="primary-button guide-view-link" data-target-view="audit" type="button">查看操作审计 <span>→</span></button></div>`,
  admin: `<p class="guide-eyebrow">ADMIN VIEW</p><h3>系统管理员工作指南</h3><p class="guide-lead">系统管理员负责日常资源、考勤数据与成员维护，不负责发布代码。所有修改都会写入操作审计，建议按业务流程逐项核对。</p><div class="guide-status-list"><div><span class="pill-dot green"></span><strong>资源与考勤维护</strong><p>维护实验室、空间、设备、会议室、维修保养、采购记录，以及学生与导师考勤名单和 3楼/4楼门禁记录导入。</p></div><div><span class="pill-dot blue"></span><strong>成员维护</strong><p>创建成员、分配实验室、调整普通用户与管理员角色、重置其他成员密码。</p></div><div><span class="pill-dot orange"></span><strong>变更留痕</strong><p>完成批量或重要修改后，进入操作审计确认记录已经生成。</p></div></div><ol class="guide-steps"><li><span>1</span><div><strong>先维护空间</strong><p>在实验室与空间中确认名称、编号、别名、排序和启用状态，再新增设备或成员。</p></div></li><li><span>2</span><div><strong>再维护资源与考勤</strong><p>新增设备时填写唯一资产编号；名单一次导入永久保存，每月在「考勤统计」通过双框导入 3楼/4楼门禁记录，核对总表与各导师分表。</p></div></li><li><span>3</span><div><strong>最后维护账号</strong><p>新账号使用初始密码首次登录后必须改密；临时密码只通过受控渠道交付。</p></div></li><li><span>4</span><div><strong>完成后核对</strong><p>刷新台账、统计分析、成员和日历，检查关联实验室名称与考勤数据是否正确。</p></div></li></ol><div class="guide-note warning"><strong>删除与重置</strong><p>含历史记录的设备只有在确认关联数量和备份状态后才执行强制删除；密码重置会使旧会话失效。</p></div><div class="guide-actions"><button class="secondary-button guide-view-link" data-target-view="members" type="button">维护成员与空间</button><button class="primary-button guide-view-link" data-target-view="attendance" type="button">查看考勤统计 <span>→</span></button></div>`,
  member: `<p class="guide-eyebrow">MEMBER VIEW</p><h3>普通用户工作指南</h3><p class="guide-lead">普通用户可以预约设备与会议室、查看运行统计与本人名下学生考勤分表、录入业务记录。提交前请认真核对时间、用途、实验室和设备编号。</p><div class="guide-status-list"><div><span class="pill-dot green"></span><strong>可以做什么</strong><p>在「设备预约」「会议室预约」发起预约，查看「运行统计」全室总览，在「考勤统计」查看并导出本人名下学生的考勤分表，新增设备、维修保养和采购记录，取消本人未开始预约。</p></div><div><span class="pill-dot orange"></span><strong>需要联系管理员</strong><p>忘记密码、账号信息错误、实验室分配、考勤名单变动或门禁记录导入、以及预约冲突协调。</p></div></div><ol class="guide-steps"><li><span>1</span><div><strong>登录并改密</strong><p>首次登录或密码重置后先设置新密码，离开公共电脑前点击退出。</p></div></li><li><span>2</span><div><strong>查询与预约资源</strong><p>在日常工作台查看当天安排；在左侧「设备预约」「会议室预约」直接选资源预约；在「设备台账」检索详细参数。</p></div></li><li><span>3</span><div><strong>查看统计与本人考勤分表</strong><p>在「运行统计」查看全室宏观运行情况；在「考勤统计」查看本人名下学生到岗汇总、逐日矩阵并导出 CSV 或 PDF。</p></div></li><li><span>4</span><div><strong>补全业务记录</strong><p>维修、保养和采购记录应写清日期、费用、供应商和处理说明，便于后续追溯。</p></div></li></ol><div class="guide-note"><strong>预约已生效</strong><p>提交成功后预约立即生效。预约开始前可以取消本人预约，开始后请联系管理员协调。</p></div><div class="guide-actions"><button class="secondary-button guide-view-link" data-target-view="equipment-booking" type="button">打开设备预约</button><button class="primary-button guide-view-link" data-target-view="attendance" type="button">查看考勤统计 <span>→</span></button></div>`
}
let currentDate = localDate(new Date());

let equipment = [];
let reservations = [];
let meetingRooms = [];
let roomReservations = [];
let maintenanceRecords = [];
let procurementRecords = [];
let laboratories = [];
let users = [];
let myReservations = [];
let auditLogs = [];
let auditPagination = { page: 1, pageSize: 20, total: 0, totalPages: 1 };
let activeMyReservationFilter = "all";
let currentUser = null;
let authEpoch = 0;
const logoutStorageKey = "lab-resource-logout-pending";
let logoutPending = readPendingLogout();
let logoutRequest = null;
const pendingAuthRequests = new Set();
let greetingRefreshTimer = null;
let activeFilter = "all";
let activeEquipBookingFilter = "all";
let drawerEquipment = null;
let currentRole = "developer";
let managerDataLoadedRole = null;
let applicationDataLoadId = 0;
let updateStatusEpoch = 0;
let updateStatusInFlight = false;
let updateStatusInFlightToken = null;
let displayedWeekStart = startOfWeek(new Date(`${currentDate}T12:00:00`));
let displayedMonth = new Date(new Date(`${currentDate}T12:00:00`).getFullYear(), new Date(`${currentDate}T12:00:00`).getMonth(), 1, 12);
let selectedMonthDate = currentDate;
let reservationKind = "equipment";
let calendarMode = "overview";
let calendarResourceFilter = "all";
let selectedCalendarResourceKey = "";
let expandedCalendarDate = "";
let updateInfo = null;
let updateStatus = null;
let updateStatusTimer = null;
let statsRequestId = 0;
let cockpitSummary = null;
let cockpitRange = "30d";
let cockpitLabId = "";
let cockpitTheme = readStoredStatsTheme();
let cockpitResizeObserver = null;
let cockpitChartFrame = null;
let attendanceSummary = null;
let attendanceReport = null;
let attendanceRoster = [];
let attendanceImports = [];
let attendanceEvents = [];
let attendanceEventsPagination = { page: 1, pageSize: 20, total: 0, totalPages: 1 };
let activeAttendanceTab = "report";
let selectedAttendanceAdvisor = "";
let activeAttendanceCategory = "";
let editingRoster = null;
let editingRosterInitial = null;
const attendanceDoorConfigs = [
  { key: "3f", label: "3楼门禁" },
  { key: "4f", label: "4楼门禁" }
];
const selectedAttendanceDoorFiles = { "3f": null, "4f": null };
let selectedRosterFile = null;
let attendanceUploadTaskId = 0;
let attendanceUploadAbort = null;
let attendanceUploadInFlight = false;
let rosterUploadTaskId = 0;
let rosterUploadAbort = null;
let rosterUploadInFlight = false;
let auditRequestId = 0;
let reservationRefreshId = 0;
let resetPasswordRequestId = 0;
let reservationStatusTimer = null;
const buttonLockOwners = new WeakMap();

const table = document.querySelector("#equipment-table");
const searchInput = document.querySelector("#equipment-search");
const modal = document.querySelector("#reservation-modal");
const equipmentModal = document.querySelector("#equipment-modal");
const editEquipmentModal = document.querySelector("#edit-equipment-modal");
const maintenanceModal = document.querySelector("#maintenance-modal");
const procurementModal = document.querySelector("#procurement-modal");
const memberModal = document.querySelector("#member-modal");
const editMemberModal = document.querySelector("#edit-member-modal");
const resetPasswordModal = document.querySelector("#reset-password-modal");
const selfPasswordModal = document.querySelector("#self-password-modal");
const meetingRoomModal = document.querySelector("#meeting-room-modal");
const laboratoryModal = document.querySelector("#laboratory-modal");
const attendanceImportModal = document.querySelector("#attendance-import-modal");
const rosterModal = document.querySelector("#roster-modal");
const rosterImportModal = document.querySelector("#roster-import-modal");
const drawer = document.querySelector("#equipment-drawer");
const guideModal = document.querySelector("#guide-modal");
const guidePracticeFrame = document.querySelector("#guide-practice-frame");
let guidePracticeAbort = null;
let guidePracticeRole = null;
let guidePracticeLoadTimer = null;
let guidePracticeCleanup = null;
const notificationButton = document.querySelector(".notification-button");
const notificationPanel = document.querySelector("#notification-panel");
const notificationDot = document.querySelector("#notification-dot");
const guideTabs = [...document.querySelectorAll(".guide-tab")];
const roleMenu = document.querySelector("#role-menu");
const roleSwitcher = document.querySelector("#role-switcher-trigger");
const authScreen = document.querySelector("#auth-screen");
const passwordChangeScreen = document.querySelector("#password-change-screen");
let editingUser = null;
let resettingUser = null;
let editingEquipment = null;
let editingMeetingRoom = null;
let editingLaboratory = null;
const dialogReturnFocus = new WeakMap();

notificationButton.addEventListener("click", (event) => {
  event.stopPropagation();
  const open = notificationPanel.hidden;
  notificationPanel.hidden = !open;
  notificationButton.setAttribute("aria-expanded", String(open));
});
document.querySelector(".notification-close").addEventListener("click", (event) => {
  event.stopPropagation();
  notificationPanel.hidden = true;
  notificationButton.setAttribute("aria-expanded", "false");
});
document.addEventListener("click", (event) => {
  if (event.target.closest(".notification-wrap")) return;
  notificationPanel.hidden = true;
  notificationButton.setAttribute("aria-expanded", "false");
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || notificationPanel.hidden) return;
  notificationPanel.hidden = true;
  notificationButton.setAttribute("aria-expanded", "false");
  notificationButton.focus();
});

function localDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function greetingForHour(hour) {
  if (hour < 5) return "夜深了";
  if (hour < 11) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

function nextGreetingBoundary(date) {
  const next = new Date(date);
  const boundaryHour = [5, 11, 14, 18, 24].find((hour) => hour > date.getHours());
  if (boundaryHour === 24) {
    next.setDate(next.getDate() + 1);
    next.setHours(0, 0, 0, 0);
  } else {
    next.setHours(boundaryHour, 0, 0, 0);
  }
  return next;
}

function updatePageGreeting(date = new Date()) {
  if (!currentUser) return;
  document.querySelector("#page-title").innerHTML = `${greetingForHour(date.getHours())}，${escapeHtml(currentUser.displayName)} <span>✦</span>`;
}

function stopReservationStatusRefresh() {
  if (reservationStatusTimer === null) return;
  window.clearInterval(reservationStatusTimer);
  reservationStatusTimer = null;
}

function startReservationStatusRefresh() {
  if (disposed || tutorial) return;
  stopReservationStatusRefresh();
  reservationStatusTimer = window.setInterval(() => {
    if (disposed || !currentUser || logoutPending) return;
    renderUpcoming();
    renderStats();
    renderNotifications();
    renderEquipmentBooking();
    renderMeetingRooms();
    renderMyReservations();
    renderFullCalendar();
    if (drawerEquipment && drawer?.classList.contains("open")) {
      renderEquipmentActivity(drawerEquipment.id);
    }
  }, 60_000);
}

function stopGreetingRefresh() {
  if (greetingRefreshTimer === null) return;
  window.clearTimeout(greetingRefreshTimer);
  greetingRefreshTimer = null;
}

function scheduleGreetingRefresh() {
  if (disposed) return;
  stopGreetingRefresh();
  const now = new Date();
  updatePageGreeting(now);
  if (localDate(now) !== currentDate) {
    currentDate = localDate(now);
    updateDateLabels({ initializeForms: false });
    renderUpcoming();
    renderStats();
    renderNotifications();
  }
  const delay = Math.max(1000, nextGreetingBoundary(now).getTime() - now.getTime() + 100);
  greetingRefreshTimer = window.setTimeout(scheduleGreetingRefresh, delay);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
}

function readStoredRole() {
  try {
    const role = localStorage.getItem("lab-resource-view-role");
    return roleDefinitions[role] ? role : "developer";
  } catch {
    return "developer";
  }
}

function readStoredStatsTheme() {
  try {
    return localStorage.getItem("lab-resource-stats-theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function applyStatsTheme(theme) {
  cockpitTheme = theme === "dark" ? "dark" : "light";
  document.body.classList.toggle("cockpit-dark", cockpitTheme === "dark");
  try { guidePracticeFrame?.contentDocument?.body?.classList?.toggle("cockpit-dark", cockpitTheme === "dark"); } catch {}
  try { localStorage.setItem("lab-resource-stats-theme", cockpitTheme); } catch {}
  document.querySelectorAll("[data-cockpit-theme]").forEach((btn) => {
    const active = btn.dataset.cockpitTheme === cockpitTheme;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

async function apiRequest(path, options = {}) {
  const changesSession = options.method === "POST" && ["/auth/login", "/auth/change-password"].includes(path);
  if (!changesSession) return performApiRequest(path, options);
  if (logoutPending || readPendingLogout()) throw new Error("请先完成退出，再登录或修改密码");
  const request = performApiRequest(path, options);
  pendingAuthRequests.add(request);
  try { return await request; }
  finally { pendingAuthRequests.delete(request); }
}

function lockActionButton(button) {
  if (!button) return null;
  const token = Symbol("button-lock");
  buttonLockOwners.set(button, token);
  button.disabled = true;
  return token;
}

function unlockActionButton(button, token, forceDisabled = false) {
  if (!button || button.isConnected === false) return;
  if (token && buttonLockOwners.get(button) !== token) return;
  buttonLockOwners.delete(button);
  button.disabled = Boolean(forceDisabled);
}

function releaseActionButton(button) {
  if (!button) return;
  buttonLockOwners.delete(button);
  button.disabled = false;
}

function captureSessionContext(requireManager = false) {
  return {
    epoch: authEpoch,
    userId: currentUser?.id || null,
    requireManager
  };
}

function isSessionCurrent(ctx) {
  if (disposed || logoutPending || !currentUser) return false;
  if (ctx.epoch !== authEpoch || !ctx.userId || currentUser.id !== ctx.userId) return false;
  if (ctx.requireManager && !["developer", "admin"].includes(currentRole)) return false;
  return true;
}

async function performApiRequest(path, options = {}) {
  if (disposed) throw new DOMException("Application disposed", "AbortError");
  const requestEpoch = authEpoch;
  const requestUserId = currentUser?.id || null;
  if (tutorial) {
    const data = await requestAdapter(path, options);
    if (disposed) throw new DOMException("Application disposed", "AbortError");
    return data;
  }
  const { signal = AbortSignal.timeout(15_000), headers = {}, ...requestOptions } = options;
  let response;
  try {
    response = await fetch(`/api${path}`, {
      ...requestOptions,
      signal,
      credentials: "same-origin",
      headers: { Accept: "application/json", ...(requestOptions.body ? { "Content-Type": "application/json" } : {}), ...headers }
    });
  } catch (error) {
    if (error?.name === "TimeoutError") throw new Error("请求超时，请稍后重试");
    if (error?.name === "AbortError") throw new Error("请求已取消");
    throw new Error("网络连接异常，请稍后重试");
  }
  if (response.status === 413) {
    const error = new Error("上传文件体积超出服务器限制（当前最大支持 10 MB），请确认文件大小或检查反向代理上传限制");
    error.code = "PAYLOAD_TOO_LARGE";
    error.status = 413;
    throw error;
  }
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) throw new Error("服务器返回异常响应，请稍后重试");
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("服务器返回异常响应，请稍后重试");
  }
  if (!response.ok) {
    const errorCode = payload.error?.code;
    const isSessionAuthFailure = path === "/auth/change-password"
      ? ["SESSION_EXPIRED", "AUTH_REQUIRED"].includes(errorCode)
      : !["/auth/login", "/auth/me", "/auth/logout"].includes(path);
    if (
      response.status === 401 &&
      currentUser &&
      !logoutPending &&
      requestEpoch === authEpoch &&
      requestUserId &&
      currentUser.id === requestUserId &&
      isSessionAuthFailure
    ) {
      if (typeof showLogin === "function") showLogin("登录会话已失效，请重新登录");
    }
    const error = new Error(payload.error?.message || "请求处理失败");
    error.code = errorCode;
    error.status = response.status;
    error.details = payload.error?.details;
    throw error;
  }
  return payload.data;
}

function equipmentRow(item, detailed = false) {
  const id = escapeHtml(item.id);
  const name = escapeHtml(item.name);
  const code = escapeHtml(item.code);
  const lab = escapeHtml(item.lab);
  const owner = escapeHtml(item.owner);
  const label = escapeHtml(item.label || statusLabels[item.status]);
  const icon = escapeHtml(item.icon);
  const thumb = escapeHtml(item.thumb);
  const metric = escapeHtml(item.metric);
  const updated = escapeHtml(formatUpdatedAt(item.updatedAt));
  if (detailed) return `<tr data-equipment-id="${id}"><td><div class="equipment-name"><span class="equipment-thumb ${thumb}">${icon}</span><span>${name}<small>${code}</small></span></div></td><td class="metric-cell">${metric}</td><td>${lab}</td><td>${owner}</td><td><span class="status-badge ${statusClasses[item.status]}">${label}</span></td><td class="updated-cell">${updated}</td><td><button class="icon-button row-action directory-row-action" aria-label="查看 ${name}" type="button">•••</button></td></tr>`;
  return `<tr data-equipment-id="${id}"><td><div class="equipment-name"><span class="equipment-thumb ${thumb}">${icon}</span><span>${name}<small>${code}</small></span></div></td><td>${lab}</td><td>${owner}</td><td><span class="status-badge ${statusClasses[item.status]}">${label}</span></td><td><button class="icon-button row-action" aria-label="查看 ${name}" type="button">•••</button></td></tr>`;
}

function renderEquipment() {
  const query = searchInput.value.trim().toLowerCase();
  const filtered = equipment.filter((item) => {
    const matchesFilter = activeFilter === "all" || item.status === activeFilter;
    const matchesQuery = [item.name, item.code, item.lab, item.owner].some((value) => value.toLowerCase().includes(query));
    return matchesFilter && matchesQuery;
  }).slice(0, 4);
  table.innerHTML = filtered.length ? filtered.map((item) => equipmentRow(item)).join("") : `<tr><td colspan="5" class="empty-row">${equipment.length ? "没有找到匹配的设备" : "尚未录入设备"}</td></tr>`;
  document.querySelectorAll("#equipment-table .row-action").forEach((button) => button.addEventListener("click", () => openEquipmentDetail(button.closest("tr").dataset.equipmentId)));
}

function renderDirectory() {
  const filtered = filteredDirectoryEquipment();
  document.querySelector("#equipment-directory").innerHTML = filtered.length ? filtered.map((item) => equipmentRow(item, true)).join("") : `<tr><td colspan="7" class="empty-row">${equipment.length ? "没有找到符合当前条件的设备" : "尚未录入设备"}</td></tr>`;
  document.querySelectorAll(".directory-row-action").forEach((button) => button.addEventListener("click", () => openEquipmentDetail(button.closest("tr").dataset.equipmentId)));
  document.querySelector(".table-pagination > span").textContent = filtered.length
    ? `显示 ${filtered.length} / 共 ${equipment.length} 台设备`
    : `显示 0 / 共 ${equipment.length} 台设备`;
}

function filteredDirectoryEquipment() {
  const query = document.querySelector("#directory-search").value.trim().toLowerCase();
  const laboratory = document.querySelector("#directory-laboratory-filter").value;
  const status = document.querySelector("#directory-status-filter").value;
  const sort = document.querySelector("#directory-sort").value;
  const filtered = equipment.filter((item) => {
    const matchesQuery = [item.name, item.code, item.metric, item.lab, item.owner]
      .some((value) => String(value ?? "").toLowerCase().includes(query));
    const matchesLaboratory = laboratory === "all" || item.lab === laboratory;
    const matchesStatus = status === "all" || item.status === status;
    return matchesQuery && matchesLaboratory && matchesStatus;
  });
  return filtered.sort((left, right) => {
    if (sort === "created-asc") return String(left.createdAt || "").localeCompare(String(right.createdAt || ""));
    if (sort === "name-asc") return left.name.localeCompare(right.name, "zh-CN");
    return String(right.updatedAt || "").localeCompare(String(left.updatedAt || ""));
  });
}

function csvCell(value) {
  const raw = String(value ?? "");
  const safe = /^[\t\r ]*[=+@-]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

function exportEquipmentDirectory() {
  if (tutorial) { showToast("演示中不导出真实文件"); return; }
  const rows = filteredDirectoryEquipment();
  if (!rows.length) {
    showToast("当前筛选条件下没有可导出的设备");
    return;
  }
  const header = ["设备名称", "资产编号", "性能指标", "所在实验室", "保管人", "状态", "更新时间"];
  const csv = [
    header,
    ...rows.map((item) => [item.name, item.code, item.metric, item.lab, item.owner, item.label || statusLabels[item.status], item.updatedAt || ""])
  ].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `设备清单-${currentDate}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  showToast(`已导出 ${rows.length} 台设备`);
}

function todaySchedule(now = Date.now()) {
  const items = allReservations().filter((item) => item.date === currentDate && !["cancelled", "rejected"].includes(item.status));
  const remaining = items.filter((item) => item.status !== "completed" && reservationEndMs(item) > now)
    .sort((a, b) => a.start.localeCompare(b.start));
  return { items, remaining };
}

function renderUpcoming() {
  const todayReservations = todaySchedule().remaining;
  document.querySelector("#upcoming-list").innerHTML = todayReservations.length
    ? todayReservations.map((item) => `<div class="upcoming-item"><div class="upcoming-time"><strong>${escapeHtml(item.start)}</strong>${escapeHtml(item.end)}</div><div class="upcoming-line"></div><div class="upcoming-info"><strong>${escapeHtml(item.resourceName)}</strong><span>${escapeHtml(item.requesterName)} · ${escapeHtml(item.resourceTypeLabel)} · ${reservationStatusBadge(effectiveReservationStatus(item))}</span></div>${canCancelReservation(item) ? `<button class="text-button cancel-reservation" data-reservation-id="${escapeHtml(item.id)}" data-reservation-type="${item.resourceType}" type="button">取消预约</button>` : ""}</div>`).join("")
    : `<div class="upcoming-empty"><span aria-hidden="true">◷</span><strong>今天没有未结束的预约</strong><small>新预约提交后会显示在这里</small></div>`;
  document.querySelectorAll(".cancel-reservation").forEach((button) => button.addEventListener("click", () => cancelReservation(button.dataset.reservationId, button.dataset.reservationType)));
}

function allReservations() {
  return [
    ...reservations.map((item) => ({ ...item, resourceType: "equipment", resourceTypeLabel: "设备", resourceName: item.equipmentName })),
    ...roomReservations.map((item) => ({ ...item, resourceType: "room", resourceTypeLabel: "会议室", resourceName: item.meetingRoomName }))
  ];
}

function reservationStartMs(reservation) {
  const parsed = Date.parse(reservation.startAt || `${reservation.date}T${reservation.start}:00+08:00`);
  return Number.isFinite(parsed) ? parsed : 0;
}

function effectiveReservationStatus(reservation, now = Date.now()) {
  if (!reservation || ["cancelled", "completed"].includes(reservation.status)) return reservation?.status || "approved";
  const start = reservationStartMs(reservation);
  const end = reservationEndMs(reservation);
  if (end && end <= now) return "completed";
  if (start && start <= now) return "in_use";
  return reservation.status;
}

function canCancelReservation(reservation) {
  const canManage = currentRole === "developer" || reservation.requesterUserId === currentUser?.id;
  const liveStatus = effectiveReservationStatus(reservation);
  return canManage && liveStatus === "approved" && reservationStartMs(reservation) > Date.now();
}

function reservationStatusBadge(status) {
  return `<em class="reservation-status reservation-${escapeHtml(status)}">${escapeHtml(reservationStatusLabels[status] || status)}</em>`;
}

function reservationEndMs(reservation) {
  const parsed = Date.parse(reservation.endAt || `${reservation.date}T${reservation.end}:00+08:00`);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatUpdatedAt(value) {
  const timestamp = Date.parse(value || "");
  if (!Number.isFinite(timestamp)) return "时间未知";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(timestamp));
}

async function cancelReservation(id, type = "equipment") {
  const ctx = captureSessionContext();
  const button = document.querySelector(`[data-reservation-id="${CSS.escape(id)}"]`);
  const btnToken = lockActionButton(button);
  try {
    const path = type === "room" ? `/room-reservations/${encodeURIComponent(id)}/cancel` : `/reservations/${encodeURIComponent(id)}/cancel`;
    const cancelled = await apiRequest(path, { method: "PATCH" });
    if (!isSessionCurrent(ctx)) return;
    const collection = type === "room" ? roomReservations : reservations;
    const index = collection.findIndex((item) => item.id === id);
    if (index >= 0) collection[index] = cancelled;
    renderUpcoming();
    renderFullCalendar();
    renderStats();
    renderNotifications();
    renderMeetingRooms();
    renderEquipmentBooking();
    if (drawerEquipment?.id && type === "equipment") renderEquipmentActivity(drawerEquipment.id);
    const mine = myReservations.findIndex((item) => item.id === id && myReservationType(item) === type);
    if (mine >= 0) myReservations[mine] = { ...myReservations[mine], ...cancelled };
    renderMyReservations();
    await refreshAfterMutation("预约已取消", refreshReservationViews);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "取消预约失败", "error");
  } finally {
    unlockActionButton(button, btnToken);
  }
}

function myReservationType(item) {
  return item.kind === "room" || item.resourceType === "meeting_room" || item.resourceType === "room" ? "room" : "equipment";
}

function myReservationResourceKey(item) {
  return `${myReservationType(item)}:${item.resourceId}`;
}

function renderMyReservations() {
  const list = document.querySelector("#my-reservations-list");
  const summary = document.querySelector("#my-reservations-summary");
  if (!list || !summary) return;
  const filtered = myReservations
    .filter((item) => activeMyReservationFilter === "all" || effectiveReservationStatus(item) === activeMyReservationFilter)
    .sort((left, right) => `${right.date || ""}${right.start || ""}`.localeCompare(`${left.date || ""}${left.start || ""}`));
  summary.textContent = myReservations.length ? `共 ${myReservations.length} 项预约，显示 ${filtered.length} 项` : "当前没有预约记录";
  list.innerHTML = filtered.length
    ? filtered.map((item) => {
      const type = myReservationType(item);
      const typeLabel = type === "room" ? "会议室" : "设备";
      const liveStatus = effectiveReservationStatus(item);
      const canCancel = canCancelReservation({ ...item, resourceType: type });
      return `<article class="my-reservation-row"><div class="my-reservation-date"><strong>${escapeHtml(item.date || "日期未知")}</strong><span>${escapeHtml(`${item.start || "--:--"} - ${item.end || "--:--"}`)}</span></div><div class="my-reservation-main"><span class="my-reservation-type">${escapeHtml(typeLabel)}</span><strong>${escapeHtml(item.resourceName || "未命名资源")}</strong><small>${escapeHtml(item.resourceCode || "无编号")} · ${escapeHtml(item.people || 1)} 人 · ${escapeHtml(item.purpose || "未填写用途")}</small></div><div class="my-reservation-status">${reservationStatusBadge(liveStatus)}</div><div class="my-reservation-actions"><button class="text-button" data-my-reservation-calendar="${escapeHtml(myReservationResourceKey(item))}" data-my-reservation-date="${escapeHtml(item.date || "")}" type="button">查看日历</button>${canCancel ? `<button class="text-button my-reservation-cancel" data-reservation-id="${escapeHtml(item.id)}" data-reservation-type="${escapeHtml(type)}" type="button">取消预约</button>` : ""}</div></article>`;
    }).join("")
    : `<div class="empty-state"><strong>没有匹配的预约</strong><span>调整状态筛选，或从设备、会议室页面创建预约。</span></div>`;
  list.querySelectorAll("[data-my-reservation-calendar]").forEach((button) => button.addEventListener("click", () => {
    selectedCalendarResourceKey = button.dataset.myReservationCalendar;
    if (button.dataset.myReservationDate) displayedWeekStart = startOfWeek(new Date(`${button.dataset.myReservationDate}T12:00:00`));
    expandedCalendarDate = "";
    updateCalendarLabels();
    setCalendarMode("resource");
    document.querySelector('[data-view="calendar"]').click();
  }));
  list.querySelectorAll(".my-reservation-cancel").forEach((button) => button.addEventListener("click", () => cancelReservation(button.dataset.reservationId, button.dataset.reservationType)));
}

function auditActionLabel(action) {
  const labels = { create: "新建", update: "更新", status_update: "更新状态", delete: "删除", force_delete: "强制删除", cancel: "取消预约", password_reset: "重置密码", password_change: "修改密码", import: "导入数据", import_delete: "删除批次" };
  const operation = String(action || "").split(".").at(-1);
  return labels[operation] || operation || "操作";
}

function auditEntityLabel(entityType) {
  return { equipment: "设备", user: "成员", reservation: "设备预约", room_reservation: "会议室预约", laboratory: "实验室", maintenance_record: "维修保养", procurement_record: "采购记录", attendance_import: "考勤导入", attendance_roster: "考勤名单" }[entityType] || entityType || "业务对象";
}

function auditSummaryText(summary) {
  if (!summary || typeof summary !== "object") return summary ? String(summary) : "";
  const parts = [];
  const equipmentItem = summary.equipmentId ? equipment.find((item) => item.id === summary.equipmentId) : null;
  const roomItem = summary.meetingRoomId ? meetingRooms.find((item) => item.id === summary.meetingRoomId) : null;
  const auditStatuses = { ...statusLabels, ...reservationStatusLabels, open: "待处理", in_progress: "处理中", pending: "待验收", accepted: "已验收", rejected: "验收未通过", normal: "运行正常", attention: "需关注", resolved: "已办结" };
  const statusText = (status) => auditStatuses[status] || status;
  const fieldLabels = { username: "用户名", displayName: "姓名", role: "权限", laboratoryId: "实验室", name: "名称", code: "编号", metric: "性能指标", lab: "实验室", owner: "保管人", status: "状态", alias: "别名", sortOrder: "排序", active: "启用状态" };

  if (summary.name) parts.push(summary.name);
  if (summary.title) parts.push(summary.title);
  if (summary.fileName) parts.push(summary.fileName);
  if (summary.laboratoryName) parts.push(summary.laboratoryName);
  if (summary.code) parts.push(summary.code);
  if (summary.displayName) parts.push(summary.displayName);
  if (summary.username) parts.push(`@${summary.username}`);
  if (equipmentItem) parts.push(equipmentItem.name);
  else if (summary.equipmentId) parts.push(`设备 ${String(summary.equipmentId).slice(0, 8)}`);
  if (roomItem) parts.push(roomItem.name);
  else if (summary.meetingRoomId) parts.push(`会议室 ${String(summary.meetingRoomId).slice(0, 8)}`);
  if (summary.date) parts.push(summary.date);
  if (summary.start || summary.end) parts.push(`${summary.start || "--:--"}-${summary.end || "--:--"}`);
  if (summary.beforeStatus || summary.afterStatus) parts.push(`${statusText(summary.beforeStatus || "未记录")} → ${statusText(summary.afterStatus || "未记录")}`);
  else if (summary.status) parts.push(statusText(summary.status));
  if (summary.before && summary.after) {
    const changes = Object.keys(summary.after)
      .filter((key) => summary.before[key] !== summary.after[key])
      .map((key) => `${fieldLabels[key] || key}：${statusText(summary.before[key] ?? "未设置")} → ${statusText(summary.after[key] ?? "未设置")}`);
    if (changes.length) parts.push(changes.join("，"));
  }
  if (summary.deleted) {
    parts.push(`删除预约 ${summary.deleted.reservations || 0}、维修保养 ${summary.deleted.maintenance || 0}、采购 ${summary.deleted.procurement || 0}`);
  }
  if (summary.purpose) parts.push(summary.purpose);
  if (summary.vendor) parts.push(summary.vendor);
  return parts.join(" · ");
}

function renderAuditLogs() {
  const list = document.querySelector("#audit-log-list");
  const summary = document.querySelector("#audit-summary");
  if (!list || !summary) return;
  if (!["developer", "admin"].includes(currentRole)) {
    summary.textContent = "";
    list.innerHTML = "";
    return;
  }
  summary.textContent = auditPagination.total ? `共 ${auditPagination.total} 条关键操作记录，当前显示 ${auditLogs.length} 条` : "暂无可显示的操作记录";
  list.innerHTML = auditLogs.length
    ? auditLogs.map((item) => {
      const summaryText = auditSummaryText(item.summary);
      return `<article class="audit-log-row"><div class="audit-log-marker">${escapeHtml(auditActionLabel(item.action).slice(0, 1))}</div><div class="audit-log-main"><strong>${escapeHtml(item.actorDisplayName || "系统成员")} <span>@${escapeHtml(item.actorUsername || "system")}</span></strong><p>${escapeHtml(auditActionLabel(item.action))} · ${escapeHtml(auditEntityLabel(item.entityType))}${summaryText ? ` · ${escapeHtml(summaryText)}` : ""}</p><small>${escapeHtml(formatUpdatedAt(item.createdAt))} · ${escapeHtml(item.entityId || "")}</small></div></article>`;
    }).join("")
    : `<div class="empty-state"><strong>暂无操作审计</strong><span>后续设备、预约、成员和业务记录变更会显示在这里。</span></div>`;
  const pagination = document.querySelector("#audit-pagination");
  if (pagination) {
    pagination.querySelector("span").textContent = `第 ${auditPagination.page} / ${auditPagination.totalPages} 页`;
    document.querySelector("#audit-previous").disabled = auditPagination.page <= 1;
    document.querySelector("#audit-next").disabled = auditPagination.page >= auditPagination.totalPages;
  }
}

function auditSearchParams({ includePage = true } = {}) {
  const params = new URLSearchParams();
  if (includePage) { params.set("page", auditPagination.page); params.set("pageSize", auditPagination.pageSize); }
  const fields = [["q", "#audit-query"], ["entityType", "#audit-entity-type"], ["dateFrom", "#audit-date-from"], ["dateTo", "#audit-date-to"]];
  fields.forEach(([key, selector]) => { const value = document.querySelector(selector)?.value.trim(); if (value) params.set(key, value); });
  return params;
}

// A committed write is never reported as a failed save because a derived view failed to reload.
async function refreshAfterMutation(successMessage, refresh = refreshAuditLogs) {
  const ctx = captureSessionContext();
  try {
    await refresh();
    if (!isSessionCurrent(ctx)) return;
    showToast(successMessage);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(`${successMessage}；关联数据刷新失败，请刷新页面：${error.message || "请稍后重试"}`, "error");
  }
}

async function refreshReservationViews() {
  const epoch = authEpoch;
  const reqId = ++reservationRefreshId;
  const expectedUserId = currentUser?.id;
  const [nextReservations, nextRoomReservations, nextMyReservations] = await Promise.all([
    apiRequest("/reservations"),
    apiRequest("/room-reservations"),
    apiRequest("/my-reservations")
  ]);
  if (disposed || logoutPending || epoch !== authEpoch || reqId !== reservationRefreshId || !currentUser || currentUser.id !== expectedUserId) {
    return;
  }
  reservations = nextReservations;
  roomReservations = nextRoomReservations;
  myReservations = nextMyReservations;
  renderUpcoming();
  renderFullCalendar();
  renderStats();
  renderNotifications();
  renderEquipmentBooking();
  renderMeetingRooms();
  renderMyReservations();
  await refreshAuditLogs();
}

async function refreshAuditLogs() {
  const actualRole = currentUser?.role;
  if ((actualRole === "developer" || actualRole === "admin") && ["developer", "admin"].includes(currentRole)) {
    const epoch = authEpoch;
    const reqId = ++auditRequestId;
    const expectedUserId = currentUser?.id;
    const result = await apiRequest(`/audit-logs?${auditSearchParams()}`);
    if (
      disposed ||
      logoutPending ||
      epoch !== authEpoch ||
      reqId !== auditRequestId ||
      !currentUser ||
      currentUser.id !== expectedUserId ||
      !["developer", "admin"].includes(currentUser.role) ||
      !["developer", "admin"].includes(currentRole)
    ) {
      return;
    }
    auditLogs = result.items;
    auditPagination = result.pagination;
    renderAuditLogs();
  }
}

function startOfWeek(date) {
  const result = new Date(date);
  const day = result.getDay() || 7;
  result.setHours(12, 0, 0, 0);
  result.setDate(result.getDate() - day + 1);
  return result;
}

function calendarResources() {
  return [
    ...equipment.map((item) => ({ ...item, key: `equipment:${item.id}`, type: "equipment", typeLabel: "设备" })),
    ...meetingRooms.filter((item) => item.active).map((item) => ({ ...item, key: `room:${item.id}`, type: "room", typeLabel: "会议室", icon: "▣", thumb: "thumb-blue" }))
  ];
}

function calendarReservationKey(item) {
  return item.resourceType === "room" ? `room:${item.meetingRoomId}` : `equipment:${item.equipmentId}`;
}

function weekDates() {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(displayedWeekStart);
    date.setDate(date.getDate() + index);
    return date;
  });
}

function weekReservations() {
  return reservationsForWeek(displayedWeekStart);
}

function monthGridDates() {
  const firstDay = new Date(displayedMonth.getFullYear(), displayedMonth.getMonth(), 1, 12);
  const gridStart = startOfWeek(firstDay);
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setDate(date.getDate() + index);
    return date;
  });
}

function monthReservations() {
  const dates = monthGridDates();
  const start = localDate(dates[0]);
  const end = new Date(dates.at(-1));
  end.setDate(end.getDate() + 1);
  const endDate = localDate(end);
  return allReservations()
    .filter((item) => item.date >= start && item.date < endDate && !["cancelled", "rejected"].includes(item.status))
    .sort((left, right) => `${left.date}${left.start}`.localeCompare(`${right.date}${right.start}`));
}

function reservationsForWeek(weekStart) {
  const start = localDate(weekStart);
  const end = new Date(weekStart);
  end.setDate(end.getDate() + 7);
  const endDate = localDate(end);
  return allReservations()
    .filter((item) => item.date >= start && item.date < endDate && !["cancelled", "rejected"].includes(item.status))
    .sort((left, right) => `${left.date}${left.start}`.localeCompare(`${right.date}${right.start}`));
}

function reservationMinutes(item) {
  const [startHour, startMinute] = item.start.split(":").map(Number);
  const [endHour, endMinute] = item.end.split(":").map(Number);
  return Math.max(0, endHour * 60 + endMinute - startHour * 60 - startMinute);
}

function formatReservationHours(minutes) {
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`;
}

function resourceUnavailable(resource) {
  return resource?.type === "equipment" && ["maintenance", "disabled", "retired"].includes(resource.status);
}

function setCalendarMode(mode) {
  calendarMode = ["overview", "month", "resource"].includes(mode) ? mode : "overview";
  if (calendarMode === "month") {
    displayedMonth = new Date(displayedWeekStart.getFullYear(), displayedWeekStart.getMonth(), 1, 12);
    const selected = new Date(`${selectedMonthDate}T12:00:00`);
    if (selected.getFullYear() !== displayedMonth.getFullYear() || selected.getMonth() !== displayedMonth.getMonth()) {
      selectedMonthDate = localDate(displayedMonth);
    }
  }
  document.querySelector("#calendar-overview-panel").hidden = calendarMode !== "overview";
  document.querySelector("#calendar-month-panel").hidden = calendarMode !== "month";
  document.querySelector("#calendar-resource-panel").hidden = calendarMode !== "resource";
  document.querySelectorAll("[data-calendar-mode]").forEach((button) => {
    const active = button.dataset.calendarMode === calendarMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  if (calendarMode === "resource" && !selectedCalendarResourceKey) {
    selectedCalendarResourceKey = calendarResources()[0]?.key || "";
  }
  updateCalendarLabels();
  renderFullCalendar();
  if (calendarMode === "resource") scrollCalendarToToday();
}

function renderMonthCalendar() {
  const dates = monthGridDates();
  const items = monthReservations();
  const currentMonth = displayedMonth.getMonth();
  document.querySelector("#calendar-month-grid").innerHTML = dates.map((date) => {
    const dateValue = localDate(date);
    const dayItems = items.filter((item) => item.date === dateValue);
    const visible = dayItems.slice(0, 3);
    const events = visible.map((item) => `<button class="month-calendar-event ${item.resourceType === "room" ? "room-booking" : "equipment-booking"}" data-month-calendar-resource="${escapeHtml(calendarReservationKey(item))}" data-month-calendar-event-date="${dateValue}" type="button" title="${escapeHtml(`${item.start}-${item.end} ${item.resourceName} · ${item.requesterName}`)}"><time>${escapeHtml(item.start)}</time><span>${escapeHtml(item.resourceName)}</span></button>`).join("");
    const more = dayItems.length > visible.length ? `<button class="month-calendar-more" data-month-calendar-date="${dateValue}" type="button">另有 ${dayItems.length - visible.length} 项</button>` : "";
    const classes = [
      "month-calendar-day",
      date.getMonth() === currentMonth ? "" : "outside-month",
      dateValue === currentDate ? "today" : "",
      dateValue === selectedMonthDate ? "selected" : ""
    ].filter(Boolean).join(" ");
    return `<section class="${classes}" role="gridcell" aria-label="${date.getMonth() + 1}月${date.getDate()}日，${dayItems.length}项预约"><button class="month-day-number" data-month-calendar-date="${dateValue}" type="button" aria-label="查看${date.getMonth() + 1}月${date.getDate()}日预约"><span>${date.getDate()}</span>${dayItems.length ? `<small>${dayItems.length} 项</small>` : ""}</button><div class="month-calendar-events">${events}</div>${more}</section>`;
  }).join("");

  const selectedItems = items.filter((item) => item.date === selectedMonthDate);
  const selectedDate = new Date(`${selectedMonthDate}T12:00:00`);
  document.querySelector("#calendar-month-detail-title").textContent = `${selectedDate.getMonth() + 1} 月 ${selectedDate.getDate()} 日`;
  document.querySelector("#calendar-month-detail-summary").textContent = selectedItems.length ? `共 ${selectedItems.length} 项预约，按开始时间排列` : "当天暂无预约，可直接创建安排";
  const reserveButton = document.querySelector("#calendar-month-reserve");
  reserveButton.disabled = selectedMonthDate < currentDate;
  document.querySelector("#calendar-month-detail-list").innerHTML = selectedItems.length
    ? selectedItems.map((item) => `<button class="month-detail-item" data-month-calendar-resource="${escapeHtml(calendarReservationKey(item))}" data-month-calendar-event-date="${escapeHtml(item.date)}" type="button"><span class="month-detail-time"><strong>${escapeHtml(item.start)}</strong><small>${escapeHtml(item.end)}</small></span><span class="month-detail-content"><span class="month-detail-type ${item.resourceType === "room" ? "room" : "equipment"}">${escapeHtml(item.resourceTypeLabel)}</span><strong>${escapeHtml(item.resourceName)}</strong><small>${escapeHtml(item.requesterName)} · ${escapeHtml(item.people || 1)} 人</small><p>${escapeHtml(item.purpose || "未填写用途")}</p></span><span class="month-detail-status">${reservationStatusBadge(effectiveReservationStatus(item))}<i>查看资源 ›</i></span></button>`).join("")
    : `<div class="month-detail-empty"><span aria-hidden="true">○</span><strong>当天没有安排</strong><small>${selectedMonthDate < currentDate ? "该日期已经结束" : "可使用右上角按钮创建预约"}</small></div>`;
}

function openCalendarReservation(resource, date = currentDate) {
  if (!resource || resourceUnavailable(resource)) return;
  reservationKind = resource.type;
  setModal(true);
  setReservationKind(resource.type);
  const selector = resource.type === "room" ? "#reservation-room" : "#reservation-equipment";
  document.querySelector(selector).value = resource.id;
  document.querySelector("#reservation-date").value = date < currentDate ? currentDate : date;
}

function renderCalendarOverview(items) {
  const dates = weekDates();
  const equipmentTotal = items.filter((item) => item.resourceType === "equipment").length;
  const roomTotal = items.filter((item) => item.resourceType === "room").length;
  document.querySelector("#calendar-week-total").textContent = items.length;
  document.querySelector("#calendar-equipment-total").textContent = equipmentTotal;
  document.querySelector("#calendar-room-total").textContent = roomTotal;
  document.querySelector("#calendar-hours-total").textContent = formatReservationHours(items.reduce((sum, item) => sum + reservationMinutes(item), 0));

  const daily = dates.map((date) => items.filter((item) => item.date === localDate(date)));
  const maxCount = Math.max(1, ...daily.map((itemsForDay) => itemsForDay.length));
  const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  document.querySelector("#calendar-overview-grid").innerHTML = dates.map((date, index) => {
    const dateValue = localDate(date);
    const itemsForDay = daily[index];
    const equipmentCount = itemsForDay.filter((item) => item.resourceType === "equipment").length;
    const roomCount = itemsForDay.filter((item) => item.resourceType === "room").length;
    const expanded = expandedCalendarDate === dateValue;
    const visible = expanded ? itemsForDay : itemsForDay.slice(0, 3);
    const entries = visible.length
      ? visible.map((item) => {
        const liveStatus = effectiveReservationStatus(item);
        return `<button class="calendar-overview-booking ${item.resourceType === "room" ? "room-booking" : "equipment-booking"}" data-calendar-resource-key="${escapeHtml(calendarReservationKey(item))}" type="button"><time>${escapeHtml(item.start)}-${escapeHtml(item.end)}</time><strong>${escapeHtml(item.resourceName)}</strong><small>${escapeHtml(item.requesterName)} · ${escapeHtml(item.resourceTypeLabel)} · ${escapeHtml(reservationStatusLabels[liveStatus] || liveStatus)}</small></button>`;
      }).join("")
      : `<div class="calendar-overview-empty"><span>暂无预约</span><small>查看单项资源状态</small></div>`;
    const remaining = itemsForDay.length - visible.length;
    const expandButton = itemsForDay.length > 3
      ? `<button class="calendar-day-more" data-calendar-expand-date="${dateValue}" type="button">${expanded ? "收起" : `另有 ${remaining} 项`}</button>`
      : "";
    return `<section class="calendar-overview-day${dateValue === currentDate ? " today" : ""}"><header><span>${weekdays[index]}</span><strong>${date.getMonth() + 1}月${date.getDate()}日</strong><small>${itemsForDay.length} 项预约</small></header><div class="calendar-density-track"><i style="width:${Math.round(itemsForDay.length / maxCount * 100)}%"></i></div><div class="calendar-day-breakdown"><span>设备 ${equipmentCount}</span><span>会议室 ${roomCount}</span></div><div class="calendar-overview-bookings">${entries}</div>${expandButton}</section>`;
  }).join("");
}

function renderCalendarResourcePicker(resources) {
  const query = document.querySelector("#calendar-resource-search").value.trim().toLowerCase();
  const filtered = resources.filter((item) => {
    const matchesType = calendarResourceFilter === "all" || item.type === calendarResourceFilter;
    const matchesQuery = [item.name, item.code, item.lab].some((value) => String(value || "").toLowerCase().includes(query));
    return matchesType && matchesQuery;
  });
  document.querySelector("#calendar-resource-list").innerHTML = filtered.length
    ? filtered.map((item) => `<button class="calendar-resource-item${item.key === selectedCalendarResourceKey ? " active" : ""}" data-calendar-select-resource="${escapeHtml(item.key)}" type="button"><span class="equipment-thumb ${escapeHtml(item.thumb)}">${escapeHtml(item.icon)}</span><span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.code)} · ${escapeHtml(item.typeLabel)}</small></span><i>›</i></button>`).join("")
    : `<div class="calendar-resource-empty">没有匹配的资源</div>`;
}

function renderResourceCalendar(resources, items) {
  const resource = resources.find((item) => item.key === selectedCalendarResourceKey);
  const reserveButton = document.querySelector("#calendar-resource-reserve");
  if (!resource) {
    document.querySelector("#calendar-selected-name").textContent = "选择资源查看排期";
    document.querySelector("#calendar-selected-meta").textContent = "从左侧列表选择设备或会议室";
    document.querySelector("#calendar-selected-type").textContent = "RESOURCE SCHEDULE";
    document.querySelector("#calendar-selected-icon").textContent = "◇";
    document.querySelector("#calendar-selected-icon").className = "equipment-thumb thumb-orange";
    document.querySelector("#resource-week-grid").innerHTML = `<div class="calendar-empty-state"><strong>尚未选择资源</strong><span>选择设备或会议室后，这里会显示独立周日历。</span></div>`;
    reserveButton.disabled = true;
    return;
  }

  document.querySelector("#calendar-selected-name").textContent = resource.name;
  document.querySelector("#calendar-selected-meta").textContent = resource.type === "room" ? resource.code : `${resource.code} · ${resource.lab}`;
  document.querySelector("#calendar-selected-type").textContent = resource.type === "room" ? "MEETING ROOM SCHEDULE" : "EQUIPMENT SCHEDULE";
  document.querySelector("#calendar-selected-icon").textContent = resource.icon;
  document.querySelector("#calendar-selected-icon").className = `equipment-thumb ${resource.thumb}`;
  reserveButton.disabled = resourceUnavailable(resource);

  const resourceItems = items.filter((item) => calendarReservationKey(item) === resource.key);
  const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  document.querySelector("#resource-week-grid").innerHTML = weekDates().map((date, index) => {
    const dateValue = localDate(date);
    const dayItems = resourceItems.filter((item) => item.date === dateValue);
    let body;
    if (dayItems.length) {
      const warning = resourceUnavailable(resource)
        ? `<div class="resource-maintenance-warning"><strong>${escapeHtml(resource.label || statusLabels[resource.status])}</strong><span>${dayItems.length} 项既有预约需要协调</span></div>`
        : "";
      body = `${warning}${dayItems.map((item) => `<article class="resource-booking-block ${resource.type === "room" ? "room-booking" : "equipment-booking"}"><time>${escapeHtml(item.start)}-${escapeHtml(item.end)} ${reservationStatusBadge(effectiveReservationStatus(item))}</time><strong>${escapeHtml(item.requesterName)}</strong><small>${escapeHtml(item.purpose)}</small></article>`).join("")}`;
    } else if (resourceUnavailable(resource)) {
      body = `<div class="resource-day-empty blocked"><strong>暂停预约</strong><span>${escapeHtml(resource.label || statusLabels[resource.status])}</span></div>`;
    } else if (dateValue < currentDate) {
      body = `<div class="resource-day-empty past"><strong>已结束</strong><span>无预约记录</span></div>`;
    } else {
      body = `<button class="resource-day-empty available" data-calendar-book-date="${dateValue}" type="button"><strong>可预约</strong><span>选择此日期</span></button>`;
    }
    return `<section class="resource-week-day${dateValue === currentDate ? " today" : ""}" data-calendar-date="${dateValue}"><header><span>${weekdays[index]}</span><strong>${date.getMonth() + 1}月${date.getDate()}日</strong><small>${dayItems.length ? `${dayItems.length} 项` : "空闲"}</small></header><div class="resource-day-schedule">${body}</div></section>`;
  }).join("");
}

function renderFullCalendar() {
  const resources = calendarResources();
  const items = weekReservations();
  if (selectedCalendarResourceKey && !resources.some((item) => item.key === selectedCalendarResourceKey)) {
    selectedCalendarResourceKey = "";
  }
  if (calendarMode === "resource" && !selectedCalendarResourceKey) {
    selectedCalendarResourceKey = resources[0]?.key || "";
  }
  renderCalendarOverview(items);
  renderMonthCalendar();
  renderCalendarResourcePicker(resources);
  renderResourceCalendar(resources, items);
}

function scrollCalendarToToday() {
  if (calendarMode !== "resource" || window.innerWidth > 760) return;
  window.requestAnimationFrame(() => {
    const scroller = document.querySelector(".resource-week-scroll");
    const today = scroller.querySelector(`[data-calendar-date="${currentDate}"]`);
    scroller.scrollLeft = today ? Math.max(0, today.offsetLeft - 12) : 0;
  });
}

function renderStats() {
  const { items, remaining } = todaySchedule();
  const mine = remaining.find((item) => item.requesterUserId === currentUser?.id);
  const activeMaintenance = maintenanceRecords.filter((item) => ["open", "in_progress"].includes(item.status));
  const maintenanceEquipment = equipment.filter((item) => item.status === "maintenance");
  const registeredLabs = new Set(equipment.map((item) => item.lab).filter(Boolean)).size;
  document.querySelector("#today-mine").textContent = mine?.start || "—";
  document.querySelector("#today-mine-note").textContent = mine ? `${mine.end} 结束 · ${mine.resourceName}` : "暂无安排，查看我的预约";
  for (const [type, id] of [["equipment", "equipment"], ["room", "rooms"]]) {
    const total = items.filter((item) => item.resourceType === type).length;
    const left = remaining.filter((item) => item.resourceType === type).length;
    document.querySelector(`#today-${id}`).textContent = String(total).padStart(2, "0");
    document.querySelector(`#today-${id}-note`).textContent = total ? `${left} 项尚未结束` : "今天暂无预约";
  }
  document.querySelector("#today-maintenance").textContent = String(activeMaintenance.length).padStart(2, "0");
  document.querySelector("#today-maintenance-note").textContent = activeMaintenance.length ? "查看待处理工单" : "查看维保记录";
  document.querySelector('[data-view="equipment"] .nav-count').textContent = equipment.length;
  document.querySelector('[data-view="maintenance"] .nav-count').textContent = activeMaintenance.length;
  document.querySelector("#directory-total-count").textContent = equipment.length;
  document.querySelector("#directory-bookable-count").textContent = equipment.filter((item) => !["maintenance", "disabled", "retired"].includes(item.status)).length;
  document.querySelector("#directory-maintenance-count").textContent = maintenanceEquipment.length;
  document.querySelector("#directory-laboratory-count").textContent = registeredLabs;
  renderDashboardSchedule();
  renderAttentionList(activeMaintenance);
  document.querySelector("#dashboard-updated-at").textContent = `数据更新时间：${new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date())}`;
}

function renderNotifications() {
  const activeMaintenance = maintenanceRecords.filter((item) => ["open", "in_progress"].includes(item.status));
  const todayActiveReservations = todaySchedule().remaining;
  const items = [
    ...(activeMaintenance.length ? [{ title: "维修保养待处理", detail: `${activeMaintenance.length} 条记录需要继续处理`, target: "maintenance" }] : []),
    ...(todayActiveReservations.length ? [{ title: "今日资源安排", detail: `${todayActiveReservations.length} 项预约尚未结束`, target: "overview" }] : [])
  ];
  notificationDot.hidden = items.length === 0;
  document.querySelector("#notification-summary").textContent = items.length ? `当前有 ${items.length} 条需要关注的信息` : "暂无新通知，系统会根据真实业务数据更新这里。";
  document.querySelector("#notification-list").innerHTML = items.map((item) => `<button class="notification-item" data-notification-view="${escapeHtml(item.target)}" type="button"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail)}</small></button>`).join("");
  document.querySelectorAll("[data-notification-view]").forEach((item) => item.addEventListener("click", () => {
    notificationPanel.hidden = true;
    notificationButton.setAttribute("aria-expanded", "false");
    document.querySelector(`[data-view="${item.dataset.notificationView}"]`)?.click();
  }));
}

function renderDashboardSchedule() {
  const items = reservationsForWeek(startOfWeek(new Date(`${currentDate}T12:00:00`)));
  const minutes = items.reduce((sum, item) => sum + reservationMinutes(item), 0);
  document.querySelector("#dashboard-week-count").innerHTML = `<i class="pill-dot orange"></i> 本周 ${items.length} 项预约`;
  document.querySelector("#dashboard-week-hours").textContent = `共 ${formatReservationHours(minutes).replace("h", " 小时")}`;
  document.querySelector("#dashboard-week-track").innerHTML = items.length
    ? `<div class="dashboard-week-list">${items.slice(0, 4).map((item) => `<button class="dashboard-week-booking" data-dashboard-resource-key="${escapeHtml(calendarReservationKey(item))}" type="button"><time>${escapeHtml(item.date.slice(5))} · ${escapeHtml(item.start)}-${escapeHtml(item.end)}</time><strong>${escapeHtml(item.resourceName)}</strong><span>${escapeHtml(item.requesterName)} · ${escapeHtml(item.resourceTypeLabel)}</span></button>`).join("")}${items.length > 4 ? `<button class="dashboard-calendar-more" id="dashboard-calendar-more" type="button">另有 ${items.length - 4} 项，查看完整日历</button>` : ""}</div>`
    : `<div class="calendar-empty-hint">本周暂无预约</div>`;
  document.querySelectorAll("[data-dashboard-resource-key]").forEach((button) => button.addEventListener("click", () => {
    selectedCalendarResourceKey = button.dataset.dashboardResourceKey;
    document.querySelector('[data-view="calendar"]').click();
    setCalendarMode("resource");
  }));
  document.querySelector("#dashboard-calendar-more")?.addEventListener("click", () => document.querySelector('[data-view="calendar"]').click());
}

function renderAttentionList(activeMaintenance) {
  document.querySelector("#attention-count").textContent = activeMaintenance.length;
  document.querySelector("#attention-list").innerHTML = activeMaintenance.length
    ? activeMaintenance.slice(0, 4).map((item) => `<button class="attention-item" data-attention-equipment-id="${escapeHtml(item.equipmentId)}" type="button"><span class="attention-marker"></span><span><strong>${escapeHtml(item.equipmentName)} · ${escapeHtml(item.type === "maintenance" ? "保养" : "维修")}</strong><small>${escapeHtml(maintenanceStatusLabel(item.status))} · ${escapeHtml(item.date)} · ${escapeHtml(item.description)}</small></span><i>›</i></button>`).join("")
    : `<div class="empty-state compact"><strong>暂无业务提醒</strong><span>当前没有待处理的维修或保养事项。</span></div>`;
  document.querySelectorAll("[data-attention-equipment-id]").forEach((button) => button.addEventListener("click", () => openEquipmentDetail(button.dataset.attentionEquipmentId)));
}

function formatCurrency(value) {
  const amount = Number(value);
  return `¥ ${Number.isFinite(amount) ? amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00"}`;
}

function maintenanceStatusLabel(status) {
  return { open: "待处理", in_progress: "处理中", completed: "已完成" }[status] || status;
}

function procurementStatusLabel(status) {
  return { pending: "待验收", accepted: "已验收", rejected: "验收未通过" }[status] || status;
}

function renderMaintenanceRecords() {
  const active = maintenanceRecords.filter((item) => ["open", "in_progress"].includes(item.status));
  const care = maintenanceRecords.filter((item) => item.type === "maintenance");
  const completed = maintenanceRecords.filter((item) => item.status === "completed");
  document.querySelector("#maintenance-open-count").textContent = String(active.length).padStart(2, "0");
  document.querySelector("#maintenance-care-count").textContent = String(care.length).padStart(2, "0");
  document.querySelector("#maintenance-completed-count").textContent = String(completed.length).padStart(2, "0");
  document.querySelector("#maintenance-open-note").textContent = active.length ? "持续跟进" : "暂无待处理";
  document.querySelector("#maintenance-care-note").textContent = care.length ? "已建立记录" : "暂无保养记录";
  document.querySelector("#maintenance-completed-note").textContent = completed.length ? "已完成归档" : "暂无完成记录";
  document.querySelector("#maintenance-list-summary").textContent = maintenanceRecords.length ? `共 ${maintenanceRecords.length} 条记录，按日期倒序显示` : "新增记录后会立即显示在这里";
  document.querySelector("#maintenance-list").innerHTML = maintenanceRecords.length
    ? maintenanceRecords.map((item) => {
      const type = item.type === "maintenance" ? "保养" : "维修";
      const statusClass = item.status === "completed" ? "status-available" : item.status === "in_progress" ? "status-reserved" : "status-maintenance";
      return `<div class="work-order-row"><span class="work-order-icon ${item.type === "maintenance" ? "orange-icon" : "red-icon"}">${item.type === "maintenance" ? "◷" : "⌁"}</span><div class="work-order-main"><strong>${escapeHtml(item.equipmentName)} · ${escapeHtml(type)}</strong><small>${escapeHtml(item.description)} · ${escapeHtml(item.date)} · ${escapeHtml(item.createdByName || "系统成员")}</small></div><span class="record-cost">${escapeHtml(formatCurrency(item.cost))}</span><select class="maintenance-record-status ${statusClass}" data-maintenance-record-id="${escapeHtml(item.id)}" aria-label="修改 ${escapeHtml(item.equipmentName)} 的维修状态"><option value="open"${item.status === "open" ? " selected" : ""}>待处理</option><option value="in_progress"${item.status === "in_progress" ? " selected" : ""}>处理中</option><option value="completed"${item.status === "completed" ? " selected" : ""}>已完成</option></select></div>`;
    }).join("")
    : `<div class="empty-state"><strong>维修保养记录为空</strong><span>点击“新建记录”录入设备维修或保养事项。</span></div>`;
  document.querySelectorAll(".maintenance-record-status").forEach((select) => select.addEventListener("change", () => updateMaintenanceRecordStatus(select)));
}

function applyMaintenanceRecord(record, { prepend = false } = {}) {
  const recordIndex = maintenanceRecords.findIndex((item) => item.id === record.id);
  if (recordIndex >= 0) maintenanceRecords[recordIndex] = record;
  else if (prepend) maintenanceRecords.unshift(record);
  const equipmentIndex = equipment.findIndex((item) => item.id === record.equipmentId);
  if (equipmentIndex >= 0 && record.equipmentStatus) {
    equipment[equipmentIndex] = {
      ...equipment[equipmentIndex],
      status: record.equipmentStatus,
      label: statusLabels[record.equipmentStatus],
      updatedAt: record.updatedAt || new Date().toISOString()
    };
  }
  renderAll();
}

async function updateMaintenanceRecordStatus(select) {
  const ctx = captureSessionContext();
  const previous = maintenanceRecords.find((item) => item.id === select.dataset.maintenanceRecordId)?.status;
  const btnToken = lockActionButton(select);
  try {
    const record = await apiRequest(`/maintenance-records/${encodeURIComponent(select.dataset.maintenanceRecordId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: select.value })
    });
    if (!isSessionCurrent(ctx)) return;
    applyMaintenanceRecord(record);
    await refreshAfterMutation(`维修保养状态已更新为${maintenanceStatusLabel(record.status)}`);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    select.value = previous || "open";
    unlockActionButton(select, btnToken);
    showToast(error.message || "维修保养状态更新失败", "error");
  }
}

function renderProcurementRecords() {
  const accepted = procurementRecords.filter((item) => item.status === "accepted");
  const pending = procurementRecords.filter((item) => item.status === "pending");
  const rejected = procurementRecords.filter((item) => item.status === "rejected");
  const total = accepted.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  document.querySelector("#procurement-total").textContent = formatCurrency(total);
  document.querySelector("#procurement-summary").textContent = procurementRecords.length ? `共 ${procurementRecords.length} 条：已验收 ${accepted.length}，待验收 ${pending.length}，未通过 ${rejected.length}` : "尚未录入采购与验收数据";
  document.querySelector("#procurement-list").innerHTML = procurementRecords.length
    ? procurementRecords.map((item) => {
      const date = /^\d{4}-(\d{2})-(\d{2})$/.exec(item.date || "");
      const day = date ? date[2] : "--";
      const month = date ? `${Number(date[1])}月` : "日期未知";
      const statusClass = item.status === "accepted" ? "status-available" : item.status === "rejected" ? "status-maintenance" : "status-reserved";
      return `<div class="procurement-row"><div class="procurement-date"><b>${escapeHtml(day)}</b><small>${escapeHtml(month)}</small></div><div><strong>${escapeHtml(item.equipmentName || "未关联设备")}</strong><small>${escapeHtml(item.vendor)} · ${escapeHtml(item.createdByName || "系统成员")}${item.notes ? ` · ${escapeHtml(item.notes)}` : ""}</small></div><span class="price">${escapeHtml(formatCurrency(item.amount))}</span><select class="procurement-record-status ${statusClass}" data-procurement-record-id="${escapeHtml(item.id)}" aria-label="修改 ${escapeHtml(item.equipmentName || "采购记录")} 的验收状态"><option value="pending"${item.status === "pending" ? " selected" : ""}>待验收</option><option value="accepted"${item.status === "accepted" ? " selected" : ""}>已验收</option><option value="rejected"${item.status === "rejected" ? " selected" : ""}>验收未通过</option></select></div>`;
    }).join("")
    : `<div class="empty-state"><strong>采购记录为空</strong><span>点击“新增记录”录入采购信息和初始验收状态。</span></div>`;
  document.querySelectorAll(".procurement-record-status").forEach((select) => select.addEventListener("change", () => updateProcurementRecordStatus(select)));
}

async function updateProcurementRecordStatus(select) {
  const ctx = captureSessionContext();
  const recordIndex = procurementRecords.findIndex((item) => item.id === select.dataset.procurementRecordId);
  const previous = procurementRecords[recordIndex]?.status;
  const btnToken = lockActionButton(select);
  try {
    const record = await apiRequest(`/procurement-records/${encodeURIComponent(select.dataset.procurementRecordId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: select.value })
    });
    if (!isSessionCurrent(ctx)) return;
    if (recordIndex >= 0) procurementRecords[recordIndex] = record;
    renderProcurementRecords();
    if (drawerEquipment?.id === record.equipmentId) renderEquipmentActivity(record.equipmentId);
    await refreshAfterMutation(`采购验收状态已更新为${procurementStatusLabel(record.status)}`);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    select.value = previous || "pending";
    unlockActionButton(select, btnToken);
    showToast(error.message || "采购验收状态更新失败", "error");
  }
}

function renderAccessData() {
  const roleLabels = { developer: "开发者", admin: "系统管理员", member: "普通用户" };
  const roleClasses = { developer: "admin-role", admin: "admin-role", member: "user-role" };
  const canManageLaboratories = ["developer", "admin"].includes(currentRole);
  const canManageAccess = canManageLaboratories;
  const search = document.querySelector("#member-search")?.value.trim().toLowerCase() || "";
  const visibleUsers = canManageAccess ? users : [];
  const filteredUsers = visibleUsers.filter((user) => [user.displayName, user.username].some((value) => value.toLowerCase().includes(search)));
  const visibleLaboratories = canManageLaboratories ? laboratories : laboratories.filter((laboratory) => laboratory.active);

  document.querySelector("#member-count").textContent = visibleUsers.length;
  document.querySelector("#member-role-count").textContent = visibleUsers.filter((user) => user.role === "member").length;
  document.querySelector("#laboratory-count").textContent = visibleLaboratories.length;
  document.querySelector("#members-list").innerHTML = !canManageAccess
    ? ""
    : filteredUsers.length
    ? filteredUsers.map((user) => {
      const canManage = currentUser?.role === "developer" || user.role !== "developer";
      const canReset = canManage && user.id !== currentUser?.id;
      const actions = canManage
        ? `<div class="member-actions"><button class="member-action-button edit-member-action" data-user-id="${escapeHtml(user.id)}" type="button" title="编辑成员" aria-label="编辑 ${escapeHtml(user.displayName)}">✎</button>${canReset ? `<button class="member-action-button reset-member-action" data-user-id="${escapeHtml(user.id)}" type="button" title="重置密码" aria-label="重置 ${escapeHtml(user.displayName)} 的密码">↻</button>` : ""}</div>`
        : `<span class="member-actions-placeholder" title="开发者账号受保护">受保护</span>`;
      return `<div class="member-row"><div class="avatar avatar-slate">${escapeHtml(user.displayName.slice(0, 1))}</div><div><strong>${escapeHtml(user.displayName)}</strong><small>${escapeHtml(user.username)} · ${escapeHtml(user.laboratoryName || "暂未分配实验室")}</small></div><span class="role-badge ${roleClasses[user.role] || "user-role"}">${escapeHtml(roleLabels[user.role] || user.role)}</span><span class="member-last">${user.mustChangePassword ? "待首次改密" : "已启用"}</span>${actions}</div>`;
    }).join("")
    : `<div class="empty-state compact"><strong>没有匹配账号</strong><span>请调整搜索条件。</span></div>`;
  document.querySelector("#laboratory-list").innerHTML = visibleLaboratories.length
    ? visibleLaboratories.map((laboratory, index) => `<div class="laboratory-row${laboratory.active ? "" : " inactive"}"><span>${String(index + 1).padStart(2, "0")}</span><div><strong>${escapeHtml(laboratory.name)}</strong><small>${escapeHtml(laboratory.alias)} · ${escapeHtml(laboratory.code)} · ${laboratory.active ? "启用" : "已停用"}</small></div><i class="pill-dot ${laboratory.active ? "green" : "orange"}"></i>${canManageLaboratories ? `<button class="member-action-button edit-laboratory-action" data-laboratory-id="${escapeHtml(laboratory.id)}" type="button" title="编辑实验室" aria-label="编辑 ${escapeHtml(laboratory.name)}">✎</button>` : ""}</div>`).join("")
    : `<div class="empty-state compact"><strong>暂无实验室</strong><span>请联系管理员添加可用空间。</span></div>`;
}

function renderUpdateCenter() {
  if (disposed) return;
  const current = document.querySelector("#update-current-version");
  const latest = document.querySelector("#update-latest-version");
  const summary = document.querySelector("#update-summary");
  const button = document.querySelector("#update-apply");
  const status = document.querySelector("#update-status");
  if (!current) return;
  const currentVersion = updateInfo?.currentVersion || updateStatus?.currentVersion;
  current.textContent = `当前版本：${currentVersion ? `v${currentVersion}` : "—"}`;
  latest.textContent = updateInfo ? `最新稳定版：v${updateInfo.latestVersion}` : "尚未检查版本";
  summary.textContent = updateInfo?.updateAvailable ? `发现 v${updateInfo.latestVersion}，请先阅读更新说明再执行升级。` : updateInfo ? "当前已经是最新稳定版。" : "点击“检查更新”获取版本信息。";
  button.disabled = !updateInfo?.updateAvailable || ["queued", "running"].includes(updateStatus?.state);
  button.textContent = updateStatus?.state === "running" ? "升级执行中…" : updateStatus?.state === "queued" ? "升级任务已排队" : "备份并升级";
  status.textContent = updateStatus?.message || "暂无升级任务";
  document.querySelector("#update-release-notes").textContent = updateInfo?.releaseNotes || "暂无更新说明";
  const manualCommand = document.querySelector("#update-manual-command");
  const manualCopy = document.querySelector("#update-manual-copy");
  const manualVersion = updateInfo?.updateAvailable ? updateInfo.latestVersion : null;
  const manualTag = updateInfo?.tagName || `v${manualVersion}`;
  const repository = updateInfo?.repository;
  if (manualVersion && /^[\w.-]+\/[\w.-]+$/.test(repository || "") && /^v?\d+\.\d+\.\d+$/.test(manualTag) && manualTag.replace(/^v/, "") === manualVersion) {
    manualCommand.textContent = `VERSION=${manualTag}
UPDATE_REPOSITORY='${repository}'
curl -fL --retry 3 "https://raw.githubusercontent.com/$UPDATE_REPOSITORY/$VERSION/scripts/upgrade-lan-from-v1.3.sh" -o /tmp/upgrade-lan-from-v1.3.sh &&
sudo env UPDATE_REPOSITORY="$UPDATE_REPOSITORY" bash /tmp/upgrade-lan-from-v1.3.sh "$VERSION"`;
    manualCopy.disabled = false;
  } else {
    manualCommand.textContent = updateInfo?.updateAvailable
      ? "目标版本信息不完整，请重新检查更新后再复制手动升级命令。"
      : updateInfo ? "当前已经是最新版本，无需执行手动升级。"
        : "请先点击“检查更新”，获取目标版本后再复制手动升级命令。";
    manualCopy.disabled = true;
  }
}

function stopUpdateStatusPolling() {
  if (updateStatusTimer) {
    if (typeof window.clearTimeout === "function") window.clearTimeout(updateStatusTimer);
    if (typeof window.clearInterval === "function") window.clearInterval(updateStatusTimer);
    updateStatusTimer = null;
  }
}

function startUpdateStatusPolling() {
  if (updateStatusTimer || currentUser?.role !== "developer" || currentRole !== "developer" || !["queued", "running"].includes(updateStatus?.state)) return;
  updateStatusTimer = window.setInterval(async () => {
    if (document.hidden || currentUser?.role !== "developer" || updateStatusInFlight) return;
    try { await refreshUpdateStatus(); } catch { /* The next poll retries transient API failures. */ }
  }, 3000);
}

async function refreshUpdateStatus() {
  if (updateStatusInFlight) return;
  const ctx = captureSessionContext(true);
  const capturedEpoch = typeof updateStatusEpoch === "number" ? ++updateStatusEpoch : 0;
  const requestToken = {};
  updateStatusInFlight = true;
  updateStatusInFlightToken = requestToken;
  try {
    const nextStatus = await apiRequest("/update/status");
    if (!isSessionCurrent(ctx) || currentUser?.role !== "developer") return;
    if (typeof updateStatusEpoch === "number" && capturedEpoch !== updateStatusEpoch) return;
    updateStatus = nextStatus;
    renderUpdateCenter();
    if (["queued", "running"].includes(updateStatus?.state) && currentRole === "developer") startUpdateStatusPolling();
    else stopUpdateStatusPolling();
  } finally {
    if (updateStatusInFlightToken === requestToken) {
      updateStatusInFlight = false;
      updateStatusInFlightToken = null;
    }
  }
}

function attendanceCategoryLabel(category) {
  return {
    attendance_pass: "考勤通过",
    card_pass: "未绑定刷卡",
    auth_fail: "认证失败",
    device_alert: "设备告警",
    device_ops: "终端操作",
    exit_button: "按钮出门",
    door_event: "门锁事件"
  }[category] || category;
}

function buildSmoothPath(points) {
  const n = points.length;
  if (!n) return "";
  if (n === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (n === 2) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  // Monotone Fritsch-Carlson cubic Hermite spline: never overshoots flat baselines or local peaks.
  const dx = [];
  const slope = [];
  for (let i = 0; i < n - 1; i += 1) {
    const d = points[i + 1].x - points[i].x || 1;
    dx.push(d);
    slope.push((points[i + 1].y - points[i].y) / d);
  }
  const tangent = new Array(n).fill(0);
  tangent[0] = slope[0];
  tangent[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    if (slope[i - 1] * slope[i] <= 0) {
      tangent[i] = 0;
    } else {
      const w1 = dx[i] + 2 * dx[i - 1];
      const w2 = 2 * dx[i] + dx[i - 1];
      tangent[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
    }
  }
  for (let i = 0; i < n - 1; i += 1) {
    if (slope[i] === 0) {
      tangent[i] = 0;
      tangent[i + 1] = 0;
    } else {
      const a = tangent[i] / slope[i];
      const b = tangent[i + 1] / slope[i];
      const norm = Math.hypot(a, b);
      if (norm > 3) {
        const scale = 3 / norm;
        tangent[i] = scale * a * slope[i];
        tangent[i + 1] = scale * b * slope[i];
      }
    }
  }
  let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const h = dx[i] / 3;
    const cp1x = points[i].x + h;
    const cp1y = points[i].y + tangent[i] * h;
    const cp2x = points[i + 1].x - h;
    const cp2y = points[i + 1].y - tangent[i + 1] * h;
    path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${points[i + 1].x.toFixed(1)} ${points[i + 1].y.toFixed(1)}`;
  }
  return path;
}

function statsChartPalette() {
  const dark = cockpitTheme === "dark";
  return {
    primary: dark ? "#38bdf8" : "#2563eb",
    primaryAreaTop: dark ? "rgba(56,189,248,0.42)" : "rgba(37,99,235,0.20)",
    primaryAreaBottom: dark ? "rgba(37,99,235,0.02)" : "rgba(37,99,235,0.01)",
    secondary: dark ? "#34d399" : "#0e9f6e",
    dotStroke: dark ? "#081733" : "#ffffff",
    grid: dark ? "rgba(116,165,238,0.16)" : "#e5ebf3",
    axisText: dark ? "#84a3ce" : "#64748b",
    valueText: dark ? "#e6f2ff" : "#17202c",
    bars: dark ? ["#38bdf8", "#3b82f6", "#818cf8", "#f59e0b"] : ["#2563eb", "#0e9f6e", "#bf512f", "#6366f1"]
  };
}

function measureChartBox(host, fallbackW, fallbackH) {
  const rect = host?.getBoundingClientRect?.();
  const width = Math.max(220, Math.round(rect?.width || host?.clientWidth || fallbackW));
  const height = Math.max(84, Math.round(rect?.height || host?.clientHeight || fallbackH));
  return { width, height };
}

function rerenderCockpitCharts() {
  if (disposed || !cockpitSummary) return;
  const view = document.querySelector("#cockpit-view");
  if (!view || !view.classList.contains("active")) return;
  renderCockpitDailyChart(cockpitSummary.attendance?.dailyPersonDays || []);
  renderCockpitBandChart(cockpitSummary.attendance?.advisorBreakdown || []);
}

function scheduleCockpitChartResize() {
  if (disposed || cockpitChartFrame) return;
  const raf = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
    ? window.requestAnimationFrame.bind(window)
    : (cb) => setTimeout(cb, 16);
  cockpitChartFrame = raf(() => {
    cockpitChartFrame = null;
    rerenderCockpitCharts();
  });
}

function renderAttendanceDays(series) {
  const days = series.filter((day) => day.count > 0).length;
  const peak = series.reduce((max, day) => Math.max(max, day.count), 0);
  document.querySelector("#cockpit-days-summary").hidden = !series.length;
  document.querySelector("#cockpit-active-days").textContent = `${days} / ${series.length} 天`;
  document.querySelector("#cockpit-days-fill").style.width = `${series.length ? days / series.length * 100 : 0}%`;
  document.querySelector("#cockpit-peak-count").textContent = `${peak} 人`;
}

function renderCockpitDailyChart(dailyPersonDays) {
  const host = document.querySelector("#cockpit-daily-chart");
  if (!host) return;
  const series = (dailyPersonDays || []).filter((d) => d.date);
  if (!series.length) {
    host.innerHTML = `<div class="cockpit-svg-empty">${cockpitSummary?.meta.dailyTrendAvailable === false ? "区间过长，请缩短考勤周期查看每日趋势" : "暂无每日到岗记录"}</div>`;
    return;
  }
  const palette = statsChartPalette();
  const { width, height } = measureChartBox(host, 460, 224);
  const padL = 34, padR = 16, padT = 18, padB = 30;
  const plotW = Math.max(80, width - padL - padR);
  const plotH = Math.max(80, height - padT - padB);
  const rawMax = Math.max(4, ...series.map((d) => d.count));
  const gridSteps = 4;
  const maxVal = Math.ceil(rawMax / gridSteps) * gridSteps;
  const gridLines = Array.from({ length: gridSteps + 1 }, (_, i) => {
    const val = Math.round((maxVal / gridSteps) * i);
    const y = padT + plotH - (i / gridSteps) * plotH;
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-dasharray="3 4"/><text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="${palette.axisText}" font-size="11">${val}</text>`;
  }).join("");
  const pts = series.map((d, i) => ({
    x: padL + (series.length === 1 ? plotW / 2 : (i / (series.length - 1)) * plotW),
    y: padT + plotH - (d.count / maxVal) * plotH,
    d
  }));
  const line = buildSmoothPath(pts);
  const area = `${line} L ${pts.at(-1).x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
  const maxLabels = Math.max(3, Math.floor(plotW / 56));
  const labelStride = Math.max(1, Math.ceil(series.length / maxLabels));
  const xLabels = pts.filter((_, i) => i % labelStride === 0 || i === pts.length - 1)
    .map((p) => `<text x="${p.x.toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="${palette.axisText}" font-size="11">${escapeHtml(p.d.date.slice(5))}</text>`).join("");
  const markers = pts.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.4" fill="${palette.primary}" stroke="${palette.dotStroke}" stroke-width="1.6"><title>${escapeHtml(p.d.date)} · 当日到岗 ${p.d.count} 人</title></circle>`).join("");
  host.innerHTML = `<svg class="cockpit-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="每日到岗人数趋势">
    <defs><linearGradient id="cockpitTrendArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${palette.primary}" stop-opacity="0.28"/><stop offset="100%" stop-color="${palette.primary}" stop-opacity="0.01"/></linearGradient></defs>
    ${gridLines}
    <path d="${area}" fill="url(#cockpitTrendArea)"/>
    <path d="${line}" fill="none" stroke="${palette.primary}" stroke-width="2.4"/>
    ${markers}
    ${xLabels}
  </svg>`;
}

function renderCockpitBandChart(advisorBreakdown) {
  const host = document.querySelector("#cockpit-band-chart");
  if (!host) return;
  const allGroups = advisorBreakdown || [];
  const groups = allGroups.slice(0, 8);
  const subtitleEl = document.querySelector("#cockpit-band-subtitle");
  if (subtitleEl) {
    const limit = allGroups.length > groups.length ? `显示前 ${groups.length} / ${allGroups.length} 组。 ` : "";
    subtitleEl.textContent = `${limit}联合指导学生分别计入各导师组，全室仅计一次。`;
  }
  if (!groups.length) {
    host.innerHTML = `<div class="cockpit-svg-empty">暂无导师分组到岗数据，可在“考勤统计”维护学生与导师名单</div>`;
    return;
  }
  const palette = statsChartPalette();
  const { width, height } = measureChartBox(host, 440, 224);
  const padL = 34, padR = 38, padT = 22, padB = 34;
  const plotW = Math.max(80, width - padL - padR);
  const plotH = Math.max(80, height - padT - padB);
  const rawMaxDays = Math.max(4, ...groups.map((g) => g.personDays));
  const maxDays = Math.ceil(rawMaxDays / 4) * 4;
  const slotW = plotW / groups.length;
  const barW = Math.min(46, Math.max(16, slotW * 0.44));
  const grid = Array.from({ length: 5 }, (_, i) => {
    const y = padT + plotH - (i / 4) * plotH;
    const val = Math.round((maxDays / 4) * i);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-dasharray="3 4"/><text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="${palette.axisText}" font-size="11">${val}</text><text x="${width - padR + 6}" y="${(y + 3).toFixed(1)}" text-anchor="start" fill="${palette.secondary}" font-size="11">${i * 25}%</text>`;
  }).join("");
  const linePts = [];
  const compactLabels = slotW < 64;
  const bars = groups.map((grp, i) => {
    const cx = padL + slotW * i + slotW / 2;
    const h = (grp.personDays / maxDays) * plotH;
    const y = padT + plotH - h;
    const rateY = padT + plotH - (Math.min(100, grp.presentRate) / 100) * plotH;
    linePts.push({ x: cx, y: rateY, grp });
    const maxChars = compactLabels ? 4 : 7;
    const label = grp.advisorName.length > maxChars ? `${grp.advisorName.slice(0, maxChars - 1)}…` : grp.advisorName;
    return `<g>
      <rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(3, h).toFixed(1)}" rx="6" fill="${palette.bars[i % palette.bars.length]}" fill-opacity="0.88"><title>${escapeHtml(grp.advisorName)}：累计 ${grp.personDays} 人天（有到岗 ${grp.presentCount}/${grp.rosterCount} 人，到岗率 ${grp.presentRate}%）</title></rect>
      <text x="${cx.toFixed(1)}" y="${Math.max(12, y - 6).toFixed(1)}" text-anchor="middle" fill="${palette.valueText}" font-size="${compactLabels ? "10" : "11"}" font-weight="700">${compactLabels ? grp.personDays : `${grp.personDays}人天`}</text>
      <text x="${cx.toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="${palette.axisText}" font-size="11">${escapeHtml(label)}</text>
    </g>`;
  }).join("");
  const ratePath = buildSmoothPath(linePts);
  const rateDots = linePts.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${palette.secondary}" stroke="${palette.dotStroke}" stroke-width="1.8"><title>${escapeHtml(p.grp.advisorName)} 名单到岗覆盖率 ${p.grp.presentRate}%</title></circle>`).join("");
  host.innerHTML = `<svg class="cockpit-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="各导师课题组到岗对比">
    ${grid}
    ${bars}
    ${linePts.length > 1 ? `<path d="${ratePath}" fill="none" stroke="${palette.secondary}" stroke-width="2.2" stroke-dasharray="4 3"/>` : ""}
    ${rateDots}
  </svg>`;
}

function updateCockpitRangeButtons() {
  document.querySelectorAll("[data-cockpit-range]").forEach((btn) => {
    const active = btn.dataset.cockpitRange === cockpitRange;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

function renderCockpit() {
  if (disposed || !document.querySelector("#cockpit-view")) return;
  applyStatsTheme(cockpitTheme);
  const data = cockpitSummary;
  if (!data) return;
  const att = data.attendance.totals;
  const roster = data.attendance.rosterSummary || { rosterCount: 0, presentCount: 0, zeroCount: 0, personDays: 0, presentRate: 0 };
  const eq = data.equipment;
  const rangeLabel = data.meta.dateFrom && data.meta.dateTo ? `${data.meta.dateFrom} 至 ${data.meta.dateTo}（共 ${data.meta.totalCalendarDays || 0} 天）` : "尚未导入门禁数据";
  const staleDays = Number(data.meta.daysSinceLatestRecord);
  const futureCount = Number(data.meta.futureEventCount || 0);
  const staleNote = Number.isFinite(staleDays) && staleDays > 7
    ? ` · 数据更新至 ${data.meta.datasetMaxDate}（距今已过 ${staleDays} 天，按最新导入记录回溯）`
    : ` · 截至最新门禁记录 ${data.meta.datasetMaxDate}`;
  const futureNote = futureCount > 0 ? ` · 已自动排除 ${futureCount} 条未来异常日期记录` : "";
  document.querySelector("#cockpit-meta-subtitle").textContent = data.meta.datasetMaxDate
    ? `全室考勤 · ${rangeLabel}${staleNote}${futureNote}`
    : (futureCount > 0 ? `全室考勤 · 尚未导入有效门禁数据（已排除 ${futureCount} 条未来异常日期记录）` : "全室考勤 · 尚未导入门禁数据");
  document.querySelector("#cockpit-scope").textContent = `考勤周期只影响人员与门禁。设备、维保和采购按「${data.meta.laboratoryName}」统计，预约含未来排期，取消的不计入。${data.meta.laboratoryId ? "单个实验室不计共享会议室。" : ""}`;
  document.querySelector("#cockpit-kpi-punches").textContent = `${roster.personDays.toLocaleString("zh-CN")}`;
  document.querySelector("#cockpit-kpi-punches-note").textContent = data.meta.hasAttendanceData && data.meta.totalCalendarDays > 0
    ? `日均到岗 ${(roster.personDays / data.meta.totalCalendarDays).toFixed(1)} 人`
    : "暂无门禁记录";
  document.querySelector("#cockpit-kpi-people").textContent = `${roster.rosterCount} 人`;
  document.querySelector("#cockpit-kpi-people-meta").textContent = data.attendance.reportTitle || "管理总表";
  document.querySelector("#cockpit-kpi-passrate").textContent = `${roster.presentCount} 人 / ${roster.zeroCount} 人`;
  document.querySelector("#cockpit-kpi-passrate-meta").textContent = roster.rosterCount ? `名单到岗覆盖率 ${roster.presentRate}%` : "尚未维护名单";
  document.querySelector("#cockpit-kpi-latenight").textContent = data.meta.hasAuthAttempts ? `${att.passRate}%` : "—";
  document.querySelector("#cockpit-kpi-latenight-meta").textContent = `人脸 / 刷卡 · 失败 ${att.authFailEvents} 次`;
  document.querySelector("#cockpit-kpi-alerts").textContent = `${att.deviceAlertEvents} 次`;
  document.querySelector("#cockpit-kpi-alerts-meta").textContent = data.attendance.deviceHealth.alertBreakdown[0] ? `首要：${data.attendance.deviceHealth.alertBreakdown[0].label}` : "终端运行平稳";
  document.querySelector("#cockpit-kpi-equipment").textContent = `${eq.available} / ${eq.total} 台`;
  document.querySelector("#cockpit-kpi-equipment-meta").textContent = eq.total ? `可用 ${eq.availabilityRate}% · 在修 ${eq.maintenance} 台` : "尚未登记设备";
  document.querySelector("#cockpit-kpi-hours").textContent = `${Number((eq.reservationHours + eq.roomReservationHours).toFixed(1))}h`;
  document.querySelector("#cockpit-kpi-hours-meta").textContent = data.meta.laboratoryId
    ? `设备 ${eq.reservationCount} 次 · 不含会议室`
    : `设备 ${eq.reservationCount} 次 · 会议室 ${eq.roomReservationCount} 次`;
  document.querySelector("#cockpit-kpi-maint").textContent = `${eq.activeMaintenanceCount} 项`;
  document.querySelector("#cockpit-kpi-maint-meta").textContent = `累计维保费用 ¥${(eq.maintenanceCost || 0).toLocaleString("zh-CN")}`;
  document.querySelector("#cockpit-kpi-procurement").textContent = `¥${(eq.procurementAcceptedTotal || 0).toLocaleString("zh-CN")}`;
  document.querySelector("#cockpit-kpi-procurement-meta").textContent = `验收 ${eq.procurementAcceptedCount || 0} 笔 · 待验 ${eq.procurementPendingCount || 0} 笔`;

  renderAttendanceDays(data.attendance.dailyPersonDays || []);
  renderCockpitDailyChart(data.attendance.dailyPersonDays || []);
  renderCockpitBandChart(data.attendance.advisorBreakdown || []);

  const labBody = document.querySelector("#cockpit-lab-matrix");
  labBody.innerHTML = data.labMatrix.length
    ? data.labMatrix.map((lab, index) => {
      const selected = cockpitLabId === lab.id;
      return `<tr class="is-clickable${selected ? " is-selected" : ""}" data-cockpit-lab-id="${escapeHtml(lab.id)}">
        <td><span class="cockpit-seq">${index + 1}</span></td>
        <td><strong>${escapeHtml(lab.name)}</strong><div class="cockpit-muted-cell">${escapeHtml(lab.alias)} · ${escapeHtml(lab.code)}</div></td>
        <td>${lab.equipmentAvailable}/${lab.equipmentTotal}</td>
        <td>${lab.reservationCount}</td>
        <td><span class="cockpit-pill ${!lab.equipmentTotal ? "module" : lab.healthStatus === "normal" ? "ok" : "warn"}">${!lab.equipmentTotal ? "未登记" : lab.equipmentMaintenance > 0 ? `在修 ${lab.equipmentMaintenance}` : "正常"}</span></td>
      </tr>`;
    }).join("")
    : `<tr><td colspan="5" class="cockpit-muted-cell">暂无启用实验室</td></tr>`;

  const topStudents = data.attendance.topStudents || [];
  const maxDays = Math.max(1, ...topStudents.map((s) => s.daysCount));
  document.querySelector("#cockpit-top-members").innerHTML = topStudents.length
    ? topStudents.map((student, index) => {
      const rankClass = index < 3 && student.daysCount > 0 ? ` rank-${index + 1}` : "";
      const pct = student.daysCount > 0 ? Math.max(8, Math.round((student.daysCount / maxDays) * 100)) : 0;
      return `<tr>
        <td><span class="cockpit-seq${rankClass}">${index + 1}</span></td>
        <td><strong>${escapeHtml(student.studentName)}</strong><div class="cockpit-muted-cell">${escapeHtml(student.studentNo)}</div></td>
        <td>${escapeHtml(student.advisorName)}</td>
        <td>${escapeHtml(student.degreeLevel)}</td>
        <td class="${student.daysCount > 0 ? "cockpit-pos-num" : "cockpit-zero-num"}">${student.daysCount} 天</td>
        <td><div class="cockpit-bar-track"><div class="cockpit-bar-fill" style="width:${pct}%"></div></div></td>
      </tr>`;
    }).join("")
    : `<tr><td colspan="6" class="cockpit-muted-cell">暂无学生到岗记录</td></tr>`;

  document.querySelector("#cockpit-indicators-body").innerHTML = (data.monitorIndicators || []).map((row, index) => `<tr>
    <td><span class="cockpit-seq">${index + 1}</span></td>
    <td><strong>${escapeHtml(row.name)}</strong></td>
    <td><span class="cockpit-pill module">${escapeHtml(row.module)}</span></td>
    <td class="cockpit-indicator-val">${escapeHtml(row.value)} <span class="cockpit-muted-cell">${escapeHtml(row.unit)}</span></td>
    <td><span class="cockpit-pill ${row.status === "empty" ? "module" : row.status === "normal" ? "ok" : "warn"}">${row.status === "empty" ? "无数据" : row.status === "normal" ? "正常" : "关注"}</span></td>
    <td class="cockpit-muted-cell">${escapeHtml(row.note)}</td>
  </tr>`).join("");
}

function attendanceReportParams() {
  const params = new URLSearchParams();
  const isManagerView = ["developer", "admin"].includes(currentRole);
  const month = document.querySelector("#att-report-month")?.value || "";
  const dateFrom = document.querySelector("#att-report-date-from")?.value || "";
  const dateTo = document.querySelector("#att-report-date-to")?.value || "";
  const advisor = isManagerView && activeAttendanceTab === "advisor"
    ? (selectedAttendanceAdvisor || document.querySelector("#att-report-advisor")?.value || "")
    : "";
  const query = document.querySelector("#att-report-search")?.value.trim() || "";
  if (month) {
    params.set("month", month);
  } else {
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
  }
  if (advisor) params.set("advisor", advisor);
  if (query) params.set("q", query);
  return params;
}

function attendanceFilterParams() {
  const params = new URLSearchParams();
  const query = document.querySelector("#attendance-search")?.value.trim() || "";
  const sourceLabel = document.querySelector("#attendance-source-filter")?.value || "";
  const dateFrom = document.querySelector("#attendance-date-from")?.value || "";
  const dateTo = document.querySelector("#attendance-date-to")?.value || "";
  const excludeTest = document.querySelector("#attendance-exclude-test-toggle")?.checked !== false;
  if (query) params.set("q", query);
  if (sourceLabel) params.set("sourceLabel", sourceLabel);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);
  params.set("excludeTest", String(excludeTest));
  return params;
}

function renderAttendanceRoster() {
  const body = document.querySelector("#attendance-roster-body");
  if (!body) return;
  const search = document.querySelector("#roster-search")?.value.trim().toLowerCase() || "";
  const filtered = attendanceRoster.filter((item) => !search || [item.studentName, item.studentNo, item.employeeNo, item.advisorName, item.degreeLevel, item.notes].some((v) => String(v || "").toLowerCase().includes(search)));
  body.innerHTML = filtered.length
    ? filtered.map((item) => {
      const reviewSlots = Array.isArray(item.advisorReviewSlots) ? item.advisorReviewSlots : [];
      const reviewBadge = item.advisorBindingStatus === "review_required"
        ? `<span class="att-tag warn">待核对：${escapeHtml(reviewSlots.join("、") || "导师绑定")}</span>`
        : "";
      const boundCell = item.advisorUsername
        ? `@${escapeHtml(item.advisorUsername)}${reviewBadge ? ` ${reviewBadge}` : ""}`
        : (reviewBadge || `<span class="cockpit-muted-cell">按姓名自动匹配</span>`);
      return `<tr>
      <td><strong>${escapeHtml(item.studentName)}</strong></td>
      <td>${escapeHtml(item.studentNo || "—")}</td>
      <td>${escapeHtml(item.employeeNo || "—")}</td>
      <td>${escapeHtml(item.advisorName || "未分配")}</td>
      <td>${boundCell}</td>
      <td>${escapeHtml(item.degreeLevel || "—")}</td>
      <td><small>${escapeHtml(item.notes || "—")}</small></td>
      <td><div class="member-actions">
        <button class="member-action-button edit-roster-action" data-roster-id="${escapeHtml(item.id)}" type="button" title="编辑学生" aria-label="编辑 ${escapeHtml(item.studentName)}">✎</button>
        <button class="member-action-button delete-roster-action" data-roster-id="${escapeHtml(item.id)}" type="button" title="删除学生" aria-label="删除 ${escapeHtml(item.studentName)}">×</button>
      </div></td>
    </tr>`;
    }).join("")
    : `<tr><td colspan="8"><div class="empty-state compact"><strong>暂无考勤学生名单</strong><span>点击右上角“批量导入名单”或“新增学生”录入学生与导师归属。</span></div></td></tr>`;
}

function renderAttendance() {
  if (disposed || !document.querySelector("#attendance-view")) return;
  const roleIsManager = ["developer", "admin"].includes(currentRole);
  const isManagerView = roleIsManager && (attendanceReport ? attendanceReport.isManager !== false : true);
  const subtitleEl = document.querySelector("#attendance-page-subtitle");
  if (subtitleEl) {
    subtitleEl.textContent = isManagerView
      ? "按学生名单与导师分组汇总人脸认证到岗天数，同一人同一天只计 1 天；可切换「管理总表」与各「导师分表」查看并导出。"
      : "查看本人名下学生的考勤统计分表与按月每日打卡明细（同一人同一天只计 1 天），支持按月筛选、导出 CSV 与打印存为 PDF。";
  }
  if (roleIsManager && activeAttendanceTab === "roster") return renderAttendanceRoster();
  if (roleIsManager && activeAttendanceTab === "events") return renderAttendanceEvents();
  // Defense-in-depth: never display a full-lab management report while in non-manager view.
  const report = !roleIsManager && attendanceReport?.scope === "all" ? null : attendanceReport;
  const pickerCard = document.querySelector("#att-advisor-picker-card");
  if (pickerCard) pickerCard.hidden = !(isManagerView && activeAttendanceTab === "advisor");

  if (!report) {
    if (typeof clearAttendanceReportDom === "function") clearAttendanceReportDom();
    if (!roleIsManager && typeof scrubManagerAttendanceDom === "function") scrubManagerAttendanceDom();
    return;
  }

  if (report) {
    const advisorSummaries = isManagerView
      ? (report.allAdvisorSummaries || (report.advisors || []).map((name) => ({ advisorName: name, rosterCount: 0, presentCount: 0, zeroCount: 0, personDays: 0 })))
      : [];
    if (isManagerView && activeAttendanceTab === "advisor" && !selectedAttendanceAdvisor) {
      selectedAttendanceAdvisor = report.defaultAdvisor || advisorSummaries[0]?.advisorName || "";
    }
    const activeAdv = isManagerView && activeAttendanceTab === "advisor" ? (selectedAttendanceAdvisor || report.advisorLabel || "") : "";

    document.querySelector("#att-report-title").textContent = report.reportTitle || (isManagerView ? "管理总表" : "我的学生 · 导师分表");
    document.querySelector("#att-report-period").textContent = report.range.dateFrom && report.range.dateTo
      ? `${report.range.dateFrom} 至 ${report.range.dateTo}　共 ${report.range.totalCalendarDays} 天`
      : "—";
    document.querySelector("#attendance-scope-hint").textContent = report.scope === "advisor" || !isManagerView
      ? `当前视图：${report.reportTitle || "导师分表"}（共 ${report.summary.rosterCount} 名学生）`
      : `当前视图：管理总表（全实验室 ${report.summary.rosterCount} 名学生）`;

    const exportBtn = document.querySelector("#att-report-export-csv");
    if (exportBtn) exportBtn.textContent = report.scope === "advisor" || !isManagerView ? "导出本分表 CSV" : "导出汇总 CSV";

    document.querySelector("#att-stat-roster").textContent = String(report.summary.rosterCount);
    document.querySelector("#att-stat-present").textContent = String(report.summary.presentCount);
    document.querySelector("#att-stat-zero").textContent = String(report.summary.zeroCount);
    document.querySelector("#att-stat-persondays").textContent = String(report.summary.personDays);

    const pickerHint = document.querySelector("#att-advisor-picker-hint");
    if (pickerHint) {
      pickerHint.textContent = advisorSummaries.length
        ? `共 ${advisorSummaries.length} 位导师 · 点击任意导师切换查看其名下学生专属考勤分表（含联合指导学生）。`
        : "当前尚未导入学生与导师名单，可先在「学生与导师名单」导入总名单。";
    }
    const chipsHost = document.querySelector("#att-advisor-chips");
    if (chipsHost) {
      chipsHost.innerHTML = advisorSummaries.length
        ? advisorSummaries.map((adv) => {
          const isSelected = adv.advisorName === activeAdv;
          const isSelf = Boolean(currentUser?.displayName && adv.advisorName === currentUser.displayName);
          return `<button class="att-advisor-chip${isSelected ? " active" : ""}${adv.presentCount > 0 ? " has-present" : ""}" data-pick-advisor="${escapeHtml(adv.advisorName)}" aria-pressed="${String(isSelected)}" type="button">
            <span class="att-advisor-chip-top"><strong>${escapeHtml(adv.advisorName)}</strong>${isSelf ? `<span class="att-advisor-self-tag">本人</span>` : ""}</span>
            <small>到岗 ${adv.presentCount}/${adv.rosterCount} 人 · ${adv.personDays} 人天</small>
          </button>`;
        }).join("")
        : `<div class="empty-state compact"><strong>暂无导师分组</strong><span>导入含“导师姓名”列的学生名单后会自动生成所有导师分表。</span></div>`;
    }

    const monthSelect = document.querySelector("#att-report-month");
    if (monthSelect) {
      const prevMonth = monthSelect.value;
      const available = report.range.availableMonths || [];
      monthSelect.innerHTML = `<option value="">自定义日期范围</option>${available.map((m) => {
        const [y, mo] = m.split("-");
        return `<option value="${escapeHtml(m)}">${escapeHtml(y)} 年 ${Number(mo)} 月</option>`;
      }).join("")}`;
      monthSelect.value = available.includes(prevMonth) ? prevMonth : "";
    }
    const fromInput = document.querySelector("#att-report-date-from");
    const toInput = document.querySelector("#att-report-date-to");
    if (fromInput && !fromInput.value && report.range.dateFrom) fromInput.value = report.range.dateFrom;
    if (toInput && !toInput.value && report.range.dateTo) toInput.value = report.range.dateTo;

    const advisorWrap = document.querySelector("#att-report-advisor-wrap");
    const advisorSelect = document.querySelector("#att-report-advisor");
    if (advisorWrap && advisorSelect) {
      advisorWrap.hidden = true;
      advisorSelect.innerHTML = `<option value="">全部（管理总表）</option>${(report.advisors || []).map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)} · 导师分表</option>`).join("")}`;
      advisorSelect.value = activeAdv && (report.advisors || []).includes(activeAdv) ? activeAdv : "";
    }

    const unmatchedBanner = document.querySelector("#att-unmatched-banner");
    if (unmatchedBanner) {
      if (isManagerView && report.scope === "all" && report.unmatchedPeople && report.unmatchedPeople.length > 0) {
        const listText = report.unmatchedPeople.map((u) => `${u.personName}${u.employeeNo ? `（工号 ${u.employeeNo}）` : ""}`).join("、");
        unmatchedBanner.textContent = `未匹配的门禁记录未计入名单统计，请核对姓名和工号：${listText}`;
        unmatchedBanner.hidden = false;
      } else {
        unmatchedBanner.hidden = true;
      }
    }
    const noRosterBanner = document.querySelector("#att-no-roster-banner");
    if (noRosterBanner) noRosterBanner.hidden = !isManagerView || report.hasRoster;
    const unboundBanner = document.querySelector("#att-member-unbound-banner");
    if (unboundBanner) unboundBanner.hidden = isManagerView || report.hasBoundStudents !== false;

    document.querySelector("#att-report-students-body").innerHTML = report.students.length
      ? report.students.map((s) => `<tr>
        <td><strong>${escapeHtml(s.studentName)}</strong></td>
        <td>${escapeHtml(s.studentNo)}</td>
        <td>${escapeHtml(s.advisorName)}</td>
        <td>${escapeHtml(s.degreeLevel)}</td>
        <td class="${s.daysCount > 0 ? "att-days-yes" : "att-days-zero"}">${s.daysCount} 天</td>
        <td>${s.passCount}</td>
        <td class="att-dates-cell">${escapeHtml(s.datesDisplay)}</td>
      </tr>`).join("")
      : `<tr><td colspan="7"><div class="empty-state compact"><strong>${!isManagerView && report.hasBoundStudents === false ? "当前账号名下暂无绑定学生" : "当前条件下暂无学生记录"}</strong><span>${!isManagerView && report.hasBoundStudents === false ? "若您是课题组导师，请联系管理员在“学生与导师名单”核对导师姓名与账号绑定。" : "请调整日期或筛选条件，或先导入学生名单与门禁记录。"}</span></div></td></tr>`;

    const monthsHost = document.querySelector("#att-report-months-host");
    if (monthsHost) {
      monthsHost.innerHTML = report.range.matrixAvailable === false
        ? `<div class="empty-state compact"><strong>已汇总整个区间</strong><span>逐日表过大，请按月份或更短的日期范围查看明细。</span></div>`
        : report.months.length && report.students.length
        ? report.months.map((m) => `
          <h3 class="att-month-heading">${escapeHtml(m.label)}</h3>
          <div class="att-matrix-scroll">
            <table class="att-matrix-table">
              <thead>
                <tr><th>姓名</th>${m.days.map((d) => `<th title="${escapeHtml(d.date)}">${escapeHtml(d.dayLabel)}</th>`).join("")}<th>合计</th></tr>
              </thead>
              <tbody>
                ${m.rows.map((r) => `<tr><td>${escapeHtml(r.studentName)}</td>${r.cells.map((ok) => `<td class="${ok ? "cell-yes" : "cell-no"}">${ok ? "√" : "—"}</td>`).join("")}<td class="cell-total">${r.total}</td></tr>`).join("")}
              </tbody>
              <tfoot>
                <tr><td>合计</td>${m.dailyTotals.map((t) => `<td>${t}</td>`).join("")}<td>${m.grandTotal}</td></tr>
              </tfoot>
            </table>
          </div>
        `).join("")
        : `<div class="empty-state compact"><strong>暂无每日到岗矩阵数据</strong><span>请先选择有效日期范围并确认已导入门禁记录。</span></div>`;
    }
  }
}

function renderAttendanceEvents() {
  const summary = attendanceSummary;
  if (summary) {
    const sourceSelect = document.querySelector("#attendance-source-filter");
    if (sourceSelect) {
      const currentSource = sourceSelect.value;
      sourceSelect.innerHTML = `<option value="">全部门禁点位</option>${(summary.sources || []).map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("")}`;
      sourceSelect.value = (summary.sources || []).includes(currentSource) ? currentSource : "";
    }
    const breakdown = summary.deviceHealth?.alertBreakdown || [];
    const healthList = document.querySelector("#attendance-health-list");
    if (healthList) {
      healthList.innerHTML = breakdown.length
        ? breakdown.map((item) => `<div class="attendance-health-item"><span>${escapeHtml(item.label)}</span><strong>${item.count} 次</strong></div>`).join("")
        : `<div class="empty-state compact"><strong>终端运行平稳</strong><span>当前范围内没有设备告警或认证失败。</span></div>`;
    }
  }

  const canManageImports = true;
  const importsList = document.querySelector("#attendance-imports-list");
  if (importsList) {
    importsList.innerHTML = attendanceImports.length
      ? attendanceImports.map((imp) => `<div class="attendance-import-row">
        <div><strong>${escapeHtml(imp.fileName)}</strong><small>${escapeHtml(imp.sourceLabel)} · 新增 ${imp.insertedRows} / 去重 ${imp.duplicateRows} · ${escapeHtml(imp.dateFrom || "—")} ~ ${escapeHtml(imp.dateTo || "—")} · ${escapeHtml(imp.uploadedByName || "系统")}</small></div>
        ${canManageImports ? `<button class="text-button delete-import-action" data-import-id="${escapeHtml(imp.id)}" type="button">删除批次</button>` : ""}
      </div>`).join("")
      : `<div class="empty-state compact"><strong>暂无导入记录</strong><span>管理员上传 Excel/CSV 后会显示批次明细。</span></div>`;
  }

  const eventsBody = document.querySelector("#attendance-events-body");
  if (eventsBody) {
    eventsBody.innerHTML = attendanceEvents.length
      ? attendanceEvents.map((ev) => {
        const tone = ev.category === "attendance_pass" ? "pass" : ev.category === "device_alert" || ev.category === "auth_fail" ? "warn" : "neutral";
        return `<tr>
          <td>${escapeHtml(ev.eventTime)}</td>
          <td><strong>${escapeHtml(ev.personName || "—")}</strong>${ev.employeeNo ? ` <small>#${escapeHtml(ev.employeeNo)}</small>` : ""}</td>
          <td><small>${escapeHtml(ev.cardNo || "—")}</small></td>
          <td>${escapeHtml(ev.majorType)}</td>
          <td><span class="att-tag ${tone}">${escapeHtml(ev.minorType)}</span></td>
          <td>${escapeHtml(ev.attendanceState)}</td>
          <td>${escapeHtml(ev.sourceLabel)}</td>
        </tr>`;
      }).join("")
      : `<tr><td colspan="7"><div class="empty-state compact"><strong>暂无匹配的门禁事件</strong><span>请调整事件分类或搜索条件。</span></div></td></tr>`;
  }

  const pageInfo = document.querySelector("#attendance-events-page-info");
  if (pageInfo) pageInfo.textContent = `第 ${attendanceEventsPagination.page} / ${attendanceEventsPagination.totalPages} 页（共 ${attendanceEventsPagination.total} 条）`;
  const prevBtn = document.querySelector("#attendance-events-prev");
  const nextBtn = document.querySelector("#attendance-events-next");
  if (prevBtn) prevBtn.disabled = attendanceEventsPagination.page <= 1;
  if (nextBtn) nextBtn.disabled = attendanceEventsPagination.page >= attendanceEventsPagination.totalPages;
}

function setAttendanceTab(tab) {
  activeAttendanceTab = tab;
  document.querySelectorAll("[data-attendance-tab]").forEach((button) => {
    const active = button.dataset.attendanceTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  const panel = tab === "advisor" ? "report" : tab;
  document.querySelector("#attendance-scope-hint").hidden = panel !== "report";
  document.querySelectorAll(".attendance-tab-panel").forEach((node) => {
    node.hidden = node.id !== `attendance-panel-${panel}`;
  });
}

function clearAttendanceReportDom() {
  ["#att-report-students-body", "#att-report-months-host"].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) el.innerHTML = "";
  });
  ["#att-stat-roster", "#att-stat-present", "#att-stat-zero", "#att-stat-persondays"].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) el.textContent = "0";
  });
  const titleEl = document.querySelector("#att-report-title");
  if (titleEl) titleEl.textContent = "考勤统计";
  const periodEl = document.querySelector("#att-report-period");
  if (periodEl) periodEl.textContent = "—";
  const scopeEl = document.querySelector("#attendance-scope-hint");
  if (scopeEl) scopeEl.textContent = "";
  const unboundBanner = document.querySelector("#att-member-unbound-banner");
  if (unboundBanner) unboundBanner.hidden = true;
}

function scrubManagerAttendanceDom() {
  [
    "#attendance-roster-body",
    "#attendance-events-body",
    "#attendance-imports-list",
    "#attendance-health-list",
    "#att-advisor-chips"
  ].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) el.innerHTML = "";
  });
  const unmatchedBanner = document.querySelector("#att-unmatched-banner");
  if (unmatchedBanner) { unmatchedBanner.textContent = ""; unmatchedBanner.hidden = true; }
  const noRosterBanner = document.querySelector("#att-no-roster-banner");
  if (noRosterBanner) noRosterBanner.hidden = true;
  const advisorUserSelect = document.querySelector("#roster-advisor-user");
  if (advisorUserSelect) advisorUserSelect.innerHTML = `<option value="">按导师姓名自动匹配</option>`;
  const reportAdvisorSelect = document.querySelector("#att-report-advisor");
  if (reportAdvisorSelect) reportAdvisorSelect.innerHTML = `<option value="">全部（管理总表）</option>`;
  const sourceFilter = document.querySelector("#attendance-source-filter");
  if (sourceFilter) sourceFilter.innerHTML = `<option value="">全部门禁点位</option>`;
}

function resetEquipmentBookingFilters() {
  activeEquipBookingFilter = "all";
  const eqSearch = document.querySelector("#equipment-booking-search");
  if (eqSearch) eqSearch.value = "";
  const eqLab = document.querySelector("#equipment-booking-lab-filter");
  if (eqLab) eqLab.value = "all";
  document.querySelectorAll("[data-equip-booking-filter]").forEach((button) => {
    const active = button.dataset.equipBookingFilter === "all";
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function resetStatistics({ clearDom = true } = {}) {
  statsRequestId += 1;
  cancelActiveAttendanceUpload({ silent: true });
  cancelActiveRosterUpload({ silent: true });
  cockpitSummary = attendanceReport = attendanceSummary = null;
  attendanceRoster = [];
  attendanceImports = [];
  attendanceEvents = [];
  attendanceEventsPagination = { page: 1, pageSize: 20, total: 0, totalPages: 1 };
  cockpitLabId = activeAttendanceCategory = selectedAttendanceAdvisor = "";
  cockpitRange = "30d";
  editingRoster = null;
  selectedRosterFile = null;
  selectedAttendanceDoorFiles["3f"] = null;
  selectedAttendanceDoorFiles["4f"] = null;
  setAttendanceImportModal(false);
  setRosterModal(false);
  setRosterImportModal(false);
  const labFilter = document.querySelector("#cockpit-lab-filter");
  if (labFilter) labFilter.value = "";
  document.querySelector("#attendance-report-filter-form")?.reset();
  document.querySelector("#attendance-filter-form")?.reset();
  const rosterSearch = document.querySelector("#roster-search");
  if (rosterSearch) rosterSearch.value = "";
  document.querySelectorAll("[data-attendance-category]").forEach((button) => {
    const active = button.dataset.attendanceCategory === "";
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  if (clearDom) {
    scrubManagerAttendanceDom();
    clearAttendanceReportDom();
    [
      "#cockpit-lab-matrix",
      "#cockpit-top-members",
      "#cockpit-indicators-body"
    ].forEach((sel) => {
      const el = document.querySelector(sel);
      if (el) el.innerHTML = "";
    });
  }
  setAttendanceTab("report");
}

function clearSensitiveSessionState() {
  auditRequestId += 1;
  reservationRefreshId += 1;
  resetPasswordRequestId += 1;
  if (typeof stopReservationStatusRefresh === "function") stopReservationStatusRefresh();
  resetStatistics({ clearDom: true });
  resetEquipmentBookingFilters();
  users = [];
  auditLogs = [];
  auditPagination = { page: 1, pageSize: 20, total: 0, totalPages: 1 };
  managerDataLoadedRole = null;
  if (typeof updateStatusEpoch === "number") updateStatusEpoch += 1;
  updateStatusInFlight = false;
  updateStatusInFlightToken = null;
  updateStatus = null;
  myReservations = [];
  editingEquipment = null;
  editingMeetingRoom = null;
  editingLaboratory = null;
  editingUser = null;
  resettingUser = null;
  drawerEquipment = null;
  ["#members-list", "#audit-log-list", "#my-reservations-list", "#drawer-activity-list"].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) el.innerHTML = "";
  });
  const myResSummary = document.querySelector("#my-reservations-summary");
  if (myResSummary) myResSummary.textContent = "";
  const tempPwdVal = document.querySelector("#temporary-password-value");
  if (tempPwdVal) tempPwdVal.textContent = "";
  const tempPwdBox = document.querySelector("#temporary-password");
  if (tempPwdBox) tempPwdBox.hidden = true;
  ["#audit-filter-form", "#roster-form", "#roster-import-form", "#attendance-import-form", "#reset-password-form", "#password-change-form", "#self-password-form"].forEach((sel) => {
    document.querySelector(sel)?.reset?.();
  });
  [
    "#reservation-form button[type=submit]",
    "#maintenance-form button[type=submit]",
    "#procurement-form button[type=submit]",
    "#meeting-room-form button[type=submit]",
    "#laboratory-form button[type=submit]",
    "#equipment-form button[type=submit]",
    "#edit-equipment-form button[type=submit]",
    "#member-form button[type=submit]",
    "#edit-member-form button[type=submit]",
    "#reset-password-form button[type=submit]",
    "#equipment-status-form button[type=submit]",
    "#roster-form button[type=submit]",
    "#password-change-form button[type=submit]",
    "#self-password-form button[type=submit]",
    "#remove-equipment",
    "#update-check",
    "#update-apply",
    "#my-reservations-refresh",
    "#audit-refresh",
    "#calendar-refresh"
  ].forEach((sel) => releaseActionButton(document.querySelector(sel)));
  [
    "#current-password", "#new-password", "#confirm-password", "#password-change-username",
    "#self-current-password", "#self-new-password", "#self-confirm-password",
    "#member-search", "#directory-search", "#equipment-search", "#calendar-resource-search"
  ].forEach((sel) => {
    const input = document.querySelector(sel);
    if (input) input.value = "";
  });
  ["#roster-import-error", "#attendance-import-error", "#roster-error", "#reset-password-error", "#password-change-error", "#self-password-error"].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) setAuthError(el);
  });
  [
    ["modal", typeof setModal === "function" ? setModal : null],
    ["equipmentModal", typeof setEquipmentModal === "function" ? setEquipmentModal : null],
    ["editEquipmentModal", typeof setEditEquipmentModal === "function" ? setEditEquipmentModal : null],
    ["maintenanceModal", typeof setMaintenanceModal === "function" ? setMaintenanceModal : null],
    ["procurementModal", typeof setProcurementModal === "function" ? setProcurementModal : null],
    ["memberModal", typeof setMemberModal === "function" ? setMemberModal : null],
    ["editMemberModal", typeof setEditMemberModal === "function" ? setEditMemberModal : null],
    ["resetPasswordModal", typeof setResetPasswordModal === "function" ? setResetPasswordModal : null],
    ["selfPasswordModal", typeof setSelfPasswordModal === "function" ? setSelfPasswordModal : null],
    ["meetingRoomModal", typeof setMeetingRoomModal === "function" ? setMeetingRoomModal : null],
    ["laboratoryModal", typeof setLaboratoryModal === "function" ? setLaboratoryModal : null],
    ["drawer", typeof setDrawer === "function" ? setDrawer : null]
  ].forEach(([, setter]) => {
    if (setter) {
      try { setter(false); } catch {}
    }
  });
}

async function requestStatistics(view, tab) {
  if (view === "cockpit") {
    const params = new URLSearchParams({ range: cockpitRange });
    if (cockpitLabId) params.set("laboratoryId", cockpitLabId);
    return apiRequest(`/dashboard/summary?${params}`);
  }
  const isManagerView = ["developer", "admin"].includes(currentRole);
  if (!isManagerView) {
    const params = attendanceReportParams();
    if (currentUser?.role === "developer" && currentRole === "member") {
      params.set("simulateRole", "member");
    }
    return apiRequest(`/attendance/report?${params}`);
  }
  if (tab === "roster") return apiRequest("/attendance/roster");
  if (tab !== "events") {
    const params = attendanceReportParams();
    const report = await apiRequest(`/attendance/report?${params}`);
    // The advisor tab may open before the first management report has returned.
    if (tab === "advisor" && !params.has("advisor") && report.defaultAdvisor) {
      params.set("advisor", report.defaultAdvisor);
      return apiRequest(`/attendance/report?${params}`);
    }
    return report;
  }
  const params = attendanceFilterParams();
  const eventParams = new URLSearchParams(params);
  eventParams.set("page", String(attendanceEventsPagination.page));
  eventParams.set("pageSize", String(attendanceEventsPagination.pageSize));
  if (activeAttendanceCategory) eventParams.set("category", activeAttendanceCategory);
  return Promise.all([
    apiRequest(`/attendance/summary?${params}`),
    apiRequest(`/attendance/events?${eventParams}`),
    apiRequest("/attendance/imports")
  ]);
}

// One visible report at a time. A late response must never replace the new filters or session.
async function refreshStatistics({ resetEventsPage = false } = {}) {
  if (resetEventsPage) attendanceEventsPagination.page = 1;
  const view = document.querySelector(".nav-item.active")?.dataset.view;
  if (!currentUser || (view !== "cockpit" && view !== "attendance")) return;
  const tab = activeAttendanceTab;
  const epoch = authEpoch;
  const id = ++statsRequestId;
  const stale = () => disposed || logoutPending || epoch !== authEpoch || id !== statsRequestId;
  const root = document.querySelector(`#${view}-view`);
  const status = root.querySelector(".stats-load-status");
  const retry = status.querySelector("button");
  root.classList.add("stats-unavailable");
  status.hidden = false;
  retry.hidden = true;
  status.querySelector("span").textContent = "正在加载统计数据…";
  const reportActions = root.querySelectorAll("#attendance-print-report, #att-report-export-csv, #attendance-export-csv");
  reportActions.forEach((button) => { button.disabled = true; });
  if (view === "cockpit") updateCockpitRangeButtons();
  else document.querySelector("#attendance-print-report").hidden = tab === "events" || tab === "roster";
  try {
    const result = await requestStatistics(view, tab);
    if (stale()) return;
    if (view === "cockpit") {
      cockpitSummary = result;
      renderCockpit();
    } else {
      if (tab === "roster") attendanceRoster = result;
      else if (tab === "events") {
        const [summary, events, imports] = result;
        attendanceSummary = summary;
        attendanceEvents = events.items;
        attendanceEventsPagination = events.pagination;
        attendanceImports = imports;
      } else {
        attendanceReport = result;
      }
      renderAttendance();
    }
    root.classList.remove("stats-unavailable");
    status.hidden = true;
    reportActions.forEach((button) => { button.disabled = false; });
    if (view === "cockpit") scheduleCockpitChartResize();
    return true;
  } catch (error) {
    if (stale()) return false;
    status.querySelector("span").textContent = `统计加载失败，${error.message || "请稍后重试"}`;
    retry.hidden = false;
    return false;
  }
}

function renderAll() {
  if (disposed) return;
  refreshReservationOptions();
  renderEquipment();
  renderEquipmentBooking();
  renderDirectory();
  renderUpcoming();
  renderFullCalendar();
  renderStats();
  renderNotifications();
  renderMeetingRooms();
  renderMaintenanceRecords();
  renderProcurementRecords();
  renderAccessData();
  renderMyReservations();
  renderAuditLogs();
  renderUpdateCenter();
}

function showToast(message, tone = "success") {
  if (disposed) return;
  const toast = document.querySelector("#toast");
  document.querySelector("#toast-message").textContent = message;
  document.querySelector(".toast-check").textContent = tone === "error" ? "!" : "✓";
  toast.classList.remove("toast-success", "toast-error");
  toast.classList.add(`toast-${tone}`);
  toast.setAttribute("role", tone === "error" ? "alert" : "status");
  toast.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
  toast.classList.add("show");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove("show"), 3200);
}

function debounce(callback, delay = 180) {
  let timer;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => callback(...args), delay);
  };
}

function focusableDialogElements(container) {
  return [...container.querySelectorAll('a[href], button, input, select, textarea, iframe, [tabindex]:not([tabindex="-1"])')]
    .filter((element) => !element.disabled && !element.hidden && element.getAttribute("aria-hidden") !== "true" && element.offsetParent !== null);
}

function setManagedDialog(container, open, initialFocus = null) {
  if (disposed) return;
  const wasOpen = container.classList.contains("open");
  if (open && !wasOpen) dialogReturnFocus.set(container, document.activeElement);
  container.classList.toggle("open", open);
  container.setAttribute("aria-hidden", String(!open));
  container.inert = !open;
  if (open) {
    window.requestAnimationFrame(() => {
      const target = typeof initialFocus === "string" ? container.querySelector(initialFocus) : initialFocus;
      (target || focusableDialogElements(container)[0])?.focus();
    });
  } else if (wasOpen) {
    const returnFocus = dialogReturnFocus.get(container);
    dialogReturnFocus.delete(container);
    if (returnFocus instanceof HTMLElement && document.contains(returnFocus)) returnFocus.focus();
  }
}

function trapDialogFocus(event) {
  if (event.key !== "Tab") return;
  const openDialogs = [...document.querySelectorAll(".modal-backdrop.open, .drawer-backdrop.open")];
  const activeDialog = openDialogs[openDialogs.length - 1];
  if (!activeDialog) return;
  const focusable = focusableDialogElements(activeDialog);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  } else if (!activeDialog.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  }
}

document.addEventListener("keydown", trapDialogFocus);

function switchView(view) {
  document.querySelectorAll(".workspace-view").forEach((item) => item.classList.remove("active"));
  document.querySelector(`#${viewMap[view] || viewMap.cockpit}`).classList.add("active");
  document.body.classList.toggle("cockpit-active", view === "cockpit");
  if (view !== "cockpit") {
    document.body.classList.remove("cockpit-fullscreen");
    const fsBtn = document.querySelector("#cockpit-fullscreen-toggle");
    if (fsBtn) { fsBtn.textContent = "⛶ 全屏展示"; fsBtn.setAttribute("aria-pressed", "false"); }
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (view === "calendar" && calendarMode === "resource") scrollCalendarToToday();
  if (view === "cockpit" || view === "attendance") refreshStatistics();
  else statsRequestId += 1;
  if (view === "overview") {
    renderUpcoming();
    renderStats();
    renderNotifications();
  }
}

function setRosterModal(open, record = null) {
  if (!rosterModal) return;
  editingRoster = open ? record : null;
  editingRosterInitial = open && record
    ? { advisorUserId: record.advisorUserId || "", updatedAt: record.updatedAt || "", version: Number.isInteger(record.version) ? record.version : null }
    : null;
  const form = document.querySelector("#roster-form");
  setAuthError(document.querySelector("#roster-error"));
  const confirmWrap = document.querySelector("#roster-confirm-advisor-wrap");
  const confirmCheckbox = document.querySelector("#roster-confirm-advisor");
  if (confirmCheckbox) confirmCheckbox.checked = false;
  if (open) {
    const advisorUserSelect = document.querySelector("#roster-advisor-user");
    if (advisorUserSelect) {
      const options = [`<option value="">按导师姓名自动匹配</option>`];
      for (const u of users) {
        options.push(`<option value="${escapeHtml(u.id)}">${escapeHtml(u.displayName)} (@${escapeHtml(u.username)})${u.active === false ? " [已停用]" : ""}</option>`);
      }
      if (record?.advisorUserId && !users.some((u) => u.id === record.advisorUserId)) {
        options.push(`<option value="${escapeHtml(record.advisorUserId)}">当前已绑定账号（保留原绑定）</option>`);
      }
      advisorUserSelect.innerHTML = options.join("");
    }
    document.querySelector("#roster-modal-title").textContent = record ? "编辑考勤学生" : "新增考勤学生";
    document.querySelector("#roster-student-name").value = record?.studentName || "";
    document.querySelector("#roster-student-no").value = record?.studentNo || "";
    document.querySelector("#roster-employee-no").value = record?.employeeNo || "";
    document.querySelector("#roster-advisor-name").value = record?.advisorName || "";
    if (advisorUserSelect) advisorUserSelect.value = record?.advisorUserId || "";
    if (confirmWrap) {
      const selectedLink = record?.advisorUserId
        ? record.advisorUsers?.find((u) => u.id === record.advisorUserId)
        : null;
      confirmWrap.hidden = !(record && selectedLink && selectedLink.bindingSource !== "explicit");
    }
    document.querySelector("#roster-degree-level").value = record?.degreeLevel || "硕士";
    document.querySelector("#roster-notes").value = record?.notes || "";
  } else {
    if (confirmWrap) confirmWrap.hidden = true;
    form.reset();
  }
  setManagedDialog(rosterModal, open, "#roster-student-name");
}

function createUploadSignal(parentController, timeoutMs = 60_000) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.any([parentController.signal, AbortSignal.timeout(timeoutMs)]), cleanup() {} };
  }
  const combined = new AbortController();
  const onParentAbort = () => combined.abort(parentController.signal.reason);
  if (parentController.signal.aborted) {
    combined.abort(parentController.signal.reason);
    return { signal: combined.signal, cleanup() {} };
  }
  parentController.signal.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    try { combined.abort(new DOMException("Upload timed out", "TimeoutError")); } catch { combined.abort(); }
  }, timeoutMs);
  return {
    signal: combined.signal,
    cleanup() {
      clearTimeout(timer);
      parentController.signal.removeEventListener("abort", onParentAbort);
    }
  };
}

function setRosterUploadLocked(locked) {
  rosterUploadInFlight = locked;
  const input = document.querySelector("#roster-import-file");
  const dropzone = document.querySelector("#roster-dropzone");
  const submit = document.querySelector('#roster-import-form button[type="submit"]');
  if (input) input.disabled = locked;
  if (dropzone) dropzone.classList.toggle("is-locked", locked);
  if (submit) submit.disabled = locked;
}

function cancelActiveRosterUpload({ silent = false } = {}) {
  const wasInFlight = rosterUploadInFlight;
  rosterUploadTaskId += 1;
  if (rosterUploadAbort) {
    try { rosterUploadAbort.abort(); } catch {}
    rosterUploadAbort = null;
  }
  setRosterUploadLocked(false);
  if (wasInFlight && !silent) {
    showToast("已取消本次名单上传等待（如服务器已接收，请稍后刷新核对）", "error");
  }
}

function setRosterImportModal(open) {
  if (!rosterImportModal) return;
  setAuthError(document.querySelector("#roster-import-error"));
  if (!open) {
    if (rosterUploadInFlight) cancelActiveRosterUpload({ silent: false });
    document.querySelector("#roster-import-form")?.reset();
    selectedRosterFile = null;
    const meta = document.querySelector("#roster-file-meta");
    if (meta) meta.textContent = "支持 .xlsx / .csv，兼容四列模板（学生姓名、学号、导师姓名、硕士/博士；可选门禁工号、备注）";
  }
  setManagedDialog(rosterImportModal, open, "#roster-import-file");
}

function setAttendanceUploadLocked(locked) {
  attendanceUploadInFlight = locked;
  for (const door of attendanceDoorConfigs) {
    const input = document.querySelector(`#attendance-import-file-${door.key}`);
    const clearBtn = document.querySelector(`[data-clear-door="${door.key}"]`);
    const dropzone = document.querySelector(`#attendance-dropzone-${door.key}`);
    if (input) input.disabled = locked;
    if (clearBtn) clearBtn.disabled = locked;
    if (dropzone) dropzone.classList.toggle("is-locked", locked);
  }
  const submit = document.querySelector('#attendance-import-form button[type="submit"]');
  if (submit) submit.disabled = locked;
}

function cancelActiveAttendanceUpload({ silent = false } = {}) {
  const wasInFlight = attendanceUploadInFlight;
  attendanceUploadTaskId += 1;
  if (attendanceUploadAbort) {
    try { attendanceUploadAbort.abort(); } catch {}
    attendanceUploadAbort = null;
  }
  setAttendanceUploadLocked(false);
  if (wasInFlight && !silent) {
    showToast("已取消后续门禁记录上传（若前序文件已发往服务器，请稍后在批次列表核对）", "error");
  }
}

function setAttendanceImportModal(open) {
  if (!attendanceImportModal) return;
  setAuthError(document.querySelector("#attendance-import-error"));
  if (!open) {
    if (attendanceUploadInFlight) cancelActiveAttendanceUpload({ silent: false });
    document.querySelector("#attendance-import-form")?.reset();
    updateSelectedDoorFile("3f", null);
    updateSelectedDoorFile("4f", null);
  }
  setManagedDialog(attendanceImportModal, open, "#attendance-import-file-3f");
}

function setModal(open) {
  const initialFocus = reservationKind === "room" ? "#reservation-room" : "#reservation-equipment";
  setManagedDialog(modal, open, initialFocus);
  if (open) {
    setAuthError(document.querySelector("#reservation-time-error"));
    setReservationKind(reservationKind);
  }
}

function setReservationKind(kind) {
  const equipmentAvailable = !document.querySelector("#reservation-equipment").disabled;
  const roomAvailable = !document.querySelector("#reservation-room").disabled;
  if (kind === "equipment" && !equipmentAvailable && roomAvailable) kind = "room";
  if (kind === "room" && !roomAvailable && equipmentAvailable) kind = "equipment";
  reservationKind = kind;
  const isRoom = kind === "room";
  document.querySelector("#reservation-equipment-field").hidden = isRoom;
  document.querySelector("#reservation-room-field").hidden = !isRoom;
  document.querySelector("#reservation-equipment").required = !isRoom;
  document.querySelector("#reservation-room").required = isRoom;
  document.querySelectorAll("[data-reservation-kind]").forEach((button) => {
    const active = button.dataset.reservationKind === kind;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelector("#modal-title").textContent = isRoom ? "新建会议室预约" : "新建设备预约";
  if (isRoom) {
    document.querySelector("#reservation-people").removeAttribute("max");
  } else {
    document.querySelector("#reservation-people").max = "12";
  }
  (isRoom ? document.querySelector("#reservation-room") : document.querySelector("#reservation-equipment")).focus();
}

function setEquipmentModal(open) {
  setManagedDialog(equipmentModal, open, "#new-equipment-name");
}

function setMeetingRoomModal(open, room = null) {
  editingMeetingRoom = open ? room : null;
  const form = document.querySelector("#meeting-room-form");
  const activeField = document.querySelector(".meeting-room-active-field");
  setAuthError(document.querySelector("#meeting-room-error"));
  if (open) {
    document.querySelector("#meeting-room-modal-title").textContent = room ? "编辑会议室" : "新增会议室";
    document.querySelector("#meeting-room-name").value = room?.name || "";
    document.querySelector("#meeting-room-code").value = room?.code || "";
    document.querySelector("#meeting-room-capacity").value = room?.capacity || 12;
    document.querySelector("#meeting-room-location").value = room?.location || "";
    document.querySelector("#meeting-room-active").value = String(room?.active ?? true);
    activeField.hidden = !room;
  } else {
    form.reset();
    activeField.hidden = true;
  }
  setManagedDialog(meetingRoomModal, open, "#meeting-room-name");
}

function setLaboratoryModal(open, laboratory = null) {
  editingLaboratory = open ? laboratory : null;
  const form = document.querySelector("#laboratory-form");
  const activeField = document.querySelector(".laboratory-active-field");
  setAuthError(document.querySelector("#laboratory-error"));
  if (open) {
    document.querySelector("#laboratory-modal-title").textContent = laboratory ? "编辑实验室" : "新增实验室";
    document.querySelector("#laboratory-name").value = laboratory?.name || "";
    document.querySelector("#laboratory-code").value = laboratory?.code || "";
    document.querySelector("#laboratory-alias").value = laboratory?.alias || "";
    document.querySelector("#laboratory-sort-order").value = laboratory?.sortOrder ?? "";
    document.querySelector("#laboratory-active").value = String(laboratory?.active ?? true);
    activeField.hidden = !laboratory;
  } else {
    form.reset();
    activeField.hidden = true;
  }
  setManagedDialog(laboratoryModal, open, "#laboratory-name");
}

function ensureLaboratoryOption(selector, laboratory) {
  if (!laboratory || laboratory.active) return;
  const select = document.querySelector(selector);
  if (!select) return;
  const safeId = typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(laboratory.id)
    : String(laboratory.id).replace(/["\\]/g, "\\$&");
  if (typeof select.querySelector === "function" && select.querySelector(`option[value="${safeId}"]`)) return;
  select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(laboratory.id)}">${escapeHtml(laboratory.name)} - ${escapeHtml(laboratory.alias)}（已停用）</option>`);
}

function ensureFallbackLaboratoryOption(selector, laboratoryId, laboratoryName = "") {
  if (!laboratoryId) return;
  const select = document.querySelector(selector);
  if (!select) return;
  const safeId = typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(laboratoryId)
    : String(laboratoryId).replace(/["\\]/g, "\\$&");
  if (typeof select.querySelector === "function" && select.querySelector(`option[value="${safeId}"]`)) return;
  const label = laboratoryName ? `${laboratoryName}（已停用 / 保留当前归属）` : "已停用实验室（保留当前归属）";
  select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(laboratoryId)}">${escapeHtml(label)}</option>`);
}

function setEditEquipmentModal(open, item = null) {
  editingEquipment = open ? item : null;
  setAuthError(document.querySelector("#edit-equipment-error"));
  if (open && item) {
    renderLaboratoryOptions();
    document.querySelector("#edit-equipment-name").value = item.name;
    document.querySelector("#edit-equipment-code").value = item.code;
    document.querySelector("#edit-equipment-metric").value = item.metric;
    document.querySelector("#edit-equipment-owner").value = item.owner;
    const laboratory = laboratories.find((entry) => entry.name === item.lab);
    ensureLaboratoryOption("#edit-equipment-laboratory", laboratory);
    if (!laboratory) {
      document.querySelector("#edit-equipment-laboratory").insertAdjacentHTML("beforeend", `<option value="">${escapeHtml(item.lab)}（保留当前归属）</option>`);
    }
    document.querySelector("#edit-equipment-laboratory").value = laboratory?.id || "";
  }
  setManagedDialog(editEquipmentModal, open, "#edit-equipment-name");
}

function setMaintenanceModal(open) {
  if (open) {
    document.querySelector("#maintenance-date").value = currentDate;
  } else {
    document.querySelector("#maintenance-form").reset();
  }
  setManagedDialog(maintenanceModal, open, "#maintenance-equipment");
}

function setProcurementModal(open) {
  if (open) {
    document.querySelector("#procurement-date").value = currentDate;
  } else {
    document.querySelector("#procurement-form").reset();
  }
  setManagedDialog(procurementModal, open, "#procurement-equipment");
}

function setMemberModal(open) {
  setAuthError(document.querySelector("#member-form-error"));
  if (!open) {
    document.querySelector("#member-form")?.reset?.();
    ["#new-member-name", "#new-member-username"].forEach((sel) => {
      const el = document.querySelector(sel);
      if (el) el.value = "";
    });
  }
  setManagedDialog(memberModal, open, "#new-member-name");
}

function setEditMemberModal(open, user = null) {
  editingUser = open ? user : null;
  setAuthError(document.querySelector("#edit-member-form-error"));
  if (open && user) {
    renderLaboratoryOptions();
    document.querySelector("#edit-member-name").value = user.displayName;
    document.querySelector("#edit-member-username").value = user.username;
    const roleSelect = document.querySelector("#edit-member-role");
    roleSelect.value = user.role;
    roleSelect.disabled = user.role === "developer" || user.id === currentUser?.id;
    const laboratory = laboratories.find((entry) => entry.id === user.laboratoryId);
    ensureLaboratoryOption("#edit-member-laboratory", laboratory);
    if (user.laboratoryId && !laboratory && typeof ensureFallbackLaboratoryOption === "function") {
      ensureFallbackLaboratoryOption("#edit-member-laboratory", user.laboratoryId, user.laboratoryName);
    }
    document.querySelector("#edit-member-laboratory").value = user.laboratoryId || "";
  } else if (!open) {
    document.querySelector("#edit-member-form")?.reset?.();
    ["#edit-member-name", "#edit-member-username", "#edit-member-laboratory"].forEach((sel) => {
      const el = document.querySelector(sel);
      if (el) el.value = "";
    });
  }
  setManagedDialog(editMemberModal, open, "#edit-member-name");
}

function setResetPasswordModal(open, user = null) {
  if (!open) resetPasswordRequestId += 1;
  resettingUser = open ? user : null;
  setAuthError(document.querySelector("#reset-password-error"));
  document.querySelector("#temporary-password-value").textContent = "";
  document.querySelector("#temporary-password").hidden = true;
  releaseActionButton(document.querySelector("#reset-password-form button[type=submit]"));
  if (open && user) {
    document.querySelector("#reset-member-avatar").textContent = user.displayName.slice(0, 1);
    document.querySelector("#reset-member-name").textContent = user.displayName;
    document.querySelector("#reset-member-username").textContent = user.username;
  } else if (!open) {
    ["#reset-member-avatar", "#reset-member-name", "#reset-member-username"].forEach((sel) => {
      const el = document.querySelector(sel);
      if (el) el.textContent = "";
    });
  }
  setManagedDialog(resetPasswordModal, open, "#reset-password-form button[type=submit]");
}

function setDrawer(open) {
  setManagedDialog(drawer, open, ".close-drawer");
}

function setRoleMenu(open) {
  if (currentUser?.role !== "developer") return;
  roleMenu.hidden = !open;
  roleSwitcher.setAttribute("aria-expanded", String(open));
  roleSwitcher.classList.toggle("open", open);
  if (open) document.querySelector(`[data-role-option="${currentRole}"]`)?.focus();
}

function updateRoleGuide() {
  const role = roleDefinitions[currentRole];
  document.querySelector("#guide-role-tab-label").textContent = `${role.label}指南`;
  document.querySelector("#guide-role-content").innerHTML = roleGuideContent[currentRole];
  document.querySelector(".guide-header > div > p:last-child").textContent = `${role.label} · 设备查询、预约、统计与考勤说明`;

  guideTabs.forEach((tab) => { tab.hidden = !role.guideSections.includes(tab.dataset.guideSection); });
  guideTabs.filter((tab) => !tab.hidden).forEach((tab, index) => { tab.querySelector("span").textContent = String(index + 1).padStart(2, "0"); });
  document.querySelectorAll(".guide-admin-only").forEach((element) => { element.hidden = !["developer", "admin"].includes(currentRole); });
  document.querySelectorAll(".guide-developer-only").forEach((element) => { element.hidden = currentRole !== "developer"; });
  document.querySelector("#guide-records-heading").textContent = "维修、保养与采购记录";
  document.querySelector("#guide-records-lead").textContent = "所有成员都可查询并新增维修、保养和采购记录，保存后会立即同步到业务列表。";
  const activeTab = guideTabs.find((tab) => tab.classList.contains("active") && !tab.hidden);
  activateGuideSection(activeTab?.dataset.guideSection || "practice");
}

function applyRoleView(role, announce = false) {
  const actualRole = roleDefinitions[currentUser?.role] ? currentUser.role : "member";
  const nextRole = actualRole === "developer" && roleDefinitions[role] ? role : actualRole;
  if (!roleDefinitions[nextRole]) return;
  role = nextRole;
  if (currentRole !== role) clearGuidePractice();
  currentRole = role;
  if (currentRole === "developer" && ["queued", "running"].includes(updateStatus?.state)) startUpdateStatusPolling();
  else stopUpdateStatusPolling();
  const definition = roleDefinitions[role];
  document.body.dataset.role = role;
  if (actualRole === "developer") {
    try { localStorage.setItem("lab-resource-view-role", role); } catch { /* Storage is optional. */ }
  }

  document.querySelector("#role-view-label").textContent = `当前：${definition.label}`;
  document.querySelector("#sidebar-user-name").textContent = currentUser.displayName;
  document.querySelector("#sidebar-user-avatar").textContent = currentUser.displayName.slice(0, 1);
  document.querySelector("#topbar-role-avatar").textContent = definition.avatar;
  updatePageGreeting();
  roleSwitcher.disabled = actualRole !== "developer";
  roleSwitcher.querySelector(".role-switch-chevron").hidden = actualRole !== "developer";
  if (actualRole !== "developer") roleMenu.hidden = true;
  document.querySelectorAll("[data-role-option]").forEach((option) => {
    const active = option.dataset.roleOption === role;
    option.classList.toggle("active", active);
    option.setAttribute("aria-pressed", String(active));
  });

  document.querySelectorAll(".nav-item[data-view]").forEach((button) => { button.hidden = !definition.views.includes(button.dataset.view); });
  document.querySelectorAll(".nav-group").forEach((group) => {
    group.hidden = !group.querySelector(".nav-item:not([hidden])");
  });
  const canManageEquipment = ["developer", "admin", "member"].includes(role);
  const canManageMembers = ["developer", "admin"].includes(role);
  document.querySelector("#open-equipment-form").hidden = !canManageEquipment;
  document.querySelector("#open-member-form").hidden = !canManageMembers;
  document.querySelectorAll(".manager-only").forEach((element) => { element.hidden = !canManageMembers; });
  document.querySelector(".directory-actions").hidden = !canManageEquipment;

  const activeView = document.querySelector(".nav-item.active")?.dataset.view;
  if (!definition.views.includes(activeView)) {
    const fallbackView = definition.views.includes("cockpit") ? "cockpit" : "overview";
    document.querySelector(`[data-view="${fallbackView}"]`).click();
  }
  if (!canManageMembers) {
    auditRequestId += 1;
    resetPasswordRequestId += 1;
    managerDataLoadedRole = null;
    if (typeof updateStatusEpoch === "number") updateStatusEpoch += 1;
    updateStatusInFlight = false;
    updateStatusInFlightToken = null;
    updateStatus = null;
    users = [];
    auditLogs = [];
    auditPagination = { page: 1, pageSize: 20, total: 0, totalPages: 1 };
    ["#members-list", "#audit-log-list"].forEach((sel) => {
      const el = document.querySelector(sel);
      if (el) el.innerHTML = "";
    });
    document.querySelector("#audit-filter-form")?.reset?.();
    const attReportSearch = document.querySelector("#att-report-search");
    if (attReportSearch) attReportSearch.value = "";
    attendanceRoster = [];
    attendanceImports = [];
    attendanceEvents = [];
    attendanceSummary = null;
    attendanceReport = null;
    selectedAttendanceAdvisor = "";
    scrubManagerAttendanceDom();
    clearAttendanceReportDom();
    resetEquipmentBookingFilters();
    const tempPwdVal = document.querySelector("#temporary-password-value");
    if (tempPwdVal) tempPwdVal.textContent = "";
    const tempPwdBox = document.querySelector("#temporary-password");
    if (tempPwdBox) tempPwdBox.hidden = true;
    setResetPasswordModal(false);
    setMemberModal(false);
    setEditMemberModal(false);
    setAttendanceImportModal(false);
    setRosterModal(false);
    setRosterImportModal(false);
    if (activeAttendanceTab !== "advisor") setAttendanceTab("advisor");
  } else {
    if (typeof attendanceReport !== "undefined" && attendanceReport?.isManager === false) {
      attendanceReport = null;
      selectedAttendanceAdvisor = "";
    }
    if (activeAttendanceTab === "advisor" && !selectedAttendanceAdvisor) {
      setAttendanceTab("report");
    }
    if (["developer", "admin"].includes(currentUser?.role)) {
      const loadedRole = typeof managerDataLoadedRole === "string" ? managerDataLoadedRole : null;
      if (loadedRole !== role && typeof loadApplicationData === "function") {
        const ctx = captureSessionContext(true);
        loadApplicationData().catch((error) => {
          if (!isSessionCurrent(ctx)) return;
          showToast(`管理数据加载失败，请重试或重新切换视图：${error?.message || "请检查网络"}`, "error");
        });
      } else {
        if (!auditLogs.length) refreshAuditLogs().catch(() => {});
        if (!users.length) {
          const ctx = captureSessionContext(true);
          apiRequest("/users").then((loadedUsers) => {
            if (!isSessionCurrent(ctx) || !Array.isArray(loadedUsers)) return;
            users = loadedUsers;
            renderAccessData();
          }).catch(() => {});
        }
      }
    }
  }
  renderAccessData();
  renderEquipmentBooking();
  renderUpcoming();
  renderMeetingRooms();
  updateRoleGuide();
  if (activeView === "attendance" && currentUser) refreshStatistics();
  if (announce) showToast(`已切换为${definition.label}模拟视图`);
}

function setGuideModal(open) {
  if (disposed) return;
  const wasOpen = guideModal.classList.contains("open");
  if (open && !wasOpen) {
    activateGuideSection("practice");
    document.querySelector(".sidebar").classList.remove("mobile-open");
  }
  const activeTab = guideTabs.find((tab) => tab.classList.contains("active"));
  setManagedDialog(guideModal, open, activeTab);
  if (!open) clearGuidePractice();
  else if (activeTab?.dataset.guideSection === "practice") loadGuidePractice();
}

function clearGuidePractice() {
  window.clearTimeout(guidePracticeLoadTimer);
  guidePracticeLoadTimer = null;
  guidePracticeAbort?.abort();
  guidePracticeAbort = null;
  guidePracticeRole = null;
  guidePracticeCleanup?.();
  guidePracticeCleanup = null;
  guidePracticeFrame.onload = null;
  guideModal.classList.remove("tutorial-session");
  guidePracticeFrame.removeAttribute("srcdoc");
  guidePracticeFrame.hidden = true;
}

async function loadGuidePractice() {
  if (tutorial || disposed) return;
  if (!guideModal.classList.contains("open") || !currentUser) return;
  if (guidePracticeRole === currentRole) return;
  clearGuidePractice();
  const controller = new AbortController();
  guidePracticeAbort = controller;
  guidePracticeRole = currentRole;
  const loading = document.querySelector("#guide-practice-loading");
  const error = document.querySelector("#guide-practice-error");
  loading.hidden = false;
  error.hidden = true;
  try {
    // Load static teaching content only. Child CSP blocks business connections and form destinations.
    const response = await fetch("./tutorial.html", { credentials: "omit", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
    if (!response.ok) throw new Error("Tutorial load failed");
    const source = await response.text();
    const assets = await TutorialModel.loadAssets(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
    if (!source.includes('<body data-role="member">')) throw new Error("Invalid tutorial document");
    if (disposed || controller.signal.aborted || guidePracticeAbort !== controller) return;
    const role = ["member", "admin", "developer"].includes(currentRole) ? currentRole : "member";
    // Safari requires allow-scripts for host-owned event listeners too. Child CSP still blocks its own scripts.
    // Both iframe levels use this policy; requests remain on the required in-memory adapter.
    guidePracticeFrame.onload = () => {
      if (disposed || controller.signal.aborted || guidePracticeAbort !== controller) return;
      if (!guidePracticeFrame.contentDocument?.querySelector("#classroom")) return;
      try {
        guidePracticeFrame.contentDocument.body?.classList?.toggle("cockpit-dark", cockpitTheme === "dark");
        guidePracticeFrame.hidden = false;
        guidePracticeCleanup = TutorialModel.mount(guidePracticeFrame.contentDocument, {
          assets,
          onStageChange: (active) => guideModal.classList.toggle("tutorial-session", active),
          onClose: () => setGuideModal(false),
          onHelp: () => activateGuideSection("start", true)
        });
        window.clearTimeout(guidePracticeLoadTimer);
        guidePracticeLoadTimer = null;
        loading.hidden = true;
      } catch {
        clearGuidePractice();
        loading.hidden = true;
        error.hidden = false;
      }
    };
    guidePracticeLoadTimer = window.setTimeout(() => {
      if (guidePracticeAbort !== controller) return;
      clearGuidePractice();
      loading.hidden = true;
      error.hidden = false;
    }, 10_000);
    guidePracticeFrame.srcdoc = source
      .replace("script-src 'self'", "script-src 'none'")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace('<body data-role="member">', `<body data-role="${role}">`);
  } catch {
    if (disposed || controller.signal.aborted || guidePracticeAbort !== controller) return;
    guidePracticeRole = null;
    loading.hidden = true;
    error.hidden = false;
  }
}

function setSelfPasswordModal(open) {
  setAuthError(document.querySelector("#self-password-error"));
  if (!open) document.querySelector("#self-password-form").reset();
  setManagedDialog(selfPasswordModal, open, "#self-current-password");
}

function activateGuideSection(section, focusTab = false) {
  if (!roleDefinitions[currentRole].guideSections.includes(section)) section = "practice";
  const interactive = section === "practice";
  guideModal.classList.toggle("interactive", interactive);
  document.querySelector(".guide-content").classList.toggle("is-interactive", interactive);
  if (!interactive) clearGuidePractice();
  guideTabs.forEach((tab) => {
    const active = tab.dataset.guideSection === section;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active && focusTab) tab.focus();
  });
  document.querySelectorAll("[data-guide-panel]").forEach((panel) => {
    const active = panel.dataset.guidePanel === section;
    panel.hidden = !active;
    panel.classList.toggle("active", active);
  });
  document.querySelector(".guide-content").scrollTop = 0;
  if (interactive) loadGuidePractice();
}

function equipmentRowAction(id) {
  const rows = [...document.querySelectorAll("tr[data-equipment-id]")].filter((item) => item.dataset.equipmentId === id);
  const row = rows.find((item) => item.offsetParent !== null) || rows[0];
  return row?.querySelector(".row-action") || null;
}

function openEquipmentDetail(id, returnFocus = null) {
  drawerEquipment = equipment.find((item) => item.id === id);
  if (!drawerEquipment) return;
  document.querySelector("#drawer-equipment-name").textContent = drawerEquipment.name;
  document.querySelector("#drawer-equipment-code").textContent = drawerEquipment.code;
  document.querySelector("#drawer-icon").textContent = drawerEquipment.icon;
  document.querySelector("#drawer-icon").className = `equipment-thumb ${drawerEquipment.thumb}`;
  document.querySelector("#drawer-status").textContent = drawerEquipment.label || statusLabels[drawerEquipment.status];
  document.querySelector("#drawer-status").className = `status-badge ${statusClasses[drawerEquipment.status]}`;
  document.querySelector("#drawer-status-select").value = drawerEquipment.status;
  document.querySelector("#drawer-lab").textContent = drawerEquipment.lab;
  document.querySelector("#drawer-owner").textContent = drawerEquipment.owner;
  document.querySelector("#drawer-metric").textContent = drawerEquipment.metric;
  renderEquipmentActivity(drawerEquipment.id);
  const reserveButton = document.querySelector("#reserve-from-drawer");
  reserveButton.disabled = ["maintenance", "disabled", "retired"].includes(drawerEquipment.status);
  reserveButton.title = reserveButton.disabled ? "当前状态不可预约" : "";
  setDrawer(true);
  if (returnFocus) dialogReturnFocus.set(drawer, returnFocus);
}

function renderEquipmentActivity(equipmentId) {
  const activity = [
    ...reservations.filter((item) => item.equipmentId === equipmentId).map((item) => {
      const liveStatus = effectiveReservationStatus(item);
      return {
        date: item.date,
        sort: `${item.date}T${item.start}`,
        title: `设备预约 · ${item.start}-${item.end} · ${reservationStatusLabels[liveStatus] || liveStatus}`,
        detail: `${item.requesterName} · ${item.purpose}`,
        tone: "booking"
      };
    }),
    ...maintenanceRecords.filter((item) => item.equipmentId === equipmentId).map((item) => ({ date: item.date, sort: `${item.date}T23:59`, title: `${item.type === "maintenance" ? "保养" : "维修"} · ${maintenanceStatusLabel(item.status)}`, detail: item.description, tone: "maintenance" })),
    ...procurementRecords.filter((item) => item.equipmentId === equipmentId).map((item) => ({ date: item.date, sort: `${item.date}T22:00`, title: `采购 · ${procurementStatusLabel(item.status)}`, detail: `${item.vendor} · ${formatCurrency(item.amount)}`, tone: "procurement" }))
  ].sort((left, right) => right.sort.localeCompare(left.sort)).slice(0, 5);
  document.querySelector("#drawer-activity-list").innerHTML = activity.length
    ? activity.map((item) => `<div class="drawer-activity-item ${item.tone}"><span></span><div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.date)} · ${escapeHtml(item.detail)}</small></div></div>`).join("")
    : `<div class="empty-state compact"><strong>暂无动态</strong><span>该设备还没有预约、维修或采购记录。</span></div>`;
}

function refreshReservationOptions() {
  const bookable = equipment.filter((item) => !["maintenance", "disabled", "retired"].includes(item.status));
  const select = document.querySelector("#reservation-equipment");
  select.innerHTML = bookable.length
    ? bookable.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("")
    : `<option value="">暂无可预约设备</option>`;
  select.disabled = !bookable.length;
  const roomSelect = document.querySelector("#reservation-room");
  const activeRooms = meetingRooms.filter((room) => room.active);
  roomSelect.innerHTML = activeRooms.length ? activeRooms.map((room) => `<option value="${escapeHtml(room.id)}">${escapeHtml(room.name)}</option>`).join("") : `<option value="">暂无可预约会议室</option>`;
  roomSelect.disabled = !activeRooms.length;
  document.querySelector('[data-reservation-kind="equipment"]').disabled = !bookable.length;
  document.querySelector('[data-reservation-kind="room"]').disabled = !activeRooms.length;
  document.querySelectorAll("#open-reservation, #calendar-reserve").forEach((button) => { button.disabled = !bookable.length && !activeRooms.length; });
  document.querySelector("#open-room-reservation").disabled = !activeRooms.length;
  const allEquipmentOptions = equipment.length
    ? equipment.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${escapeHtml(item.code)}</option>`).join("")
    : `<option value="">请先新增设备</option>`;
  ["#maintenance-equipment", "#procurement-equipment"].forEach((selector) => {
    const recordSelect = document.querySelector(selector);
    recordSelect.innerHTML = allEquipmentOptions;
    recordSelect.disabled = !equipment.length;
  });
  document.querySelector("#open-maintenance-form").disabled = !equipment.length;
  document.querySelector("#open-procurement-form").disabled = !equipment.length;
}

function renderEquipmentBooking() {
  const list = document.querySelector("#equipment-booking-list");
  if (!list) return;
  const query = document.querySelector("#equipment-booking-search")?.value.trim().toLowerCase() || "";
  const labFilter = document.querySelector("#equipment-booking-lab-filter")?.value || "all";
  const filtered = equipment.filter((item) => {
    const matchesQuery = !query || [item.name, item.code, item.metric, item.lab, item.owner]
      .some((value) => String(value ?? "").toLowerCase().includes(query));
    const matchesLab = labFilter === "all" || item.lab === labFilter;
    const isBookable = item.status === "available";
    const matchesStatus = activeEquipBookingFilter === "all"
      || (activeEquipBookingFilter === "available" ? isBookable : !isBookable);
    return matchesQuery && matchesLab && matchesStatus;
  });
  list.innerHTML = filtered.length ? filtered.map((item) => {
    const isAvailable = item.status === "available";
    const upcoming = reservations
      .filter((res) => res.equipmentId === item.id && !["cancelled", "completed"].includes(res.status) && reservationEndMs(res) > Date.now())
      .sort((left, right) => `${left.date}${left.start}`.localeCompare(`${right.date}${right.start}`));
    const bookingList = upcoming.length
      ? `<div class="room-booking-list">${upcoming.slice(0, 3).map((res) => `<div class="room-booking-row"><span><strong>${escapeHtml(`${res.date.slice(5).replace("-", "月")}日 · ${res.start}-${res.end}`)}</strong><small>${escapeHtml(res.requesterName)} · ${escapeHtml(res.people)} 人 · ${reservationStatusBadge(effectiveReservationStatus(res))}</small></span>${canCancelReservation({ ...res, resourceType: "equipment" }) ? `<button class="text-button equip-booking-cancel" data-reservation-id="${escapeHtml(res.id)}" type="button">取消预约</button>` : ""}</div>`).join("")}</div>`
      : `<div class="room-booking-empty">暂无近期预约</div>`;
    return `<article class="panel meeting-room-card${isAvailable ? "" : " inactive"}"><div class="room-card-heading"><span class="equipment-thumb ${escapeHtml(item.thumb || "thumb-orange")}">${escapeHtml(item.icon || "◇")}</span><p class="kicker">${escapeHtml(item.code)}</p><h2>${escapeHtml(item.name)}</h2><span class="status-badge ${statusClasses[item.status] || "status-available"}">${escapeHtml(item.label || statusLabels[item.status])}</span><small>${escapeHtml(item.lab)} · 保管人：${escapeHtml(item.owner)}</small><p class="equipment-booking-metric">${escapeHtml(item.metric || "—")}</p></div>${bookingList}<div class="room-card-footer"><small>当前及未来 ${upcoming.length} 项预约</small><div class="room-card-actions"><button class="text-button equip-booking-calendar" data-equipment-id="${escapeHtml(item.id)}" type="button">查看排期</button><button class="secondary-button equip-booking-reserve" data-equipment-id="${escapeHtml(item.id)}" type="button"${isAvailable ? "" : " disabled"}>预约设备</button></div></div></article>`;
  }).join("") : `<div class="empty-state"><strong>${equipment.length ? "没有符合筛选条件的设备" : "尚未录入设备"}</strong><span>${equipment.length ? "请调整实验室、状态筛选或搜索关键词。" : "可在“设备台账”新增仪器设备后发起预约。"}</span></div>`;
  list.querySelectorAll(".equip-booking-reserve").forEach((button) => button.addEventListener("click", () => {
    document.querySelector("#reservation-equipment").value = button.dataset.equipmentId;
    setModal(true);
    setReservationKind("equipment");
  }));
  list.querySelectorAll(".equip-booking-calendar").forEach((button) => button.addEventListener("click", () => {
    calendarResourceFilter = "all";
    const calSearch = document.querySelector("#calendar-resource-search");
    if (calSearch) calSearch.value = "";
    document.querySelectorAll("[data-calendar-resource-filter]").forEach((pill) => {
      const active = pill.dataset.calendarResourceFilter === "all";
      pill.classList.toggle("active", active);
      pill.setAttribute("aria-pressed", String(active));
    });
    selectedCalendarResourceKey = `equipment:${button.dataset.equipmentId}`;
    document.querySelector('[data-view="calendar"]').click();
    setCalendarMode("resource");
  }));
  list.querySelectorAll(".equip-booking-cancel").forEach((button) => button.addEventListener("click", () => cancelReservation(button.dataset.reservationId, "equipment")));
}

function renderMeetingRooms() {
  const list = document.querySelector("#meeting-room-list");
  list.innerHTML = meetingRooms.length ? meetingRooms.map((room) => {
    const upcoming = roomReservations
      .filter((item) => item.meetingRoomId === room.id && !["cancelled", "completed"].includes(item.status) && reservationEndMs(item) > Date.now())
      .sort((left, right) => `${left.date}${left.start}`.localeCompare(`${right.date}${right.start}`));
    const bookingList = upcoming.length
      ? `<div class="room-booking-list">${upcoming.slice(0, 3).map((item) => `<div class="room-booking-row"><span><strong>${escapeHtml(`${item.date.slice(5).replace("-", "月")}日 · ${item.start}-${item.end}`)}</strong><small>${escapeHtml(item.requesterName)} · ${escapeHtml(item.people)} 人 · ${reservationStatusBadge(effectiveReservationStatus(item))}</small></span>${canCancelReservation(item) ? `<button class="text-button room-cancel-reservation" data-reservation-id="${escapeHtml(item.id)}" type="button">取消预约</button>` : ""}</div>`).join("")}</div>`
      : `<div class="room-booking-empty">暂无近期预约</div>`;
    const manager = ["developer", "admin"].includes(currentRole);
    return `<article class="panel meeting-room-card${room.active ? "" : " inactive"}"><div class="room-card-heading"><span class="equipment-thumb thumb-blue">▣</span><p class="kicker">${escapeHtml(room.code)}</p><h2>${escapeHtml(room.name)}</h2><span class="room-status ${room.active ? "active" : "inactive"}">${room.active ? "开放预约" : "已停用"}</span><small>${escapeHtml(room.location || "位置未填写")} · 可容纳 ${escapeHtml(room.capacity)} 人</small></div>${bookingList}<div class="room-card-footer"><small>当前及未来 ${upcoming.length} 项预约</small><div class="room-card-actions">${manager ? `<button class="text-button room-edit-action" data-room-id="${escapeHtml(room.id)}" type="button">编辑</button>` : ""}<button class="secondary-button room-reserve-action" data-room-id="${escapeHtml(room.id)}" type="button"${room.active ? "" : " disabled"}>预约会议室</button></div></div></article>`;
  }).join("") : `<div class="empty-state"><strong>暂无会议室</strong><span>当前没有可显示的会议室资源。</span></div>`;
  document.querySelectorAll(".room-reserve-action").forEach((button) => button.addEventListener("click", () => {
    document.querySelector("#reservation-room").value = button.dataset.roomId;
    setModal(true);
    setReservationKind("room");
  }));
  document.querySelectorAll(".room-cancel-reservation").forEach((button) => button.addEventListener("click", () => cancelReservation(button.dataset.reservationId, "room")));
  document.querySelectorAll(".room-edit-action").forEach((button) => button.addEventListener("click", () => setMeetingRoomModal(true, meetingRooms.find((room) => room.id === button.dataset.roomId))));
}

function renderLaboratoryOptions() {
  const activeLaboratories = laboratories.filter((laboratory) => laboratory.active);
  document.querySelector("#new-equipment-lab").innerHTML = activeLaboratories.map((laboratory) => `<option value="${escapeHtml(laboratory.name)}">${escapeHtml(laboratory.name)} - ${escapeHtml(laboratory.alias)}</option>`).join("");
  document.querySelector("#edit-equipment-laboratory").innerHTML = activeLaboratories.map((laboratory) => `<option value="${escapeHtml(laboratory.id)}">${escapeHtml(laboratory.name)} - ${escapeHtml(laboratory.alias)}</option>`).join("");
  document.querySelector("#new-member-laboratory").innerHTML = `<option value="">暂不分配实验室</option>${activeLaboratories.map((laboratory) => `<option value="${escapeHtml(laboratory.id)}">${escapeHtml(laboratory.name)} - ${escapeHtml(laboratory.alias)}</option>`).join("")}`;
  const editMemberLabSelect = document.querySelector("#edit-member-laboratory");
  const prevEditMemberLab = editMemberLabSelect ? editMemberLabSelect.value : "";
  editMemberLabSelect.innerHTML = `<option value="">暂不分配实验室</option>${activeLaboratories.map((laboratory) => `<option value="${escapeHtml(laboratory.id)}">${escapeHtml(laboratory.name)} - ${escapeHtml(laboratory.alias)}</option>`).join("")}`;
  if (editingUser && prevEditMemberLab) {
    const targetLab = laboratories.find((entry) => entry.id === prevEditMemberLab);
    if (targetLab && typeof ensureLaboratoryOption === "function") ensureLaboratoryOption("#edit-member-laboratory", targetLab);
    else if (typeof ensureFallbackLaboratoryOption === "function") ensureFallbackLaboratoryOption("#edit-member-laboratory", prevEditMemberLab, editingUser.laboratoryName);
    editMemberLabSelect.value = prevEditMemberLab;
  }
  const directoryFilter = document.querySelector("#directory-laboratory-filter");
  const selectedLaboratory = directoryFilter.value;
  const laboratoryNames = [...new Set([...activeLaboratories.map((item) => item.name), ...equipment.map((item) => item.lab)].filter(Boolean))];
  directoryFilter.innerHTML = `<option value="all">全部实验室</option>${laboratoryNames.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")}`;
  directoryFilter.value = laboratoryNames.includes(selectedLaboratory) ? selectedLaboratory : "all";
  const bookingLabFilter = document.querySelector("#equipment-booking-lab-filter");
  if (bookingLabFilter) {
    const prevBookingLab = bookingLabFilter.value;
    bookingLabFilter.innerHTML = `<option value="all">全部实验室</option>${laboratoryNames.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")}`;
    bookingLabFilter.value = laboratoryNames.includes(prevBookingLab) ? prevBookingLab : "all";
  }
  const cockpitLabSelect = document.querySelector("#cockpit-lab-filter");
  if (cockpitLabSelect) {
    cockpitLabSelect.innerHTML = `<option value="">全部实验室</option>${activeLaboratories.map((lab) => `<option value="${escapeHtml(lab.id)}">${escapeHtml(lab.name)}</option>`).join("")}`;
    if (!activeLaboratories.some((lab) => lab.id === cockpitLabId)) cockpitLabId = "";
    cockpitLabSelect.value = cockpitLabId;
  }
}

function updateDateLabels({ initializeForms = true } = {}) {
  const today = new Date(`${currentDate}T12:00:00`);
  const weekdays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
  const months = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
  document.querySelector("#overview-view .page-heading .kicker").textContent = `${weekdays[today.getDay()]} · ${today.getDate()} ${months[today.getMonth()]} ${today.getFullYear()}`;
  document.querySelector("#reservation-date").min = currentDate;
  if (initializeForms) {
    document.querySelector("#reservation-date").value = currentDate;
    document.querySelector("#maintenance-date").value = currentDate;
    document.querySelector("#procurement-date").value = currentDate;
  }
  document.querySelector(".upcoming-panel .date-badge").textContent = `${String(today.getDate()).padStart(2, "0")} ${months[today.getMonth()].slice(0, 3)}`;
  updateCalendarLabels(months);
}

function updateCalendarLabels(months = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"]) {
  const weekStart = displayedWeekStart;
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);
  const range = calendarMode === "month"
    ? `${displayedMonth.getFullYear()} 年 ${displayedMonth.getMonth() + 1} 月`
    : `${weekStart.getFullYear()} 年 ${weekStart.getMonth() + 1} 月 ${weekStart.getDate()} 日 - ${weekEnd.getFullYear()} 年 ${weekEnd.getMonth() + 1} 月 ${weekEnd.getDate()} 日`;
  document.querySelector(".calendar-range strong").textContent = range;
  document.querySelector("#calendar-previous-week").setAttribute("aria-label", calendarMode === "month" ? "上一个月" : "上一周");
  document.querySelector("#calendar-next-week").setAttribute("aria-label", calendarMode === "month" ? "下一个月" : "下一周");
  const dashboardWeekStart = startOfWeek(new Date(`${currentDate}T12:00:00`));
  const dashboardWeekEnd = new Date(dashboardWeekStart);
  dashboardWeekEnd.setDate(dashboardWeekEnd.getDate() + 6);
  document.querySelector(".schedule-panel .panel-heading p").textContent = `${dashboardWeekStart.getDate()} ${months[dashboardWeekStart.getMonth()].slice(0, 3)} - ${dashboardWeekEnd.getDate()} ${months[dashboardWeekEnd.getMonth()].slice(0, 3)} ${dashboardWeekEnd.getFullYear()}`;
  const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  [".calendar-days span"].forEach((selector) => {
    document.querySelectorAll(selector).forEach((element, index) => {
      const date = new Date(weekStart);
      date.setDate(date.getDate() + index);
      const small = element.querySelector("small");
      element.firstChild.textContent = weekdays[index];
      small.textContent = date.getDate();
      small.classList.toggle("today", localDate(date) === currentDate);
      element.classList.toggle("current", localDate(date) === currentDate);
      element.classList.toggle("selected-day", localDate(date) === currentDate);
    });
  });
}

function setAuthError(element, message = "") {
  element.textContent = message;
  element.hidden = !message;
}

function readPendingLogout() {
  try { return localStorage.getItem(logoutStorageKey) === "1"; }
  catch { return false; }
}

function setPendingLogout(pending) {
  logoutPending = pending;
  try {
    if (pending) localStorage.setItem(logoutStorageKey, "1");
    else localStorage.removeItem(logoutStorageKey);
  } catch { /* The current document stays locked even when browser storage is unavailable. */ }
}

function showLogin(message = "") {
  setGuideModal(false);
  if (disposed) return;
  stopGreetingRefresh();
  stopUpdateStatusPolling();
  authEpoch += 1;
  currentUser = null;
  if (typeof clearSensitiveSessionState === "function") clearSensitiveSessionState();
  else if (typeof resetStatistics === "function") resetStatistics();
  document.body.classList.add("auth-pending");
  document.body.classList.remove("authenticated");
  authScreen.hidden = false;
  passwordChangeScreen.hidden = true;
  setAuthError(document.querySelector("#login-error"), message);
  document.querySelector("#login-form").reset();
  document.querySelector("#logout-retry").hidden = !logoutPending;
  document.querySelector("#login-username").disabled = logoutPending;
  document.querySelector("#login-password").disabled = logoutPending;
  const loginSubmit = document.querySelector("#login-form button[type=submit]");
  if (loginSubmit) {
    buttonLockOwners.delete(loginSubmit);
    loginSubmit.disabled = logoutPending;
  }
  window.requestAnimationFrame(() => document.querySelector(logoutPending ? "#logout-retry" : "#login-username").focus());
}

function showPasswordChange() {
  if (disposed) return;
  document.body.classList.add("auth-pending");
  authScreen.hidden = true;
  passwordChangeScreen.hidden = false;
  setAuthError(document.querySelector("#password-change-error"));
  document.querySelector("#password-change-form").reset();
  document.querySelector("#password-change-username").value = currentUser?.username || "";
  window.requestAnimationFrame(() => document.querySelector("#current-password").focus());
}

async function loadApplicationData() {
  const epoch = authEpoch;
  const loadId = typeof applicationDataLoadId === "number" ? ++applicationDataLoadId : 0;
  const startUserId = currentUser?.id || null;
  const startRole = currentRole;
  const actualRole = currentUser?.role;
  const canManage = (actualRole === "developer" || actualRole === "admin") && ["developer", "admin"].includes(currentRole);
  const roomsPath = canManage ? "/meeting-rooms?includeInactive=true" : "/meeting-rooms";
  const laboratoriesPath = canManage ? "/laboratories?includeInactive=true" : "/laboratories";
  const requests = [
    apiRequest("/equipment"),
    apiRequest("/reservations"),
    apiRequest(laboratoriesPath),
    apiRequest(roomsPath),
    apiRequest("/room-reservations"),
    apiRequest("/maintenance-records"),
    apiRequest("/procurement-records"),
    apiRequest("/my-reservations")
  ];
  if (canManage) requests.push(apiRequest("/users"), apiRequest(`/audit-logs?page=1&pageSize=${auditPagination.pageSize}`));
  const shouldFetchUpdateStatus = actualRole === "developer" && currentRole === "developer" && canManage;
  const statusEpoch = shouldFetchUpdateStatus && typeof updateStatusEpoch === "number" ? ++updateStatusEpoch : 0;
  const updateStatusPromise = shouldFetchUpdateStatus
    ? (() => {
        try { return Promise.resolve(apiRequest("/update/status")).catch(() => null); }
        catch { return Promise.resolve(null); }
      })()
    : null;
  const result = await Promise.all(requests);
  if (
    disposed ||
    logoutPending ||
    epoch !== authEpoch ||
    (typeof applicationDataLoadId === "number" && loadId !== applicationDataLoadId) ||
    (currentUser?.id || null) !== startUserId ||
    currentRole !== startRole
  ) return false;
  [equipment, reservations, laboratories, meetingRooms, roomReservations, maintenanceRecords, procurementRecords] = result;
  myReservations = result[7] || [];
  const stillManagerView = (actualRole === "developer" || actualRole === "admin") && ["developer", "admin"].includes(currentRole);
  users = canManage && stillManagerView ? result[8] || [] : [];
  const auditResult = (canManage && stillManagerView && result[9]) || { items: [], pagination: { page: 1, pageSize: auditPagination.pageSize, total: 0, totalPages: 1 } };
  auditLogs = auditResult.items || [];
  auditPagination = auditResult.pagination || auditPagination;
  managerDataLoadedRole = canManage && stillManagerView ? currentRole : null;
  if (!(actualRole === "developer" && currentRole === "developer")) {
    updateStatus = null;
    stopUpdateStatusPolling();
  }
  renderLaboratoryOptions();
  renderAll();
  if (updateStatusPromise) {
    updateStatusPromise.then((statusResult) => {
      if (
        disposed ||
        logoutPending ||
        epoch !== authEpoch ||
        (typeof applicationDataLoadId === "number" && loadId !== applicationDataLoadId) ||
        (typeof updateStatusEpoch === "number" && statusEpoch !== updateStatusEpoch) ||
        (currentUser?.id || null) !== startUserId ||
        currentRole !== "developer"
      ) return;
      if (statusResult) updateStatus = statusResult;
      if (["queued", "running"].includes(updateStatus?.state)) startUpdateStatusPolling();
      else stopUpdateStatusPolling();
      if (typeof renderUpdateCenter === "function") renderUpdateCenter();
    });
  }
}

async function enterApplication() {
  const epoch = authEpoch;
  if (currentUser) {
    currentRole = currentUser.role === "developer" && typeof readStoredRole === "function" ? readStoredRole() : currentUser.role;
  }
  await loadApplicationData();
  if (disposed || logoutPending || epoch !== authEpoch || !currentUser) return;
  authScreen.hidden = true;
  passwordChangeScreen.hidden = true;
  document.body.classList.remove("auth-pending");
  document.body.classList.add("authenticated");
  document.querySelector(".workspace-button > span:first-child").lastChild.textContent = " 全部实验室";
  applyRoleView(currentRole);
  resetStatistics();
  document.querySelector('[data-view="cockpit"]').click();
  scheduleGreetingRefresh();
  if (typeof startReservationStatusRefresh === "function") startReservationStatusRefresh();
}

async function logout() {
  if (logoutRequest) return logoutRequest;
  setPendingLogout(true);
  showLogin("正在退出，请稍候…");
  const retry = document.querySelector("#logout-retry");
  retry.disabled = true;
  logoutRequest = (async () => {
    try {
      // Login/password responses can carry Set-Cookie. Revoke only after those responses settle.
      await Promise.allSettled([...pendingAuthRequests]);
      await apiRequest("/auth/logout", { method: "POST" });
      setPendingLogout(false);
      showLogin();
      return true;
    } catch (error) {
      showLogin(`退出尚未完成，请重试。服务端会话尚未确认注销：${error.message || "请检查网络"}`);
      return false;
    }
  })();
  try { return await logoutRequest; }
  finally { logoutRequest = null; retry.disabled = false; }
}

document.querySelectorAll(".equipment-panel .filter-pill[data-filter]").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".equipment-panel .filter-pill[data-filter]").forEach((item) => {
    const active = item === button;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", String(active));
  });
  activeFilter = button.dataset.filter;
  renderEquipment();
}));
document.querySelectorAll("[data-my-reservation-filter]").forEach((button) => button.addEventListener("click", () => {
  activeMyReservationFilter = button.dataset.myReservationFilter;
  document.querySelectorAll("[data-my-reservation-filter]").forEach((item) => {
    const active = item === button;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", String(active));
  });
  renderMyReservations();
}));
document.querySelector("#my-reservations-refresh").addEventListener("click", async (event) => {
  const ctx = captureSessionContext();
  const button = event.currentTarget;
  const btnToken = lockActionButton(button);
  try {
    await refreshReservationViews();
    if (!isSessionCurrent(ctx)) return;
    showToast("我的预约已刷新");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "预约数据刷新失败", "error");
  } finally {
    unlockActionButton(button, btnToken);
  }
});
document.querySelector("#audit-refresh").addEventListener("click", async (event) => {
  const ctx = captureSessionContext(true);
  const button = event.currentTarget;
  const btnToken = lockActionButton(button);
  try {
    await refreshAuditLogs();
    if (!isSessionCurrent(ctx)) return;
    showToast("操作审计已刷新");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "操作审计刷新失败", "error");
  } finally {
    unlockActionButton(button, btnToken);
  }
});
document.querySelector("#audit-filter-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext(true);
  auditPagination.page = 1;
  try { await refreshAuditLogs(); } catch (error) { if (isSessionCurrent(ctx)) showToast(error.message || "审计筛选失败", "error"); }
});
document.querySelector("#audit-reset").addEventListener("click", async () => {
  const ctx = captureSessionContext(true);
  document.querySelector("#audit-filter-form").reset();
  auditPagination.page = 1;
  try { await refreshAuditLogs(); } catch (error) { if (isSessionCurrent(ctx)) showToast(error.message || "审计重置失败", "error"); }
});
document.querySelector("#audit-previous").addEventListener("click", async () => { auditPagination.page -= 1; await refreshAuditLogs(); });
document.querySelector("#audit-next").addEventListener("click", async () => { auditPagination.page += 1; await refreshAuditLogs(); });
document.querySelector("#audit-export").addEventListener("click", () => {
  if (tutorial) { showToast("演示中不导出真实文件"); return; }
  const link = document.createElement("a");
  link.href = `/api/audit-logs.csv?${auditSearchParams({ includePage: false })}`;
  link.download = `操作审计-${currentDate}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
});
searchInput.addEventListener("input", debounce(renderEquipment));
document.querySelector("#directory-search").addEventListener("input", debounce(renderDirectory));
document.querySelector("#directory-laboratory-filter").addEventListener("change", renderDirectory);
document.querySelector("#directory-status-filter").addEventListener("change", renderDirectory);
document.querySelector("#directory-sort").addEventListener("change", renderDirectory);
document.querySelector("#export-equipment-directory").addEventListener("click", exportEquipmentDirectory);
document.querySelector("#member-search").addEventListener("input", debounce(renderAccessData));
document.querySelectorAll("#open-reservation, #calendar-reserve").forEach((button) => button.addEventListener("click", () => {
  reservationKind = document.querySelector("#reservation-equipment").disabled ? "room" : "equipment";
  setModal(true);
}));
document.querySelector("#open-room-reservation").addEventListener("click", () => { reservationKind = "room"; setModal(true); });
document.querySelector("#open-equipment-reservation")?.addEventListener("click", () => {
  if (document.querySelector("#reservation-equipment").disabled) {
    showToast("当前暂无可预约设备，请先在设备台账录入可用设备", "error");
    return;
  }
  reservationKind = "equipment";
  setModal(true);
});
document.querySelector("#equipment-booking-to-directory")?.addEventListener("click", () => document.querySelector('[data-view="equipment"]').click());
document.querySelector("#equipment-booking-search")?.addEventListener("input", debounce(renderEquipmentBooking));
document.querySelector("#equipment-booking-lab-filter")?.addEventListener("change", renderEquipmentBooking);
document.querySelectorAll("[data-equip-booking-filter]").forEach((button) => button.addEventListener("click", () => {
  activeEquipBookingFilter = button.dataset.equipBookingFilter;
  document.querySelectorAll("[data-equip-booking-filter]").forEach((item) => {
    const active = item === button;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", String(active));
  });
  renderEquipmentBooking();
}));
document.querySelector("#open-room-form").addEventListener("click", () => setMeetingRoomModal(true));
document.querySelectorAll(".close-meeting-room-modal").forEach((button) => button.addEventListener("click", () => setMeetingRoomModal(false)));
meetingRoomModal.addEventListener("click", (event) => { if (event.target === meetingRoomModal) setMeetingRoomModal(false); });
document.querySelector("#open-laboratory-form").addEventListener("click", () => setLaboratoryModal(true));
document.querySelectorAll(".close-laboratory-modal").forEach((button) => button.addEventListener("click", () => setLaboratoryModal(false)));
laboratoryModal.addEventListener("click", (event) => { if (event.target === laboratoryModal) setLaboratoryModal(false); });
document.querySelectorAll("[data-reservation-kind]").forEach((button) => button.addEventListener("click", () => setReservationKind(button.dataset.reservationKind)));
document.querySelectorAll(".close-modal").forEach((button) => button.addEventListener("click", () => setModal(false)));
modal.addEventListener("click", (event) => { if (event.target === modal) setModal(false); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const roleMenuWasOpen = !roleMenu.hidden;
  setModal(false);
  setEquipmentModal(false);
  setMeetingRoomModal(false);
  setLaboratoryModal(false);
  setEditEquipmentModal(false);
  setMaintenanceModal(false);
  setProcurementModal(false);
  setMemberModal(false);
  setEditMemberModal(false);
  setResetPasswordModal(false);
  setSelfPasswordModal(false);
  setAttendanceImportModal(false);
  setRosterModal(false);
  setRosterImportModal(false);
  setDrawer(false);
  setGuideModal(false);
  setRoleMenu(false);
  if (document.body.classList.contains("cockpit-fullscreen")) {
    document.body.classList.remove("cockpit-fullscreen");
    const fsBtn = document.querySelector("#cockpit-fullscreen-toggle");
    if (fsBtn) { fsBtn.textContent = "⛶ 全屏展示"; fsBtn.setAttribute("aria-pressed", "false"); }
  }
  if (roleMenuWasOpen) roleSwitcher.focus();
});

function reservationFormInput() {
  return {
    date: document.querySelector("#reservation-date").value,
    start: document.querySelector("#reservation-start").value,
    end: document.querySelector("#reservation-end").value,
    people: Number(document.querySelector("#reservation-people").value),
    purpose: document.querySelector("#reservation-purpose").value.trim()
  };
}

function validateReservationWindow(input) {
  const errorElement = document.querySelector("#reservation-time-error");
  let message = "";
  if (input.start && input.end && input.end <= input.start) {
    message = "预约结束时间需要晚于开始时间";
  } else if (input.date && input.start) {
    const startAt = Date.parse(`${input.date}T${input.start}:00+08:00`);
    if (!Number.isFinite(startAt) || startAt <= Date.now()) message = "预约开始时间需要晚于当前时间";
  }
  setAuthError(errorElement, message);
  ["#reservation-date", "#reservation-start", "#reservation-end"].forEach((selector) => {
    document.querySelector(selector).setAttribute("aria-invalid", String(Boolean(message)));
  });
  return !message;
}

const reservationStartInput = document.querySelector("#reservation-start");
const reservationEndInput = document.querySelector("#reservation-end");
reservationStartInput.addEventListener("input", () => {
  reservationEndInput.min = reservationStartInput.value;
  validateReservationWindow(reservationFormInput());
});
reservationEndInput.addEventListener("input", () => validateReservationWindow(reservationFormInput()));
document.querySelector("#reservation-date").addEventListener("change", () => validateReservationWindow(reservationFormInput()));

document.querySelector("#reservation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.submitter;
  const input = reservationFormInput();
  if (!validateReservationWindow(input)) {
    (input.end <= input.start ? reservationEndInput : reservationStartInput).focus();
    return;
  }
  const ctx = captureSessionContext();
  const btnToken = lockActionButton(submit);
  try {
    const isRoom = reservationKind === "room";
    const reservation = await apiRequest(isRoom ? "/room-reservations" : "/reservations", { method: "POST", body: JSON.stringify({ ...input, ...(isRoom ? { meetingRoomId: document.querySelector("#reservation-room").value } : { equipmentId: document.querySelector("#reservation-equipment").value }) }) });
    if (!isSessionCurrent(ctx)) return;
    const collection = isRoom ? roomReservations : reservations;
    collection.push(reservation);
    collection.sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`));
    renderUpcoming();
    renderFullCalendar();
    renderStats();
    renderNotifications();
    renderMeetingRooms();
    renderEquipmentBooking();
    if (drawerEquipment?.id && !isRoom) renderEquipmentActivity(drawerEquipment.id);
    setModal(false);
    event.target.reset();
    document.querySelector("#reservation-date").value = currentDate;
    setAuthError(document.querySelector("#reservation-time-error"));
    await refreshAfterMutation("预约已成功提交并生效", refreshReservationViews);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    setAuthError(document.querySelector("#reservation-time-error"), error.message || "预约提交失败");
    showToast(error.message || "预约提交失败", "error");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#open-equipment-form").addEventListener("click", () => setEquipmentModal(true));
document.querySelectorAll(".close-equipment-modal").forEach((button) => button.addEventListener("click", () => setEquipmentModal(false)));
equipmentModal.addEventListener("click", (event) => { if (event.target === equipmentModal) setEquipmentModal(false); });

document.querySelector("#open-maintenance-form").addEventListener("click", () => setMaintenanceModal(true));
document.querySelectorAll(".close-maintenance-modal").forEach((button) => button.addEventListener("click", () => setMaintenanceModal(false)));
maintenanceModal.addEventListener("click", (event) => { if (event.target === maintenanceModal) setMaintenanceModal(false); });
document.querySelector("#maintenance-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext();
  const submit = event.submitter;
  const btnToken = lockActionButton(submit);
  try {
    const record = await apiRequest("/maintenance-records", {
      method: "POST",
      body: JSON.stringify({
        equipmentId: document.querySelector("#maintenance-equipment").value,
        type: document.querySelector("#maintenance-type").value,
        status: document.querySelector("#maintenance-status").value,
        date: document.querySelector("#maintenance-date").value,
        cost: Number(document.querySelector("#maintenance-cost").value),
        description: document.querySelector("#maintenance-description").value.trim()
      })
    });
    if (!isSessionCurrent(ctx)) return;
    setMaintenanceModal(false);
    applyMaintenanceRecord(record, { prepend: true });
    await refreshAfterMutation("维修保养记录已保存");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "维修保养记录保存失败", "error");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#open-procurement-form").addEventListener("click", () => setProcurementModal(true));
document.querySelectorAll(".close-procurement-modal").forEach((button) => button.addEventListener("click", () => setProcurementModal(false)));
procurementModal.addEventListener("click", (event) => { if (event.target === procurementModal) setProcurementModal(false); });
document.querySelector("#procurement-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext();
  const submit = event.submitter;
  const btnToken = lockActionButton(submit);
  try {
    const record = await apiRequest("/procurement-records", {
      method: "POST",
      body: JSON.stringify({
        equipmentId: document.querySelector("#procurement-equipment").value,
        vendor: document.querySelector("#procurement-vendor").value.trim(),
        amount: Number(document.querySelector("#procurement-amount").value),
        date: document.querySelector("#procurement-date").value,
        status: document.querySelector("#procurement-status").value,
        notes: document.querySelector("#procurement-notes").value.trim()
      })
    });
    if (!isSessionCurrent(ctx)) return;
    procurementRecords.unshift(record);
    setProcurementModal(false);
    renderProcurementRecords();
    await refreshAfterMutation("采购记录已保存");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "采购记录保存失败", "error");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#meeting-room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext(true);
  const submit = event.submitter;
  const errorElement = document.querySelector("#meeting-room-error");
  const btnToken = lockActionButton(submit);
  setAuthError(errorElement);
  try {
    const input = {
      name: document.querySelector("#meeting-room-name").value.trim(),
      code: document.querySelector("#meeting-room-code").value.trim(),
      capacity: Number(document.querySelector("#meeting-room-capacity").value),
      location: document.querySelector("#meeting-room-location").value.trim(),
      ...(editingMeetingRoom ? { active: document.querySelector("#meeting-room-active").value === "true" } : {})
    };
    const room = await apiRequest(editingMeetingRoom ? `/meeting-rooms/${encodeURIComponent(editingMeetingRoom.id)}` : "/meeting-rooms", {
      method: editingMeetingRoom ? "PATCH" : "POST",
      body: JSON.stringify(input)
    });
    if (!isSessionCurrent(ctx)) return;
    const index = meetingRooms.findIndex((item) => item.id === room.id);
    if (index >= 0) meetingRooms[index] = room; else meetingRooms.push(room);
    meetingRooms.sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
    setMeetingRoomModal(false);
    refreshReservationOptions();
    renderMeetingRooms();
    renderFullCalendar();
    await refreshAfterMutation(index >= 0 ? "会议室信息已更新" : "会议室已创建");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    setAuthError(errorElement, error.message || "会议室保存失败");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#laboratory-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext(true);
  const submit = event.submitter;
  const errorElement = document.querySelector("#laboratory-error");
  const btnToken = lockActionButton(submit);
  setAuthError(errorElement);
  try {
    const input = {
      name: document.querySelector("#laboratory-name").value.trim(),
      code: document.querySelector("#laboratory-code").value.trim(),
      alias: document.querySelector("#laboratory-alias").value.trim(),
      sortOrder: document.querySelector("#laboratory-sort-order").value === "" ? undefined : Number(document.querySelector("#laboratory-sort-order").value),
      ...(editingLaboratory ? { active: document.querySelector("#laboratory-active").value === "true" } : {})
    };
    const laboratory = await apiRequest(editingLaboratory ? `/laboratories/${encodeURIComponent(editingLaboratory.id)}` : "/laboratories", {
      method: editingLaboratory ? "PATCH" : "POST",
      body: JSON.stringify(input)
    });
    if (!isSessionCurrent(ctx)) return;
    const index = laboratories.findIndex((item) => item.id === laboratory.id);
    if (index >= 0) laboratories[index] = laboratory; else laboratories.push(laboratory);
    laboratories.sort((left, right) => (left.sortOrder - right.sortOrder) || left.code.localeCompare(right.code));
    setLaboratoryModal(false);
    renderLaboratoryOptions();
    renderAccessData();
    await refreshAfterMutation(index >= 0 ? "实验室信息已更新" : "实验室已创建", async () => {
      await loadApplicationData();
      if (!isSessionCurrent(ctx)) return;
      const refreshedUser = users.find((user) => user.id === currentUser?.id);
      if (refreshedUser) currentUser = refreshedUser;
    });
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    setAuthError(errorElement, error.message || "实验室保存失败");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#equipment-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext();
  const submit = event.submitter;
  const btnToken = lockActionButton(submit);
  const input = {
    name: document.querySelector("#new-equipment-name").value.trim(),
    code: document.querySelector("#new-equipment-code").value.trim(),
    metric: document.querySelector("#new-equipment-metric").value.trim(),
    lab: document.querySelector("#new-equipment-lab").value,
    location: document.querySelector("#new-equipment-lab").value,
    owner: document.querySelector("#new-equipment-owner").value.trim(),
    status: document.querySelector("#new-equipment-status").value,
    icon: "◇",
    thumb: "thumb-orange"
  };
  try {
    const newEquipment = await apiRequest("/equipment", { method: "POST", body: JSON.stringify(input) });
    if (!isSessionCurrent(ctx)) return;
    equipment.push(newEquipment);
    setEquipmentModal(false);
    event.target.reset();
    renderAll();
    await refreshAfterMutation("设备已保存并加入台账");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "设备保存失败", "error");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelectorAll(".close-edit-equipment-modal").forEach((button) => button.addEventListener("click", () => setEditEquipmentModal(false)));
editEquipmentModal.addEventListener("click", (event) => { if (event.target === editEquipmentModal) setEditEquipmentModal(false); });
document.querySelector("#edit-equipment-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!editingEquipment) return;
  const ctx = captureSessionContext();
  const submit = event.submitter;
  const errorElement = document.querySelector("#edit-equipment-error");
  const btnToken = lockActionButton(submit);
  setAuthError(errorElement);
  try {
    const updated = await apiRequest(`/equipment/${encodeURIComponent(editingEquipment.id)}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: document.querySelector("#edit-equipment-name").value.trim(),
        code: document.querySelector("#edit-equipment-code").value.trim(),
        metric: document.querySelector("#edit-equipment-metric").value.trim(),
        ...(document.querySelector("#edit-equipment-laboratory").value ? { laboratoryId: document.querySelector("#edit-equipment-laboratory").value } : {}),
        owner: document.querySelector("#edit-equipment-owner").value.trim()
      })
    });
    if (!isSessionCurrent(ctx)) return;
    const index = equipment.findIndex((item) => item.id === updated.id);
    if (index >= 0) equipment[index] = updated;
    setEditEquipmentModal(false);
    renderLaboratoryOptions();
    renderAll();
    openEquipmentDetail(updated.id, equipmentRowAction(updated.id));
    await refreshAfterMutation("设备信息已更新");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    setAuthError(errorElement, error.message || "设备信息更新失败");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#open-member-form").addEventListener("click", () => setMemberModal(true));
document.querySelectorAll(".close-member-modal").forEach((button) => button.addEventListener("click", () => setMemberModal(false)));
memberModal.addEventListener("click", (event) => { if (event.target === memberModal) setMemberModal(false); });
document.querySelector("#member-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext(true);
  const submit = event.submitter;
  const errorElement = document.querySelector("#member-form-error");
  const btnToken = lockActionButton(submit);
  setAuthError(errorElement);
  try {
    const newUser = await apiRequest("/users", {
      method: "POST",
      body: JSON.stringify({
        displayName: document.querySelector("#new-member-name").value.trim(),
        username: document.querySelector("#new-member-username").value.trim().toLowerCase(),
        role: document.querySelector("#new-member-role").value,
        laboratoryId: document.querySelector("#new-member-laboratory").value || null
      })
    });
    if (!isSessionCurrent(ctx)) return;
    users.push(newUser);
    setMemberModal(false);
    renderAccessData();
    await refreshAfterMutation(`账号 ${newUser.username} 已创建，初始密码为 123456，请单独告知成员并要求首次登录改密`);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    setAuthError(errorElement, error.message || "成员账号创建失败");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#members-list").addEventListener("click", (event) => {
  const editButton = event.target.closest(".edit-member-action");
  const resetButton = event.target.closest(".reset-member-action");
  const button = editButton || resetButton;
  if (!button) return;
  const user = users.find((item) => item.id === button.dataset.userId);
  if (!user) return;
  if (editButton) setEditMemberModal(true, user);
  else setResetPasswordModal(true, user);
});
document.querySelector("#laboratory-list").addEventListener("click", (event) => {
  const button = event.target.closest(".edit-laboratory-action");
  if (!button) return;
  const laboratory = laboratories.find((item) => item.id === button.dataset.laboratoryId);
  if (laboratory) setLaboratoryModal(true, laboratory);
});


document.querySelectorAll(".close-edit-member-modal").forEach((button) => button.addEventListener("click", () => setEditMemberModal(false)));
editMemberModal.addEventListener("click", (event) => { if (event.target === editMemberModal) setEditMemberModal(false); });
document.querySelector("#edit-member-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!editingUser) return;
  const ctx = captureSessionContext(true);
  const submit = event.submitter;
  const errorElement = document.querySelector("#edit-member-form-error");
  const btnToken = lockActionButton(submit);
  setAuthError(errorElement);
  try {
    const updatedUser = await apiRequest(`/users/${encodeURIComponent(editingUser.id)}`, {
      method: "PATCH",
      body: JSON.stringify({
        displayName: document.querySelector("#edit-member-name").value.trim(),
        username: document.querySelector("#edit-member-username").value.trim().toLowerCase(),
        role: document.querySelector("#edit-member-role").value,
        laboratoryId: document.querySelector("#edit-member-laboratory").value || null
      })
    });
    if (!isSessionCurrent(ctx)) return;
    const isSelf = updatedUser.id === currentUser?.id;
    if (isSelf) currentUser = updatedUser;
    const index = users.findIndex((user) => user.id === updatedUser.id);
    if (index >= 0) users[index] = updatedUser;
    setEditMemberModal(false);
    renderAccessData();
    if (isSelf) applyRoleView(currentUser.role);
    await refreshAfterMutation(`成员账号 ${updatedUser.username} 已更新`);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    setAuthError(errorElement, error.message || "成员账号更新失败");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelectorAll(".close-reset-password-modal").forEach((button) => button.addEventListener("click", () => setResetPasswordModal(false)));
resetPasswordModal.addEventListener("click", (event) => { if (event.target === resetPasswordModal) setResetPasswordModal(false); });
document.querySelector("#copy-temporary-password").addEventListener("click", async () => {
  const password = document.querySelector("#temporary-password-value").textContent;
  try {
    await navigator.clipboard.writeText(password);
    showToast("临时密码已复制");
  } catch {
    showToast("临时密码复制失败，请手动复制", "error");
  }
});
document.querySelector("#reset-password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!resettingUser) return;
  const ctx = captureSessionContext(true);
  const reqId = ++resetPasswordRequestId;
  const targetUserId = resettingUser.id;
  const submit = event.submitter;
  const errorElement = document.querySelector("#reset-password-error");
  const btnToken = lockActionButton(submit);
  setAuthError(errorElement);
  try {
    const resetResult = await apiRequest(`/users/${encodeURIComponent(targetUserId)}/reset-password`, { method: "POST" });
    if (!isSessionCurrent(ctx) || reqId !== resetPasswordRequestId) return;
    const resetUser = resetResult.user || resetResult;
    const index = users.findIndex((user) => user.id === resetUser.id);
    if (index >= 0) users[index] = resetUser;
    resettingUser = null;
    document.querySelector("#temporary-password-value").textContent = resetResult.temporaryPassword || "未返回临时密码";
    document.querySelector("#temporary-password").hidden = false;
    renderAccessData();
    await refreshAfterMutation(`${resetUser.displayName} 的密码已重置`);
  } catch (error) {
    if (!isSessionCurrent(ctx) || reqId !== resetPasswordRequestId) return;
    setAuthError(errorElement, error.message || "密码重置失败");
  } finally {
    if (isSessionCurrent(ctx) && reqId === resetPasswordRequestId) {
      unlockActionButton(submit, btnToken, !resettingUser);
    }
  }
});

document.querySelectorAll(".close-drawer").forEach((button) => button.addEventListener("click", () => setDrawer(false)));
drawer.addEventListener("click", (event) => { if (event.target === drawer) setDrawer(false); });
document.querySelector("#edit-equipment").addEventListener("click", () => {
  if (!drawerEquipment) return;
  const item = drawerEquipment;
  setDrawer(false);
  setEditEquipmentModal(true, item);
});
document.querySelector("#reserve-from-drawer").addEventListener("click", () => {
  if (["maintenance", "disabled", "retired"].includes(drawerEquipment.status)) {
    showToast("当前设备不可预约，请联系设备保管人", "error");
    return;
  }
  setDrawer(false);
  setReservationKind("equipment");
  setModal(true);
  document.querySelector("#reservation-equipment").value = drawerEquipment.id;
});

document.querySelector("#view-equipment-calendar").addEventListener("click", () => {
  if (!drawerEquipment) return;
  selectedCalendarResourceKey = `equipment:${drawerEquipment.id}`;
  setDrawer(false);
  document.querySelector('[data-view="calendar"]').click();
  setCalendarMode("resource");
});

document.querySelector("#equipment-status-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!drawerEquipment) return;
  const ctx = captureSessionContext();
  const submit = event.submitter;
  const status = document.querySelector("#drawer-status-select").value;
  if (status === drawerEquipment.status) {
    showToast("设备状态没有变化");
    return;
  }
  const btnToken = lockActionButton(submit);
  try {
    const updated = await apiRequest(`/equipment/${encodeURIComponent(drawerEquipment.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status })
    });
    if (!isSessionCurrent(ctx)) return;
    const index = equipment.findIndex((item) => item.id === updated.id);
    if (index >= 0) equipment[index] = updated;
    drawerEquipment = updated;
    renderAll();
    openEquipmentDetail(updated.id, equipmentRowAction(updated.id));
    const futureReservations = reservations.filter((item) => item.equipmentId === updated.id && ["approved", "in_use"].includes(item.status) && reservationEndMs(item) > Date.now()).length;
    await refreshAfterMutation(updated.status === "maintenance" && futureReservations
      ? `设备已设为维修中，另有 ${futureReservations} 项预约需要协调`
      : `设备状态已更新为${updated.label || statusLabels[updated.status]}`);
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "设备状态更新失败", "error");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#remove-equipment").addEventListener("click", async () => {
  if (!drawerEquipment) return;
  const ctx = captureSessionContext();
  const item = drawerEquipment;
  if (!window.confirm(`确认移除设备“${item.name}”（${item.code}）？此操作仅适用于尚无预约、维修或采购记录的设备。`)) return;
  const button = document.querySelector("#remove-equipment");
  const btnToken = lockActionButton(button);
  try {
    let result;
    try {
      result = await apiRequest(`/equipment/${encodeURIComponent(item.id)}`, { method: "DELETE" });
    } catch (error) {
      if (!isSessionCurrent(ctx)) return;
      const canForceDelete = ["admin", "developer"].includes(currentUser?.role);
      if (error.code !== "EQUIPMENT_HAS_HISTORY" || !canForceDelete) throw error;

      const history = error.details || {};
      const reservationsCount = Number(history.reservations) || 0;
      const maintenanceCount = Number(history.maintenance) || 0;
      const procurementCount = Number(history.procurement) || 0;
      const confirmed = window.confirm(
        `设备“${item.name}”（${item.code}）已有 ${reservationsCount} 条预约、${maintenanceCount} 条维修保养和 ${procurementCount} 条采购记录。\n\n` +
        "以管理员身份强制删除会永久移除设备及以上全部关联记录，且不可恢复。确认继续？"
      );
      if (!confirmed || !isSessionCurrent(ctx)) return;
      result = await apiRequest(`/equipment/${encodeURIComponent(item.id)}?force=true`, {
        method: "DELETE",
        body: JSON.stringify({ expectedHistory: history })
      });
    }
    if (!isSessionCurrent(ctx)) return;

    equipment = equipment.filter((entry) => entry.id !== item.id);
    reservations = reservations.filter((entry) => entry.equipmentId !== item.id);
    maintenanceRecords = maintenanceRecords.filter((entry) => entry.equipmentId !== item.id);
    procurementRecords = procurementRecords.filter((entry) => entry.equipmentId !== item.id);
    if (selectedCalendarResourceKey === `equipment:${item.id}`) selectedCalendarResourceKey = "";
    drawerEquipment = null;
    setDrawer(false);
    renderAll();
    myReservations = myReservations.filter((entry) => entry.equipmentId !== item.id);
    renderMyReservations();
    await refreshAfterMutation(result?.forced ? "设备及全部关联记录已强制删除" : "设备已从台账移除");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "设备移除失败", "error");
  } finally {
    unlockActionButton(button, btnToken);
  }
});

document.querySelectorAll(".nav-item").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.remove("active"));
  button.classList.add("active");
  document.querySelector("#breadcrumb-group").textContent = button.closest(".nav-group").querySelector(".nav-label").textContent;
  document.querySelector("#breadcrumb-current").textContent = viewLabels[button.dataset.view] || "运行统计";
  switchView(button.dataset.view);
  if (window.innerWidth <= 760) document.querySelector(".sidebar").classList.remove("mobile-open");
}));

document.querySelectorAll("[data-workbench-view]").forEach((button) => button.addEventListener("click", () => {
  document.querySelector(`.nav-item[data-view="${button.dataset.workbenchView}"]`).click();
}));

document.querySelector(".mobile-menu").addEventListener("click", () => document.querySelector(".sidebar").classList.toggle("mobile-open"));
document.querySelectorAll("#open-calendar, #calendar-view").forEach((button) => button.addEventListener("click", () => document.querySelector('[data-view="calendar"]').click()));
document.querySelector("#calendar-previous-week").addEventListener("click", () => {
  if (calendarMode === "month") {
    displayedMonth = new Date(displayedMonth.getFullYear(), displayedMonth.getMonth() - 1, 1, 12);
    displayedWeekStart = startOfWeek(displayedMonth);
    selectedMonthDate = localDate(displayedMonth);
  } else {
    displayedWeekStart = new Date(displayedWeekStart);
    displayedWeekStart.setDate(displayedWeekStart.getDate() - 7);
  }
  expandedCalendarDate = "";
  updateCalendarLabels();
  renderFullCalendar();
  scrollCalendarToToday();
});
document.querySelector("#calendar-next-week").addEventListener("click", () => {
  if (calendarMode === "month") {
    displayedMonth = new Date(displayedMonth.getFullYear(), displayedMonth.getMonth() + 1, 1, 12);
    displayedWeekStart = startOfWeek(displayedMonth);
    selectedMonthDate = localDate(displayedMonth);
  } else {
    displayedWeekStart = new Date(displayedWeekStart);
    displayedWeekStart.setDate(displayedWeekStart.getDate() + 7);
  }
  expandedCalendarDate = "";
  updateCalendarLabels();
  renderFullCalendar();
  scrollCalendarToToday();
});
document.querySelector("#calendar-today").addEventListener("click", () => {
  displayedWeekStart = startOfWeek(new Date(`${currentDate}T12:00:00`));
  displayedMonth = new Date(new Date(`${currentDate}T12:00:00`).getFullYear(), new Date(`${currentDate}T12:00:00`).getMonth(), 1, 12);
  selectedMonthDate = currentDate;
  expandedCalendarDate = "";
  updateCalendarLabels();
  renderFullCalendar();
  scrollCalendarToToday();
});
document.querySelectorAll("[data-calendar-mode]").forEach((button) => button.addEventListener("click", () => setCalendarMode(button.dataset.calendarMode)));
document.querySelector("#calendar-overview-grid").addEventListener("click", (event) => {
  const expandButton = event.target.closest("[data-calendar-expand-date]");
  if (expandButton) {
    expandedCalendarDate = expandedCalendarDate === expandButton.dataset.calendarExpandDate ? "" : expandButton.dataset.calendarExpandDate;
    renderFullCalendar();
    return;
  }
  const booking = event.target.closest("[data-calendar-resource-key]");
  if (!booking) return;
  selectedCalendarResourceKey = booking.dataset.calendarResourceKey;
  setCalendarMode("resource");
});
function openMonthCalendarResource(resourceKey, date) {
  selectedCalendarResourceKey = resourceKey;
  displayedWeekStart = startOfWeek(new Date(`${date}T12:00:00`));
  setCalendarMode("resource");
}
document.querySelector("#calendar-month-grid").addEventListener("click", (event) => {
  const resource = event.target.closest("[data-month-calendar-resource]");
  if (resource) {
    openMonthCalendarResource(resource.dataset.monthCalendarResource, resource.dataset.monthCalendarEventDate);
    return;
  }
  const date = event.target.closest("[data-month-calendar-date]")?.dataset.monthCalendarDate;
  if (!date) return;
  selectedMonthDate = date;
  renderMonthCalendar();
  if (window.innerWidth <= 760) {
    window.requestAnimationFrame(() => document.querySelector(".month-calendar-detail").scrollIntoView({ behavior: "smooth", block: "start" }));
  }
});
document.querySelector("#calendar-month-detail-list").addEventListener("click", (event) => {
  const resource = event.target.closest("[data-month-calendar-resource]");
  if (resource) openMonthCalendarResource(resource.dataset.monthCalendarResource, resource.dataset.monthCalendarEventDate);
});
document.querySelector("#calendar-month-reserve").addEventListener("click", () => {
  if (selectedMonthDate < currentDate) return;
  setModal(true);
  document.querySelector("#reservation-date").value = selectedMonthDate;
});
document.querySelector("#calendar-resource-search").addEventListener("input", debounce(() => renderCalendarResourcePicker(calendarResources())));
document.querySelectorAll("[data-calendar-resource-filter]").forEach((button) => button.addEventListener("click", () => {
  calendarResourceFilter = button.dataset.calendarResourceFilter;
  document.querySelectorAll("[data-calendar-resource-filter]").forEach((item) => {
    const active = item === button;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", String(active));
  });
  renderCalendarResourcePicker(calendarResources());
}));
document.querySelector("#calendar-resource-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-calendar-select-resource]");
  if (!button) return;
  selectedCalendarResourceKey = button.dataset.calendarSelectResource;
  renderFullCalendar();
  scrollCalendarToToday();
});
document.querySelector("#resource-week-grid").addEventListener("click", (event) => {
  const button = event.target.closest("[data-calendar-book-date]");
  if (!button) return;
  openCalendarReservation(calendarResources().find((item) => item.key === selectedCalendarResourceKey), button.dataset.calendarBookDate);
});
document.querySelector("#calendar-resource-reserve").addEventListener("click", () => {
  const resource = calendarResources().find((item) => item.key === selectedCalendarResourceKey);
  const weekStartDate = localDate(displayedWeekStart);
  openCalendarReservation(resource, weekStartDate > currentDate ? weekStartDate : currentDate);
});
document.querySelector("#calendar-refresh").addEventListener("click", async (event) => {
  const ctx = captureSessionContext();
  const button = event.currentTarget;
  const btnToken = lockActionButton(button);
  try {
    await loadApplicationData();
    if (!isSessionCurrent(ctx)) return;
    showToast("预约数据已刷新");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "预约数据刷新失败", "error");
  } finally {
    unlockActionButton(button, btnToken);
  }
});
document.querySelector("#view-all-equipment").addEventListener("click", () => document.querySelector('[data-view="equipment"]').click());
document.querySelectorAll(".stats-load-status button").forEach((button) => button.addEventListener("click", () => refreshStatistics()));
document.querySelector("#cockpit-jump-attendance")?.addEventListener("click", () => {
  if (!cockpitSummary) return;
  const isManagerView = ["developer", "admin"].includes(currentRole);
  setAttendanceTab(isManagerView ? "report" : "advisor");
  selectedAttendanceAdvisor = "";
  document.querySelector("#attendance-report-filter-form").reset();
  const monthEl = document.querySelector("#att-report-month");
  if (monthEl) monthEl.value = "";
  const advisorEl = document.querySelector("#att-report-advisor");
  if (advisorEl) advisorEl.value = "";
  const searchEl = document.querySelector("#att-report-search");
  if (searchEl) searchEl.value = "";
  document.querySelector("#att-report-date-from").value = cockpitSummary.meta.dateFrom;
  document.querySelector("#att-report-date-to").value = cockpitSummary.meta.dateTo;
  document.querySelector('[data-view="attendance"]').click();
});
document.querySelector("#cockpit-jump-equipment")?.addEventListener("click", () => document.querySelector('[data-view="equipment"]').click());
document.querySelector("#cockpit-jump-overview")?.addEventListener("click", () => document.querySelector('[data-view="overview"]').click());

document.querySelectorAll("[data-cockpit-range]").forEach((button) => button.addEventListener("click", async () => {
  cockpitRange = button.dataset.cockpitRange;
  await refreshStatistics();
}));
document.querySelectorAll("[data-cockpit-theme]").forEach((button) => button.addEventListener("click", () => {
  applyStatsTheme(button.dataset.cockpitTheme);
  renderCockpit();
}));
document.querySelector("#cockpit-lab-filter")?.addEventListener("change", async (event) => {
  cockpitLabId = event.target.value;
  await refreshStatistics();
});
document.querySelector("#cockpit-lab-matrix")?.addEventListener("click", async (event) => {
  const row = event.target.closest("[data-cockpit-lab-id]");
  if (!row) return;
  cockpitLabId = cockpitLabId === row.dataset.cockpitLabId ? "" : row.dataset.cockpitLabId;
  const select = document.querySelector("#cockpit-lab-filter");
  if (select) select.value = cockpitLabId;
  await refreshStatistics();
});
document.querySelector("#cockpit-fullscreen-toggle")?.addEventListener("click", (event) => {
  const next = !document.body.classList.contains("cockpit-fullscreen");
  document.body.classList.toggle("cockpit-fullscreen", next);
  event.currentTarget.textContent = next ? "✕ 退出全屏" : "⛶ 全屏展示";
  event.currentTarget.setAttribute("aria-pressed", String(next));
  scheduleCockpitChartResize();
});
const cockpitStageEl = document.querySelector(".cockpit-stage");
if (cockpitStageEl && typeof browserWindow.ResizeObserver === "function") {
  cockpitResizeObserver = new browserWindow.ResizeObserver(() => scheduleCockpitChartResize());
  cockpitResizeObserver.observe(cockpitStageEl);
}
browserWindow.addEventListener("resize", scheduleCockpitChartResize);
applyStatsTheme(cockpitTheme);
document.querySelector("#open-attendance-import")?.addEventListener("click", () => setAttendanceImportModal(true));
document.querySelectorAll(".close-attendance-import-modal").forEach((button) => button.addEventListener("click", () => setAttendanceImportModal(false)));
attendanceImportModal?.addEventListener("click", (event) => { if (event.target === attendanceImportModal) setAttendanceImportModal(false); });

function updateSelectedDoorFile(slotKey, file) {
  selectedAttendanceDoorFiles[slotKey] = file || null;
  const meta = document.querySelector(`#attendance-file-meta-${slotKey}`);
  const dropzone = document.querySelector(`#attendance-dropzone-${slotKey}`);
  const clearBtn = document.querySelector(`[data-clear-door="${slotKey}"]`);
  const input = document.querySelector(`#attendance-import-file-${slotKey}`);
  if (!file && input) input.value = "";
  if (dropzone) dropzone.classList.toggle("has-file", Boolean(file));
  if (clearBtn) clearBtn.hidden = !file;
  if (!meta) return;
  meta.textContent = file
    ? `已选择：${file.name}（${(file.size / 1024).toFixed(1)} KB）`
    : "支持海康《事件列表》.xlsx / .csv（最大 10 MB）";
}
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return browserWindow.btoa(binary);
}
for (const door of attendanceDoorConfigs) {
  const fileInput = document.querySelector(`#attendance-import-file-${door.key}`);
  const dropzone = document.querySelector(`#attendance-dropzone-${door.key}`);
  const clearBtn = document.querySelector(`[data-clear-door="${door.key}"]`);
  fileInput?.addEventListener("change", () => {
    if (attendanceUploadInFlight) return;
    updateSelectedDoorFile(door.key, fileInput.files?.[0]);
  });
  clearBtn?.addEventListener("click", () => {
    if (attendanceUploadInFlight) return;
    updateSelectedDoorFile(door.key, null);
  });
  dropzone?.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!attendanceUploadInFlight) dropzone.classList.add("is-dragover");
  });
  dropzone?.addEventListener("dragleave", () => dropzone.classList.remove("is-dragover"));
  dropzone?.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("is-dragover");
    if (attendanceUploadInFlight) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) updateSelectedDoorFile(door.key, file);
  });
}

document.querySelector("#attendance-import-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (attendanceUploadInFlight) return;
  const errorEl = document.querySelector("#attendance-import-error");
  setAuthError(errorEl);
  const queue = attendanceDoorConfigs
    .map((door) => ({ ...door, file: selectedAttendanceDoorFiles[door.key] || document.querySelector(`#attendance-import-file-${door.key}`)?.files?.[0] || null }))
    .filter((entry) => Boolean(entry.file));
  if (!queue.length) { setAuthError(errorEl, "请至少选择一个门禁记录文件（3楼门禁或4楼门禁）"); return; }
  const oversized = queue.find((entry) => entry.file.size > 10 * 1024 * 1024);
  if (oversized) { setAuthError(errorEl, `${oversized.label} 文件体积不能超过 10 MB`); return; }

  const taskId = ++attendanceUploadTaskId;
  const ctx = captureSessionContext(true);
  const controller = new AbortController();
  attendanceUploadAbort = controller;
  setAttendanceUploadLocked(true);
  const isStaleTask = () => !isSessionCurrent(ctx) || taskId !== attendanceUploadTaskId || controller.signal.aborted;

  const succeeded = [];
  const failed = [];
  try {
    for (const entry of queue) {
      if (isStaleTask()) break;
      try {
        const buffer = await entry.file.arrayBuffer();
        if (isStaleTask()) break;
        const contentBase64 = arrayBufferToBase64(buffer);
        const uploadSig = createUploadSignal(controller, 60_000);
        let result;
        try {
          result = await apiRequest("/attendance/import", {
            method: "POST",
            signal: uploadSig.signal,
            body: JSON.stringify({ fileName: entry.file.name, sourceLabel: entry.label, contentBase64 })
          });
        } finally {
          uploadSig.cleanup();
        }
        if (isStaleTask()) break;
        succeeded.push({
          label: entry.label,
          rec: result.importRecord,
          uniquePeopleCount: result.uniquePeopleCount,
          skippedInvalid: result.skippedInvalid || 0,
          futureSkippedRows: result.futureSkippedRows || 0,
          legacyOverlapCount: result.legacyOverlapCount || 0
        });
        updateSelectedDoorFile(entry.key, null);
      } catch (error) {
        if (isStaleTask()) break;
        failed.push({ label: entry.label, message: error.message || "导入失败" });
      }
    }
    if (isStaleTask()) return;
    if (succeeded.length) {
      const [refreshed] = await Promise.all([refreshStatistics({ resetEventsPage: true }), refreshAuditLogs().catch(() => {})]);
      if (isStaleTask()) return;
      const parts = succeeded.map(({ label, rec, skippedInvalid, futureSkippedRows, legacyOverlapCount }) => {
        const extras = [];
        if (skippedInvalid > 0) extras.push(`忽略无效 ${skippedInvalid} 行`);
        if (futureSkippedRows > 0) extras.push(`隔离未来日期 ${futureSkippedRows} 行`);
        if (legacyOverlapCount > 0) extras.push(`与旧版「主门禁 · 1号门」重叠 ${legacyOverlapCount} 条，建议核对旧批次`);
        const suffix = extras.length ? `；${extras.join("，")}` : "";
        return `${label}新增 ${rec.insertedRows} 条（跳过重复 ${rec.duplicateRows} 条${suffix}）`;
      });
      if (failed.length) {
        const failMsg = failed.map(({ label, message }) => `${label}失败：${message}`).join("；");
        setAuthError(errorEl, `${parts.join("；")}；${failMsg}`);
        showToast(`${parts.join("；")}；另有部分失败，请查看弹窗提示`, "error");
      } else {
        setAttendanceUploadLocked(false);
        setAttendanceImportModal(false);
        const summaryMsg = `导入成功：${parts.join("；")}`;
        showToast(refreshed === false ? `${summaryMsg}；统计刷新失败，请点击页面“重试”，无需重复提交` : summaryMsg, refreshed === false ? "error" : "success");
      }
    } else {
      const failMsg = failed.map(({ label, message }) => `${label}：${message}`).join("；");
      setAuthError(errorEl, failMsg || "门禁记录导入失败");
      showToast(failMsg || "门禁记录导入失败", "error");
    }
  } finally {
    if (attendanceUploadAbort === controller) attendanceUploadAbort = null;
    if (taskId === attendanceUploadTaskId) setAttendanceUploadLocked(false);
  }
});

document.querySelectorAll("[data-attendance-tab]").forEach((tab) => tab.addEventListener("click", () => {
  setAttendanceTab(tab.dataset.attendanceTab);
  if (activeAttendanceTab === "advisor" && !selectedAttendanceAdvisor) {
    selectedAttendanceAdvisor = attendanceReport?.defaultAdvisor || attendanceReport?.advisors?.[0] || "";
  }
  refreshStatistics();
}));

document.querySelector("#att-advisor-chips")?.addEventListener("click", async (event) => {
  const chip = event.target.closest("[data-pick-advisor]");
  if (!chip) return;
  selectedAttendanceAdvisor = chip.dataset.pickAdvisor;
  const advSelect = document.querySelector("#att-report-advisor");
  if (advSelect) advSelect.value = selectedAttendanceAdvisor;
  await refreshStatistics();
});

document.querySelector("#attendance-print-report")?.addEventListener("click", () => {
  if (tutorial) { showToast("演示中不触发打印"); return; }
  browserWindow.print();
});

document.querySelector("#att-report-export-csv")?.addEventListener("click", () => {
  if (tutorial) { showToast("演示中不导出真实文件"); return; }
  if (!attendanceReport?.students?.length) { showToast("当前没有可导出的学生考勤数据", "error"); return; }
  const safeCell = (val) => {
    const raw = String(val ?? "");
    const safe = /^[\t\r ]*[=+@-]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const rows = [
    ["姓名", "学号", "导师", "层次", "到岗天数", "通过次数", "到岗日期"],
    ...attendanceReport.students.map((s) => [s.studentName, s.studentNo, s.advisorName, s.degreeLevel, s.daysCount, s.passCount, s.datesDisplay])
  ];
  const csv = `\ufeff${rows.map((r) => r.map(safeCell).join(",")).join("\r\n")}`;
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${attendanceReport.reportTitle || "考勤统计"}-${attendanceReport.range.dateFrom}_${attendanceReport.range.dateTo}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
});

document.querySelector("#attendance-report-filter-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  await refreshStatistics();
});
document.querySelector("#att-report-month")?.addEventListener("change", async (event) => {
  const month = event.target.value;
  if (month) {
    document.querySelector("#att-report-date-from").value = "";
    document.querySelector("#att-report-date-to").value = "";
  }
  await refreshStatistics();
});
["#att-report-date-from", "#att-report-date-to"].forEach((sel) => {
  document.querySelector(sel)?.addEventListener("change", () => {
    const m = document.querySelector("#att-report-month");
    if (m) m.value = "";
  });
});
document.querySelector("#att-report-advisor")?.addEventListener("change", (event) => {
  selectedAttendanceAdvisor = event.target.value;
  refreshStatistics();
});
document.querySelector("#att-report-search")?.addEventListener("input", debounce(() => {
  if (["report", "advisor"].includes(activeAttendanceTab) && document.querySelector("#attendance-view.active")) refreshStatistics();
}));
document.querySelector("#att-report-reset")?.addEventListener("click", async () => {
  document.querySelector("#attendance-report-filter-form").reset();
  if (activeAttendanceTab === "advisor") {
    const advSelect = document.querySelector("#att-report-advisor");
    if (advSelect) advSelect.value = selectedAttendanceAdvisor;
  }
  await refreshStatistics();
});

document.querySelector("#open-roster-form")?.addEventListener("click", () => setRosterModal(true));
document.querySelectorAll(".close-roster-modal").forEach((b) => b.addEventListener("click", () => setRosterModal(false)));
rosterModal?.addEventListener("click", (event) => { if (event.target === rosterModal) setRosterModal(false); });
document.querySelector("#roster-search")?.addEventListener("input", debounce(renderAttendanceRoster));
document.querySelector("#roster-advisor-user")?.addEventListener("change", (event) => {
  const chosen = users.find((u) => u.id === event.target.value);
  const nameInput = document.querySelector("#roster-advisor-name");
  if (chosen && nameInput && !nameInput.value.trim()) nameInput.value = chosen.displayName;
  const confirmWrap = document.querySelector("#roster-confirm-advisor-wrap");
  const confirmCheckbox = document.querySelector("#roster-confirm-advisor");
  if (confirmWrap) {
    const stillSameAuto = Boolean(
      editingRoster &&
      event.target.value &&
      event.target.value === (editingRosterInitial?.advisorUserId || "") &&
      editingRoster.advisorUsers?.some((u) => u.id === event.target.value && u.bindingSource !== "explicit")
    );
    confirmWrap.hidden = !stillSameAuto;
    if (!stillSameAuto && confirmCheckbox) confirmCheckbox.checked = false;
  }
});
document.querySelector("#roster-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const ctx = captureSessionContext(true);
  const submit = event.submitter;
  const errorEl = document.querySelector("#roster-error");
  setAuthError(errorEl);
  const btnToken = lockActionButton(submit);
  try {
    const selectedAdvisorUserId = document.querySelector("#roster-advisor-user").value || "";
    const isEdit = Boolean(editingRoster);
    const payload = {
      studentName: document.querySelector("#roster-student-name").value.trim(),
      studentNo: document.querySelector("#roster-student-no").value.trim(),
      employeeNo: document.querySelector("#roster-employee-no").value.trim(),
      advisorName: document.querySelector("#roster-advisor-name").value.trim(),
      degreeLevel: document.querySelector("#roster-degree-level").value,
      notes: document.querySelector("#roster-notes").value.trim()
    };
    if (isEdit && Number.isInteger(editingRosterInitial?.version)) {
      payload.expectedVersion = editingRosterInitial.version;
    }
    if (isEdit && editingRosterInitial?.updatedAt) {
      payload.expectedUpdatedAt = editingRosterInitial.updatedAt;
    }
    const confirmCheckbox = document.querySelector("#roster-confirm-advisor");
    const explicitConfirmChecked = Boolean(confirmCheckbox && confirmCheckbox.checked && selectedAdvisorUserId);
    if (!isEdit || selectedAdvisorUserId !== (editingRosterInitial?.advisorUserId || "") || explicitConfirmChecked) {
      payload.advisorUserId = selectedAdvisorUserId || null;
    }
    await apiRequest(isEdit ? `/attendance/roster/${encodeURIComponent(editingRoster.id)}` : "/attendance/roster", {
      method: isEdit ? "PATCH" : "POST",
      body: JSON.stringify(payload)
    });
    if (!isSessionCurrent(ctx)) return;
    setRosterModal(false);
    const [refreshed] = await Promise.all([refreshStatistics(), refreshAuditLogs().catch(() => {})]);
    if (!isSessionCurrent(ctx)) return;
    const msg = isEdit ? "学生名单信息已更新" : "学生已加入考勤名单";
    showToast(refreshed === false ? `${msg}；统计刷新失败，请点击页面“重试”，无需重复提交` : msg, refreshed === false ? "error" : "success");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    setAuthError(errorEl, error.message || "保存失败");
    showToast(error.message || "保存失败", "error");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});
document.querySelector("#attendance-roster-body")?.addEventListener("click", async (event) => {
  const editBtn = event.target.closest(".edit-roster-action");
  if (editBtn) {
    const target = attendanceRoster.find((item) => item.id === editBtn.dataset.rosterId);
    if (target) setRosterModal(true, target);
    return;
  }
  const delBtn = event.target.closest(".delete-roster-action");
  if (!delBtn || !window.confirm("确认将该学生从考勤名单中移除？其历史门禁工号归属将被保留以防考勤错归他人；如误删，可凭原学号、姓名与工号重新导入或新增恢复。")) return;
  const ctx = captureSessionContext(true);
  const btnToken = lockActionButton(delBtn);
  try {
    await apiRequest(`/attendance/roster/${encodeURIComponent(delBtn.dataset.rosterId)}`, { method: "DELETE" });
    if (!isSessionCurrent(ctx)) return;
    const [refreshed] = await Promise.all([refreshStatistics(), refreshAuditLogs().catch(() => {})]);
    if (!isSessionCurrent(ctx)) return;
    showToast(refreshed === false ? "已从考勤名单移除；统计刷新失败，请点击页面“重试”" : "已从考勤名单移除", refreshed === false ? "error" : "success");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "删除失败", "error");
    unlockActionButton(delBtn, btnToken);
  }
});

document.querySelectorAll("#open-roster-import, #roster-tab-import").forEach((b) => b.addEventListener("click", () => setRosterImportModal(true)));
document.querySelectorAll(".close-roster-import-modal").forEach((b) => b.addEventListener("click", () => setRosterImportModal(false)));
rosterImportModal?.addEventListener("click", (event) => { if (event.target === rosterImportModal) setRosterImportModal(false); });
function updateSelectedRosterFile(file) {
  selectedRosterFile = file || null;
  const meta = document.querySelector("#roster-file-meta");
  if (!meta) return;
  meta.textContent = file
    ? `已选择：${file.name}（${(file.size / 1024).toFixed(1)} KB）`
    : "支持 .xlsx / .csv，兼容四列模板（学生姓名、学号、导师姓名、硕士/博士；可选门禁工号、备注）";
}
const rosterFileInput = document.querySelector("#roster-import-file");
const rosterDropzone = document.querySelector("#roster-dropzone");
rosterFileInput?.addEventListener("change", () => {
  if (rosterUploadInFlight) return;
  updateSelectedRosterFile(rosterFileInput.files?.[0]);
});
rosterDropzone?.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (!rosterUploadInFlight) rosterDropzone.classList.add("is-dragover");
});
rosterDropzone?.addEventListener("dragleave", () => rosterDropzone.classList.remove("is-dragover"));
rosterDropzone?.addEventListener("drop", (event) => {
  event.preventDefault();
  rosterDropzone.classList.remove("is-dragover");
  if (rosterUploadInFlight) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) updateSelectedRosterFile(file);
});
document.querySelector("#roster-import-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (rosterUploadInFlight) return;
  const errorEl = document.querySelector("#roster-import-error");
  setAuthError(errorEl);
  const file = selectedRosterFile || rosterFileInput?.files?.[0];
  if (!file) { setAuthError(errorEl, "请先选择学生名单 .xlsx 或 .csv 文件"); return; }
  if (file.size > 10 * 1024 * 1024) { setAuthError(errorEl, "名单文件体积不能超过 10 MB"); return; }

  const taskId = ++rosterUploadTaskId;
  const ctx = captureSessionContext(true);
  const controller = new AbortController();
  rosterUploadAbort = controller;
  setRosterUploadLocked(true);
  const isStaleTask = () => !isSessionCurrent(ctx) || taskId !== rosterUploadTaskId || controller.signal.aborted;

  try {
    const buffer = await file.arrayBuffer();
    if (isStaleTask()) return;
    const contentBase64 = arrayBufferToBase64(buffer);
    const uploadSig = createUploadSignal(controller, 60_000);
    let result;
    try {
      result = await apiRequest("/attendance/roster/import", {
        method: "POST",
        signal: uploadSig.signal,
        body: JSON.stringify({ fileName: file.name, contentBase64 })
      });
    } finally {
      uploadSig.cleanup();
    }
    if (isStaleTask()) return;
    const conflictCount = Array.isArray(result.conflicts) ? result.conflicts.length : 0;
    const [refreshed] = await Promise.all([refreshStatistics(), refreshAuditLogs().catch(() => {})]);
    if (isStaleTask()) return;
    const msg = `名单导入完成：新增 ${result.inserted} 人，更新 ${result.updated} 人${conflictCount ? `，跳过冲突 ${conflictCount} 条` : ""}`;
    if (conflictCount) {
      const conflictNames = result.conflicts.slice(0, 5).map((c) => `${c.studentName}（${c.reason}）`).join("；");
      setAuthError(errorEl, `${msg}：${conflictNames}`);
      showToast(`${msg}，请查看弹窗提示补填学号或手动编辑`, "error");
    } else {
      setRosterUploadLocked(false);
      setRosterImportModal(false);
      showToast(refreshed === false ? `${msg}；统计刷新失败，请点击页面“重试”，无需重复提交` : msg, refreshed === false ? "error" : "success");
    }
  } catch (error) {
    if (isStaleTask()) return;
    setAuthError(errorEl, error.message || "名单导入失败");
    showToast(error.message || "名单导入失败", "error");
  } finally {
    if (rosterUploadAbort === controller) rosterUploadAbort = null;
    if (taskId === rosterUploadTaskId) setRosterUploadLocked(false);
  }
});

document.querySelector("#attendance-filter-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  await refreshStatistics({ resetEventsPage: true });
});
document.querySelector("#attendance-search")?.addEventListener("input", debounce(() => {
  if (activeAttendanceTab === "events" && document.querySelector("#attendance-view.active")) refreshStatistics({ resetEventsPage: true });
}));
["#attendance-source-filter", "#attendance-exclude-test-toggle"].forEach((sel) => {
  document.querySelector(sel)?.addEventListener("change", () => {
    refreshStatistics({ resetEventsPage: true });
  });
});
document.querySelector("#attendance-filter-reset")?.addEventListener("click", async () => {
  document.querySelector("#attendance-filter-form").reset();
  const excl = document.querySelector("#attendance-exclude-test-toggle");
  if (excl) excl.checked = true;
  activeAttendanceCategory = "";
  document.querySelectorAll("[data-attendance-category]").forEach((btn) => {
    const active = btn.dataset.attendanceCategory === "";
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  await refreshStatistics({ resetEventsPage: true });
});
document.querySelectorAll("[data-attendance-category]").forEach((button) => button.addEventListener("click", async () => {
  activeAttendanceCategory = button.dataset.attendanceCategory;
  document.querySelectorAll("[data-attendance-category]").forEach((item) => {
    const active = item === button;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", String(active));
  });
  await refreshStatistics({ resetEventsPage: true });
}));
document.querySelector("#attendance-events-prev")?.addEventListener("click", async () => {
  if (attendanceEventsPagination.page <= 1) return;
  attendanceEventsPagination.page -= 1;
  await refreshStatistics();
});
document.querySelector("#attendance-events-next")?.addEventListener("click", async () => {
  if (attendanceEventsPagination.page >= attendanceEventsPagination.totalPages) return;
  attendanceEventsPagination.page += 1;
  await refreshStatistics();
});
document.querySelector("#attendance-imports-list")?.addEventListener("click", async (event) => {
  const button = event.target.closest(".delete-import-action");
  if (!button || !window.confirm("确认删除该导入批次及其关联的考勤事件记录？")) return;
  const ctx = captureSessionContext(true);
  const btnToken = lockActionButton(button);
  try {
    const res = await apiRequest(`/attendance/imports/${encodeURIComponent(button.dataset.importId)}`, { method: "DELETE" });
    if (!isSessionCurrent(ctx)) return;
    const [refreshed] = await Promise.all([refreshStatistics({ resetEventsPage: true }), refreshAuditLogs().catch(() => {})]);
    if (!isSessionCurrent(ctx)) return;
    const msg = `已删除导入批次（移除 ${res.deletedEvents} 条事件）`;
    showToast(refreshed === false ? `${msg}；统计刷新失败，请点击页面“重试”` : msg, refreshed === false ? "error" : "success");
  } catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "删除导入批次失败", "error");
    unlockActionButton(button, btnToken);
  }
});
document.querySelector("#attendance-export-csv")?.addEventListener("click", () => {
  if (tutorial) { showToast("演示中不导出真实文件"); return; }
  const params = attendanceFilterParams();
  if (activeAttendanceCategory) params.set("category", activeAttendanceCategory);
  const link = document.createElement("a");
  link.href = `/api/attendance/events.csv?${params.toString()}`;
  link.download = `考勤门禁日志-${currentDate}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
});

document.querySelectorAll(".demo-action").forEach((button) => button.addEventListener("click", () => showToast(button.dataset.message)));
roleSwitcher.addEventListener("click", () => setRoleMenu(roleMenu.hidden));
document.querySelector("#logout-button").addEventListener("click", logout);
document.querySelector("#password-change-logout").addEventListener("click", logout);
document.querySelector("#open-password-change").addEventListener("click", () => setSelfPasswordModal(true));
document.querySelectorAll(".close-self-password-modal").forEach((button) => button.addEventListener("click", () => setSelfPasswordModal(false)));
selfPasswordModal.addEventListener("click", (event) => { if (event.target === selfPasswordModal) setSelfPasswordModal(false); });
document.querySelectorAll("[data-role-option]").forEach((option) => option.addEventListener("click", () => {
  applyRoleView(option.dataset.roleOption, true);
  setRoleMenu(false);
}));
document.addEventListener("click", (event) => { if (!event.target.closest(".role-switcher")) setRoleMenu(false); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentUser) {
    scheduleGreetingRefresh();
    if (currentUser.role === "developer" && currentRole === "developer" && ["queued", "running"].includes(updateStatus?.state)) refreshUpdateStatus().catch(() => {});
  }
});
document.querySelector("#guide-practice-retry").addEventListener("click", loadGuidePractice);
document.querySelector("#guide-practice-text").addEventListener("click", () => activateGuideSection("start", true));
document.querySelector("#open-user-guide").addEventListener("click", () => setGuideModal(true));
document.querySelectorAll(".close-guide-modal").forEach((button) => button.addEventListener("click", () => setGuideModal(false)));
guideModal.addEventListener("click", (event) => { if (event.target === guideModal) setGuideModal(false); });
guideTabs.forEach((tab) => {
  tab.addEventListener("click", () => activateGuideSection(tab.dataset.guideSection));
  tab.addEventListener("keydown", (event) => {
    if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const visibleTabs = guideTabs.filter((item) => !item.hidden);
    const index = visibleTabs.indexOf(tab);
    const lastIndex = visibleTabs.length - 1;
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? lastIndex : ["ArrowDown", "ArrowRight"].includes(event.key) ? (index + 1) % visibleTabs.length : (index - 1 + visibleTabs.length) % visibleTabs.length;
    activateGuideSection(visibleTabs[nextIndex].dataset.guideSection, true);
  });
});
guideModal.addEventListener("click", (event) => {
  const button = event.target.closest(".guide-view-link");
  if (!button) return;
  setGuideModal(false);
  document.querySelector(`[data-view="${button.dataset.targetView}"]`).click();
});

document.querySelector("#update-check").addEventListener("click", async () => {
  const ctx = captureSessionContext(true);
  const button = document.querySelector("#update-check");
  const label = button.querySelector(".update-check-label");
  const btnToken = lockActionButton(button);
  button.classList.add("is-checking");
  button.setAttribute("aria-busy", "true");
  label.textContent = "正在检查…";
  try {
    const nextInfo = await apiRequest("/update/check");
    if (!isSessionCurrent(ctx) || currentUser?.role !== "developer") return;
    updateInfo = nextInfo;
    renderUpdateCenter();
    showToast(updateInfo.updateAvailable ? `发现 v${updateInfo.latestVersion}` : "当前已经是最新版本");
  }
  catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "检查更新失败", "error");
  }
  finally {
    if (buttonLockOwners.get(button) === btnToken) {
      unlockActionButton(button, btnToken);
      button.classList.remove("is-checking");
      button.setAttribute("aria-busy", "false");
      label.textContent = "检查更新";
    }
  }
});
document.querySelector("#update-manual-copy").addEventListener("click", async () => {
  const command = document.querySelector("#update-manual-command").textContent;
  try { await navigator.clipboard.writeText(command); showToast("手动升级命令已复制"); }
  catch { showToast("复制失败，请手动选择命令", "error"); }
});

document.querySelector("#update-apply").addEventListener("click", async () => {
  if (!updateInfo?.updateAvailable || !window.confirm(`确认备份并升级到 v${updateInfo.latestVersion}？升级期间系统会短暂不可用。`)) return;
  const ctx = captureSessionContext(true);
  const button = document.querySelector("#update-apply");
  const btnToken = lockActionButton(button);
  try {
    const nextStatus = await apiRequest("/update", { method: "POST", body: JSON.stringify({ version: updateInfo.latestVersion }) });
    if (!isSessionCurrent(ctx) || currentUser?.role !== "developer") return;
    if (typeof updateStatusEpoch === "number") updateStatusEpoch += 1;
    updateStatus = nextStatus;
    renderUpdateCenter();
    startUpdateStatusPolling(); showToast("升级任务已提交");
  }
  catch (error) {
    if (!isSessionCurrent(ctx)) return;
    showToast(error.message || "升级任务提交失败", "error");
    unlockActionButton(button, btnToken);
  }
});

document.querySelector("#logout-retry").addEventListener("click", logout);
// A logout in another production tab locks this tab too; tutorial storage never reaches this event.
if (!tutorial) window.addEventListener("storage", (event) => {
  if (event.key === logoutStorageKey && event.newValue === "1") {
    logoutPending = true;
    showLogin("退出尚未完成，请重试以确认服务端会话已注销。");
  }
});

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (logoutPending || readPendingLogout()) { await logout(); return; }
  const epoch = ++authEpoch;
  const submit = event.submitter;
  const errorElement = document.querySelector("#login-error");
  const btnToken = lockActionButton(submit);
  setAuthError(errorElement);
  try {
    const user = await apiRequest("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: document.querySelector("#login-username").value.trim(),
        password: document.querySelector("#login-password").value
      })
    });
    if (disposed || logoutPending || epoch !== authEpoch) return;
    currentUser = user;
    if (currentUser.mustChangePassword) showPasswordChange();
    else await enterApplication();
  } catch (error) {
    if (disposed || logoutPending || epoch !== authEpoch) return;
    setAuthError(errorElement, error.status === 502 ? "登录服务暂时不可用" : error.message || "登录失败");
  } finally {
    unlockActionButton(submit, btnToken, logoutPending);
  }
});

document.querySelector("#password-change-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.submitter;
  const errorElement = document.querySelector("#password-change-error");
  const newPassword = document.querySelector("#new-password").value;
  const confirmPassword = document.querySelector("#confirm-password").value;
  setAuthError(errorElement);
  if (newPassword !== confirmPassword) {
    setAuthError(errorElement, "两次输入的新密码不一致");
    return;
  }
  const btnToken = lockActionButton(submit);
  const epoch = authEpoch;
  try {
    const user = await apiRequest("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword: document.querySelector("#current-password").value, newPassword })
    });
    if (disposed || logoutPending || epoch !== authEpoch) return;
    currentUser = user;
    passwordChangeScreen.hidden = true;
    document.querySelector("#password-change-form").reset();
    await refreshAfterMutation("密码已更新", async () => {
      try { await enterApplication(); }
      catch (error) {
        if (!disposed && !logoutPending && epoch === authEpoch && currentUser?.id === user.id) {
          showLogin("密码已更新，系统数据加载失败，请使用新密码重新登录。");
        }
        throw error;
      }
    });
  } catch (error) {
    if (disposed || logoutPending || epoch !== authEpoch) return;
    setAuthError(errorElement, error.message || "密码修改失败");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

document.querySelector("#self-password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.submitter;
  const errorElement = document.querySelector("#self-password-error");
  const newPassword = document.querySelector("#self-new-password").value;
  const confirmPassword = document.querySelector("#self-confirm-password").value;
  setAuthError(errorElement);
  if (newPassword !== confirmPassword) {
    setAuthError(errorElement, "两次输入的新密码不一致");
    document.querySelector("#self-confirm-password").focus();
    return;
  }
  const btnToken = lockActionButton(submit);
  const epoch = authEpoch;
  try {
    const user = await apiRequest("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword: document.querySelector("#self-current-password").value, newPassword })
    });
    if (disposed || logoutPending || epoch !== authEpoch) return;
    currentUser = user;
    setSelfPasswordModal(false);
    showToast("密码已更新，其他登录会话已失效");
  } catch (error) {
    if (disposed || logoutPending || epoch !== authEpoch) return;
    setAuthError(errorElement, error.message || "密码修改失败");
  } finally {
    unlockActionButton(submit, btnToken);
  }
});

async function initializeApp() {
  updateDateLabels();
  if (logoutPending || readPendingLogout()) { await logout(); return; }
  const epoch = ++authEpoch;
  try {
    localStorage.removeItem("lab-resource-demo-equipment");
    localStorage.removeItem("lab-resource-demo-reservations");
  } catch { /* Old demo storage is optional. */ }
  try {
    const user = await apiRequest("/auth/session");
    if (disposed || logoutPending || epoch !== authEpoch) return;
    currentUser = user;
    if (currentUser.mustChangePassword) showPasswordChange();
    else await enterApplication();
  } catch (error) {
    if (disposed || logoutPending || epoch !== authEpoch) return;
    showLogin([401, 403].includes(error.status) ? "" : `系统数据加载失败：${error.message || "请稍后重试"}`);
  }
}

const ready = initializeApp();
return {
  ready,
  destroy() {
    if (disposed) return;
    disposed = true;
    stopGreetingRefresh();
    stopReservationStatusRefresh();
    stopUpdateStatusPolling();
    clearGuidePractice();
    cockpitResizeObserver?.disconnect();
    cockpitResizeObserver = null;
    browserWindow.removeEventListener("resize", scheduleCockpitChartResize);
    for (const id of tutorialTimeouts) globalThis.clearTimeout(id);
    for (const id of tutorialIntervals) globalThis.clearInterval(id);
    for (const id of tutorialFrames) globalThis.cancelAnimationFrame(id);
    tutorialTimeouts.clear();
    tutorialIntervals.clear();
    tutorialFrames.clear();
    tutorialStorage.clear();
  }
};
}

globalThis.LabApplication = { mount: mountLabApplication };
if (typeof document !== "undefined" && document.querySelector("#equipment-table")) mountLabApplication(document);
