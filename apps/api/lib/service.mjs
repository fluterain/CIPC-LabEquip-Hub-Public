import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { hashPassword, INITIAL_PASSWORD } from "./database.mjs";
import { parseAttendanceRecords, parseRosterRecords } from "./spreadsheet.mjs";

const equipmentStatuses = new Set(["available", "maintenance", "disabled", "retired"]);
const editableEquipmentFields = new Set(["name", "code", "metric", "laboratoryId", "owner", "status"]);
const creatableUserRoles = new Set(["admin", "member"]);
const maintenanceTypes = new Set(["repair", "maintenance"]);
const maintenanceStatuses = new Set(["open", "in_progress", "completed"]);
const procurementStatuses = new Set(["pending", "accepted", "rejected"]);
const attendanceCategories = new Set(["attendance_pass", "card_pass", "auth_fail", "device_alert", "device_ops", "exit_button", "door_event"]);
const MAX_ATTENDANCE_UPLOAD_BYTES = 10 * 1024 * 1024;
const LEGACY_DEFAULT_SOURCE_LABEL = "主门禁 · 1号门";
const auditEntityTypes = new Set(["equipment", "reservation", "room_reservation", "maintenance_record", "procurement_record", "user", "meeting_room", "laboratory", "system", "attendance_import", "attendance_roster"]);
const statusLabels = {
  available: "可用",
  maintenance: "维修中",
  disabled: "已停用",
  retired: "已报废"
};
const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const deriveKey = promisify(scrypt);
const invalidAccountPassword = hashPassword("invalid-account-password", "fixed-invalid-account-salt");

export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function requiredText(value, field, maxLength = 200) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new AppError(400, "VALIDATION_ERROR", `${field}不能为空`);
  if (normalized.length > maxLength) throw new AppError(400, "VALIDATION_ERROR", `${field}不能超过 ${maxLength} 个字符`);
  return normalized;
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function verifyPassword(password, row) {
  if (typeof password !== "string") return false;
  const candidate = await deriveKey(password, row.password_salt, 64);
  const stored = Buffer.from(row.password_hash, "hex");
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}

function validCalendarDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function requiredDate(value, field) {
  const date = requiredText(value, field, 10);
  if (!validCalendarDate(date)) {
    throw new AppError(400, "INVALID_RECORD_DATE", `${field}不是有效的日历日期`);
  }
  return date;
}

function requiredNonNegativeAmount(value, field) {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new AppError(400, "VALIDATION_ERROR", `${field}需要是大于或等于 0 的数字`);
  }
  return amount;
}

function requiredEnum(value, field, values) {
  const normalized = requiredText(value, field, 40);
  if (!values.has(normalized)) throw new AppError(400, "VALIDATION_ERROR", `${field}无效`);
  return normalized;
}

function optionalDate(value, field) {
  if (value === undefined || value === null || value === "") return "";
  return requiredDate(value, field);
}

function shanghaiDateBoundary(date, nextDay = false) {
  const boundary = new Date(`${date}T00:00:00+08:00`);
  if (nextDay) boundary.setUTCDate(boundary.getUTCDate() + 1);
  return boundary.toISOString();
}

function likePattern(value) {
  return `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

function paginationOptions({ page = 1, pageSize = 20, paginated = false } = {}) {
  if (!paginated) return { page: 1, pageSize: -1, offset: 0 };
  const normalizedPage = Number(page);
  const normalizedPageSize = Number(pageSize);
  if (!Number.isSafeInteger(normalizedPage) || normalizedPage < 1) {
    throw new AppError(400, "VALIDATION_ERROR", "页码需要是正整数");
  }
  if (!Number.isSafeInteger(normalizedPageSize) || normalizedPageSize < 1 || normalizedPageSize > 100) {
    throw new AppError(400, "VALIDATION_ERROR", "每页数量需要在 1 到 100 之间");
  }
  return { page: normalizedPage, pageSize: normalizedPageSize, offset: (normalizedPage - 1) * normalizedPageSize };
}

function paginatedResult(items, total, { page, pageSize }) {
  return {
    items,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) }
  };
}

function listResult(items, total, options, filters) {
  return filters.paginated ? paginatedResult(items, total, options) : items;
}

function todayInShanghai() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function validateNewPassword(password) {
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    throw new AppError(400, "WEAK_PASSWORD", "新密码长度需要为 8-128 个字符");
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new AppError(400, "WEAK_PASSWORD", "新密码需要同时包含字母和数字");
  }
  if (password === "123456") throw new AppError(400, "WEAK_PASSWORD", "新密码不能继续使用初始密码");
}

function normalizeUsername(value) {
  const username = requiredText(value, "用户名", 40).toLowerCase();
  if (!/^[a-z][a-z0-9]{1,39}$/.test(username)) {
    throw new AppError(400, "INVALID_USERNAME", "用户名需以小写字母开头，只能包含小写字母和数字，长度为 2-40 位");
  }
  return username;
}

function assertManagerCanAccessUser(actor, target) {
  if (!actor || !["developer", "admin"].includes(actor.role)) {
    throw new AppError(403, "FORBIDDEN", "当前账号没有管理成员的权限");
  }
  if (actor.role === "admin" && target.role === "developer") {
    throw new AppError(403, "DEVELOPER_ACCOUNT_PROTECTED", "系统管理员不能修改开发者账号");
  }
}

function mapLaboratory(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    alias: row.alias,
    label: `${row.name} - ${row.alias}`,
    sortOrder: Number(row.sort_order),
    active: Boolean(row.is_active)
  };
}

function mapUser(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    laboratoryId: row.laboratory_id || null,
    laboratoryName: row.laboratory_name || null,
    mustChangePassword: Boolean(row.must_change_password),
    active: Boolean(row.is_active),
    lastLoginAt: row.last_login_at || null,
    passwordChangedAt: row.password_changed_at || null
  };
}

const ADVISOR_DELIMITER_REGEX = /[/／、,，;；]/;

function hasAdvisorDelimiter(value) {
  return ADVISOR_DELIMITER_REGEX.test(String(value || ""));
}

function splitAdvisorNames(value) {
  const names = String(value || "")
    .split(/[/／、,，;；]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  return [...new Set(names)];
}

function canonicalAdvisorKey(value) {
  return splitAdvisorNames(value)
    .sort((a, b) => a.localeCompare(b, "zh-CN"))
    .join("\0");
}

function getDisplayNameIndex(database) {
  // Include ALL users (active AND inactive) PLUS historical display names from user audit logs
  // so deactivating or renaming a namesake account never makes another account appear uniquely unambiguous.
  const rows = database.prepare("SELECT id, display_name, is_active FROM users").all();
  const allCountsByName = new Map();
  const historicalUserIdsByName = new Map();
  const userById = new Map();
  const recordName = (name, uid) => {
    const clean = String(name || "").trim();
    if (!clean || !uid) return;
    if (!historicalUserIdsByName.has(clean)) historicalUserIdsByName.set(clean, new Set());
    historicalUserIdsByName.get(clean).add(uid);
  };
  for (const row of rows) {
    userById.set(row.id, row);
    allCountsByName.set(row.display_name, (allCountsByName.get(row.display_name) || 0) + 1);
    recordName(row.display_name, row.id);
  }
  try {
    const userAudits = database.prepare(
      "SELECT entity_id, action, summary_json FROM audit_logs WHERE entity_type = 'user' AND action IN ('user.create', 'user.update')"
    ).all();
    for (const log of userAudits) {
      try {
        const summary = JSON.parse(log.summary_json || "{}");
        if (log.action === "user.create") {
          recordName(summary?.displayName, log.entity_id);
        } else {
          recordName(summary?.before?.displayName, log.entity_id);
          recordName(summary?.after?.displayName, log.entity_id);
        }
      } catch { /* ignore malformed audit JSON */ }
    }
  } catch { /* audit_logs unavailable */ }

  for (const [name, uidSet] of historicalUserIdsByName.entries()) {
    const cur = allCountsByName.get(name) || 0;
    if (uidSet.size > cur) allCountsByName.set(name, uidSet.size);
  }
  const uniqueActiveByName = new Map();
  for (const row of rows) {
    if (row.is_active && allCountsByName.get(row.display_name) === 1) {
      uniqueActiveByName.set(row.display_name, row.id);
    }
  }
  return { allCountsByName, uniqueActiveByName, userById };
}

function syncRosterAdvisorLinksForNames(database, candidateNames = []) {
  const namesToCheck = [...new Set(candidateNames.map((n) => String(n || "").trim()).filter(Boolean))];
  if (!namesToCheck.length) return;
  const targetNameSet = new Set(namesToCheck);
  const { allCountsByName, uniqueActiveByName } = getDisplayNameIndex(database);
  const ambiguousNames = new Set(namesToCheck.filter((name) => (allCountsByName.get(name) || 0) > 1));

  const rosterRows = database.prepare(
    "SELECT id, advisor_name, advisor_user_id, advisor_binding_status, advisor_review_slots FROM attendance_roster WHERE TRIM(advisor_name) <> ''"
  ).all();
  if (!rosterRows.length) return;

  const selectLinks = database.prepare(
    "SELECT advisor_user_id, bound_advisor_name, binding_source FROM attendance_roster_advisors WHERE roster_id = ?"
  );
  const deleteSpecificLink = database.prepare(
    "DELETE FROM attendance_roster_advisors WHERE roster_id = ? AND advisor_user_id = ?"
  );
  const insertLink = database.prepare(
    "INSERT OR IGNORE INTO attendance_roster_advisors (roster_id, advisor_user_id, bound_advisor_name, binding_source) VALUES (?, ?, ?, ?)"
  );
  const updateRoster = database.prepare(
    "UPDATE attendance_roster SET advisor_user_id = ?, advisor_binding_status = ?, advisor_review_slots = ?, updated_at = ?, row_version = row_version + 1 WHERE id = ?"
  );
  const nowIso = new Date().toISOString();
  for (const row of rosterRows) {
    const parts = splitAdvisorNames(row.advisor_name);
    const touchedParts = parts.filter((part) => targetNameSet.has(part));
    if (!touchedParts.length) continue;

    const links = selectLinks.all(row.id);
    const reviewSlots = new Set(parseReviewSlots(row.advisor_review_slots, row.advisor_binding_status || "normal", parts));
    let linksChanged = false;
    let statusChanged = false;

    // 1) Purge unconfirmed auto links and quarantine slots that became ambiguous.
    const remainingLinks = [];
    for (const link of links) {
      const slotName = link.bound_advisor_name || "";
      if (link.binding_source !== "explicit" && ambiguousNames.has(slotName)) {
        deleteSpecificLink.run(row.id, link.advisor_user_id);
        linksChanged = true;
      } else {
        remainingLinks.push(link);
      }
    }
    const explicitSlots = new Set(
      remainingLinks.filter((l) => l.binding_source === "explicit").map((l) => l.bound_advisor_name).filter(Boolean)
    );
    for (const part of touchedParts) {
      if (!ambiguousNames.has(part) || explicitSlots.has(part)) continue;
      if (!reviewSlots.has(part)) {
        reviewSlots.add(part);
        statusChanged = true;
      }
    }

    // 2) Materialize auto links immediately for strictly unique active advisor accounts on unbound, non-quarantined slots
    //    so runtime creation/renaming matches startup reconciliation identically with 0 restart writes (R20-P1-07!).
    const occupiedSlots = new Set(remainingLinks.map((l) => l.bound_advisor_name).filter(Boolean));
    const boundUserIds = new Set(remainingLinks.map((l) => l.advisor_user_id));
    for (const part of touchedParts) {
      if (occupiedSlots.has(part) || reviewSlots.has(part) || ambiguousNames.has(part)) continue;
      const uniqueId = uniqueActiveByName.get(part);
      if (uniqueId && !boundUserIds.has(uniqueId)) {
        const res = insertLink.run(row.id, uniqueId, part, "auto");
        if (res.changes > 0) {
          remainingLinks.push({ advisor_user_id: uniqueId, bound_advisor_name: part, binding_source: "auto" });
          occupiedSlots.add(part);
          boundUserIds.add(uniqueId);
          linksChanged = true;
        }
      }
    }

    const nextAdvisorUserId = row.advisor_user_id && boundUserIds.has(row.advisor_user_id)
      ? row.advisor_user_id
      : (remainingLinks.length === 1 ? remainingLinks[0].advisor_user_id : null);
    const nextBindingStatus = reviewSlots.size > 0
      ? "review_required"
      : (row.advisor_binding_status === "review_required" && parts.length === 0 ? "review_required" : "normal");
    const nextReviewSlots = reviewSlots.size > 0 ? JSON.stringify([...reviewSlots]) : "";
    const rowFieldsChanged =
      (row.advisor_user_id || null) !== (nextAdvisorUserId || null) ||
      (row.advisor_binding_status || "normal") !== nextBindingStatus ||
      String(row.advisor_review_slots || "") !== nextReviewSlots;

    if (linksChanged || statusChanged || rowFieldsChanged) {
      updateRoster.run(nextAdvisorUserId, nextBindingStatus, nextReviewSlots, nowIso, row.id);
    }
  }
}

function parseReviewSlots(rawSlots, bindingStatus, fallbackParts = []) {
  const fallback = [...new Set(fallbackParts.map((item) => String(item || "").trim()).filter(Boolean))];
  const text = String(rawSlots ?? "").trim();
  const isReview = bindingStatus === "review_required";
  if (!text) {
    return isReview ? fallback : [];
  }
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) return fallback;
    const validStrings = [];
    let hasInvalidItem = false;
    for (const item of parsed) {
      if (typeof item !== "string") {
        hasInvalidItem = true;
        continue;
      }
      const trimmed = item.trim();
      if (!trimmed) {
        hasInvalidItem = true;
        continue;
      }
      validStrings.push(trimmed);
    }
    const uniqueValid = [...new Set(validStrings)];
    if (hasInvalidItem) {
      return [...new Set([...uniqueValid, ...fallback])];
    }
    if (isReview && uniqueValid.length === 0) {
      return fallback;
    }
    return uniqueValid;
  } catch {
    return fallback;
  }
}

function reconcileAdvisorBindings({
  existingLinks = [],
  prevAdvisorName = "",
  nextAdvisorName = "",
  existingBindingStatus = "normal",
  existingReviewSlots = "",
  explicitUser = null,
  explicitClearedUserId = null,
  uniqueActiveByName,
  allCountsByName = null
}) {
  const prevParts = splitAdvisorNames(prevAdvisorName);
  const nextParts = splitAdvisorNames(nextAdvisorName);
  const nextPartSet = new Set(nextParts);

  const boundEntries = new Map(); // userId -> { boundName, source }
  const occupiedSlots = new Set();
  const reviewSlots = new Set(parseReviewSlots(existingReviewSlots, existingBindingStatus, prevParts.length ? prevParts : nextParts));

  // Confirming an explicit account ONLY resolves that advisor's own slot; other quarantined co-advisor slots remain frozen.
  if (explicitUser) {
    boundEntries.set(explicitUser.id, { boundName: explicitUser.display_name, source: "explicit" });
    occupiedSlots.add(explicitUser.display_name);
    reviewSlots.delete(explicitUser.display_name);
  }

  for (const prev of existingLinks) {
    if (explicitClearedUserId && prev.advisor_user_id === explicitClearedUserId) continue;
    if (boundEntries.has(prev.advisor_user_id)) continue;
    const slotName = prev.bound_advisor_name || prev.display_name;
    if (!slotName || !nextPartSet.has(slotName)) continue;
    const prevSource = prev.binding_source === "explicit" ? "explicit" : "auto";
    if (prevSource !== "explicit" && allCountsByName && (allCountsByName.get(slotName) || 0) > 1) {
      reviewSlots.add(slotName);
      continue;
    }
    if (reviewSlots.has(slotName)) continue;
    if (occupiedSlots.has(slotName)) continue;
    boundEntries.set(prev.advisor_user_id, { boundName: slotName, source: prevSource });
    occupiedSlots.add(slotName);
  }

  // Prune review slots whose advisor names were genuinely removed from advisor_name.
  for (const slot of [...reviewSlots]) {
    if (!nextPartSet.has(slot)) reviewSlots.delete(slot);
  }

  for (const part of nextParts) {
    if (occupiedSlots.has(part)) continue;
    if (reviewSlots.has(part)) continue;
    const uniqueId = uniqueActiveByName.get(part);
    if (uniqueId && !boundEntries.has(uniqueId)) {
      boundEntries.set(uniqueId, { boundName: part, source: "auto" });
      occupiedSlots.add(part);
    } else if (allCountsByName && (allCountsByName.get(part) || 0) > 1) {
      reviewSlots.add(part);
    }
  }

  const remainingReviewSlots = [...reviewSlots];
  const advisorBindingStatus = remainingReviewSlots.length > 0 ? "review_required" : "normal";
  const advisorReviewSlots = remainingReviewSlots.length > 0 ? JSON.stringify(remainingReviewSlots) : "";
  const advisorUserId = explicitUser
    ? explicitUser.id
    : (boundEntries.size === 1 ? [...boundEntries.keys()][0] : null);
  return { boundEntries, advisorUserId, advisorBindingStatus, advisorReviewSlots };
}

function rosterMatchesActor(item, actor, allDisplayNameCounts) {
  if (!actor?.id || actor.active === false) return false;
  const advisorParts = splitAdvisorNames(item.advisorName);
  const rawReviewSlots = Array.isArray(item.advisorReviewSlots) ? item.advisorReviewSlots : [];
  const reviewSlots = item.advisorBindingStatus === "review_required" && rawReviewSlots.length === 0
    ? advisorParts
    : rawReviewSlots;
  const reviewSlotSet = new Set(reviewSlots);
  const advisorUsers = Array.isArray(item.advisorUsers)
    ? item.advisorUsers.filter((u) => {
        const slotName = u.boundAdvisorName || u.displayName || "";
        if (slotName && reviewSlotSet.has(slotName)) return false;
        if (advisorParts.length === 0) {
          return Boolean(item.advisorUserId && u.id === item.advisorUserId && item.advisorBindingStatus !== "review_required");
        }
        return !u.boundAdvisorName || advisorParts.includes(u.boundAdvisorName);
      })
    : [];
  const validLinkIds = advisorUsers.map((u) => u.id).filter(Boolean);
  const allowLegacySingle = Boolean(
    item.advisorUserId &&
    (!Array.isArray(item.advisorUsers) || item.advisorUsers.length === 0) &&
    item.advisorBindingStatus !== "review_required" &&
    reviewSlotSet.size === 0
  );
  const boundIds = validLinkIds.length ? validLinkIds : (allowLegacySingle ? [item.advisorUserId] : []);
  if (boundIds.includes(actor.id)) return true;

  const actorName = String(actor.displayName || "").trim();
  if (!actorName) return false;

  if (reviewSlotSet.has(actorName)) return false;
  if (item.advisorBindingStatus === "review_required" && reviewSlots.length === 0) return false;

  if (!advisorParts.includes(actorName)) return false;

  // If this single-advisor student is already explicitly bound to another account (even if inactive or renamed), deny fallback.
  if (advisorParts.length <= 1 && boundIds.length > 0) return false;
  // If any explicit bound user (active, inactive, or renamed) owns this advisor slot, never grant access to another account.
  if (advisorUsers.some((u) => u.id !== actor.id && (u.boundAdvisorName === actorName || u.displayName === actorName))) {
    return false;
  }
  // Display-name fallback is only permitted when no duplicate accounts (active OR inactive) share the display name.
  if (allDisplayNameCounts && (allDisplayNameCounts.get(actorName) || 0) > 1) return false;
  return true;
}

function rosterMatchesAdvisorLabel(item, advisorName) {
  const target = String(advisorName || "").trim();
  if (!target) return false;
  if (item.advisorName === target) return true;
  return splitAdvisorNames(item.advisorName).includes(target);
}

function mapEquipment(row) {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    metric: row.metric,
    lab: row.lab,
    location: row.location,
    owner: row.owner,
    status: row.status,
    label: statusLabels[row.status],
    icon: row.icon,
    thumb: row.thumb,
    updated: "刚刚",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function effectiveReservationStatus(row, now = Date.now()) {
  if (row.status === "cancelled") return "cancelled";
  const startAt = Date.parse(row.start_at);
  const endAt = Date.parse(row.end_at);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) return row.status;
  if (endAt <= now) return "completed";
  if (startAt <= now) return "in_use";
  return "approved";
}

// Keep this CASE aligned with effectiveReservationStatus; lists bind one shared instant.
const effectiveReservationStatusSql = `(CASE
  WHEN r.status = 'cancelled' THEN 'cancelled'
  WHEN julianday(r.start_at) IS NULL OR julianday(r.end_at) IS NULL THEN r.status
  WHEN julianday(r.end_at) <= julianday(?) THEN 'completed'
  WHEN julianday(r.start_at) <= julianday(?) THEN 'in_use'
  ELSE 'approved'
END)`;

function mapReservation(row, now = Date.now()) {
  return {
    id: row.id,
    equipmentId: row.equipment_id,
    equipmentName: row.equipment_name,
    equipmentCode: row.equipment_code,
    date: row.reservation_date,
    start: row.start_time,
    end: row.end_time,
    startAt: row.start_at,
    endAt: row.end_at,
    people: row.people,
    purpose: row.purpose,
    requesterName: row.requester_name,
    requesterLab: row.requester_lab,
    requesterUserId: row.requester_user_id || null,
    status: effectiveReservationStatus(row, now),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapMeetingRoom(row) {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    capacity: row.capacity,
    location: row.location,
    active: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapRoomReservation(row, now = Date.now()) {
  return {
    id: row.id,
    meetingRoomId: row.meeting_room_id,
    meetingRoomName: row.meeting_room_name,
    meetingRoomCode: row.meeting_room_code,
    date: row.reservation_date,
    start: row.start_time,
    end: row.end_time,
    startAt: row.start_at,
    endAt: row.end_at,
    people: row.people,
    purpose: row.purpose,
    requesterName: row.requester_name,
    requesterLab: row.requester_lab,
    requesterUserId: row.requester_user_id || null,
    status: effectiveReservationStatus(row, now),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapMaintenanceRecord(row) {
  return {
    id: row.id,
    equipmentId: row.equipment_id,
    equipmentName: row.equipment_name,
    equipmentCode: row.equipment_code,
    equipmentStatus: row.equipment_status,
    type: row.type,
    status: row.status,
    date: row.record_date,
    description: row.description,
    cost: row.cost,
    createdByUserId: row.created_by_user_id || null,
    createdByName: row.created_by_name || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapProcurementRecord(row) {
  return {
    id: row.id,
    equipmentId: row.equipment_id || null,
    equipmentName: row.equipment_name || null,
    equipmentCode: row.equipment_code || null,
    vendor: row.vendor,
    date: row.procurement_date,
    amount: row.amount,
    status: row.status,
    notes: row.notes,
    createdByUserId: row.created_by_user_id || null,
    createdByName: row.created_by_name || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapAttendanceImport(row) {
  return {
    id: row.id,
    fileName: row.file_name,
    sheetName: row.sheet_name,
    sourceLabel: row.source_label,
    totalRows: Number(row.total_rows || 0),
    insertedRows: Number(row.inserted_rows || 0),
    duplicateRows: Number(row.duplicate_rows || 0),
    skippedRows: Number(row.skipped_rows || 0),
    dateFrom: row.date_from || "",
    dateTo: row.date_to || "",
    uploadedByUserId: row.uploaded_by_user_id || null,
    uploadedByName: row.uploaded_by_name || "",
    createdAt: row.created_at
  };
}

function mapAttendanceEvent(row) {
  return {
    id: row.id,
    importId: row.import_id || null,
    sourceLabel: row.source_label,
    employeeNo: row.employee_no,
    personName: row.person_name,
    cardNo: row.card_no,
    majorType: row.major_type,
    minorType: row.minor_type,
    category: row.category,
    eventTime: row.event_time,
    eventDate: row.event_date,
    eventHour: Number(row.event_hour),
    eventTs: Number(row.event_ts),
    remoteHost: row.remote_host,
    doorNo: row.door_no,
    readerNo: row.reader_no,
    direction: row.direction,
    attendanceState: row.attendance_state,
    serialNo: row.serial_no
  };
}

function mapAttendanceRoster(row, boundUsers = []) {
  const advisorUsers = boundUsers.length
    ? boundUsers
    : (row.advisor_user_id
        ? [{
            id: row.advisor_user_id,
            username: row.advisor_username || null,
            displayName: row.advisor_user_display_name || null,
            active: row.advisor_user_active === undefined ? true : Boolean(row.advisor_user_active),
            boundAdvisorName: row.advisor_user_display_name || ""
          }]
        : []);
  const advisorUserIds = [...new Set(advisorUsers.map((u) => u.id).filter(Boolean))];
  const activeAdvisorUsernames = [...new Set(advisorUsers.filter((u) => u.active !== false).map((u) => u.username).filter(Boolean))];
  const allAdvisorUsernames = [...new Set(advisorUsers.map((u) => u.username).filter(Boolean))];
  return {
    id: row.id,
    studentName: row.student_name,
    studentNo: row.student_no || "",
    employeeNo: row.employee_no || "",
    advisorName: row.advisor_name || "",
    advisorUserId: row.advisor_user_id || (advisorUserIds.length === 1 ? advisorUserIds[0] : null),
    advisorUsername: (activeAdvisorUsernames.length ? activeAdvisorUsernames : allAdvisorUsernames).join(" / ") || row.advisor_username || null,
    advisorUserIds,
    advisorUsernames: activeAdvisorUsernames.length ? activeAdvisorUsernames : allAdvisorUsernames,
    advisorUsers,
    advisorBindingStatus: row.advisor_binding_status || "normal",
    advisorReviewSlots: parseReviewSlots(row.advisor_review_slots, row.advisor_binding_status, splitAdvisorNames(row.advisor_name)),
    version: Number(row.row_version || 1),
    degreeLevel: row.degree_level || "硕士",
    active: Boolean(row.is_active),
    notes: row.notes || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function enumerateDateRange(dateFrom, dateTo) {
  if (!dateFrom || !dateTo || dateFrom > dateTo) return [];
  const start = new Date(`${dateFrom}T12:00:00Z`);
  const end = new Date(`${dateTo}T12:00:00Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return [];
  const days = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

function monthBounds(yearMonth) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(yearMonth || "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, "0");
  return { dateFrom: `${year}-${mm}-01`, dateTo: `${year}-${mm}-${String(lastDay).padStart(2, "0")}` };
}

function isTestAttendanceRow(row) {
  const name = String(row.person_name || "").trim();
  if (!name) return false;
  return name === "测试" || /^测试\d*$/.test(name) || /^test\d*$/i.test(name);
}

function collapseAttendanceBursts(passRows, windowMs = 60_000) {
  const sorted = [...passRows].sort((a, b) => a.event_ts - b.event_ts || String(a.id).localeCompare(String(b.id)));
  const lastByPerson = new Map();
  const effective = [];
  let collapsedCount = 0;

  for (const row of sorted) {
    const key = row.person_name ? `${row.employee_no}|${row.person_name}` : row.employee_no || row.card_no || row.id;
    const prev = lastByPerson.get(key);
    if (prev && row.event_ts - prev.event_ts <= windowMs) {
      collapsedCount += 1;
      if (prev.attendance_state === "未定义" && row.attendance_state && row.attendance_state !== "未定义") {
        prev.attendance_state = row.attendance_state;
      }
      continue;
    }
    const copy = { ...row };
    lastByPerson.set(key, copy);
    effective.push(copy);
  }
  return { effective, collapsedCount };
}

function subtractDaysIso(dateStr, days) {
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  if (!Number.isFinite(parsed.getTime())) return dateStr;
  parsed.setUTCDate(parsed.getUTCDate() - days);
  return parsed.toISOString().slice(0, 10);
}

function durationHours(startAt, endAt) {
  const ms = Date.parse(endAt) - Date.parse(startAt);
  return Number.isFinite(ms) && ms > 0 ? ms / 3_600_000 : 0;
}

function sanitizeAuditSummary(value) {
  if (Array.isArray(value)) return value.map(sanitizeAuditSummary);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/password|token|salt|hash/i.test(key))
    .map(([key, item]) => [key, sanitizeAuditSummary(item)]));
}

function mapAuditLog(row) {
  return {
    id: row.id,
    actorUserId: row.actor_user_id || null,
    actorDisplayName: row.actor_display_name,
    actorUsername: row.actor_username,
    entityType: row.entity_type,
    entityId: row.entity_id,
    action: row.action,
    summary: JSON.parse(row.summary_json),
    createdAt: row.created_at
  };
}

export function createService(database) {
  const userSelect = `
    SELECT u.*, l.name AS laboratory_name
    FROM users u
    LEFT JOIN laboratories l ON l.id = u.laboratory_id
  `;
  const reservationSelect = `
    SELECT r.*, e.name AS equipment_name, e.code AS equipment_code
    FROM reservations r
    JOIN equipment e ON e.id = r.equipment_id
  `;
  const roomReservationSelect = `
    SELECT r.*, m.name AS meeting_room_name, m.code AS meeting_room_code
    FROM room_reservations r
    JOIN meeting_rooms m ON m.id = r.meeting_room_id
  `;
  const maintenanceRecordSelect = `
    SELECT m.*, e.name AS equipment_name, e.code AS equipment_code, e.status AS equipment_status, u.display_name AS created_by_name
    FROM maintenance_records m
    JOIN equipment e ON e.id = m.equipment_id
    LEFT JOIN users u ON u.id = m.created_by_user_id
  `;
  const procurementRecordSelect = `
    SELECT p.*, e.name AS equipment_name, e.code AS equipment_code, u.display_name AS created_by_name
    FROM procurement_records p
    LEFT JOIN equipment e ON e.id = p.equipment_id
    LEFT JOIN users u ON u.id = p.created_by_user_id
  `;
  const writeAudit = ({ actor, entityType, entityId, action, summary = {} }) => {
    const safeSummary = sanitizeAuditSummary(summary);
    const auditId = randomUUID();
    const createdAt = new Date().toISOString();
    database.prepare(`
      INSERT INTO audit_logs (
        id, actor_user_id, actor_display_name, actor_username, entity_type, entity_id, action, summary_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      auditId, actor?.id || null, actor?.displayName || "", actor?.username || "",
      entityType, entityId, action, JSON.stringify(safeSummary), createdAt
    );
    if (entityType === "attendance_roster") {
      try {
        database.prepare(
          "INSERT OR IGNORE INTO attendance_roster_emp_audit_cursor (audit_id, processed_at) VALUES (?, ?)"
        ).run(auditId, createdAt);
      } catch { /* legacy test db without cursor table */ }
    }
    return auditId;
  };
  const transaction = (operation) => {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  };

  // Bind HTTP session issuance to the exact credentials that were verified, without
  // adding password material to user DTOs, JSON responses, or audit summaries.
  const verifiedCredentials = new WeakMap();
  const credentialMatches = (current, expected) => Boolean(current?.is_active && expected
    && current.id === expected.id
    && current.password_hash === expected.password_hash
    && current.password_salt === expected.password_salt);
  const mapVerifiedUser = (row) => {
    const user = mapUser(row);
    verifiedCredentials.set(user, { id: row.id, password_hash: row.password_hash, password_salt: row.password_salt });
    return user;
  };

  const loadAttendanceRoster = ({ includeInactive = false } = {}) => {
    const rows = database.prepare(`
      SELECT r.*, u.username AS advisor_username, u.display_name AS advisor_user_display_name, u.is_active AS advisor_user_active
      FROM attendance_roster r
      LEFT JOIN users u ON u.id = r.advisor_user_id
      ${includeInactive ? "" : "WHERE r.is_active = 1"}
      ORDER BY r.advisor_name, r.student_no, r.student_name
    `).all();
    // Preserve ALL bound users (including deactivated accounts) so explicit ownership is never silently transferred on deactivation.
    const linkRows = database.prepare(`
      SELECT l.roster_id, l.bound_advisor_name, l.binding_source, u.id, u.username, u.display_name, u.is_active
      FROM attendance_roster_advisors l
      JOIN users u ON u.id = l.advisor_user_id
    `).all();
    const linksByRoster = new Map();
    for (const link of linkRows) {
      if (!linksByRoster.has(link.roster_id)) linksByRoster.set(link.roster_id, []);
      linksByRoster.get(link.roster_id).push({
        id: link.id,
        username: link.username,
        displayName: link.display_name,
        active: Boolean(link.is_active),
        boundAdvisorName: link.bound_advisor_name || link.display_name,
        bindingSource: link.binding_source === "explicit" ? "explicit" : "auto"
      });
    }
    return rows.map((row) => mapAttendanceRoster(row, linksByRoster.get(row.id) || []));
  };

  const loadRosterEntryById = (entryId) => {
    const row = database.prepare(`
      SELECT r.*, u.username AS advisor_username, u.display_name AS advisor_user_display_name, u.is_active AS advisor_user_active
      FROM attendance_roster r LEFT JOIN users u ON u.id = r.advisor_user_id WHERE r.id = ?
    `).get(entryId);
    if (!row) return null;
    const links = database.prepare(`
      SELECT l.bound_advisor_name, l.binding_source, u.id, u.username, u.display_name, u.is_active
      FROM attendance_roster_advisors l JOIN users u ON u.id = l.advisor_user_id
      WHERE l.roster_id = ?
    `).all(entryId).map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      active: Boolean(u.is_active),
      boundAdvisorName: u.bound_advisor_name || u.display_name,
      bindingSource: u.binding_source === "explicit" ? "explicit" : "auto"
    }));
    return mapAttendanceRoster(row, links);
  };

  const buildAttendanceReport = (filters = {}, actor = null, { includeMatrix = true, fullLabDashboard = false, allowUnrosteredFallback = false } = {}) => {
    const todayIso = todayInShanghai();
    const bounds = database.prepare("SELECT MIN(event_date) AS min_date, MAX(event_date) AS max_date FROM attendance_events WHERE event_date <= ?").get(todayIso);
    const futureEventCount = database.prepare("SELECT COUNT(*) AS count FROM attendance_events WHERE event_date > ?").get(todayIso).count;
    const latestDate = bounds?.max_date || todayIso;
    let dateFrom = optionalDate(filters.dateFrom, "开始日期");
    let dateTo = optionalDate(filters.dateTo, "结束日期");
    if (filters.month) {
      const mb = monthBounds(filters.month);
      if (!mb) throw new AppError(400, "VALIDATION_ERROR", "月份格式需为 YYYY-MM");
      dateFrom = mb.dateFrom;
      dateTo = mb.dateTo;
    }
    if (!dateFrom && !dateTo) {
      const defaultMonth = monthBounds(latestDate.slice(0, 7));
      dateFrom = defaultMonth ? defaultMonth.dateFrom : subtractDaysIso(latestDate, 29);
      dateTo = latestDate;
    } else if (dateFrom && !dateTo) {
      dateTo = latestDate >= dateFrom ? latestDate : dateFrom;
    } else if (!dateFrom && dateTo) {
      dateFrom = `${dateTo.slice(0, 7)}-01`;
    }
    if (dateFrom > dateTo) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");

    const query = String(filters.query || "").trim().toLowerCase();
    const requestedAdvisor = String(filters.advisor || "").trim();
    const allRoster = loadAttendanceRoster({ includeInactive: true });
    const allActiveRoster = allRoster.filter((item) => item.active);
    const hasRoster = allActiveRoster.length > 0;
    const isTrueManager = Boolean(actor && ["developer", "admin"].includes(actor.role));
    const isManager = fullLabDashboard || isTrueManager;
    const { allCountsByName } = getDisplayNameIndex(database);

    let scope = "all";
    let advisorLabel = "";
    let scopedRoster = allActiveRoster;
    let hasBoundStudents = allActiveRoster.length > 0;

    if (!isManager) {
      scope = "advisor";
      scopedRoster = allActiveRoster.filter((item) => rosterMatchesActor(item, actor, allCountsByName));
      hasBoundStudents = scopedRoster.length > 0;
      const ownParts = scopedRoster.flatMap((item) => splitAdvisorNames(item.advisorName));
      advisorLabel = ownParts.includes(actor.displayName)
        ? actor.displayName
        : (ownParts[0] || actor.displayName || actor.username || "本人");
    } else if (requestedAdvisor) {
      scope = "advisor";
      advisorLabel = requestedAdvisor;
      scopedRoster = allActiveRoster.filter((item) => rosterMatchesAdvisorLabel(item, requestedAdvisor));
      hasBoundStudents = scopedRoster.length > 0;
    }

    const effectiveDateTo = dateTo > todayIso ? todayIso : dateTo;
    const rawFacePasses = dateFrom <= effectiveDateTo
      ? database.prepare(`
          SELECT * FROM attendance_events
          WHERE event_date >= ? AND event_date <= ?
            AND major_type = '事件'
            AND minor_type LIKE '%人脸认证通过%'
            AND TRIM(person_name) <> ''
          ORDER BY event_ts ASC, id ASC
        `).all(dateFrom, effectiveDateTo)
      : [];

    const nameCounts = new Map();
    for (const student of allActiveRoster) {
      nameCounts.set(student.studentName, (nameCounts.get(student.studentName) || 0) + 1);
    }

    const statsByRosterId = new Map();
    for (const student of allActiveRoster) {
      statsByRosterId.set(student.id, { daysSet: new Set(), passCount: 0, lastSeen: "" });
    }
    const unmatchedMap = new Map();

    const historicalOwnersByEmp = new Map();
    try {
      const historyRows = database.prepare("SELECT employee_no, roster_id FROM attendance_roster_employee_history").all();
      for (const h of historyRows) {
        const emp = String(h.employee_no || "").trim();
        if (!emp) continue;
        if (!historicalOwnersByEmp.has(emp)) historicalOwnersByEmp.set(emp, new Set());
        historicalOwnersByEmp.get(emp).add(h.roster_id);
      }
    } catch { /* legacy test db without history table */ }

    if (hasRoster) {
      for (const ev of rawFacePasses) {
        const evName = String(ev.person_name || "").trim();
        const evEmp = String(ev.employee_no || "").trim();
        let matched = null;
        let skipNameFallback = false;
        if (evEmp) {
          const empOwnersAll = allRoster.filter((s) => s.employeeNo && s.employeeNo === evEmp);
          const histOwners = historicalOwnersByEmp.get(evEmp);
          const hasHistoricalOwners = Boolean(histOwners && histOwners.size > 0);
          if (empOwnersAll.length >= 1 || hasHistoricalOwners) {
            skipNameFallback = true;
            const exactMatches = empOwnersAll.filter((s) => s.studentName === evName);
            const hasOtherHistoricalOwner = Boolean(
              histOwners && [...histOwners].some((rid) => !empOwnersAll.some((s) => s.id === rid))
            );
            if (empOwnersAll.length === 1 && exactMatches.length === 1 && exactMatches[0].active && !hasOtherHistoricalOwner) {
              matched = exactMatches[0];
            }
          }
        }
        if (!matched && !skipNameFallback) {
          const byName = allActiveRoster.filter((s) => !s.employeeNo && s.studentName === evName);
          if (byName.length === 1 && nameCounts.get(evName) === 1) {
            matched = byName[0];
          }
        }
        if (matched) {
          const stat = statsByRosterId.get(matched.id);
          stat.daysSet.add(ev.event_date);
          stat.passCount += 1;
          if (ev.event_time > stat.lastSeen) stat.lastSeen = ev.event_time;
        } else {
          const uKey = `${evName}|${evEmp}`;
          if (!unmatchedMap.has(uKey)) {
            unmatchedMap.set(uKey, { personName: evName, employeeNo: evEmp, daysSet: new Set(), passCount: 0 });
          }
          const u = unmatchedMap.get(uKey);
          u.daysSet.add(ev.event_date);
          u.passCount += 1;
        }
      }
    } else if (allowUnrosteredFallback) {
      const fallbackMap = new Map();
      for (const ev of rawFacePasses) {
        if (isTestAttendanceRow(ev)) continue;
        const evName = String(ev.person_name || "").trim();
        const evEmp = String(ev.employee_no || "").trim();
        const ownedHistorically = Boolean(
          evEmp && (
            allRoster.some((s) => s.employeeNo && s.employeeNo === evEmp) ||
            (historicalOwnersByEmp.get(evEmp)?.size || 0) > 0
          )
        );
        if (ownedHistorically) {
          const uKey = `${evName}|${evEmp}`;
          if (!unmatchedMap.has(uKey)) {
            unmatchedMap.set(uKey, { personName: evName, employeeNo: evEmp, daysSet: new Set(), passCount: 0 });
          }
          const u = unmatchedMap.get(uKey);
          u.daysSet.add(ev.event_date);
          u.passCount += 1;
          continue;
        }
        const key = `${evEmp}|${evName}`;
        if (!fallbackMap.has(key)) {
          fallbackMap.set(key, {
            id: key,
            studentName: evName,
            studentNo: "—",
            employeeNo: evEmp,
            advisorName: "未分组",
            advisorUserId: null,
            degreeLevel: "—",
            daysSet: new Set(),
            passCount: 0,
            lastSeen: ""
          });
        }
        const rec = fallbackMap.get(key);
        rec.daysSet.add(ev.event_date);
        rec.passCount += 1;
        if (ev.event_time > rec.lastSeen) rec.lastSeen = ev.event_time;
      }
      scopedRoster = [...fallbackMap.values()];
      for (const rec of scopedRoster) {
        statsByRosterId.set(rec.id, { daysSet: rec.daysSet, passCount: rec.passCount, lastSeen: rec.lastSeen });
      }
    }

    const advisorNames = [...new Set(allActiveRoster.flatMap((item) => splitAdvisorNames(item.advisorName)))].sort((a, b) => a.localeCompare(b, "zh-CN"));
    const filteredRoster = query
      ? scopedRoster.filter((s) => [s.studentName, s.studentNo, s.employeeNo, s.advisorName, s.degreeLevel].some((v) => String(v || "").toLowerCase().includes(query)))
      : scopedRoster;

    const students = filteredRoster
      .map((student) => {
        const stat = statsByRosterId.get(student.id) || { daysSet: new Set(), passCount: 0, lastSeen: "" };
        const dates = [...stat.daysSet].sort();
        return {
          id: student.id,
          studentName: student.studentName,
          studentNo: student.studentNo || "—",
          employeeNo: student.employeeNo || "—",
          advisorName: student.advisorName || "未分配",
          advisorUserId: student.advisorUserId || null,
          degreeLevel: student.degreeLevel || "—",
          daysCount: dates.length,
          passCount: stat.passCount,
          dates,
          datesDisplay: dates.length ? dates.map((d) => d.slice(5)).join("、") : "—",
          lastSeen: stat.lastSeen || ""
        };
      })
      .sort((a, b) => b.daysCount - a.daysCount || b.passCount - a.passCount || a.studentName.localeCompare(b.studentName, "zh-CN"));

    const rosterCount = students.length;
    const presentCount = students.filter((s) => s.daysCount > 0).length;
    const zeroCount = rosterCount - presentCount;
    const personDays = students.reduce((sum, s) => sum + s.daysCount, 0);
    const presentRate = rosterCount ? Number(((presentCount / rosterCount) * 100).toFixed(1)) : 0;

    const totalCalendarDays = (Date.parse(dateTo) - Date.parse(dateFrom)) / 86400000 + 1;
    const dailyTrendAvailable = totalCalendarDays <= 3660;
    const allDays = dailyTrendAvailable ? enumerateDateRange(dateFrom, dateTo) : [];
    const matrixAvailable = allDays.length > 0 && totalCalendarDays * rosterCount <= 1_000_000;
    const countsByDate = new Map();
    for (const student of students) {
      for (const day of student.dates) countsByDate.set(day, (countsByDate.get(day) || 0) + 1);
    }
    const dailyPersonDays = allDays.map((date) => ({ date, count: countsByDate.get(date) || 0 }));
    const monthGroupsMap = new Map();
    for (const d of includeMatrix && matrixAvailable ? allDays : []) {
      const key = d.slice(0, 7);
      if (!monthGroupsMap.has(key)) monthGroupsMap.set(key, []);
      monthGroupsMap.get(key).push(d);
    }

    const months = [...monthGroupsMap.entries()].map(([monthKey, days]) => {
      const [year, month] = monthKey.split("-");
      const dailyTotals = days.map(() => 0);
      const rows = students.map((student) => {
        const dateSet = new Set(student.dates);
        let rowTotal = 0;
        const cells = days.map((day, idx) => {
          const present = dateSet.has(day);
          if (present) {
            rowTotal += 1;
            dailyTotals[idx] += 1;
          }
          return present;
        });
        return { id: student.id, studentName: student.studentName, advisorName: student.advisorName, cells, total: rowTotal };
      });
      const grandTotal = dailyTotals.reduce((a, b) => a + b, 0);
      return {
        monthKey,
        label: `${year} 年 ${Number(month)} 月`,
        days: days.map((d) => ({ date: d, dayLabel: d.slice(8, 10) })),
        rows,
        dailyTotals,
        grandTotal
      };
    });

    const advMap = new Map();
    for (const student of students) {
      const keys = scope === "advisor" && advisorLabel
        ? [advisorLabel]
        : (() => {
            const parts = splitAdvisorNames(student.advisorName);
            return parts.length ? parts : ["未分配"];
          })();
      for (const key of keys) {
        if (!advMap.has(key)) advMap.set(key, { advisorName: key, rosterCount: 0, presentCount: 0, zeroCount: 0, personDays: 0 });
        const grp = advMap.get(key);
        grp.rosterCount += 1;
        if (student.daysCount > 0) grp.presentCount += 1;
        else grp.zeroCount += 1;
        grp.personDays += student.daysCount;
      }
    }
    const advisorBreakdown = [...advMap.values()]
      .map((grp) => ({
        ...grp,
        presentRate: grp.rosterCount ? Number(((grp.presentCount / grp.rosterCount) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.personDays - a.personDays || a.advisorName.localeCompare(b.advisorName, "zh-CN"));

    const allAdvMap = new Map();
    for (const student of allActiveRoster) {
      const stat = statsByRosterId.get(student.id) || { daysSet: new Set() };
      const daysCount = stat.daysSet.size;
      const parts = splitAdvisorNames(student.advisorName);
      const keys = parts.length ? parts : ["未分配"];
      for (const key of keys) {
        if (!allAdvMap.has(key)) allAdvMap.set(key, { advisorName: key, rosterCount: 0, presentCount: 0, zeroCount: 0, personDays: 0 });
        const grp = allAdvMap.get(key);
        grp.rosterCount += 1;
        if (daysCount > 0) grp.presentCount += 1;
        else grp.zeroCount += 1;
        grp.personDays += daysCount;
      }
    }
    const allAdvisorSummaries = [...allAdvMap.values()]
      .map((grp) => ({
        ...grp,
        presentRate: grp.rosterCount ? Number(((grp.presentCount / grp.rosterCount) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.personDays - a.personDays || b.rosterCount - a.rosterCount || a.advisorName.localeCompare(b.advisorName, "zh-CN"));

    let defaultAdvisor = "";
    if (actor && hasRoster) {
      const matchedOwn = allActiveRoster.find((item) => rosterMatchesActor(item, actor, allCountsByName));
      if (matchedOwn) {
        const parts = splitAdvisorNames(matchedOwn.advisorName);
        defaultAdvisor = parts.includes(actor.displayName) ? actor.displayName : (parts[0] || matchedOwn.advisorName);
      }
    }
    if (!defaultAdvisor && allAdvisorSummaries.length) {
      defaultAdvisor = allAdvisorSummaries[0].advisorName;
    }

    const unmatchedPeople = scope === "all"
      ? [...unmatchedMap.values()]
        .map((item) => ({ personName: item.personName, employeeNo: item.employeeNo, daysCount: item.daysSet.size, passCount: item.passCount }))
        .sort((a, b) => b.passCount - a.passCount)
      : [];

    const availableMonths = [...new Set(
      database.prepare("SELECT DISTINCT substr(event_date, 1, 7) AS m FROM attendance_events WHERE event_date <= ? ORDER BY m DESC").all(todayIso).map((r) => r.m).filter(Boolean)
    )];

    return {
      scope,
      isManager,
      hasRoster,
      hasBoundStudents,
      advisorLabel,
      defaultAdvisor: isManager ? defaultAdvisor : advisorLabel,
      reportTitle: scope === "advisor" ? `${advisorLabel} · 导师分表` : "管理总表",
      range: {
        dateFrom,
        dateTo,
        totalCalendarDays,
        matrixAvailable,
        dailyTrendAvailable,
        datasetMinDate: bounds?.min_date || "",
        datasetMaxDate: bounds?.max_date || "",
        futureEventCount,
        availableMonths
      },
      advisors: isManager ? advisorNames : [],
      allAdvisorSummaries: isManager ? allAdvisorSummaries : [],
      summary: { rosterCount, presentCount, zeroCount, personDays, presentRate },
      students,
      months,
      dailyPersonDays,
      advisorBreakdown: isManager ? advisorBreakdown : [],
      unmatchedPeople: isManager ? unmatchedPeople : []
    };
  };

  return {
    livenessCheck() {
      const checkedAt = new Date().toISOString();
      try {
        database.prepare("SELECT 1 AS ok").get();
        return { status: "ok", checkedAt };
      } catch {
        return { status: "degraded", error: "database_unavailable", checkedAt };
      }
    },

    recordSystemEvent(action, summary = {}) {
      const normalizedAction = requiredText(action, "系统事件", 100);
      return writeAudit({ actor: { id: null, displayName: "系统", username: "system" }, entityType: "system", entityId: randomUUID(), action: normalizedAction, summary });
    },

    async authenticate(username, password) {
      const normalized = requiredText(username, "用户名", 80).toLowerCase();
      const row = database.prepare(`${userSelect} WHERE u.username = ?`).get(normalized);
      const passwordMatches = await verifyPassword(password, row || {
        password_hash: invalidAccountPassword.hash,
        password_salt: invalidAccountPassword.salt
      });
      if (!row || !row.is_active || !passwordMatches) {
        throw new AppError(401, "INVALID_CREDENTIALS", "用户名或密码错误");
      }
      return transaction(() => {
        const current = database.prepare(`${userSelect} WHERE u.id = ?`).get(row.id);
        if (!credentialMatches(current, row)) {
          throw new AppError(401, "INVALID_CREDENTIALS", "用户名或密码错误");
        }
        const now = new Date().toISOString();
        database.prepare("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?").run(now, now, current.id);
        return mapVerifiedUser({ ...current, last_login_at: now });
      });
    },

    createSession(userId, verifiedUser) {
      return transaction(() => {
        const current = database.prepare("SELECT * FROM users WHERE id = ?").get(userId);
        if (!current?.is_active || (verifiedUser !== undefined && !credentialMatches(current, verifiedCredentials.get(verifiedUser)))) {
          throw new AppError(401, "INVALID_CREDENTIALS", "账号凭据已变更，请重新登录");
        }
        const token = randomBytes(32).toString("base64url");
        const createdAt = new Date();
        const expiresAt = new Date(createdAt.getTime() + sessionLifetimeMs);
        database.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(createdAt.toISOString());
        database.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
          .run(tokenHash(token), userId, expiresAt.toISOString(), createdAt.toISOString());
        return { token, expiresAt: expiresAt.toISOString() };
      });
    },

    getSessionUser(token) {
      if (!token) throw new AppError(401, "AUTH_REQUIRED", "请先登录");
      const now = new Date().toISOString();
      const row = database.prepare(`${userSelect}
        JOIN sessions s ON s.user_id = u.id
        WHERE s.token_hash = ? AND s.expires_at > ?
      `).get(tokenHash(token), now);
      if (!row || !row.is_active) throw new AppError(401, "SESSION_EXPIRED", "登录状态已失效，请重新登录");
      return mapUser(row);
    },

    deleteSession(token) {
      if (token) database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash(token));
    },

    async changePassword(userId, currentPassword, newPassword, actor) {
      const row = database.prepare("SELECT * FROM users WHERE id = ?").get(userId);
      if (!row || !row.is_active) throw new AppError(401, "AUTH_REQUIRED", "账号不可用");
      if (!(await verifyPassword(currentPassword, row))) throw new AppError(400, "CURRENT_PASSWORD_INVALID", "当前密码错误");
      validateNewPassword(newPassword);
      if (await verifyPassword(newPassword, row)) throw new AppError(400, "PASSWORD_UNCHANGED", "新密码不能与当前密码相同");
      const next = hashPassword(newPassword);
      const now = new Date().toISOString();
      return transaction(() => {
        const current = database.prepare("SELECT * FROM users WHERE id = ?").get(userId);
        if (!current?.is_active) throw new AppError(401, "AUTH_REQUIRED", "账号不可用");
        const updated = database.prepare(`
          UPDATE users
          SET password_hash = ?, password_salt = ?, must_change_password = 0,
              password_changed_at = ?, updated_at = ?
          WHERE id = ? AND password_hash = ? AND password_salt = ? AND is_active = 1
        `).run(next.hash, next.salt, now, now, userId, row.password_hash, row.password_salt);
        if (updated.changes !== 1) {
          throw new AppError(409, "CREDENTIALS_CHANGED", "账号凭据已变更，请重新登录后再修改密码");
        }
        database.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
        writeAudit({
          actor: actor || mapUser(database.prepare(`${userSelect} WHERE u.id = ?`).get(userId)),
          entityType: "user", entityId: userId, action: "user.password_change",
          summary: { userId }
        });
        return mapVerifiedUser(database.prepare(`${userSelect} WHERE u.id = ?`).get(userId));
      });
    },

    listLaboratories({ includeInactive = false } = {}) {
      return database.prepare(`SELECT * FROM laboratories ${includeInactive ? "" : "WHERE is_active = 1"} ORDER BY sort_order, code`).all().map(mapLaboratory);
    },

    createLaboratory(input, actor) {
      if (!actor || !["developer", "admin"].includes(actor.role)) {
        throw new AppError(403, "FORBIDDEN", "当前账号没有管理实验室的权限");
      }
      const laboratory = {
        code: requiredText(input.code, "实验室编号", 40).toUpperCase(),
        name: requiredText(input.name, "实验室名称", 100),
        alias: requiredText(input.alias, "实验室别名", 100),
        sortOrder: input.sortOrder === undefined || input.sortOrder === "" ? null : Number(input.sortOrder),
        active: input.active === undefined ? true : input.active
      };
      if (laboratory.sortOrder !== null && (!Number.isSafeInteger(laboratory.sortOrder) || laboratory.sortOrder < 0 || laboratory.sortOrder > 999999)) {
        throw new AppError(400, "VALIDATION_ERROR", "排序需要是 0 到 999999 之间的整数");
      }
      if (typeof laboratory.active !== "boolean") throw new AppError(400, "VALIDATION_ERROR", "实验室状态需要是布尔值");
      const id = randomUUID();
      const now = new Date().toISOString();
      const sortOrder = laboratory.sortOrder ?? (database.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_sort_order FROM laboratories").get().next_sort_order);
      try {
        return transaction(() => {
          database.prepare(`
            INSERT INTO laboratories (id, code, name, alias, sort_order, is_active, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, laboratory.code, laboratory.name, laboratory.alias, sortOrder, laboratory.active ? 1 : 0, now, now);
          writeAudit({ actor, entityType: "laboratory", entityId: id, action: "laboratory.create", summary: { ...laboratory, sortOrder } });
          return mapLaboratory(database.prepare("SELECT * FROM laboratories WHERE id = ?").get(id));
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE constraint failed: laboratories.code") || String(error.message).includes("UNIQUE constraint failed: laboratories.name")) {
          throw new AppError(409, "LABORATORY_EXISTS", "实验室编号或名称已存在");
        }
        throw error;
      }
    },

    updateLaboratory(id, input, actor) {
      if (!actor || !["developer", "admin"].includes(actor.role)) {
        throw new AppError(403, "FORBIDDEN", "当前账号没有管理实验室的权限");
      }
      const laboratoryId = requiredText(id, "实验室");
      try {
        return transaction(() => {
          const existing = database.prepare("SELECT * FROM laboratories WHERE id = ?").get(laboratoryId);
          if (!existing) throw new AppError(404, "LABORATORY_NOT_FOUND", "没有找到对应实验室");
          if (input.active !== undefined && typeof input.active !== "boolean") throw new AppError(400, "VALIDATION_ERROR", "实验室状态需要是布尔值");
          const next = {
            code: input.code === undefined ? existing.code : requiredText(input.code, "实验室编号", 40).toUpperCase(),
            name: input.name === undefined ? existing.name : requiredText(input.name, "实验室名称", 100),
            alias: input.alias === undefined ? existing.alias : requiredText(input.alias, "实验室别名", 100),
            sortOrder: input.sortOrder === undefined || input.sortOrder === "" ? existing.sort_order : Number(input.sortOrder),
            active: input.active === undefined ? Boolean(existing.is_active) : input.active
          };
          if (!Number.isSafeInteger(next.sortOrder) || next.sortOrder < 0 || next.sortOrder > 999999) {
            throw new AppError(400, "VALIDATION_ERROR", "排序需要是 0 到 999999 之间的整数");
          }
          const now = new Date().toISOString();
          database.prepare(`
            UPDATE laboratories
            SET code = ?, name = ?, alias = ?, sort_order = ?, is_active = ?, updated_at = ?
            WHERE id = ?
          `).run(next.code, next.name, next.alias, next.sortOrder, next.active ? 1 : 0, now, laboratoryId);
          if (next.name !== existing.name) {
            database.prepare("UPDATE equipment SET lab = ?, location = CASE WHEN location = ? THEN ? ELSE location END, updated_at = ? WHERE lab = ?")
              .run(next.name, existing.name, next.name, now, existing.name);
          }
          writeAudit({ actor, entityType: "laboratory", entityId: laboratoryId, action: "laboratory.update", summary: { before: mapLaboratory(existing), after: next } });
          return mapLaboratory(database.prepare("SELECT * FROM laboratories WHERE id = ?").get(laboratoryId));
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE constraint failed: laboratories.code") || String(error.message).includes("UNIQUE constraint failed: laboratories.name")) {
          throw new AppError(409, "LABORATORY_EXISTS", "实验室编号或名称已存在");
        }
        throw error;
      }
    },

    listUsers() {
      return database.prepare(`${userSelect} ORDER BY CASE u.role WHEN 'developer' THEN 0 ELSE 1 END, u.display_name`).all().map(mapUser);
    },

    listAuditLogs(actor, filters = {}) {
      if (!actor?.id) throw new AppError(401, "AUTH_REQUIRED", "请先登录");
      const isManager = ["admin", "developer"].includes(actor.role);
      const { page, pageSize, offset } = paginationOptions(filters);
      const query = typeof filters.query === "string" ? filters.query.trim().slice(0, 200) : "";
      const actorId = typeof filters.actorId === "string" ? filters.actorId.trim() : "";
      const action = typeof filters.action === "string" ? filters.action.trim().slice(0, 100) : "";
      const entityType = typeof filters.entityType === "string" ? filters.entityType.trim() : "";
      if (entityType && !auditEntityTypes.has(entityType)) throw new AppError(400, "VALIDATION_ERROR", "审计对象类型无效");
      const dateFrom = optionalDate(filters.dateFrom, "开始日期");
      const dateTo = optionalDate(filters.dateTo, "结束日期");
      if (dateFrom && dateTo && dateFrom > dateTo) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");
      const clauses = [];
      const values = [];
      if (!isManager) {
        clauses.push("actor_user_id = ?");
        values.push(actor.id);
        clauses.push("entity_type NOT IN ('attendance_roster', 'attendance_import')");
      } else if (actorId) {
        clauses.push("actor_user_id = ?");
        values.push(actorId);
      }
      if (action) { clauses.push("action = ?"); values.push(action); }
      if (entityType) { clauses.push("entity_type = ?"); values.push(entityType); }
      if (dateFrom) { clauses.push("created_at >= ?"); values.push(shanghaiDateBoundary(dateFrom)); }
      if (dateTo) { clauses.push("created_at < ?"); values.push(shanghaiDateBoundary(dateTo, true)); }
      if (query) {
        clauses.push("(actor_display_name LIKE ? ESCAPE '\\' OR actor_username LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR entity_id LIKE ? ESCAPE '\\' OR summary_json LIKE ? ESCAPE '\\')");
        const pattern = likePattern(query);
        values.push(pattern, pattern, pattern, pattern, pattern);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const total = database.prepare(`SELECT COUNT(*) AS count FROM audit_logs ${where}`).get(...values).count;
      const rows = database.prepare(`SELECT * FROM audit_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...values, pageSize, offset);
      return listResult(rows.map(mapAuditLog), total, { page, pageSize }, filters);
    },

    createUser(input, actor) {
      const username = normalizeUsername(input.username);
      const displayName = requiredText(input.displayName, "姓名", 50);
      const role = requiredText(input.role, "角色", 20);
      if (!creatableUserRoles.has(role)) throw new AppError(400, "INVALID_ROLE", "成员角色无效");

      const laboratoryId = typeof input.laboratoryId === "string" && input.laboratoryId.trim() ? input.laboratoryId.trim() : null;
      if (laboratoryId) {
        const laboratory = database.prepare("SELECT id FROM laboratories WHERE id = ? AND is_active = 1").get(laboratoryId);
        if (!laboratory) throw new AppError(400, "LABORATORY_NOT_FOUND", "所选实验室不存在或未启用");
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      const password = hashPassword(INITIAL_PASSWORD);
      try {
        return transaction(() => {
          database.prepare(`
          INSERT INTO users (
            id, username, display_name, role, laboratory_id, password_hash, password_salt,
            must_change_password, is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
          `).run(id, username, displayName, role, laboratoryId, password.hash, password.salt, now, now);
          writeAudit({ actor, entityType: "user", entityId: id, action: "user.create", summary: { username, displayName, role, laboratoryId } });
          syncRosterAdvisorLinksForNames(database, [displayName]);
          return mapUser(database.prepare(`${userSelect} WHERE u.id = ?`).get(id));
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE constraint failed: users.username")) {
          throw new AppError(409, "USERNAME_EXISTS", "用户名已存在，请使用其他用户名");
        }
        throw error;
      }
    },

    updateUser(userId, input, actor) {
      const target = database.prepare("SELECT * FROM users WHERE id = ?").get(userId);
      if (!target) throw new AppError(404, "USER_NOT_FOUND", "没有找到对应成员账号");
      assertManagerCanAccessUser(actor, target);

      const username = normalizeUsername(input.username);
      const displayName = requiredText(input.displayName, "姓名", 50);
      const role = requiredText(input.role, "角色", 20);
      if (target.role === "developer" && role !== "developer") {
        throw new AppError(400, "DEVELOPER_ROLE_IMMUTABLE", "开发者账号的角色不能修改");
      }
      if (target.role !== "developer" && !creatableUserRoles.has(role)) {
        throw new AppError(400, "INVALID_ROLE", "成员角色无效");
      }
      if (actor.id === target.id && role !== target.role) {
        throw new AppError(400, "SELF_ROLE_CHANGE_FORBIDDEN", "不能修改自己的权限等级");
      }

      const laboratoryId = typeof input.laboratoryId === "string" && input.laboratoryId.trim() ? input.laboratoryId.trim() : null;
      if (laboratoryId) {
        const laboratory = database.prepare("SELECT id FROM laboratories WHERE id = ? AND (is_active = 1 OR id = ?)").get(laboratoryId, target.laboratory_id || "");
        if (!laboratory) throw new AppError(400, "LABORATORY_NOT_FOUND", "所选实验室不存在或未启用");
      }

      const now = new Date().toISOString();
      try {
        return transaction(() => {
          database.prepare(`
          UPDATE users
          SET username = ?, display_name = ?, role = ?, laboratory_id = ?, updated_at = ?
          WHERE id = ?
          `).run(username, displayName, role, laboratoryId, now, target.id);
          writeAudit({
            actor, entityType: "user", entityId: target.id, action: "user.update",
            summary: {
              before: { username: target.username, displayName: target.display_name, role: target.role, laboratoryId: target.laboratory_id || null },
              after: { username, displayName, role, laboratoryId }
            }
          });
          syncRosterAdvisorLinksForNames(database, [target.display_name, displayName]);
          return mapUser(database.prepare(`${userSelect} WHERE u.id = ?`).get(target.id));
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE constraint failed: users.username")) {
          throw new AppError(409, "USERNAME_EXISTS", "用户名已存在，请使用其他用户名");
        }
        throw error;
      }
    },

    resetUserPassword(userId, actor) {
      const target = database.prepare("SELECT * FROM users WHERE id = ?").get(userId);
      if (!target) throw new AppError(404, "USER_NOT_FOUND", "没有找到对应成员账号");
      assertManagerCanAccessUser(actor, target);
      if (actor.id === target.id) {
        throw new AppError(400, "SELF_PASSWORD_RESET_FORBIDDEN", "不能重置自己的密码，请使用修改密码功能");
      }

      const temporaryPassword = `T${randomBytes(8).toString("base64url")}9`;
      const password = hashPassword(temporaryPassword);
      const now = new Date().toISOString();
      database.exec("BEGIN IMMEDIATE");
      try {
        database.prepare(`
          UPDATE users
          SET password_hash = ?, password_salt = ?, must_change_password = 1,
              password_changed_at = NULL, updated_at = ?
          WHERE id = ?
        `).run(password.hash, password.salt, now, target.id);
        database.prepare("DELETE FROM sessions WHERE user_id = ?").run(target.id);
        writeAudit({ actor, entityType: "user", entityId: target.id, action: "user.password_reset", summary: { userId: target.id, username: target.username } });
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
      return {
        user: mapUser(database.prepare(`${userSelect} WHERE u.id = ?`).get(target.id)),
        temporaryPassword
      };
    },

    listEquipment({ query = "", status = "" } = {}) {
      const clauses = [];
      const values = [];
      const normalizedQuery = typeof query === "string" ? query.trim().slice(0, 200) : "";
      if (normalizedQuery) {
        clauses.push("(name LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\' OR lab LIKE ? ESCAPE '\\' OR owner LIKE ? ESCAPE '\\' OR metric LIKE ? ESCAPE '\\')");
        const wildcard = likePattern(normalizedQuery);
        values.push(wildcard, wildcard, wildcard, wildcard, wildcard);
      }
      if (status) {
        if (!equipmentStatuses.has(status)) throw new AppError(400, "VALIDATION_ERROR", "设备状态无效");
        clauses.push("status = ?");
        values.push(status);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return database.prepare(`SELECT * FROM equipment ${where} ORDER BY created_at, code`).all(...values).map(mapEquipment);
    },

    getEquipment(id) {
      const row = database.prepare("SELECT * FROM equipment WHERE id = ?").get(id);
      if (!row) throw new AppError(404, "EQUIPMENT_NOT_FOUND", "没有找到对应设备");
      return mapEquipment(row);
    },

    createEquipment(input, actor) {
      const now = new Date().toISOString();
      const status = input.status || "available";
      if (!equipmentStatuses.has(status)) throw new AppError(400, "VALIDATION_ERROR", "设备状态无效");
      const item = {
        id: randomUUID(),
        name: requiredText(input.name, "设备名称"),
        code: requiredText(input.code, "资产编号", 80).toUpperCase(),
        metric: requiredText(input.metric, "性能指标", 500),
        lab: requiredText(input.lab, "所在实验室"),
        location: requiredText(input.location || input.lab, "所在实验室", 200),
        owner: requiredText(input.owner, "设备保管人"),
        status,
        icon: typeof input.icon === "string" && input.icon ? input.icon.slice(0, 4) : "◇",
        thumb: typeof input.thumb === "string" && input.thumb ? input.thumb : "thumb-orange"
      };
      try {
        return transaction(() => {
          const laboratory = database.prepare("SELECT is_active FROM laboratories WHERE name = ?").get(item.lab);
          if (laboratory && !laboratory.is_active) throw new AppError(400, "LABORATORY_NOT_FOUND", "所选实验室未启用，请刷新后重新选择");
          database.prepare(`
          INSERT INTO equipment (id, name, code, metric, lab, location, owner, status, icon, thumb, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(item.id, item.name, item.code, item.metric, item.lab, item.location, item.owner, item.status, item.icon, item.thumb, now, now);
          writeAudit({ actor, entityType: "equipment", entityId: item.id, action: "equipment.create", summary: { name: item.name, code: item.code, lab: item.lab, owner: item.owner, status: item.status } });
          return this.getEquipment(item.id);
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE constraint failed: equipment.code")) {
          throw new AppError(409, "EQUIPMENT_CODE_EXISTS", "资产编号已存在，请检查后重试");
        }
        throw error;
      }
    },

    updateEquipment(id, input = {}, actor) {
      const equipmentId = requiredText(id, "设备");
      const update = input && typeof input === "object" ? input : {};
      const fields = Object.keys(update).filter((field) => editableEquipmentFields.has(field));
      if (!fields.length) throw new AppError(400, "VALIDATION_ERROR", "至少需要提供一项可编辑的设备信息");

      const existing = database.prepare("SELECT * FROM equipment WHERE id = ?").get(equipmentId);
      if (!existing) throw new AppError(404, "EQUIPMENT_NOT_FOUND", "没有找到对应设备");

      const item = {
        name: fields.includes("name") ? requiredText(update.name, "设备名称") : existing.name,
        code: fields.includes("code") ? requiredText(update.code, "资产编号", 80).toUpperCase() : existing.code,
        metric: fields.includes("metric") ? requiredText(update.metric, "性能指标", 500) : existing.metric,
        lab: existing.lab,
        location: existing.location,
        owner: fields.includes("owner") ? requiredText(update.owner, "设备保管人") : existing.owner,
        status: fields.includes("status") ? requiredEnum(update.status, "设备状态", equipmentStatuses) : existing.status
      };
      if (fields.includes("laboratoryId")) {
        const laboratoryId = requiredText(update.laboratoryId, "所在实验室");
        const laboratory = database.prepare("SELECT name FROM laboratories WHERE id = ? AND (is_active = 1 OR name = ?)").get(laboratoryId, existing.lab);
        if (!laboratory) throw new AppError(400, "LABORATORY_NOT_FOUND", "所选实验室不存在或未启用");
        item.lab = laboratory.name;
        item.location = laboratory.name;
      }

      if (item.status === "available") {
        const activeMaintenance = database.prepare(`
          SELECT COUNT(*) AS count FROM maintenance_records
          WHERE equipment_id = ? AND status IN ('open', 'in_progress')
        `).get(equipmentId).count;
        if (activeMaintenance) {
          throw new AppError(409, "EQUIPMENT_HAS_ACTIVE_MAINTENANCE", "设备仍有未完成的维修保养记录，请先完成相关记录");
        }
      }
      try {
        return transaction(() => {
          database.prepare(`
          UPDATE equipment
          SET name = ?, code = ?, metric = ?, lab = ?, location = ?, owner = ?, status = ?, updated_at = ?
          WHERE id = ?
          `).run(item.name, item.code, item.metric, item.lab, item.location, item.owner, item.status, new Date().toISOString(), equipmentId);
          writeAudit({
            actor, entityType: "equipment", entityId: equipmentId, action: "equipment.update",
            summary: {
              before: { name: existing.name, code: existing.code, metric: existing.metric, lab: existing.lab, owner: existing.owner, status: existing.status },
              after: { name: item.name, code: item.code, metric: item.metric, lab: item.lab, owner: item.owner, status: item.status }
            }
          });
          return this.getEquipment(equipmentId);
        });
      } catch (error) {
        if (String(error.message).includes("equipment_has_active_maintenance")) {
          throw new AppError(409, "EQUIPMENT_HAS_ACTIVE_MAINTENANCE", "设备仍有未完成的维修保养记录，请先完成相关记录");
        }
        if (String(error.message).includes("UNIQUE constraint failed: equipment.code")) {
          throw new AppError(409, "EQUIPMENT_CODE_EXISTS", "资产编号已存在，请检查后重试");
        }
        throw error;
      }
    },

    updateEquipmentStatus(id, input = {}, actor) {
      return this.updateEquipment(id, input, actor);
    },

    removeEquipment(id, { force = false, expectedHistory } = {}, actor) {
      const equipmentId = requiredText(id, "设备");
      const shouldForce = force === true;
      database.exec("BEGIN IMMEDIATE");
      try {
        const item = database.prepare("SELECT * FROM equipment WHERE id = ?").get(equipmentId);
        if (!item) throw new AppError(404, "EQUIPMENT_NOT_FOUND", "没有找到对应设备");

        const history = database.prepare(`
          SELECT
            (SELECT COUNT(*) FROM reservations WHERE equipment_id = ?) AS reservations,
            (SELECT COUNT(*) FROM maintenance_records WHERE equipment_id = ?) AS maintenance,
            (SELECT COUNT(*) FROM procurement_records WHERE equipment_id = ?) AS procurement
        `).get(equipmentId, equipmentId, equipmentId);
        if (history.reservations || history.maintenance || history.procurement) {
          if (!shouldForce) {
            throw new AppError(409, "EQUIPMENT_HAS_HISTORY", "该设备已有预约或业务记录，需保留设备档案", history);
          }
        }
        const historyMatches = expectedHistory
          && typeof expectedHistory === "object"
          && !Array.isArray(expectedHistory)
          && ["reservations", "maintenance", "procurement"].every((field) => (
            Object.hasOwn(expectedHistory, field) && expectedHistory[field] === history[field]
          ));
        if (shouldForce && !historyMatches) {
          throw new AppError(409, "EQUIPMENT_HISTORY_CHANGED", "设备关联记录已变化，请重新确认后再删除", history);
        }

        const deleted = {
          reservations: database.prepare("DELETE FROM reservations WHERE equipment_id = ?").run(equipmentId).changes,
          maintenance: database.prepare("DELETE FROM maintenance_records WHERE equipment_id = ?").run(equipmentId).changes,
          procurement: database.prepare("DELETE FROM procurement_records WHERE equipment_id = ?").run(equipmentId).changes
        };
        database.prepare("DELETE FROM equipment WHERE id = ?").run(equipmentId);
        writeAudit({
          actor, entityType: "equipment", entityId: equipmentId,
          action: shouldForce ? "equipment.force_delete" : "equipment.delete",
          summary: { equipment: { name: item.name, code: item.code, lab: item.lab, owner: item.owner }, deleted }
        });
        database.exec("COMMIT");
        if (shouldForce) return { id: equipmentId, removed: true, forced: true, deleted };
        return { id: equipmentId, removed: true };
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },

    listMaintenanceRecords(filters = {}) {
      const clauses = [];
      const values = [];
      const { page, pageSize, offset } = paginationOptions(filters);
      const { equipmentId = "", status = "", type = "", dateFrom = "", dateTo = "" } = filters;
      if (equipmentId) {
        clauses.push("m.equipment_id = ?");
        values.push(equipmentId);
      }
      if (status) { clauses.push("m.status = ?"); values.push(requiredEnum(status, "记录状态", maintenanceStatuses)); }
      if (type) { clauses.push("m.type = ?"); values.push(requiredEnum(type, "记录类型", maintenanceTypes)); }
      const start = optionalDate(dateFrom, "开始日期");
      const end = optionalDate(dateTo, "结束日期");
      if (start && end && start > end) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");
      if (start) { clauses.push("m.record_date >= ?"); values.push(start); }
      if (end) { clauses.push("m.record_date <= ?"); values.push(end); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const total = database.prepare(`SELECT COUNT(*) AS count FROM maintenance_records m ${where}`).get(...values).count;
      const items = database.prepare(`${maintenanceRecordSelect} ${where} ORDER BY m.record_date DESC, m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`).all(...values, pageSize, offset).map(mapMaintenanceRecord);
      return listResult(items, total, { page, pageSize }, filters);
    },

    createMaintenanceRecord(input, actor = {}) {
      const equipmentId = requiredText(input.equipmentId, "设备");
      if (!database.prepare("SELECT id FROM equipment WHERE id = ?").get(equipmentId)) {
        throw new AppError(404, "EQUIPMENT_NOT_FOUND", "没有找到对应设备");
      }
      const now = new Date().toISOString();
      const id = randomUUID();
      const record = {
        type: requiredEnum(input.type, "记录类型", maintenanceTypes),
        status: requiredEnum(input.status, "记录状态", maintenanceStatuses),
        date: requiredDate(input.date, "记录日期"),
        description: requiredText(input.description, "维修保养说明", 2000),
        cost: requiredNonNegativeAmount(input.cost ?? 0, "维修保养费用")
      };
      return transaction(() => {
        database.prepare(`
          INSERT INTO maintenance_records (
            id, equipment_id, type, status, record_date, description, cost, created_by_user_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, equipmentId, record.type, record.status, record.date, record.description, record.cost, actor.id || null, now, now);
        writeAudit({ actor, entityType: "maintenance_record", entityId: id, action: "maintenance.create", summary: { equipmentId, ...record } });
        return mapMaintenanceRecord(database.prepare(`${maintenanceRecordSelect} WHERE m.id = ?`).get(id));
      });
    },

    updateMaintenanceRecordStatus(id, input = {}, actor) {
      const recordId = requiredText(id, "维修保养记录");
      const status = requiredEnum(input.status, "记录状态", maintenanceStatuses);
      return transaction(() => {
        const existing = database.prepare(`${maintenanceRecordSelect} WHERE m.id = ?`).get(recordId);
        if (!existing) throw new AppError(404, "MAINTENANCE_RECORD_NOT_FOUND", "没有找到对应维修保养记录");
        database.prepare("UPDATE maintenance_records SET status = ?, updated_at = ? WHERE id = ?")
          .run(status, new Date().toISOString(), recordId);
        writeAudit({ actor, entityType: "maintenance_record", entityId: recordId, action: "maintenance.status_update", summary: { equipmentId: existing.equipment_id, beforeStatus: existing.status, afterStatus: status } });
        return mapMaintenanceRecord(database.prepare(`${maintenanceRecordSelect} WHERE m.id = ?`).get(recordId));
      });
    },

    listProcurementRecords(filters = {}) {
      const clauses = [];
      const values = [];
      const { page, pageSize, offset } = paginationOptions(filters);
      const { equipmentId = "", status = "", dateFrom = "", dateTo = "" } = filters;
      if (equipmentId) {
        clauses.push("p.equipment_id = ?");
        values.push(equipmentId);
      }
      if (status) { clauses.push("p.status = ?"); values.push(requiredEnum(status, "采购状态", procurementStatuses)); }
      const start = optionalDate(dateFrom, "开始日期");
      const end = optionalDate(dateTo, "结束日期");
      if (start && end && start > end) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");
      if (start) { clauses.push("p.procurement_date >= ?"); values.push(start); }
      if (end) { clauses.push("p.procurement_date <= ?"); values.push(end); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const total = database.prepare(`SELECT COUNT(*) AS count FROM procurement_records p ${where}`).get(...values).count;
      const items = database.prepare(`${procurementRecordSelect} ${where} ORDER BY p.procurement_date DESC, p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`).all(...values, pageSize, offset).map(mapProcurementRecord);
      return listResult(items, total, { page, pageSize }, filters);
    },

    createProcurementRecord(input, actor = {}) {
      const equipmentId = requiredText(input.equipmentId, "设备");
      if (!database.prepare("SELECT id FROM equipment WHERE id = ?").get(equipmentId)) {
        throw new AppError(404, "EQUIPMENT_NOT_FOUND", "没有找到对应设备");
      }
      const now = new Date().toISOString();
      const id = randomUUID();
      const record = {
        vendor: requiredText(input.vendor, "供应商", 200),
        date: requiredDate(input.date, "采购日期"),
        amount: requiredNonNegativeAmount(input.amount, "采购金额"),
        status: requiredEnum(input.status, "采购状态", procurementStatuses),
        notes: typeof input.notes === "string" ? input.notes.trim().slice(0, 2000) : ""
      };
      return transaction(() => {
        database.prepare(`
          INSERT INTO procurement_records (
            id, equipment_id, vendor, procurement_date, amount, status, notes, created_by_user_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, equipmentId, record.vendor, record.date, record.amount, record.status, record.notes, actor.id || null, now, now);
        writeAudit({ actor, entityType: "procurement_record", entityId: id, action: "procurement.create", summary: { equipmentId, ...record } });
        return mapProcurementRecord(database.prepare(`${procurementRecordSelect} WHERE p.id = ?`).get(id));
      });
    },

    updateProcurementRecordStatus(id, input = {}, actor) {
      const recordId = requiredText(id, "采购记录");
      const status = requiredEnum(input.status, "验收状态", procurementStatuses);
      return transaction(() => {
        const existing = database.prepare(`${procurementRecordSelect} WHERE p.id = ?`).get(recordId);
        if (!existing) throw new AppError(404, "PROCUREMENT_RECORD_NOT_FOUND", "没有找到对应采购记录");
        database.prepare("UPDATE procurement_records SET status = ?, updated_at = ? WHERE id = ?")
          .run(status, new Date().toISOString(), recordId);
        writeAudit({ actor, entityType: "procurement_record", entityId: recordId, action: "procurement.status_update", summary: { equipmentId: existing.equipment_id || null, beforeStatus: existing.status, afterStatus: status } });
        return mapProcurementRecord(database.prepare(`${procurementRecordSelect} WHERE p.id = ?`).get(recordId));
      });
    },

    listReservations(filters = {}) {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const clauses = [];
      const values = [];
      const { page, pageSize, offset } = paginationOptions(filters);
      const { date = "", equipmentId = "", status = "", dateFrom = "", dateTo = "" } = filters;
      if (date) {
        clauses.push("r.reservation_date = ?");
        values.push(date);
      }
      if (equipmentId) {
        clauses.push("r.equipment_id = ?");
        values.push(equipmentId);
      }
      if (status) {
        if (!["approved", "cancelled", "in_use", "completed"].includes(status)) throw new AppError(400, "VALIDATION_ERROR", "预约状态无效");
        clauses.push(`${effectiveReservationStatusSql} = ?`); values.push(nowIso, nowIso, status);
      }
      const start = optionalDate(dateFrom, "开始日期");
      const end = optionalDate(dateTo, "结束日期");
      if (start && end && start > end) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");
      if (start) { clauses.push("r.reservation_date >= ?"); values.push(start); }
      if (end) { clauses.push("r.reservation_date <= ?"); values.push(end); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const total = database.prepare(`SELECT COUNT(*) AS count FROM reservations r ${where}`).get(...values).count;
      const items = database.prepare(`${reservationSelect} ${where} ORDER BY r.start_at, r.id LIMIT ? OFFSET ?`).all(...values, pageSize, offset).map((row) => mapReservation(row, now));
      return listResult(items, total, { page, pageSize }, filters);
    },

    listMyReservations(actor, { status = "" } = {}) {
      if (!actor?.id) throw new AppError(401, "AUTH_REQUIRED", "请先登录");
      const allowedStatuses = new Set(["approved", "in_use", "completed", "cancelled"]);
      if (status && !allowedStatuses.has(status)) throw new AppError(400, "VALIDATION_ERROR", "预约状态无效");
      const equipmentRows = database.prepare(`${reservationSelect} WHERE r.requester_user_id = ?`).all(actor.id).map((row) => mapReservation(row))
        .map((item) => ({ ...item, resourceType: "equipment", resourceId: item.equipmentId, resourceName: item.equipmentName, resourceCode: item.equipmentCode }));
      const roomRows = database.prepare(`${roomReservationSelect} WHERE r.requester_user_id = ?`).all(actor.id).map((row) => mapRoomReservation(row))
        .map((item) => ({ ...item, resourceType: "meeting_room", resourceId: item.meetingRoomId, resourceName: item.meetingRoomName, resourceCode: item.meetingRoomCode }));
      return [...equipmentRows, ...roomRows]
        .filter((item) => !status || item.status === status)
        .sort((left, right) => left.startAt.localeCompare(right.startAt));
    },

    createReservation(input, actor = {}) {
      const equipmentId = requiredText(input.equipmentId, "设备");
      const equipment = database.prepare("SELECT * FROM equipment WHERE id = ?").get(equipmentId);
      if (!equipment) throw new AppError(404, "EQUIPMENT_NOT_FOUND", "没有找到对应设备");
      if (["maintenance", "disabled", "retired"].includes(equipment.status)) {
        throw new AppError(409, "EQUIPMENT_UNAVAILABLE", "当前设备不可预约，请联系设备保管人");
      }

      const date = requiredText(input.date, "预约日期", 10);
      const start = requiredText(input.start, "开始时间", 5);
      const end = requiredText(input.end, "结束时间", 5);
      if (!validCalendarDate(date)) {
        throw new AppError(400, "INVALID_RESERVATION_DATE", "预约日期不是有效的日历日期");
      }
      if (date < todayInShanghai()) {
        throw new AppError(400, "PAST_RESERVATION_DATE", "不能预约过去的日期");
      }
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end)) {
        throw new AppError(400, "VALIDATION_ERROR", "预约日期或时间格式无效");
      }
      const startAt = new Date(`${date}T${start}:00+08:00`);
      const endAt = new Date(`${date}T${end}:00+08:00`);
      if (Number.isNaN(startAt.valueOf()) || Number.isNaN(endAt.valueOf()) || startAt >= endAt) {
        throw new AppError(400, "INVALID_TIME_RANGE", "结束时间需要晚于开始时间");
      }
      const now = new Date();
      if (startAt <= now) {
        throw new AppError(400, "PAST_RESERVATION_TIME", "预约开始时间需要晚于当前时间");
      }

      const people = Number(input.people);
      if (!Number.isInteger(people) || people < 1 || people > 12) {
        throw new AppError(400, "VALIDATION_ERROR", "使用人数需要在 1 到 12 人之间");
      }

      const id = randomUUID();
      const nowIso = now.toISOString();
      const purpose = requiredText(input.purpose, "使用用途", 500);
      try {
        return transaction(() => {
          database.prepare(`
          INSERT INTO reservations (
            id, equipment_id, reservation_date, start_time, end_time, start_at, end_at,
            people, purpose, requester_name, requester_lab, requester_user_id, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)
        `).run(
          id,
          equipmentId,
          date,
          start,
          end,
          startAt.toISOString(),
          endAt.toISOString(),
          people,
          purpose,
          requiredText(actor.displayName || input.requesterName, "预约人"),
          requiredText(actor.laboratoryName || (actor.id ? "未分配实验室" : input.requesterLab) || "未分配实验室", "所属实验室"),
          actor.id || null,
          nowIso,
          nowIso
          );
          writeAudit({ actor, entityType: "reservation", entityId: id, action: "reservation.create", summary: { equipmentId, date, start, end, people, purpose } });
          return mapReservation(database.prepare(`${reservationSelect} WHERE r.id = ?`).get(id));
        });
      } catch (error) {
        if (String(error.message).includes("reservation_conflict")) {
          const conflict = database.prepare(`${reservationSelect}
            WHERE r.equipment_id = ?
              AND r.status IN ('approved', 'in_use')
              AND ? < r.end_at
              AND ? > r.start_at
            ORDER BY r.start_at LIMIT 1
          `).get(equipmentId, startAt.toISOString(), endAt.toISOString());
          throw new AppError(
            409,
            "RESERVATION_CONFLICT",
            conflict ? `该设备在 ${conflict.start_time}-${conflict.end_time} 已有预约` : "该设备在所选时段已有预约",
            conflict ? mapReservation(conflict) : undefined
          );
        }
        throw error;
      }
    },

    listMeetingRooms({ includeInactive = false } = {}) {
      return database.prepare(`SELECT * FROM meeting_rooms ${includeInactive ? "" : "WHERE is_active = 1"} ORDER BY name`).all().map(mapMeetingRoom);
    },

    createMeetingRoom(input, actor) {
      const room = {
        name: requiredText(input.name, "会议室名称", 100),
        code: requiredText(input.code, "会议室编号", 40).toUpperCase(),
        capacity: Number(input.capacity),
        location: typeof input.location === "string" ? input.location.trim().slice(0, 200) : ""
      };
      if (!Number.isInteger(room.capacity) || room.capacity < 1 || room.capacity > 500) throw new AppError(400, "VALIDATION_ERROR", "会议室容量需要在 1 到 500 人之间");
      const id = randomUUID();
      const now = new Date().toISOString();
      try {
        return transaction(() => {
          database.prepare("INSERT INTO meeting_rooms (id, name, code, capacity, location, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run(id, room.name, room.code, room.capacity, room.location, now, now);
          writeAudit({ actor, entityType: "meeting_room", entityId: id, action: "meeting_room.create", summary: room });
          return mapMeetingRoom(database.prepare("SELECT * FROM meeting_rooms WHERE id = ?").get(id));
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE")) throw new AppError(409, "MEETING_ROOM_EXISTS", "会议室名称或编号已存在");
        throw error;
      }
    },

    updateMeetingRoom(id, input, actor) {
      const roomId = requiredText(id, "会议室");
      try {
        return transaction(() => {
          const existing = database.prepare("SELECT * FROM meeting_rooms WHERE id = ?").get(roomId);
          if (!existing) throw new AppError(404, "MEETING_ROOM_NOT_FOUND", "没有找到对应会议室");
          if (input.active !== undefined && typeof input.active !== "boolean") throw new AppError(400, "VALIDATION_ERROR", "会议室开放状态需要是布尔值");
          const next = {
            name: input.name === undefined ? existing.name : requiredText(input.name, "会议室名称", 100),
            code: input.code === undefined ? existing.code : requiredText(input.code, "会议室编号", 40).toUpperCase(),
            capacity: input.capacity === undefined ? existing.capacity : Number(input.capacity),
            location: input.location === undefined ? existing.location : String(input.location).trim().slice(0, 200),
            active: input.active === undefined ? Boolean(existing.is_active) : input.active
          };
          if (!Number.isInteger(next.capacity) || next.capacity < 1 || next.capacity > 500) throw new AppError(400, "VALIDATION_ERROR", "会议室容量需要在 1 到 500 人之间");
          const capacityConflict = database.prepare("SELECT COUNT(*) AS count, MAX(people) AS maximum FROM room_reservations WHERE meeting_room_id = ? AND status IN ('approved', 'in_use') AND end_at > ? AND people > ?").get(roomId, new Date().toISOString(), next.capacity);
          if (capacityConflict.count) {
            throw new AppError(409, "MEETING_ROOM_CAPACITY_CONFLICT", "会议室容量低于尚未结束预约的使用人数", { conflictingReservations: capacityConflict.count, maximumReservedPeople: capacityConflict.maximum });
          }
          if (!next.active && existing.is_active) {
            const future = database.prepare("SELECT COUNT(*) AS count FROM room_reservations WHERE meeting_room_id = ? AND status IN ('approved', 'in_use') AND end_at > ?").get(roomId, new Date().toISOString()).count;
            if (future) throw new AppError(409, "MEETING_ROOM_HAS_FUTURE_RESERVATIONS", "会议室存在尚未结束的预约，暂时不能停用", { futureReservations: future });
          }
          const now = new Date().toISOString();
          database.prepare("UPDATE meeting_rooms SET name = ?, code = ?, capacity = ?, location = ?, is_active = ?, updated_at = ? WHERE id = ?").run(next.name, next.code, next.capacity, next.location, next.active ? 1 : 0, now, roomId);
          writeAudit({ actor, entityType: "meeting_room", entityId: roomId, action: "meeting_room.update", summary: { before: mapMeetingRoom(existing), after: next } });
          return mapMeetingRoom(database.prepare("SELECT * FROM meeting_rooms WHERE id = ?").get(roomId));
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE")) throw new AppError(409, "MEETING_ROOM_EXISTS", "会议室名称或编号已存在");
        if (String(error.message).includes("meeting_room_has_future_reservations")) {
          const future = database.prepare("SELECT COUNT(*) AS count FROM room_reservations WHERE meeting_room_id = ? AND status IN ('approved', 'in_use') AND end_at > ?").get(roomId, new Date().toISOString()).count;
          throw new AppError(409, "MEETING_ROOM_HAS_FUTURE_RESERVATIONS", "会议室存在尚未结束的预约，暂时不能停用", { futureReservations: future });
        }
        if (String(error.message).includes("meeting_room_capacity_conflict")) {
          const conflict = database.prepare("SELECT COUNT(*) AS count, MAX(people) AS maximum FROM room_reservations WHERE meeting_room_id = ? AND status IN ('approved', 'in_use') AND end_at > ? AND people > ?").get(roomId, new Date().toISOString(), Number(input.capacity));
          throw new AppError(409, "MEETING_ROOM_CAPACITY_CONFLICT", "会议室容量低于尚未结束预约的使用人数", { conflictingReservations: conflict.count, maximumReservedPeople: conflict.maximum });
        }
        throw error;
      }
    },

    listRoomReservations(filters = {}) {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const clauses = [];
      const values = [];
      const { page, pageSize, offset } = paginationOptions(filters);
      const { date = "", meetingRoomId = "", status = "", dateFrom = "", dateTo = "" } = filters;
      if (date) {
        clauses.push("r.reservation_date = ?");
        values.push(date);
      }
      if (meetingRoomId) {
        clauses.push("r.meeting_room_id = ?");
        values.push(meetingRoomId);
      }
      if (status) {
        if (!["approved", "cancelled", "in_use", "completed"].includes(status)) throw new AppError(400, "VALIDATION_ERROR", "预约状态无效");
        clauses.push(`${effectiveReservationStatusSql} = ?`); values.push(nowIso, nowIso, status);
      }
      const start = optionalDate(dateFrom, "开始日期");
      const end = optionalDate(dateTo, "结束日期");
      if (start && end && start > end) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");
      if (start) { clauses.push("r.reservation_date >= ?"); values.push(start); }
      if (end) { clauses.push("r.reservation_date <= ?"); values.push(end); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const total = database.prepare(`SELECT COUNT(*) AS count FROM room_reservations r ${where}`).get(...values).count;
      const items = database.prepare(`${roomReservationSelect} ${where} ORDER BY r.start_at, r.id LIMIT ? OFFSET ?`).all(...values, pageSize, offset).map((row) => mapRoomReservation(row, now));
      return listResult(items, total, { page, pageSize }, filters);
    },

    createRoomReservation(input, actor = {}) {
      const meetingRoomId = requiredText(input.meetingRoomId, "会议室");
      const date = requiredText(input.date, "预约日期", 10);
      const start = requiredText(input.start, "开始时间", 5);
      const end = requiredText(input.end, "结束时间", 5);
      if (!validCalendarDate(date)) throw new AppError(400, "INVALID_RESERVATION_DATE", "预约日期不是有效的日历日期");
      if (date < todayInShanghai()) throw new AppError(400, "PAST_RESERVATION_DATE", "不能预约过去的日期");
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end)) {
        throw new AppError(400, "VALIDATION_ERROR", "预约日期或时间格式无效");
      }
      const startAt = new Date(`${date}T${start}:00+08:00`);
      const endAt = new Date(`${date}T${end}:00+08:00`);
      if (Number.isNaN(startAt.valueOf()) || Number.isNaN(endAt.valueOf()) || startAt >= endAt) {
        throw new AppError(400, "INVALID_TIME_RANGE", "结束时间需要晚于开始时间");
      }
      const now = new Date();
      if (startAt <= now) {
        throw new AppError(400, "PAST_RESERVATION_TIME", "预约开始时间需要晚于当前时间");
      }
      const people = Number(input.people);
      if (!Number.isInteger(people) || people < 1 || people > 500) {
        throw new AppError(400, "VALIDATION_ERROR", "使用人数不符合该会议室的预约要求");
      }

      const id = randomUUID();
      const nowIso = now.toISOString();
      const purpose = requiredText(input.purpose, "使用用途", 500);
      try {
        return transaction(() => {
          const meetingRoom = database.prepare("SELECT * FROM meeting_rooms WHERE id = ?").get(meetingRoomId);
          if (!meetingRoom) throw new AppError(404, "MEETING_ROOM_NOT_FOUND", "没有找到对应会议室");
          if (!meetingRoom.is_active) throw new AppError(409, "MEETING_ROOM_UNAVAILABLE", "当前会议室不可预约");
          if (people > meetingRoom.capacity) throw new AppError(400, "VALIDATION_ERROR", "使用人数不符合该会议室的预约要求");
          database.prepare(`
          INSERT INTO room_reservations (
            id, meeting_room_id, reservation_date, start_time, end_time, start_at, end_at,
            people, purpose, requester_name, requester_lab, requester_user_id, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)
        `).run(
          id, meetingRoomId, date, start, end, startAt.toISOString(), endAt.toISOString(), people,
          purpose,
          requiredText(actor.displayName || input.requesterName, "预约人"),
          requiredText(actor.laboratoryName || (actor.id ? "未分配实验室" : input.requesterLab) || "未分配实验室", "所属实验室"),
          actor.id || null, nowIso, nowIso
          );
          writeAudit({ actor, entityType: "room_reservation", entityId: id, action: "room_reservation.create", summary: { meetingRoomId, date, start, end, people, purpose } });
          return mapRoomReservation(database.prepare(`${roomReservationSelect} WHERE r.id = ?`).get(id));
        });
      } catch (error) {
        if (String(error.message).includes("meeting_room_unavailable")) throw new AppError(409, "MEETING_ROOM_UNAVAILABLE", "当前会议室不可预约");
        if (String(error.message).includes("meeting_room_capacity_exceeded")) throw new AppError(400, "VALIDATION_ERROR", "使用人数不符合该会议室的预约要求");
        if (String(error.message).includes("room_reservation_conflict")) {
          const conflict = database.prepare(`${roomReservationSelect}
            WHERE r.meeting_room_id = ? AND r.status IN ('approved', 'in_use')
              AND ? < r.end_at AND ? > r.start_at
            ORDER BY r.start_at LIMIT 1
          `).get(meetingRoomId, startAt.toISOString(), endAt.toISOString());
          throw new AppError(409, "ROOM_RESERVATION_CONFLICT", conflict ? `该会议室在 ${conflict.start_time}-${conflict.end_time} 已有预约` : "该会议室在所选时段已有预约", conflict ? mapRoomReservation(conflict) : undefined);
        }
        throw error;
      }
    },

    cancelRoomReservation(reservationId, actor) {
      const reservation = database.prepare(`${roomReservationSelect} WHERE r.id = ?`).get(reservationId);
      if (!reservation) throw new AppError(404, "ROOM_RESERVATION_NOT_FOUND", "没有找到对应会议室预约");
      const mappedReservation = mapRoomReservation(reservation);
      if (mappedReservation.status === "cancelled") return mappedReservation;
      if (mappedReservation.status === "in_use") {
        throw new AppError(409, "ROOM_RESERVATION_ALREADY_STARTED", "会议室预约已经开始，不能取消");
      }
      if (mappedReservation.status === "completed") {
        throw new AppError(409, "ROOM_RESERVATION_ALREADY_COMPLETED", "会议室预约已经结束，不能取消");
      }
      if (mappedReservation.status !== "approved") throw new AppError(409, "ROOM_RESERVATION_NOT_CANCELLABLE", "当前预约状态不能取消");
      if (actor?.role !== "developer" && reservation.requester_user_id !== actor?.id) {
        throw new AppError(403, "ROOM_RESERVATION_CANCEL_FORBIDDEN", "只能取消自己提交的预约");
      }
      const now = new Date();
      const nowIso = now.toISOString();
      return transaction(() => {
        const result = database.prepare("UPDATE room_reservations SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'approved' AND start_at > ?")
          .run(nowIso, reservationId, nowIso);
        const updated = database.prepare(`${roomReservationSelect} WHERE r.id = ?`).get(reservationId);
        if (!result.changes) {
          const effective = mapRoomReservation(updated);
          if (effective.status === "cancelled") return effective;
          if (effective.status === "in_use") throw new AppError(409, "ROOM_RESERVATION_ALREADY_STARTED", "会议室预约已经开始，不能取消");
          if (effective.status === "completed") throw new AppError(409, "ROOM_RESERVATION_ALREADY_COMPLETED", "会议室预约已经结束，不能取消");
          throw new AppError(409, "ROOM_RESERVATION_NOT_CANCELLABLE", "当前预约状态不能取消");
        }
        writeAudit({ actor, entityType: "room_reservation", entityId: reservationId, action: "room_reservation.cancel", summary: { meetingRoomId: reservation.meeting_room_id } });
        return mapRoomReservation(updated);
      });
    },

    cancelReservation(reservationId, actor) {
      const reservation = database.prepare(`${reservationSelect} WHERE r.id = ?`).get(reservationId);
      if (!reservation) throw new AppError(404, "RESERVATION_NOT_FOUND", "没有找到对应预约");
      const mappedReservation = mapReservation(reservation);
      if (mappedReservation.status === "cancelled") return mappedReservation;
      if (mappedReservation.status === "in_use") {
        throw new AppError(409, "RESERVATION_ALREADY_STARTED", "设备预约已经开始，不能取消");
      }
      if (mappedReservation.status === "completed") {
        throw new AppError(409, "RESERVATION_ALREADY_COMPLETED", "设备预约已经结束，不能取消");
      }
      if (mappedReservation.status !== "approved") {
        throw new AppError(409, "RESERVATION_NOT_CANCELLABLE", "当前预约状态不能取消");
      }
      if (actor?.role !== "developer" && reservation.requester_user_id !== actor?.id) {
        throw new AppError(403, "RESERVATION_CANCEL_FORBIDDEN", "只能取消自己提交的预约");
      }
      const now = new Date();
      const nowIso = now.toISOString();
      return transaction(() => {
        const result = database.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'approved' AND start_at > ?")
          .run(nowIso, reservationId, nowIso);
        const updated = database.prepare(`${reservationSelect} WHERE r.id = ?`).get(reservationId);
        if (!result.changes) {
          const effective = mapReservation(updated);
          if (effective.status === "cancelled") return effective;
          if (effective.status === "in_use") throw new AppError(409, "RESERVATION_ALREADY_STARTED", "设备预约已经开始，不能取消");
          if (effective.status === "completed") throw new AppError(409, "RESERVATION_ALREADY_COMPLETED", "设备预约已经结束，不能取消");
          throw new AppError(409, "RESERVATION_NOT_CANCELLABLE", "当前预约状态不能取消");
        }
        writeAudit({ actor, entityType: "reservation", entityId: reservationId, action: "reservation.cancel", summary: { equipmentId: reservation.equipment_id } });
        return mapReservation(updated);
      });
    },

    listAttendanceImports() {
      return database.prepare("SELECT * FROM attendance_imports ORDER BY created_at DESC, id DESC").all().map(mapAttendanceImport);
    },

    importAttendance(input, actor) {
      const fileName = requiredText(input.fileName, "文件名", 200);
      const sourceLabel = typeof input.sourceLabel === "string" && input.sourceLabel.trim()
        ? input.sourceLabel.trim().slice(0, 80)
        : LEGACY_DEFAULT_SOURCE_LABEL;
      const base64 = typeof input.contentBase64 === "string" ? input.contentBase64.trim() : "";
      if (!base64) throw new AppError(400, "VALIDATION_ERROR", "上传文件内容不能为空");
      if (base64.length > 14_500_000) throw new AppError(413, "PAYLOAD_TOO_LARGE", "考勤表格文件不能超过 10 MB");
      const buffer = Buffer.from(base64, "base64");
      if (!buffer.length) throw new AppError(400, "VALIDATION_ERROR", "上传文件内容解码失败");
      if (buffer.length > MAX_ATTENDANCE_UPLOAD_BYTES) {
        throw new AppError(413, "PAYLOAD_TOO_LARGE", "考勤表格文件不能超过 10 MB");
      }

      let parsed;
      try {
        parsed = parseAttendanceRecords(buffer, fileName);
      } catch (error) {
        throw new AppError(400, "INVALID_SPREADSHEET", error.message || "考勤表格解析失败");
      }

      const todayIso = todayInShanghai();
      const validRecords = [];
      let futureSkippedRows = 0;
      for (const item of parsed.records) {
        if (item.eventDate > todayIso) {
          futureSkippedRows += 1;
          continue;
        }
        validRecords.push(item);
      }
      if (!validRecords.length) {
        throw new AppError(400, "INVALID_SPREADSHEET", "表格中全部为晚于今天的异常未来日期记录，请核对门禁终端时钟后重新导出");
      }

      const importId = randomUUID();
      const nowIso = new Date().toISOString();
      const dates = validRecords.map((item) => item.eventDate).sort();
      const dateFrom = dates[0] || "";
      const dateTo = dates[dates.length - 1] || "";

      return transaction(() => {
        database.prepare(`
          INSERT INTO attendance_imports (
            id, file_name, sheet_name, source_label, total_rows, inserted_rows, duplicate_rows, skipped_rows,
            date_from, date_to, uploaded_by_user_id, uploaded_by_name, created_at
          ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
        `).run(
          importId, fileName, parsed.sheetName || "", sourceLabel, validRecords.length, parsed.skippedInvalid + futureSkippedRows,
          dateFrom, dateTo, actor?.id || null, actor?.displayName || "", nowIso
        );

        const insertEvent = database.prepare(`
          INSERT OR IGNORE INTO attendance_events (
            id, import_id, source_label, dedupe_key, employee_no, person_name, card_no,
            major_type, minor_type, category, event_time, event_date, event_hour, event_ts,
            remote_host, door_no, reader_no, direction, attendance_state, serial_no, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const hasLegacySource = sourceLabel !== LEGACY_DEFAULT_SOURCE_LABEL
          && Boolean(database.prepare("SELECT 1 FROM attendance_events WHERE source_label = ? LIMIT 1").get(LEGACY_DEFAULT_SOURCE_LABEL));
        const checkLegacyOverlap = hasLegacySource
          ? database.prepare(`
              SELECT 1 FROM attendance_events
              WHERE source_label = ? AND event_time = ? AND minor_type = ? AND person_name = ?
              LIMIT 1
            `)
          : null;

        let insertedRows = 0;
        let duplicateRows = 0;
        let legacyOverlapCount = 0;
        let passCount = 0;
        let alertCount = 0;
        const people = new Set();

        for (const item of validRecords) {
          const dedupeSeed = item.serialNo
            ? `${sourceLabel}|s:${item.serialNo}|${item.eventTime}|${item.minorType}`
            : `${sourceLabel}|${item.eventTime}|${item.minorType}|${item.employeeNo}|${item.personName}|${item.cardNo}|${item.doorNo}`;
          const dedupeKey = createHash("sha256").update(dedupeSeed).digest("hex");
          const result = insertEvent.run(
            randomUUID(), importId, sourceLabel, dedupeKey, item.employeeNo, item.personName, item.cardNo,
            item.majorType, item.minorType, item.category, item.eventTime, item.eventDate, item.eventHour, item.eventTs,
            item.remoteHost, item.doorNo, item.readerNo, item.direction, item.attendanceState, item.serialNo, nowIso
          );
          if (result.changes > 0) {
            insertedRows += 1;
            if (checkLegacyOverlap && checkLegacyOverlap.get(LEGACY_DEFAULT_SOURCE_LABEL, item.eventTime, item.minorType, item.personName)) {
              legacyOverlapCount += 1;
            }
          } else {
            duplicateRows += 1;
          }
          if (item.category === "attendance_pass") {
            passCount += 1;
            if (item.personName) people.add(item.personName);
          } else if (item.category === "device_alert") {
            alertCount += 1;
          }
        }

        database.prepare("UPDATE attendance_imports SET inserted_rows = ?, duplicate_rows = ? WHERE id = ?")
          .run(insertedRows, duplicateRows, importId);

        const importRecord = mapAttendanceImport(database.prepare("SELECT * FROM attendance_imports WHERE id = ?").get(importId));
        writeAudit({
          actor,
          entityType: "attendance_import",
          entityId: importId,
          action: "attendance.import",
          summary: { fileName, sourceLabel, totalRows: validRecords.length, insertedRows, duplicateRows, skippedInvalid: parsed.skippedInvalid, futureSkippedRows, legacyOverlapCount, dateFrom, dateTo }
        });
        return { importRecord, passCount, alertCount, uniquePeopleCount: people.size, skippedInvalid: parsed.skippedInvalid, futureSkippedRows, legacyOverlapCount };
      });
    },

    deleteAttendanceImport(importId, actor) {
      const id = requiredText(importId, "导入批次");
      return transaction(() => {
        const existing = database.prepare("SELECT * FROM attendance_imports WHERE id = ?").get(id);
        if (!existing) throw new AppError(404, "ATTENDANCE_IMPORT_NOT_FOUND", "没有找到对应考勤导入批次");
        const eventCount = database.prepare("SELECT COUNT(*) AS count FROM attendance_events WHERE import_id = ?").get(id).count;
        database.prepare("DELETE FROM attendance_imports WHERE id = ?").run(id);
        writeAudit({
          actor,
          entityType: "attendance_import",
          entityId: id,
          action: "attendance.import_delete",
          summary: { fileName: existing.file_name, sourceLabel: existing.source_label, deletedEvents: eventCount }
        });
        return { deleted: true, id, deletedEvents: eventCount };
      });
    },

    getAttendanceSummary(filters = {}) {
      const dateFrom = optionalDate(filters.dateFrom, "开始日期");
      const dateTo = optionalDate(filters.dateTo, "结束日期");
      if (dateFrom && dateTo && dateFrom > dateTo) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");
      const query = String(filters.query || "").trim().toLowerCase();
      const sourceLabel = String(filters.sourceLabel || "").trim();
      const dedupe = filters.dedupe !== false && filters.dedupe !== "false";
      const excludeTest = filters.excludeTest !== false && filters.excludeTest !== "false";

      const clauses = [];
      const values = [];
      if (dateFrom) { clauses.push("event_date >= ?"); values.push(dateFrom); }
      if (dateTo) { clauses.push("event_date <= ?"); values.push(dateTo); }
      if (sourceLabel) { clauses.push("source_label = ?"); values.push(sourceLabel); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";

      const todayIso = todayInShanghai();
      const rawRows = database.prepare(`SELECT * FROM attendance_events ${where} ORDER BY event_ts ASC, id ASC`).all(...values);
      const sources = database.prepare("SELECT DISTINCT source_label FROM attendance_events ORDER BY source_label").all().map((row) => row.source_label);
      const bounds = database.prepare("SELECT MIN(event_date) AS min_date, MAX(event_date) AS max_date FROM attendance_events WHERE event_date <= ?").get(todayIso);
      const latestImport = database.prepare("SELECT created_at FROM attendance_imports ORDER BY created_at DESC LIMIT 1").get();

      const filteredRows = rawRows.filter((row) => {
        if (excludeTest && isTestAttendanceRow(row)) return false;
        if (query) {
          const matched = [row.person_name, row.employee_no, row.card_no, row.minor_type].some((field) => String(field || "").toLowerCase().includes(query));
          if (!matched) return false;
        }
        return true;
      });

      const rawPassRows = filteredRows.filter((row) => row.category === "attendance_pass");
      const { effective: effectivePassRows, collapsedCount } = dedupe
        ? collapseAttendanceBursts(rawPassRows, 60_000)
        : { effective: rawPassRows, collapsedCount: 0 };

      const cardPassRows = filteredRows.filter((row) => row.category === "card_pass");
      const authFailRows = filteredRows.filter((row) => row.category === "auth_fail");
      const alertRows = filteredRows.filter((row) => row.category === "device_alert");
      const exitButtonRows = filteredRows.filter((row) => row.category === "exit_button");

      const hourlyCounts = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
      const dailyMap = new Map();
      const ensureDay = (date) => {
        if (!dailyMap.has(date)) {
          dailyMap.set(date, { date, people: new Set(), effectivePunches: 0, cardPasses: 0, authFails: 0, alerts: 0, lateNight: 0 });
        }
        return dailyMap.get(date);
      };

      const personMap = new Map();
      const dayPersonMap = new Map();
      let workInCount = 0;
      let workOutCount = 0;
      let undefinedStateCount = 0;
      let lateNightPunches = 0;

      for (const row of effectivePassRows) {
        hourlyCounts[row.event_hour].count += 1;
        const day = ensureDay(row.event_date);
        const personKey = row.person_name ? `${row.employee_no || ""}|${row.person_name}` : (row.employee_no || "未命名");
        day.people.add(personKey);
        day.effectivePunches += 1;

        const isLateNight = row.event_hour >= 22 || row.event_hour < 6;
        if (isLateNight) {
          lateNightPunches += 1;
          day.lateNight += 1;
        }
        if (row.attendance_state === "上班") workInCount += 1;
        else if (row.attendance_state === "下班") workOutCount += 1;
        else undefinedStateCount += 1;

        const clock = row.event_time.slice(11, 16);
        if (!personMap.has(personKey)) {
          personMap.set(personKey, {
            personKey,
            employeeNo: row.employee_no || "—",
            personName: row.person_name || `工号 ${row.employee_no}`,
            days: new Set(),
            effectivePunches: 0,
            workInCount: 0,
            workOutCount: 0,
            lateNightCount: 0,
            earliestClock: clock,
            latestClock: clock,
            lastSeen: row.event_time
          });
        }
        const p = personMap.get(personKey);
        p.days.add(row.event_date);
        p.effectivePunches += 1;
        if (row.attendance_state === "上班") p.workInCount += 1;
        if (row.attendance_state === "下班") p.workOutCount += 1;
        if (isLateNight) p.lateNightCount += 1;
        if (clock < p.earliestClock) p.earliestClock = clock;
        if (clock > p.latestClock) p.latestClock = clock;
        if (row.event_time > p.lastSeen) p.lastSeen = row.event_time;

        const dpKey = `${row.event_date}|${personKey}`;
        if (!dayPersonMap.has(dpKey)) {
          dayPersonMap.set(dpKey, {
            date: row.event_date,
            employeeNo: row.employee_no || "—",
            personName: row.person_name || `工号 ${row.employee_no}`,
            firstTs: row.event_ts,
            lastTs: row.event_ts,
            firstTime: row.event_time.slice(11, 19),
            lastTime: row.event_time.slice(11, 19),
            punchCount: 0,
            states: new Set(),
            isLateNight: false
          });
        }
        const dp = dayPersonMap.get(dpKey);
        dp.punchCount += 1;
        if (row.event_ts < dp.firstTs) { dp.firstTs = row.event_ts; dp.firstTime = row.event_time.slice(11, 19); }
        if (row.event_ts > dp.lastTs) { dp.lastTs = row.event_ts; dp.lastTime = row.event_time.slice(11, 19); }
        if (row.attendance_state && row.attendance_state !== "未定义") dp.states.add(row.attendance_state);
        if (isLateNight) dp.isLateNight = true;
      }

      for (const row of cardPassRows) ensureDay(row.event_date).cardPasses += 1;
      for (const row of authFailRows) ensureDay(row.event_date).authFails += 1;
      for (const row of alertRows) ensureDay(row.event_date).alerts += 1;

      const spanByPerson = new Map();
      const dailyPersonDetails = [...dayPersonMap.values()]
        .map((item) => {
          const spanHours = Number(((item.lastTs - item.firstTs) / 3_600_000).toFixed(1));
          const key = `${item.employeeNo === "—" ? "" : item.employeeNo}|${item.personName}`;
          if (!spanByPerson.has(key)) spanByPerson.set(key, []);
          spanByPerson.get(key).push(spanHours);
          return {
            date: item.date,
            employeeNo: item.employeeNo,
            personName: item.personName,
            firstTime: item.firstTime,
            lastTime: item.lastTime,
            punchCount: item.punchCount,
            spanHours,
            states: [...item.states],
            isLateNight: item.isLateNight
          };
        })
        .sort((a, b) => b.date.localeCompare(a.date) || a.firstTime.localeCompare(b.firstTime))
        .slice(0, 300);

      const personSummary = [...personMap.values()]
        .map((item) => {
          const spans = spanByPerson.get(item.personKey) || [];
          const avgSpanHours = spans.length ? Number((spans.reduce((acc, v) => acc + v, 0) / spans.length).toFixed(1)) : 0;
          return {
            personKey: item.personKey,
            employeeNo: item.employeeNo,
            personName: item.personName,
            activeDays: item.days.size,
            effectivePunches: item.effectivePunches,
            workInCount: item.workInCount,
            workOutCount: item.workOutCount,
            lateNightCount: item.lateNightCount,
            earliestClock: item.earliestClock,
            latestClock: item.latestClock,
            avgSpanHours,
            lastSeen: item.lastSeen
          };
        })
        .sort((a, b) => b.activeDays - a.activeDays || b.effectivePunches - a.effectivePunches || a.personName.localeCompare(b.personName));

      const dailyTrend = [...dailyMap.values()]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((day) => ({
          date: day.date,
          activePeople: day.people.size,
          effectivePunches: day.effectivePunches,
          cardPasses: day.cardPasses,
          authFails: day.authFails,
          alerts: day.alerts,
          lateNight: day.lateNight
        }));

      const totalEffective = effectivePassRows.length;
      const bandSpecs = [
        { key: "morning", label: "上午 06-12", match: (h) => h >= 6 && h < 12 },
        { key: "afternoon", label: "下午 12-18", match: (h) => h >= 12 && h < 18 },
        { key: "evening", label: "晚间 18-22", match: (h) => h >= 18 && h < 22 },
        { key: "night", label: "深夜 22-06", match: (h) => h >= 22 || h < 6 }
      ];
      const timeBands = bandSpecs.map((band) => {
        const count = hourlyCounts.filter((entry) => band.match(entry.hour)).reduce((sum, entry) => sum + entry.count, 0);
        return {
          key: band.key,
          label: band.label,
          count,
          ratio: totalEffective ? Number(((count / totalEffective) * 100).toFixed(1)) : 0
        };
      });

      const alertBreakdownMap = new Map();
      for (const row of [...alertRows, ...authFailRows]) {
        const key = row.minor_type || row.major_type;
        alertBreakdownMap.set(key, (alertBreakdownMap.get(key) || 0) + 1);
      }
      const alertBreakdown = [...alertBreakdownMap.entries()]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);

      const authDenominator = rawPassRows.length + cardPassRows.length + authFailRows.length;
      const passRate = authDenominator ? Number((((rawPassRows.length + cardPassRows.length) / authDenominator) * 100).toFixed(1)) : null;
      const uniquePeople = personSummary.length;
      const avgDaysPerPerson = uniquePeople
        ? Number((personSummary.reduce((sum, item) => sum + item.activeDays, 0) / uniquePeople).toFixed(1))
        : 0;
      const activeDays = dailyTrend.filter((day) => day.effectivePunches > 0).length;

      return {
        range: {
          dateFrom: dateFrom || bounds?.min_date || "",
          dateTo: dateTo || bounds?.max_date || "",
          datasetMinDate: bounds?.min_date || "",
          datasetMaxDate: bounds?.max_date || "",
          latestImportAt: latestImport?.created_at || null
        },
        options: { dedupe, excludeTest, sourceLabel, query },
        sources,
        totals: {
          rawEvents: filteredRows.length,
          rawPassEvents: rawPassRows.length,
          effectivePunches: totalEffective,
          collapsedDuplicates: collapsedCount,
          uniquePeople,
          activeDays,
          avgDaysPerPerson,
          lateNightPunches,
          cardPassEvents: cardPassRows.length,
          exitButtonEvents: exitButtonRows.length,
          authFailEvents: authFailRows.length,
          deviceAlertEvents: alertRows.length,
          passRate,
          workInCount,
          workOutCount,
          undefinedStateCount
        },
        dailyTrend,
        hourlyDistribution: hourlyCounts,
        timeBands,
        personSummary,
        dailyPersonDetails,
        deviceHealth: {
          alertBreakdown,
          recentAlerts: alertRows.slice(-12).reverse().map(mapAttendanceEvent)
        }
      };
    },

    listAttendanceEvents(filters = {}) {
      const { page, pageSize, offset } = paginationOptions(filters);
      const clauses = [];
      const values = [];
      const dateFrom = optionalDate(filters.dateFrom, "开始日期");
      const dateTo = optionalDate(filters.dateTo, "结束日期");
      if (dateFrom && dateTo && dateFrom > dateTo) throw new AppError(400, "VALIDATION_ERROR", "开始日期不能晚于结束日期");
      if (dateFrom) { clauses.push("event_date >= ?"); values.push(dateFrom); }
      if (dateTo) { clauses.push("event_date <= ?"); values.push(dateTo); }
      if (filters.category) {
        if (!attendanceCategories.has(filters.category)) throw new AppError(400, "VALIDATION_ERROR", "事件分类无效");
        clauses.push("category = ?");
        values.push(filters.category);
      }
      if (filters.sourceLabel) {
        clauses.push("source_label = ?");
        values.push(String(filters.sourceLabel).trim());
      }
      if (filters.excludeTest === true || filters.excludeTest === "true") {
        clauses.push("person_name <> '测试'");
      }
      const query = String(filters.query || "").trim();
      if (query) {
        const pattern = likePattern(query);
        clauses.push("(person_name LIKE ? ESCAPE '\\' OR employee_no LIKE ? ESCAPE '\\' OR card_no LIKE ? ESCAPE '\\' OR minor_type LIKE ? ESCAPE '\\')");
        values.push(pattern, pattern, pattern, pattern);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const total = database.prepare(`SELECT COUNT(*) AS count FROM attendance_events ${where}`).get(...values).count;
      const items = database.prepare(`SELECT * FROM attendance_events ${where} ORDER BY event_ts DESC, id DESC LIMIT ? OFFSET ?`).all(...values, pageSize, offset).map(mapAttendanceEvent);
      return listResult(items, total, { page, pageSize }, filters);
    },

    listAttendanceRoster({ includeInactive = false } = {}) {
      return loadAttendanceRoster({ includeInactive });
    },

    createAttendanceRosterEntry(input, actor) {
      const studentName = requiredText(input.studentName, "学生姓名", 100);
      const studentNo = String(input.studentNo ?? "").trim().slice(0, 64);
      const employeeNo = String(input.employeeNo ?? "").trim().slice(0, 64);
      const advisorNameInput = String(input.advisorName ?? "").trim().slice(0, 100);
      const degreeLevel = (String(input.degreeLevel ?? "").trim() || "硕士").slice(0, 40);
      const notes = String(input.notes ?? "").trim().slice(0, 500);
      const requestedAdvisorUserId = typeof input.advisorUserId === "string" && input.advisorUserId.trim() ? input.advisorUserId.trim() : null;

      return transaction(() => {
        if (studentNo) {
          const dup = database.prepare("SELECT id FROM attendance_roster WHERE student_no = ? LIMIT 1").get(studentNo);
          if (dup) throw new AppError(409, "STUDENT_NO_EXISTS", `学号 ${studentNo} 已存在于学生名单中，请直接编辑原记录`);
        }
        let restoreDeletedHistRows = [];
        if (employeeNo) {
          const dupEmp = database.prepare("SELECT id, student_name FROM attendance_roster WHERE employee_no = ? LIMIT 1").get(employeeNo);
          if (dupEmp) throw new AppError(409, "EMPLOYEE_NO_EXISTS", `门禁工号 ${employeeNo} 已被学生「${dupEmp.student_name}」占用`);
          const histEmps = database.prepare(
            "SELECT roster_id, student_name, student_no, recorded_at, restore_eligible FROM attendance_roster_employee_history WHERE employee_no = ?"
          ).all(employeeNo);
          if (histEmps.length > 0) {
            const checkRosterExists = database.prepare("SELECT 1 FROM attendance_roster WHERE id = ? LIMIT 1");
            const canRestoreDeletedSelf = Boolean(
              studentNo &&
              histEmps.every(
                (h) =>
                  Number(h.restore_eligible) === 1 &&
                  !checkRosterExists.get(h.roster_id) &&
                  h.student_no &&
                  h.student_no === studentNo &&
                  h.student_name === studentName
              )
            );
            if (!canRestoreDeletedSelf) {
              throw new AppError(409, "EMPLOYEE_NO_EXISTS", `门禁工号 ${employeeNo} 曾归属学生「${histEmps[0].student_name || histEmps[0].roster_id}」，为避免历史考勤错归请勿直接复用`);
            }
            restoreDeletedHistRows = histEmps;
          }
        }
        const { allCountsByName, uniqueActiveByName } = getDisplayNameIndex(database);
        let advisorName = advisorNameInput;
        let explicitUser = null;
        if (requestedAdvisorUserId) {
          explicitUser = database.prepare("SELECT id, display_name, is_active FROM users WHERE id = ?").get(requestedAdvisorUserId);
          if (!explicitUser || !explicitUser.is_active) throw new AppError(404, "USER_NOT_FOUND", "没有找到可用的关联导师账号");
          if (hasAdvisorDelimiter(explicitUser.display_name)) {
            throw new AppError(400, "VALIDATION_ERROR", `关联导师账号「${explicitUser.display_name}」包含联合导师分隔符（/、,，;；），无法无歧义映射到单一导师槽位，请先修改该账号姓名后再绑定`);
          }
          if (!advisorName) advisorName = explicitUser.display_name;
          else if (!splitAdvisorNames(advisorName).includes(explicitUser.display_name)) {
            throw new AppError(400, "VALIDATION_ERROR", `关联导师账号「${explicitUser.display_name}」与导师姓名「${advisorName}」不一致，请核对后再保存`);
          }
        }

        const reconciled = reconcileAdvisorBindings({
          existingLinks: [],
          prevAdvisorName: "",
          nextAdvisorName: advisorName,
          existingBindingStatus: "normal",
          existingReviewSlots: "",
          explicitUser,
          explicitClearedUserId: null,
          uniqueActiveByName,
          allCountsByName
        });

        const id = randomUUID();
        const nowIso = new Date().toISOString();
        database.prepare(`
          INSERT INTO attendance_roster (
            id, student_name, student_no, employee_no, advisor_name, advisor_user_id,
            advisor_binding_status, advisor_review_slots, degree_level, is_active, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        `).run(
          id, studentName, studentNo, employeeNo, advisorName, reconciled.advisorUserId,
          reconciled.advisorBindingStatus, reconciled.advisorReviewSlots, degreeLevel, notes, nowIso, nowIso
        );
        const insertLink = database.prepare(
          "INSERT OR IGNORE INTO attendance_roster_advisors (roster_id, advisor_user_id, bound_advisor_name, binding_source) VALUES (?, ?, ?, ?)"
        );
        for (const [uid, info] of reconciled.boundEntries.entries()) insertLink.run(id, uid, info.boundName, info.source);
        if (employeeNo) {
          let inheritedRecordedAt = nowIso;
          if (restoreDeletedHistRows.length > 0) {
            const recordedCandidates = restoreDeletedHistRows.map((h) => h.recorded_at).filter(Boolean).sort();
            if (recordedCandidates.length > 0) inheritedRecordedAt = recordedCandidates[0];
            for (const oldRow of restoreDeletedHistRows) {
              database.prepare("DELETE FROM attendance_roster_employee_history WHERE employee_no = ? AND roster_id = ?").run(employeeNo, oldRow.roster_id);
            }
          }
          database.prepare(
            "INSERT OR IGNORE INTO attendance_roster_employee_history (employee_no, roster_id, student_name, student_no, recorded_at, restore_eligible) VALUES (?, ?, ?, ?, ?, 1)"
          ).run(employeeNo, id, studentName, studentNo, inheritedRecordedAt);
        }

        writeAudit({
          actor,
          entityType: "attendance_roster",
          entityId: id,
          action: "attendance_roster.create",
          summary: { studentName, studentNo, employeeNo, advisorName, degreeLevel }
        });
        return loadRosterEntryById(id);
      });
    },

    updateAttendanceRosterEntry(id, input, actor) {
      const entryId = requiredText(id, "考勤名单记录");
      return transaction(() => {
        const existing = database.prepare("SELECT * FROM attendance_roster WHERE id = ?").get(entryId);
        if (!existing) throw new AppError(404, "ROSTER_ENTRY_NOT_FOUND", "没有找到对应学生名单记录");
        const expectedVersion = input.expectedVersion === undefined || input.expectedVersion === null
          ? null
          : Number(input.expectedVersion);
        if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || Number(existing.row_version || 1) !== expectedVersion)) {
          throw new AppError(409, "CONFLICT", "该学生名单记录已被其他管理员更新，请刷新名单后重新编辑");
        }
        const expectedUpdatedAt = typeof input.expectedUpdatedAt === "string" ? input.expectedUpdatedAt.trim() : "";
        if (expectedUpdatedAt && existing.updated_at !== expectedUpdatedAt) {
          throw new AppError(409, "CONFLICT", "该学生名单记录已被其他管理员更新，请刷新名单后重新编辑");
        }
        const studentName = input.studentName === undefined ? existing.student_name : requiredText(input.studentName, "学生姓名", 100);
        const studentNo = input.studentNo === undefined ? existing.student_no : String(input.studentNo ?? "").trim().slice(0, 64);
        if (studentNo && studentNo !== existing.student_no) {
          const dup = database.prepare("SELECT id FROM attendance_roster WHERE student_no = ? AND id <> ? LIMIT 1").get(studentNo, entryId);
          if (dup) throw new AppError(409, "STUDENT_NO_EXISTS", `学号 ${studentNo} 已被其他学生占用`);
        }
        const employeeNo = input.employeeNo === undefined ? existing.employee_no : String(input.employeeNo ?? "").trim().slice(0, 64);
        const existingEmployeeNo = String(existing.employee_no || "").trim();
        if (employeeNo && employeeNo !== existingEmployeeNo) {
          const dupEmp = database.prepare("SELECT id, student_name FROM attendance_roster WHERE employee_no = ? AND id <> ? LIMIT 1").get(employeeNo, entryId);
          if (dupEmp) throw new AppError(409, "EMPLOYEE_NO_EXISTS", `门禁工号 ${employeeNo} 已被学生「${dupEmp.student_name}」占用`);
          const histEmps = database.prepare(
            "SELECT roster_id, student_name, restore_eligible FROM attendance_roster_employee_history WHERE employee_no = ?"
          ).all(employeeNo);
          const foreignHist = histEmps.find((h) => h.roster_id !== entryId);
          if (foreignHist) {
            throw new AppError(409, "EMPLOYEE_NO_EXISTS", `门禁工号 ${employeeNo} 曾归属其他学生「${foreignHist.student_name || foreignHist.roster_id}」，为避免历史考勤错归请勿直接复用`);
          }
          const revokedSelfHist = histEmps.find((h) => h.roster_id === entryId && Number(h.restore_eligible) !== 1);
          if (revokedSelfHist) {
            throw new AppError(409, "EMPLOYEE_NO_EXISTS", `门禁工号 ${employeeNo} 为该学生已更换或清空的历史工号，为避免历史考勤错归请勿直接复用`);
          }
        }
        let advisorName = input.advisorName === undefined ? existing.advisor_name : String(input.advisorName ?? "").trim().slice(0, 100);
        const advisorNameChanged = input.advisorName !== undefined && advisorName !== existing.advisor_name;
        const advisorUserIdProvided = input.advisorUserId !== undefined;
        const requestedId = advisorUserIdProvided
          ? (typeof input.advisorUserId === "string" && input.advisorUserId.trim() ? input.advisorUserId.trim() : null)
          : (existing.advisor_user_id || null);
        const advisorUserIdChanged = advisorUserIdProvided && requestedId !== (existing.advisor_user_id || null);
        const prevLinks = database.prepare(`
          SELECT l.advisor_user_id, l.bound_advisor_name, l.binding_source, u.display_name
          FROM attendance_roster_advisors l
          JOIN users u ON u.id = l.advisor_user_id
          WHERE l.roster_id = ?
        `).all(entryId);
        const existingTargetLink = requestedId ? prevLinks.find((l) => l.advisor_user_id === requestedId) : null;
        const confirmingAutoLink = Boolean(
          advisorUserIdProvided &&
          requestedId &&
          (!existingTargetLink || existingTargetLink.binding_source !== "explicit")
        );
        const shouldReconcileLinks = advisorNameChanged || advisorUserIdChanged || confirmingAutoLink;

        let advisorUserId = existing.advisor_user_id;
        let advisorBindingStatus = existing.advisor_binding_status || "normal";
        let advisorReviewSlots = existing.advisor_review_slots || "";
        let boundEntries = null;
        if (shouldReconcileLinks) {
          const { allCountsByName, uniqueActiveByName } = getDisplayNameIndex(database);
          let explicitUser = null;
          if ((advisorUserIdChanged || advisorNameChanged || confirmingAutoLink) && advisorUserIdProvided && requestedId) {
            explicitUser = database.prepare("SELECT id, display_name, is_active FROM users WHERE id = ?").get(requestedId);
            if (!explicitUser || !explicitUser.is_active) throw new AppError(404, "USER_NOT_FOUND", "没有找到可用的关联导师账号");
            if (hasAdvisorDelimiter(explicitUser.display_name)) {
              throw new AppError(400, "VALIDATION_ERROR", `关联导师账号「${explicitUser.display_name}」包含联合导师分隔符（/、,，;；），无法无歧义映射到单一导师槽位，请先修改该账号姓名后再绑定`);
            }
            if (!advisorName) advisorName = explicitUser.display_name;
            else if (!splitAdvisorNames(advisorName).includes(explicitUser.display_name)) {
              throw new AppError(400, "VALIDATION_ERROR", `关联导师账号「${explicitUser.display_name}」与导师姓名「${advisorName}」不一致，请核对后再保存`);
            }
          }
          const reconciled = reconcileAdvisorBindings({
            existingLinks: prevLinks,
            prevAdvisorName: existing.advisor_name,
            nextAdvisorName: advisorName,
            existingBindingStatus: existing.advisor_binding_status || "normal",
            existingReviewSlots: existing.advisor_review_slots || "",
            explicitUser,
            explicitClearedUserId: advisorUserIdChanged && !requestedId ? (existing.advisor_user_id || null) : null,
            uniqueActiveByName,
            allCountsByName
          });
          boundEntries = reconciled.boundEntries;
          advisorUserId = reconciled.advisorUserId;
          advisorBindingStatus = reconciled.advisorBindingStatus;
          advisorReviewSlots = reconciled.advisorReviewSlots;
        }

        const degreeLevel = input.degreeLevel === undefined ? existing.degree_level : (String(input.degreeLevel ?? "").trim() || "硕士").slice(0, 40);
        const active = input.active === undefined ? Boolean(existing.is_active) : Boolean(input.active);
        const notes = input.notes === undefined ? existing.notes : String(input.notes ?? "").trim().slice(0, 500);
        const nowIso = new Date().toISOString();
        const prevEmpTrimmed = String(existing.employee_no || "").trim();
        const upsertEmpHist = database.prepare(`
          INSERT INTO attendance_roster_employee_history (
            employee_no, roster_id, student_name, student_no, recorded_at, restore_eligible
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(employee_no, roster_id) DO UPDATE SET
            student_name = excluded.student_name,
            student_no = excluded.student_no,
            restore_eligible = excluded.restore_eligible
        `);
        // Keep all existing history rows for this roster_id synchronized with the authoritative student_name & student_no.
        database.prepare(
          "UPDATE attendance_roster_employee_history SET student_name = ?, student_no = ? WHERE roster_id = ?"
        ).run(studentName, studentNo, entryId);
        if (prevEmpTrimmed) {
          upsertEmpHist.run(prevEmpTrimmed, entryId, studentName, studentNo, nowIso, prevEmpTrimmed === employeeNo ? 1 : 0);
        }
        if (employeeNo && employeeNo !== prevEmpTrimmed) {
          upsertEmpHist.run(employeeNo, entryId, studentName, studentNo, nowIso, 1);
        }
        database.prepare(`
          UPDATE attendance_roster
          SET student_name = ?, student_no = ?, employee_no = ?, advisor_name = ?, advisor_user_id = ?,
              advisor_binding_status = ?, advisor_review_slots = ?, degree_level = ?, is_active = ?, notes = ?, updated_at = ?,
              row_version = row_version + 1
          WHERE id = ?
        `).run(studentName, studentNo, employeeNo, advisorName, advisorUserId, advisorBindingStatus, advisorReviewSlots, degreeLevel, active ? 1 : 0, notes, nowIso, entryId);

        if (shouldReconcileLinks && boundEntries) {
          database.prepare("DELETE FROM attendance_roster_advisors WHERE roster_id = ?").run(entryId);
          const insertLink = database.prepare(
            "INSERT OR IGNORE INTO attendance_roster_advisors (roster_id, advisor_user_id, bound_advisor_name, binding_source) VALUES (?, ?, ?, ?)"
          );
          for (const [uid, info] of boundEntries.entries()) insertLink.run(entryId, uid, info.boundName, info.source);
        }

        writeAudit({
          actor,
          entityType: "attendance_roster",
          entityId: entryId,
          action: "attendance_roster.update",
          summary: { studentName, studentNo, advisorName, employeeNo }
        });
        return loadRosterEntryById(entryId);
      });
    },

    deleteAttendanceRosterEntry(id, actor) {
      const entryId = requiredText(id, "考勤名单记录");
      return transaction(() => {
        const existing = database.prepare("SELECT * FROM attendance_roster WHERE id = ?").get(entryId);
        if (!existing) throw new AppError(404, "ROSTER_ENTRY_NOT_FOUND", "没有找到对应学生名单记录");
        const nowIso = new Date().toISOString();
        database.prepare(
          "UPDATE attendance_roster_employee_history SET student_name = ?, student_no = ? WHERE roster_id = ?"
        ).run(existing.student_name, String(existing.student_no || "").trim(), entryId);
        if (existing.employee_no) {
          const empTrimmed = String(existing.employee_no).trim();
          database.prepare(`
            INSERT INTO attendance_roster_employee_history (
              employee_no, roster_id, student_name, student_no, recorded_at, restore_eligible
            ) VALUES (?, ?, ?, ?, ?, 1)
            ON CONFLICT(employee_no, roster_id) DO UPDATE SET
              student_name = excluded.student_name,
              student_no = excluded.student_no,
              restore_eligible = 1
          `).run(empTrimmed, entryId, existing.student_name, String(existing.student_no || "").trim(), nowIso);
        }
        database.prepare("DELETE FROM attendance_roster WHERE id = ?").run(entryId);
        writeAudit({
          actor,
          entityType: "attendance_roster",
          entityId: entryId,
          action: "attendance_roster.delete",
          summary: {
            studentName: existing.student_name,
            studentNo: existing.student_no,
            employeeNo: existing.employee_no,
            advisorName: existing.advisor_name,
            deleted: true
          }
        });
        return { deleted: true, id: entryId };
      });
    },

    importAttendanceRoster(input, actor) {
      const fileName = requiredText(input.fileName, "文件名", 200);
      const base64 = typeof input.contentBase64 === "string" ? input.contentBase64.trim() : "";
      if (!base64) throw new AppError(400, "VALIDATION_ERROR", "上传文件内容不能为空");
      if (base64.length > 14_500_000) throw new AppError(413, "PAYLOAD_TOO_LARGE", "名单文件不能超过 10 MB");
      const buffer = Buffer.from(base64, "base64");
      if (!buffer.length) throw new AppError(400, "VALIDATION_ERROR", "上传文件内容解码失败");
      if (buffer.length > MAX_ATTENDANCE_UPLOAD_BYTES) {
        throw new AppError(413, "PAYLOAD_TOO_LARGE", "名单文件不能超过 10 MB");
      }
      let parsed;
      try {
        parsed = parseRosterRecords(buffer, fileName);
      } catch (error) {
        throw new AppError(400, "INVALID_SPREADSHEET", error.message || "学生名单解析失败");
      }

      const nowIso = new Date().toISOString();
      return transaction(() => {
        const { allCountsByName, uniqueActiveByName } = getDisplayNameIndex(database);
        const selectExistingLinks = database.prepare(`
          SELECT l.advisor_user_id, l.bound_advisor_name, l.binding_source, u.display_name
          FROM attendance_roster_advisors l
          JOIN users u ON u.id = l.advisor_user_id
          WHERE l.roster_id = ?
        `);
        const deleteLinks = database.prepare("DELETE FROM attendance_roster_advisors WHERE roster_id = ?");
        const insertLink = database.prepare(
          "INSERT OR IGNORE INTO attendance_roster_advisors (roster_id, advisor_user_id, bound_advisor_name, binding_source) VALUES (?, ?, ?, ?)"
        );
        const insertEmpHist = database.prepare(`
          INSERT INTO attendance_roster_employee_history (
            employee_no, roster_id, student_name, student_no, recorded_at, restore_eligible
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(employee_no, roster_id) DO UPDATE SET
            student_name = excluded.student_name,
            student_no = excluded.student_no,
            restore_eligible = excluded.restore_eligible
        `);
        const syncEmpHistMeta = database.prepare(
          "UPDATE attendance_roster_employee_history SET student_name = ?, student_no = ? WHERE roster_id = ?"
        );
        const deleteEmpHist = database.prepare(
          "DELETE FROM attendance_roster_employee_history WHERE employee_no = ? AND roster_id = ?"
        );
        let inserted = 0;
        let updated = 0;
        const conflicts = [];

        // Phase 0: Build immutable pre-transaction snapshot so cross-identifier conflict checks are 100% order-independent.
        const initialRoster = database.prepare("SELECT * FROM attendance_roster").all();
        const initialById = new Map(initialRoster.map((row) => [row.id, row]));
        const initialByStudentNo = new Map();
        const initialByEmpNo = new Map();
        const initialByNameAdv = new Map();
        const initialActiveByName = new Map();
        for (const row of initialRoster) {
          if (row.student_no) {
            if (!initialByStudentNo.has(row.student_no)) initialByStudentNo.set(row.student_no, []);
            initialByStudentNo.get(row.student_no).push(row);
          }
          if (row.employee_no) {
            if (!initialByEmpNo.has(row.employee_no)) initialByEmpNo.set(row.employee_no, []);
            initialByEmpNo.get(row.employee_no).push(row);
          }
          const nameAdvKey = `${row.student_name}\0${canonicalAdvisorKey(row.advisor_name)}`;
          if (!initialByNameAdv.has(nameAdvKey)) initialByNameAdv.set(nameAdvKey, []);
          initialByNameAdv.get(nameAdvKey).push(row);
          if (row.is_active) {
            if (!initialActiveByName.has(row.student_name)) initialActiveByName.set(row.student_name, []);
            initialActiveByName.get(row.student_name).push(row);
          }
        }
        const historicalOwnersByEmp = new Map();
        const histRows = database.prepare("SELECT employee_no, roster_id, student_name, student_no, recorded_at, restore_eligible FROM attendance_roster_employee_history").all();
        for (const h of histRows) {
          const emp = String(h.employee_no || "").trim();
          if (!emp) continue;
          if (!historicalOwnersByEmp.has(emp)) historicalOwnersByEmp.set(emp, []);
          historicalOwnersByEmp.get(emp).push({
            rosterId: h.roster_id,
            studentName: h.student_name,
            studentNo: h.student_no || "",
            recordedAt: h.recorded_at || "",
            restoreEligible: Number(h.restore_eligible) === 1
          });
        }

        // Pre-scan in-file duplicate strong identifiers and all-row same-name collisions (including mixed keyed + unkeyed rows).
        const fileStudentNoCounts = new Map();
        const fileEmpNoCounts = new Map();
        const fileAllNameCounts = new Map();
        for (const row of parsed.records) {
          if (row.studentNo) fileStudentNoCounts.set(row.studentNo, (fileStudentNoCounts.get(row.studentNo) || 0) + 1);
          if (row.employeeNo) fileEmpNoCounts.set(row.employeeNo, (fileEmpNoCounts.get(row.employeeNo) || 0) + 1);
          fileAllNameCounts.set(row.studentName, (fileAllNameCounts.get(row.studentName) || 0) + 1);
        }

        // Phase 1: Match and validate EVERY row purely against the immutable pre-transaction snapshot.
        const candidatePlans = [];
        for (const item of parsed.records) {
          if (item.studentNo && (fileStudentNoCounts.get(item.studentNo) || 0) > 1) {
            conflicts.push({
              studentName: item.studentName,
              advisorName: item.advisorName,
              reason: `导入文件内存在多条相同学号「${item.studentNo}」，已跳过避免互相覆盖，请先清理表格重复项`
            });
            continue;
          }
          if (item.employeeNo && (fileEmpNoCounts.get(item.employeeNo) || 0) > 1) {
            conflicts.push({
              studentName: item.studentName,
              advisorName: item.advisorName,
              reason: `导入文件内存在多条相同工号「${item.employeeNo}」，已跳过请先核对`
            });
            continue;
          }

          let existing = null;
          const byStudentNo = item.studentNo ? (initialByStudentNo.get(item.studentNo) || []) : [];
          const byEmpAll = item.employeeNo ? (initialByEmpNo.get(item.employeeNo) || []) : [];

          if (byStudentNo.length > 1) {
            conflicts.push({
              studentName: item.studentName,
              advisorName: item.advisorName,
              reason: `库中存在多条相同学号「${item.studentNo}」，已跳过避免误覆盖，请先手动清理重复学号`
            });
            continue;
          }
          if (byEmpAll.length > 1) {
            conflicts.push({
              studentName: item.studentName,
              advisorName: item.advisorName,
              reason: `库中存在多条相同工号「${item.employeeNo}」记录，已跳过请手动核对`
            });
            continue;
          }

          if (byStudentNo.length === 1) {
            if (byEmpAll.length === 1 && byEmpAll[0].id !== byStudentNo[0].id) {
              conflicts.push({
                studentName: item.studentName,
                advisorName: item.advisorName,
                reason: `学号「${item.studentNo}」与工号「${item.employeeNo}」分别对应库中不同学生（${byStudentNo[0].student_name} / ${byEmpAll[0].student_name}），已跳过避免考勤错归`
              });
              continue;
            }
            existing = byStudentNo[0];
          } else if (byEmpAll.length === 1) {
            if (byEmpAll[0].student_name !== item.studentName) {
              conflicts.push({
                studentName: item.studentName,
                advisorName: item.advisorName,
                reason: `工号「${item.employeeNo}」已绑定学生「${byEmpAll[0].student_name}」，与导入姓名「${item.studentName}」不一致，已跳过`
              });
              continue;
            }
            if (item.studentNo && byEmpAll[0].student_no && byEmpAll[0].student_no !== item.studentNo) {
              conflicts.push({
                studentName: item.studentName,
                advisorName: item.advisorName,
                reason: `工号「${item.employeeNo}」对应的已有学号「${byEmpAll[0].student_no}」与导入学号「${item.studentNo}」不一致，已跳过`
              });
              continue;
            }
            existing = byEmpAll[0];
          }

          // 3) Name + canonical advisor set fallback against pre-transaction snapshot: never overwrite a record with different student_no OR employee_no
          if (!existing) {
            const sameNameAdv = initialByNameAdv.get(`${item.studentName}\0${canonicalAdvisorKey(item.advisorName)}`) || [];
            const compatible = sameNameAdv.filter((row) => {
              const studentNoCompatible = !item.studentNo || !row.student_no || row.student_no === item.studentNo;
              const employeeNoCompatible = !item.employeeNo || !row.employee_no || row.employee_no === item.employeeNo;
              return studentNoCompatible && employeeNoCompatible;
            });
            if (compatible.length === 1) {
              existing = compatible[0];
            } else if (compatible.length > 1) {
              conflicts.push({
                studentName: item.studentName,
                advisorName: item.advisorName,
                reason: "同导师下存在多名同名学生且缺少唯一学号/工号，已跳过请补填学号后再导入"
              });
              continue;
            }
          }

          // Check historical employee_no ownership against OTHER roster records (allowing exact-student restoration after deletion)
          let restoreDeletedHistRows = [];
          if (item.employeeNo) {
            const histOwners = historicalOwnersByEmp.get(item.employeeNo) || [];
            const foreignHist = histOwners.filter((h) => !existing || h.rosterId !== existing.id);
            if (foreignHist.length > 0) {
              const canRestoreDeletedSelf = Boolean(
                !existing &&
                item.studentNo &&
                foreignHist.every(
                  (h) =>
                    h.restoreEligible &&
                    !initialById.has(h.rosterId) &&
                    h.studentNo &&
                    h.studentNo === item.studentNo &&
                    h.studentName === item.studentName
                )
              );
              if (canRestoreDeletedSelf) {
                restoreDeletedHistRows = foreignHist;
              } else {
                conflicts.push({
                  studentName: item.studentName,
                  advisorName: item.advisorName,
                  reason: `工号「${item.employeeNo}」曾归属其他学生（${foreignHist[0].studentName || foreignHist[0].rosterId}），已跳过避免历史考勤错归`
                });
                continue;
              }
            }
            if (existing && item.employeeNo !== String(existing.employee_no || "").trim()) {
              const revokedSelfHist = histOwners.find((h) => h.rosterId === existing.id && !h.restoreEligible);
              if (revokedSelfHist) {
                conflicts.push({
                  studentName: item.studentName,
                  advisorName: item.advisorName,
                  reason: `工号「${item.employeeNo}」为学生「${existing.student_name}」已更换或清空的历史工号，已跳过避免误恢复旧工号`
                });
                continue;
              }
            }
          }

          // 4) Unkeyed record (neither studentNo nor employeeNo): never silently duplicate an existing active student
          //    or collide with any other keyed/unkeyed same-name row inside the same import file (order-independent).
          if (!item.studentNo && !item.employeeNo) {
            if ((fileAllNameCounts.get(item.studentName) || 0) > 1) {
              conflicts.push({
                studentName: item.studentName,
                advisorName: item.advisorName,
                reason: `导入文件内存在多条同姓名学生「${item.studentName}」，当前行未填学号与工号，已跳过避免重复建档或误覆盖`
              });
              continue;
            }
            if (!existing) {
              const activeSameName = initialActiveByName.get(item.studentName) || [];
              const itemCanonAdv = canonicalAdvisorKey(item.advisorName);
              const crossAdvisorSameName = activeSameName.find((row) => canonicalAdvisorKey(row.advisor_name) !== itemCanonAdv);
              if (crossAdvisorSameName) {
                conflicts.push({
                  studentName: item.studentName,
                  advisorName: item.advisorName,
                  existingAdvisorName: crossAdvisorSameName.advisor_name,
                  reason: `未填学号与工号，且姓名与现有导师「${crossAdvisorSameName.advisor_name}」名下学生重名，已跳过请补填学号或手动编辑`
                });
                continue;
              }
            }
          }

          candidatePlans.push({ item, existing, restoreDeletedHistRows });
        }

        // Guard against multiple file rows resolving to the same existing roster record OR complementary partial-identifier
        // rows (one with only studentNo, another with only employeeNo) for the same (studentName, canonical advisor set) — order-independent.
        const targetIdCounts = new Map();
        const partialByNameAdv = new Map();
        for (const plan of candidatePlans) {
          if (plan.existing) {
            targetIdCounts.set(plan.existing.id, (targetIdCounts.get(plan.existing.id) || 0) + 1);
          }
          const effectiveStudentNo = plan.item.studentNo || plan.existing?.student_no || "";
          const effectiveEmpNo = plan.item.employeeNo || plan.existing?.employee_no || "";
          const isStudentNoOnly = Boolean(effectiveStudentNo && !effectiveEmpNo);
          const isEmpNoOnly = Boolean(!effectiveStudentNo && effectiveEmpNo);
          if (isStudentNoOnly || isEmpNoOnly) {
            const key = `${plan.item.studentName}\0${canonicalAdvisorKey(plan.item.advisorName)}`;
            if (!partialByNameAdv.has(key)) partialByNameAdv.set(key, { studentOnly: 0, empOnly: 0 });
            const bucket = partialByNameAdv.get(key);
            if (isStudentNoOnly) bucket.studentOnly += 1;
            if (isEmpNoOnly) bucket.empOnly += 1;
          }
        }
        const executablePlans = [];
        for (const plan of candidatePlans) {
          if (plan.existing && (targetIdCounts.get(plan.existing.id) || 0) > 1) {
            conflicts.push({
              studentName: plan.item.studentName,
              advisorName: plan.item.advisorName,
              reason: `导入文件内有多条记录同时指向现有学生「${plan.existing.student_name}」，已跳过避免互相覆盖`
            });
            continue;
          }
          const effectiveStudentNo = plan.item.studentNo || plan.existing?.student_no || "";
          const effectiveEmpNo = plan.item.employeeNo || plan.existing?.employee_no || "";
          if ((effectiveStudentNo && !effectiveEmpNo) || (!effectiveStudentNo && effectiveEmpNo)) {
            const bucket = partialByNameAdv.get(`${plan.item.studentName}\0${canonicalAdvisorKey(plan.item.advisorName)}`);
            if (bucket && bucket.studentOnly > 0 && bucket.empOnly > 0) {
              conflicts.push({
                studentName: plan.item.studentName,
                advisorName: plan.item.advisorName,
                reason: `导入文件内同姓名同导师存在分别仅填学号与仅填工号的记录，无法确认是否同一人，已跳过请合并补全后再导入`
              });
              continue;
            }
          }
          executablePlans.push(plan);
        }

        // Phase 2: Execute validated plans atomically.
        for (const plan of executablePlans) {
          const { item, existing, restoreDeletedHistRows } = plan;
          const nextAdvisorName = existing ? (item.advisorName || existing.advisor_name) : item.advisorName;
          if (existing) {
            const prevLinks = selectExistingLinks.all(existing.id);
            const reconciled = reconcileAdvisorBindings({
              existingLinks: prevLinks,
              prevAdvisorName: existing.advisor_name,
              nextAdvisorName,
              existingBindingStatus: existing.advisor_binding_status || "normal",
              existingReviewSlots: existing.advisor_review_slots || "",
              explicitUser: null,
              explicitClearedUserId: null,
              uniqueActiveByName,
              allCountsByName
            });
            const nextStudentNo = item.studentNo || existing.student_no;
            const nextEmployeeNo = item.employeeNo || existing.employee_no;
            const prevEmpTrimmed = String(existing.employee_no || "").trim();
            const nextEmpTrimmed = String(nextEmployeeNo || "").trim();
            syncEmpHistMeta.run(item.studentName, String(nextStudentNo || "").trim(), existing.id);
            if (prevEmpTrimmed) {
              insertEmpHist.run(
                prevEmpTrimmed,
                existing.id,
                item.studentName,
                String(nextStudentNo || "").trim(),
                nowIso,
                prevEmpTrimmed === nextEmpTrimmed ? 1 : 0
              );
            }
            if (nextEmpTrimmed && nextEmpTrimmed !== prevEmpTrimmed) {
              insertEmpHist.run(nextEmpTrimmed, existing.id, item.studentName, String(nextStudentNo || "").trim(), nowIso, 1);
            }

            database.prepare(`
              UPDATE attendance_roster
              SET student_name = ?, student_no = ?, employee_no = ?, advisor_name = ?, advisor_user_id = ?,
                  advisor_binding_status = ?, advisor_review_slots = ?, degree_level = ?, is_active = 1, notes = ?, updated_at = ?,
                  row_version = row_version + 1
              WHERE id = ?
            `).run(
              item.studentName,
              nextStudentNo,
              nextEmployeeNo,
              nextAdvisorName,
              reconciled.advisorUserId,
              reconciled.advisorBindingStatus,
              reconciled.advisorReviewSlots,
              item.degreeLevel || existing.degree_level,
              item.notes || existing.notes,
              nowIso,
              existing.id
            );
            deleteLinks.run(existing.id);
            for (const [uid, info] of reconciled.boundEntries.entries()) insertLink.run(existing.id, uid, info.boundName, info.source);
            updated += 1;
          } else {
            const reconciled = reconcileAdvisorBindings({
              existingLinks: [],
              prevAdvisorName: "",
              nextAdvisorName,
              existingBindingStatus: "normal",
              existingReviewSlots: "",
              explicitUser: null,
              explicitClearedUserId: null,
              uniqueActiveByName,
              allCountsByName
            });
            const newId = randomUUID();
            database.prepare(`
              INSERT INTO attendance_roster (
                id, student_name, student_no, employee_no, advisor_name, advisor_user_id,
                advisor_binding_status, advisor_review_slots, degree_level, is_active, notes, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
            `).run(
              newId, item.studentName, item.studentNo, item.employeeNo, nextAdvisorName, reconciled.advisorUserId,
              reconciled.advisorBindingStatus, reconciled.advisorReviewSlots, item.degreeLevel, item.notes, nowIso, nowIso
            );
            for (const [uid, info] of reconciled.boundEntries.entries()) insertLink.run(newId, uid, info.boundName, info.source);
            if (item.employeeNo) {
              let inheritedRecordedAt = nowIso;
              if (restoreDeletedHistRows.length > 0) {
                const recordedCandidates = restoreDeletedHistRows.map((h) => h.recordedAt).filter(Boolean).sort();
                if (recordedCandidates.length > 0) inheritedRecordedAt = recordedCandidates[0];
                for (const oldRow of restoreDeletedHistRows) {
                  deleteEmpHist.run(item.employeeNo, oldRow.rosterId);
                }
              }
              insertEmpHist.run(item.employeeNo, newId, item.studentName, item.studentNo, inheritedRecordedAt, 1);
            }
            inserted += 1;
          }
        }
        writeAudit({
          actor,
          entityType: "attendance_roster",
          entityId: `import-${nowIso.slice(0, 10)}`,
          action: "attendance_roster.import",
          summary: { fileName, total: parsed.records.length, inserted, updated, conflictCount: conflicts.length }
        });
        return { fileName, total: parsed.records.length, inserted, updated, skipped: parsed.skippedInvalid, conflicts };
      });
    },

    getAttendanceReport(filters = {}, actor = null, { includeMatrix = true } = {}) {
      if (!actor?.id) {
        throw new AppError(401, "AUTH_REQUIRED", "请先登录后查看考勤统计");
      }
      const isTrueManager = ["developer", "admin"].includes(actor.role);
      return buildAttendanceReport(filters, actor, {
        includeMatrix,
        fullLabDashboard: false,
        allowUnrosteredFallback: isTrueManager
      });
    },

    getDashboardSummary(filters = {}, actor = null) {
      const range = ["7d", "30d", "all"].includes(filters.range) ? filters.range : "30d";
      const laboratoryId = String(filters.laboratoryId || "").trim();
      const dedupe = filters.dedupe !== false && filters.dedupe !== "false";
      const excludeTest = filters.excludeTest !== false && filters.excludeTest !== "false";

      const todayIso = todayInShanghai();
      const bounds = database.prepare("SELECT MIN(event_date) AS min_date, MAX(event_date) AS max_date FROM attendance_events WHERE event_date <= ?").get(todayIso);
      const futureEventCount = database.prepare("SELECT COUNT(*) AS count FROM attendance_events WHERE event_date > ?").get(todayIso).count;
      const anchorDate = bounds?.max_date || todayIso;
      const dateFrom = range === "7d" ? subtractDaysIso(anchorDate, 6) : range === "30d" ? subtractDaysIso(anchorDate, 29) : (bounds?.min_date || subtractDaysIso(anchorDate, 29));
      const dateTo = anchorDate;
      const daysSinceLatestRecord = bounds?.max_date
        ? Math.round((Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${bounds.max_date}T00:00:00Z`)) / 86400000)
        : null;

      const attendance = this.getAttendanceSummary({ dateFrom: range === "all" ? "" : dateFrom, dateTo: range === "all" ? todayIso : dateTo, dedupe, excludeTest });
      const report = buildAttendanceReport({ dateFrom, dateTo }, actor, { includeMatrix: false, fullLabDashboard: true, allowUnrosteredFallback: false });
      const labs = database.prepare("SELECT * FROM laboratories ORDER BY sort_order, name").all().map(mapLaboratory);
      const selectedLab = laboratoryId ? labs.find((item) => item.id === laboratoryId) || null : null;

      const allEquipment = database.prepare("SELECT * FROM equipment").all().map(mapEquipment);
      const scopedEquipment = selectedLab ? allEquipment.filter((item) => item.lab === selectedLab.name) : allEquipment;
      const scopedEquipmentIds = new Set(scopedEquipment.map((item) => item.id));

      const now = Date.now();
      const allReservations = database.prepare(`${reservationSelect} ORDER BY r.start_at`).all().map((row) => mapReservation(row, now));
      const scopedReservations = allReservations.filter((item) => item.status !== "cancelled" && (!selectedLab || scopedEquipmentIds.has(item.equipmentId)));
      const reservationHours = Number(scopedReservations.reduce((sum, item) => sum + durationHours(item.startAt, item.endAt), 0).toFixed(1));

      // Shared meeting rooms have no laboratory relationship.
      const allRoomReservations = selectedLab ? [] : database.prepare(`${roomReservationSelect} ORDER BY r.start_at`).all().map((row) => mapRoomReservation(row, now));
      const activeRoomReservations = allRoomReservations.filter((item) => item.status !== "cancelled");
      const roomReservationHours = Number(activeRoomReservations.reduce((sum, item) => sum + durationHours(item.startAt, item.endAt), 0).toFixed(1));

      const allMaintenance = database.prepare(`
        SELECT m.*, e.name AS equipment_name, e.code AS equipment_code, e.status AS equipment_status, u.display_name AS created_by_name
        FROM maintenance_records m
        JOIN equipment e ON e.id = m.equipment_id
        LEFT JOIN users u ON u.id = m.created_by_user_id
      `).all().map(mapMaintenanceRecord);
      const scopedMaintenance = selectedLab ? allMaintenance.filter((item) => scopedEquipmentIds.has(item.equipmentId)) : allMaintenance;
      const activeMaintenance = scopedMaintenance.filter((item) => item.status !== "completed");
      const maintenanceCost = Number(scopedMaintenance.reduce((sum, item) => sum + Number(item.cost || 0), 0).toFixed(2));

      const allProcurement = database.prepare(`
        SELECT p.*, e.name AS equipment_name, e.code AS equipment_code, u.display_name AS created_by_name
        FROM procurement_records p
        LEFT JOIN equipment e ON e.id = p.equipment_id
        LEFT JOIN users u ON u.id = p.created_by_user_id
      `).all().map(mapProcurementRecord);
      const scopedProcurement = selectedLab ? allProcurement.filter((item) => item.equipmentId && scopedEquipmentIds.has(item.equipmentId)) : allProcurement;
      const procurementAccepted = scopedProcurement.filter((item) => item.status === "accepted");
      const procurementAcceptedTotal = Number(procurementAccepted.reduce((sum, item) => sum + Number(item.amount || 0), 0).toFixed(2));
      const procurementAcceptedCount = procurementAccepted.length;
      const procurementPendingCount = scopedProcurement.filter((item) => item.status === "pending").length;

      const equipmentAvailable = scopedEquipment.filter((item) => item.status === "available").length;
      const equipmentMaintenance = scopedEquipment.filter((item) => item.status === "maintenance").length;
      const equipmentDisabled = scopedEquipment.filter((item) => item.status === "disabled").length;
      const equipmentRetired = scopedEquipment.filter((item) => item.status === "retired").length;
      const availabilityRate = scopedEquipment.length ? Number(((equipmentAvailable / scopedEquipment.length) * 100).toFixed(1)) : null;

      const labMatrix = labs.filter((lab) => lab.active).map((lab) => {
        const labEq = allEquipment.filter((item) => item.lab === lab.name);
        const labEqIds = new Set(labEq.map((item) => item.id));
        const labRes = allReservations.filter((item) => item.status !== "cancelled" && labEqIds.has(item.equipmentId));
        const maintCount = labEq.filter((item) => item.status === "maintenance").length;
        return {
          id: lab.id,
          code: lab.code,
          name: lab.name,
          alias: lab.alias,
          equipmentTotal: labEq.length,
          equipmentAvailable: labEq.filter((item) => item.status === "available").length,
          equipmentMaintenance: maintCount,
          reservationCount: labRes.length,
          healthStatus: maintCount > 0 ? "attention" : "normal"
        };
      });

      const activeRoomsCount = database.prepare("SELECT COUNT(*) AS count FROM meeting_rooms WHERE is_active = 1").get().count;

      const hasAuthAttempts = attendance.totals.rawPassEvents + attendance.totals.cardPassEvents + attendance.totals.authFailEvents > 0;
      const hasRosterOrPeople = report.summary.rosterCount > 0;
      const monitorIndicators = [
        { module: "人员考勤", name: "名单到岗覆盖率", value: hasRosterOrPeople ? `${report.summary.presentRate}` : "—", unit: hasRosterOrPeople ? "%" : "", status: !hasRosterOrPeople ? "empty" : report.summary.zeroCount === 0 ? "normal" : "attention", note: hasRosterOrPeople ? `有到岗 ${report.summary.presentCount} 人 · 零打卡 ${report.summary.zeroCount} 人` : "尚未维护学生名单" },
        { module: "人员考勤", name: "累计到岗人天", value: `${report.summary.personDays}`, unit: "人天", status: report.summary.personDays > 0 ? "normal" : "attention", note: `${report.reportTitle} · 统计 ${report.range.totalCalendarDays} 天` },
        { module: "门禁运行", name: "人脸与门禁卡通过率", value: hasAuthAttempts ? `${attendance.totals.passRate}` : "—", unit: hasAuthAttempts ? "%" : "", status: !hasAuthAttempts ? "empty" : attendance.totals.passRate >= 85 ? "normal" : "attention", note: `失败 ${attendance.totals.authFailEvents} 次 · 终端告警 ${attendance.totals.deviceAlertEvents} 次` },
        { module: "仪器设备", name: "设备当前可用率", value: scopedEquipment.length ? `${availabilityRate}` : "—", unit: scopedEquipment.length ? "%" : "", status: !scopedEquipment.length ? "empty" : equipmentMaintenance === 0 ? "normal" : "attention", note: `可用 ${equipmentAvailable} 台 · 共 ${scopedEquipment.length} 台` },
        { module: "共享预约", name: selectedLab ? "设备累计预约时长" : "设备与会议室累计预约时长", value: `${Number((reservationHours + roomReservationHours).toFixed(1))}`, unit: "小时", status: "normal", note: selectedLab ? `设备 ${scopedReservations.length} 次 · 不含会议室` : `设备 ${scopedReservations.length} 次 · 会议室 ${activeRoomReservations.length} 次` },
        { module: "维修保养", name: "在修工单与维保支出", value: `${activeMaintenance.length}`, unit: "项", status: activeMaintenance.length === 0 ? "normal" : "attention", note: `累计维保费用 ¥${maintenanceCost.toLocaleString("zh-CN")}` },
        { module: "采购记录", name: "已验收采购总额", value: `¥${procurementAcceptedTotal.toLocaleString("zh-CN")}`, unit: "元", status: procurementPendingCount === 0 ? "normal" : "attention", note: `已验收 ${procurementAcceptedCount} 笔 · 待验收 ${procurementPendingCount} 笔` },
        { module: "空间资源", name: "全平台开放空间", value: `${labMatrix.length} 间实验室 · ${activeRoomsCount} 间会议室`, unit: "", status: "normal", note: `未匹配门禁人员 ${report.unmatchedPeople.length} 名` }
      ];

      const topStudents = report.students.length <= 12
        ? report.students
        : [
            ...report.students.filter((item) => item.daysCount > 0).slice(0, 8),
            ...report.students.filter((item) => item.daysCount === 0).slice(0, 4)
          ];

      return {
        meta: {
          range,
          dateFrom: report.range.dateFrom,
          dateTo: report.range.dateTo,
          totalCalendarDays: report.range.totalCalendarDays,
          dailyTrendAvailable: report.range.dailyTrendAvailable,
          datasetMinDate: bounds?.min_date || "",
          datasetMaxDate: bounds?.max_date || "",
          daysSinceLatestRecord,
          futureEventCount,
          latestImportAt: attendance.range.latestImportAt,
          generatedAt: new Date().toISOString(),
          laboratoryId: selectedLab?.id || "",
          laboratoryName: selectedLab?.name || "全部实验室",
          hasAuthAttempts,
          hasAttendanceData: attendance.totals.rawEvents > 0
        },
        attendance: {
          scope: report.scope,
          reportTitle: report.reportTitle,
          advisorLabel: report.advisorLabel,
          hasRoster: report.hasRoster,
          rosterSummary: report.summary,
          advisorBreakdown: report.advisorBreakdown,
          dailyPersonDays: report.dailyPersonDays,
          topStudents: topStudents.map(({ studentName, studentNo, advisorName, degreeLevel, daysCount }) => ({ studentName, studentNo, advisorName, degreeLevel, daysCount })),
          unmatchedCount: report.unmatchedPeople.length,
          totals: attendance.totals,
          dailyTrend: attendance.dailyTrend,
          timeBands: attendance.timeBands,
          deviceHealth: { alertBreakdown: attendance.deviceHealth.alertBreakdown }
        },
        equipment: {
          total: scopedEquipment.length,
          available: equipmentAvailable,
          maintenance: equipmentMaintenance,
          disabled: equipmentDisabled,
          retired: equipmentRetired,
          availabilityRate,
          reservationCount: scopedReservations.length,
          reservationHours,
          roomReservationCount: activeRoomReservations.length,
          roomReservationHours,
          activeMaintenanceCount: activeMaintenance.length,
          maintenanceCost,
          procurementAcceptedTotal,
          procurementAcceptedCount,
          procurementPendingCount
        },
        labMatrix,
        monitorIndicators
      };
    }
  };
}
