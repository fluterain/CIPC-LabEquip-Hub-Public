import { inflateRawSync } from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const MAX_ENTRIES = 256;
const MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;

function decodeXmlEntities(text) {
  return String(text || "").replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error("Excel 文件格式无效或已损坏");
  }
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("未找到有效的 XLSX 压缩包结构");

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (entryCount > MAX_ENTRIES) throw new Error("压缩包内条目过多");
  if (centralDirOffset + centralDirSize > buffer.length) throw new Error("压缩包目录偏移超出文件范围");

  const entries = new Map();
  let cursor = centralDirOffset;
  let totalUncompressed = 0;

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_DIR_SIGNATURE) {
      throw new Error("XLSX 压缩包目录结构异常");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith("/")) continue;
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw new Error("Excel 解压后体积超出允许限制");
    }
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== LOCAL_FILE_SIGNATURE) {
      throw new Error("XLSX 文件头损坏");
    }
    const localNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error("XLSX 文件数据截断");

    const raw = buffer.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) content = raw;
    else if (method === 8) content = inflateRawSync(raw, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
    else throw new Error(`不支持的 XLSX 压缩方式 (${method})`);
    entries.set(name, content);
  }
  return entries;
}

function columnLettersToIndex(letters) {
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function parseSharedStrings(xml) {
  const strings = [];
  if (!xml) return strings;
  const siPattern = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  for (const match of xml.matchAll(siPattern)) {
    const body = match[1];
    const parts = [];
    for (const textMatch of body.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)) {
      parts.push(decodeXmlEntities(textMatch[1]));
    }
    strings.push(parts.join(""));
  }
  return strings;
}

function parseAttributes(tagText) {
  const attributes = {};
  for (const match of tagText.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    attributes[match[1]] = decodeXmlEntities(match[2]);
  }
  return attributes;
}

function parseDateStyleIndices(stylesXml) {
  const dateStyleIndices = new Set();
  if (!stylesXml) return dateStyleIndices;
  const customDateFmtIds = new Set();
  const numFmtsBlock = stylesXml.match(/<numFmts\b[^>]*>([\s\S]*?)<\/numFmts>/)?.[1] || "";
  for (const match of numFmtsBlock.matchAll(/<numFmt\b([^>]*)\/>/g)) {
    const attrs = parseAttributes(match[1]);
    const id = Number(attrs.numFmtId);
    const code = (attrs.formatCode || "").replace(/"[^"]*"/g, "").toLowerCase();
    if (Number.isInteger(id) && /[ymdhs]/.test(code) && !/^\[[^\]]*\]$/.test(code)) {
      customDateFmtIds.add(id);
    }
  }
  const builtInDateIds = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
  const cellXfsBlock = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || "";
  let index = 0;
  for (const match of cellXfsBlock.matchAll(/<xf\b([^>]*)(?:\/>|>[\s\S]*?<\/xf>)/g)) {
    const attrs = parseAttributes(match[1]);
    const fmtId = Number(attrs.numFmtId);
    if (builtInDateIds.has(fmtId) || customDateFmtIds.has(fmtId)) {
      dateStyleIndices.add(index);
    }
    index += 1;
  }
  return dateStyleIndices;
}

export function excelSerialToDateTime(serial) {
  const num = Number(serial);
  if (!Number.isFinite(num) || num <= 0) return "";
  // Excel epoch 1899-12-30 (accounting for Excel's 1900 leap-year bug).
  const utcMs = Math.round((num - 25569) * 86400 * 1000);
  const date = new Date(utcMs);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (v) => String(v).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

function resolveFirstWorksheetPath(entries) {
  const workbookXml = entries.get("xl/workbook.xml")?.toString("utf8") || "";
  const relsXml = entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
  if (workbookXml && relsXml) {
    const relMap = new Map();
    for (const match of relsXml.matchAll(/<Relationship\b([^>]*)\/>/g)) {
      const attrs = parseAttributes(match[1]);
      if (attrs.Id && attrs.Target) relMap.set(attrs.Id, attrs.Target);
    }
    const sheets = [];
    for (const match of workbookXml.matchAll(/<sheet\b([^>]*)\/>/g)) {
      const attrs = parseAttributes(match[1]);
      const relId = attrs["r:id"];
      const target = relMap.get(relId);
      if (target) {
        const normalized = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
        sheets.push({ name: attrs.name || "", path: normalized });
      }
    }
    const preferred = sheets.find((sheet) => /事件|考勤|门禁|打卡|attendance|event/i.test(sheet.name)) || sheets[0];
    if (preferred && entries.has(preferred.path)) return preferred;
  }
  const fallbackPath = [...entries.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)).sort()[0];
  if (!fallbackPath) throw new Error("Excel 中未找到工作表");
  return { name: "Sheet1", path: fallbackPath };
}

export function parseXlsxBuffer(buffer) {
  const entries = readZipEntries(buffer);
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
  const dateStyleIndices = parseDateStyleIndices(entries.get("xl/styles.xml")?.toString("utf8"));
  const sheet = resolveFirstWorksheetPath(entries);
  const sheetXml = entries.get(sheet.path).toString("utf8");

  const rows = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellPattern = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;

  for (const rowMatch of sheetXml.matchAll(rowPattern)) {
    const rowContent = rowMatch[1];
    const rowValues = [];
    let implicitCol = 0;

    for (const cellMatch of rowContent.matchAll(cellPattern)) {
      const attrs = parseAttributes(cellMatch[1]);
      const inner = cellMatch[2] || "";
      const refMatch = /^([A-Z]+)\d+$/i.exec(attrs.r || "");
      const colIndex = refMatch ? columnLettersToIndex(refMatch[1].toUpperCase()) : implicitCol;
      implicitCol = colIndex + 1;

      const type = attrs.t || "";
      let value = "";
      if (type === "inlineStr") {
        const parts = [];
        for (const textMatch of inner.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)) {
          parts.push(decodeXmlEntities(textMatch[1]));
        }
        value = parts.join("");
      } else {
        const rawValue = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? "";
        if (type === "s") {
          const strIndex = Number.parseInt(rawValue, 10);
          value = Number.isInteger(strIndex) && strIndex >= 0 && strIndex < sharedStrings.length ? sharedStrings[strIndex] : "";
        } else if (type === "b") {
          value = rawValue === "1" ? "true" : "false";
        } else if (type === "str" || type === "e") {
          value = decodeXmlEntities(rawValue);
        } else if (rawValue !== "") {
          const styleIdx = attrs.s !== undefined ? Number.parseInt(attrs.s, 10) : -1;
          if (dateStyleIndices.has(styleIdx) && Number(rawValue) > 20000 && Number(rawValue) < 100000) {
            value = excelSerialToDateTime(rawValue);
          } else {
            value = rawValue;
          }
        }
      }
      while (rowValues.length < colIndex) rowValues.push("");
      rowValues[colIndex] = value.trim();
    }
    if (rowValues.some((cell) => cell !== "")) rows.push(rowValues);
  }
  return { sheetName: sheet.name, rows };
}

function decodeTextBuffer(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buffer);
    } catch {
      return buffer.toString("utf8");
    }
  }
}

export function parseCsvBuffer(buffer) {
  const text = decodeTextBuffer(buffer);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field.trim());
      field = "";
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      field = "";
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== "")) rows.push(row);
  return { sheetName: "CSV", rows };
}

export function parseSpreadsheetBuffer(buffer, fileName = "") {
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  if (isZip || /\.xlsx$/i.test(fileName)) {
    return parseXlsxBuffer(buffer);
  }
  return parseCsvBuffer(buffer);
}

const HIKVISION_HEADER_ALIASES = {
  employeeNo: ["工号", "人员编号", "编号", "employee_no", "employeeno"],
  personName: ["姓名", "人员姓名", "名字", "name", "person_name"],
  cardNo: ["卡号", "门禁卡号", "card_no", "cardno"],
  majorType: ["事件主类型", "主类型", "major_type", "事件类型"],
  minorType: ["事件次类型", "次类型", "minor_type"],
  eventTime: ["时间", "打卡时间", "事件时间", "发生时间", "time", "event_time"],
  remoteHost: ["远程主机地址", "远程IP", "remote_host"],
  doorNo: ["门编号", "门号", "door_no"],
  readerNo: ["读卡器编号", "读卡器", "reader_no"],
  direction: ["进出门", "方向", "进出方向", "direction"],
  attendanceState: ["考勤状态", "打卡状态", "状态", "attendance_state"],
  serialNo: ["流水号", "序号", "事件流水号", "serial_no"]
};
const LEGACY_PAIRED_MINOR_ALIASES = ["事件详情", "事件描述"];
const FALLBACK_SINGLE_MINOR_ALIASES = ["事件类型", "event_type"];

export function normalizeEventTimestamp(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  // Support "2026/12/22 16:40:01", "2026-12-22 16:40:01", "2026-12-22T16:40:01", "2026/12/22 8:05"
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!match) {
    if (/^\d+(?:\.\d+)?$/.test(value)) {
      const converted = excelSerialToDateTime(Number(value));
      return converted ? normalizeEventTimestamp(converted) : null;
    }
    return null;
  }
  const [, year, month, day, hour, minute, second = "00"] = match;
  const y = Number(year), m = Number(month), d = Number(day), h = Number(hour), min = Number(minute), s = Number(second);
  if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || min > 59 || s > 59) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  const pad = (v) => String(v).padStart(2, "0");
  const eventDate = `${y}-${pad(m)}-${pad(d)}`;
  const eventClock = `${pad(h)}:${pad(min)}:${pad(s)}`;
  return {
    eventTime: `${eventDate} ${eventClock}`,
    eventDate,
    eventHour: h,
    eventTs: Date.parse(`${eventDate}T${eventClock}+08:00`)
  };
}

export function classifyAttendanceEvent(majorType, minorType, personName, cardNo) {
  const major = String(majorType || "").trim();
  const minor = String(minorType || "").trim();
  const hasPerson = Boolean(String(personName || "").trim());
  const hasCard = Boolean(String(cardNo || "").trim());
  if (/人脸认证通过|指纹认证通过|刷脸通过|考勤打卡/.test(minor)) {
    return hasPerson ? "attendance_pass" : "card_pass";
  }
  if (/合法卡认证通过|刷卡通过/.test(minor)) {
    return hasPerson ? "attendance_pass" : (hasCard ? "card_pass" : "door_event");
  }
  if (/认证失败|密码不匹配|组合认证超时|非法卡/.test(minor)) {
    return "auth_fail";
  }
  if (major === "报警" || major === "异常" || /报警|断开|掉线|重启|上电/.test(minor)) {
    return "device_alert";
  }
  if (major === "操作" || /登录|布防|撤防|激活/.test(minor)) {
    return "device_ops";
  }
  if (/开门按钮/.test(minor)) {
    return "exit_button";
  }
  return "door_event";
}

export function parseAttendanceRecords(buffer, fileName = "") {
  const { sheetName, rows } = parseSpreadsheetBuffer(buffer, fileName);
  if (rows.length < 2) {
    throw new Error("表格中缺少表头或有效数据行");
  }
  let headerRowIndex = -1;
  let columnMap = null;

  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 10); rowIndex += 1) {
    const normalizedCells = rows[rowIndex].map((cell) => String(cell || "").trim().toLowerCase());
    const candidate = {};
    for (const [key, aliases] of Object.entries(HIKVISION_HEADER_ALIASES)) {
      for (const alias of aliases) {
        const target = alias.toLowerCase();
        const colIndex = normalizedCells.findIndex((cell) => cell === target);
        if (colIndex !== -1) {
          candidate[key] = colIndex;
          break;
        }
      }
    }
    // Support legacy paired Hikvision exports (e.g. "事件类型" + "事件详情"/"事件描述") without accepting
    // arbitrary non-Hikvision tables that only carry a generic "事件描述" column.
    if (candidate.minorType === undefined && candidate.majorType !== undefined) {
      for (const alias of LEGACY_PAIRED_MINOR_ALIASES) {
        const target = alias.toLowerCase();
        const colIndex = normalizedCells.findIndex((cell, idx) => idx !== candidate.majorType && cell === target);
        if (colIndex !== -1) {
          candidate.minorType = colIndex;
          break;
        }
      }
    }
    if (candidate.minorType === undefined) {
      for (const alias of FALLBACK_SINGLE_MINOR_ALIASES) {
        const target = alias.toLowerCase();
        const colIndex = normalizedCells.findIndex((cell) => cell === target);
        if (colIndex !== -1) {
          candidate.minorType = colIndex;
          if (candidate.majorType === colIndex) delete candidate.majorType;
          break;
        }
      }
    }
    if (candidate.eventTime !== undefined && candidate.minorType !== undefined) {
      headerRowIndex = rowIndex;
      columnMap = candidate;
      break;
    }
  }

  if (headerRowIndex < 0 || !columnMap) {
    throw new Error("未识别到海康门禁《事件列表》表头（必须包含“时间”和“事件次类型”列）");
  }

  const records = [];
  let skippedInvalid = 0;
  const readCell = (row, key) => {
    const idx = columnMap[key];
    return idx === undefined ? "" : String(row[idx] ?? "").trim();
  };

  for (let i = headerRowIndex + 1; i < rows.length; i += 1) {
    const row = rows[i];
    const parsedTime = normalizeEventTimestamp(readCell(row, "eventTime"));
    if (!parsedTime) {
      skippedInvalid += 1;
      continue;
    }
    const employeeNo = readCell(row, "employeeNo").slice(0, 64);
    const personName = readCell(row, "personName").slice(0, 100);
    const cardNo = readCell(row, "cardNo").slice(0, 64);
    const majorType = (readCell(row, "majorType") || "事件").slice(0, 40);
    const minorType = (readCell(row, "minorType") || "门禁事件").slice(0, 120);
    const remoteHost = readCell(row, "remoteHost").slice(0, 64);
    const doorNo = readCell(row, "doorNo").slice(0, 20);
    const readerNo = readCell(row, "readerNo").slice(0, 20);
    const direction = readCell(row, "direction").slice(0, 20);
    const attendanceState = (readCell(row, "attendanceState") || "未定义").slice(0, 40);
    const serialNo = readCell(row, "serialNo").slice(0, 64);
    const category = classifyAttendanceEvent(majorType, minorType, personName, cardNo);

    records.push({
      employeeNo,
      personName,
      cardNo,
      majorType,
      minorType,
      category,
      eventTime: parsedTime.eventTime,
      eventDate: parsedTime.eventDate,
      eventHour: parsedTime.eventHour,
      eventTs: parsedTime.eventTs,
      remoteHost,
      doorNo,
      readerNo,
      direction,
      attendanceState,
      serialNo
    });
  }

  if (!records.length) {
    throw new Error("未解析到任何有效时间记录，请确认表格内容格式");
  }
  return { sheetName, records, skippedInvalid };
}

const ROSTER_HEADER_ALIASES = {
  studentName: ["学生姓名", "姓名", "成员姓名", "student_name", "name"],
  studentNo: ["学号", "学生编号", "student_no", "studentno"],
  employeeNo: ["门禁工号", "工号", "人员编号", "employee_no", "employeeno"],
  advisorName: ["导师姓名", "导师", "指导教师", "指导老师", "责任导师", "advisor_name", "advisor"],
  degreeLevel: ["硕士/博士", "博士/硕士", "培养层次", "层次", "硕博", "学位", "类别", "学生类别", "学历", "degree_level", "degree"],
  notes: ["备注", "说明", "notes"]
};

export function parseRosterRecords(buffer, fileName = "") {
  const { sheetName, rows } = parseSpreadsheetBuffer(buffer, fileName);
  if (rows.length < 2) {
    throw new Error("名单表格中缺少表头或有效数据行");
  }
  let headerRowIndex = -1;
  let columnMap = null;
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 10); rowIndex += 1) {
    const normalizedCells = rows[rowIndex].map((cell) => String(cell || "").trim().toLowerCase());
    const candidate = {};
    for (const [key, aliases] of Object.entries(ROSTER_HEADER_ALIASES)) {
      for (const alias of aliases) {
        const target = alias.toLowerCase();
        const colIndex = normalizedCells.findIndex((cell) => cell === target);
        if (colIndex !== -1) {
          candidate[key] = colIndex;
          break;
        }
      }
    }
    if (candidate.studentName !== undefined) {
      headerRowIndex = rowIndex;
      columnMap = candidate;
      break;
    }
  }
  if (headerRowIndex < 0 || !columnMap) {
    throw new Error("未识别到学生名单表头（至少需包含“姓名”列，建议含学号、门禁工号、导师、层次）");
  }
  const readCell = (row, key) => {
    const idx = columnMap[key];
    return idx === undefined ? "" : String(row[idx] ?? "").trim();
  };
  const records = [];
  let skippedInvalid = 0;
  for (let i = headerRowIndex + 1; i < rows.length; i += 1) {
    const row = rows[i];
    const studentName = readCell(row, "studentName").slice(0, 100);
    if (!studentName) {
      skippedInvalid += 1;
      continue;
    }
    const rawAdvisor = readCell(row, "advisorName")
      .replace(/\s*([/／、,，;；])\s*/g, "$1")
      .slice(0, 100);
    records.push({
      studentName,
      studentNo: readCell(row, "studentNo").slice(0, 64),
      employeeNo: readCell(row, "employeeNo").slice(0, 64),
      advisorName: rawAdvisor,
      degreeLevel: readCell(row, "degreeLevel").slice(0, 40),
      notes: readCell(row, "notes").slice(0, 500)
    });
  }
  if (!records.length) throw new Error("名单表格中没有可导入的有效学生记录");
  return { sheetName, records, skippedInvalid };
}

