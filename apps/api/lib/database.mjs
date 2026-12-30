import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const INITIAL_PASSWORD = "123456";

const laboratorySeeds = [
  { code: "LAB-01", name: "低空通信与遥感实验室", alias: "实验室一" },
  { code: "LAB-02", name: "光电融合实验室", alias: "实验室二" },
  { code: "LAB-03", name: "通感融合与空车天地系统实验室", alias: "实验室三" },
  { code: "LAB-04", name: "集成封装与测试实验室", alias: "实验室四" },
  { code: "LAB-05", name: "量子实验室", alias: "实验室五" },
  { code: "LAB-06", name: "4楼学生工作间", alias: "实验室六" },
  { code: "LAB-07", name: "3楼学生工作间", alias: "实验室七" },
  { code: "MEETING-01", name: "3楼会议室", alias: "会议室" }
];

const userSeeds = [
  { username: "developer", displayName: "开发者账号", role: "developer" },
  { username: "member01", displayName: "测试成员01", role: "member" },
  { username: "member02", displayName: "测试成员02", role: "member" },
  { username: "member03", displayName: "测试成员03", role: "member" },
  { username: "member04", displayName: "测试成员04", role: "member" },
  { username: "member05", displayName: "测试成员05", role: "member" },
  { username: "member06", displayName: "测试成员06", role: "member" },
  { username: "member07", displayName: "测试成员07", role: "member" },
  { username: "member08", displayName: "测试成员08", role: "member" },
  { username: "member09", displayName: "测试成员09", role: "member" },
  { username: "member10", displayName: "测试成员10", role: "member" },
  { username: "member11", displayName: "测试成员11", role: "member" },
  { username: "member12", displayName: "测试成员12", role: "member" },
  { username: "member13", displayName: "测试成员13", role: "member" },
  { username: "member14", displayName: "测试成员14", role: "member" },
  { username: "member15", displayName: "测试成员15", role: "member" },
  { username: "member16", displayName: "测试成员16", role: "member" },
  { username: "member17", displayName: "测试成员17", role: "member" },
  { username: "member18", displayName: "测试成员18", role: "member" },
  { username: "member19", displayName: "测试成员19", role: "member" },
  { username: "member20", displayName: "测试成员20", role: "member" }
];

export function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(password, salt, 64).toString("hex") };
}

export function createDatabase(filePath, { seed = true, seedReferenceData = seed, seedUsers = seed, seedDemoOperations = false } = {}) {
  if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });

  const database = new DatabaseSync(filePath);
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS laboratories (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL UNIQUE,
      alias TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('developer', 'admin', 'member')),
      laboratory_id TEXT REFERENCES laboratories(id),
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      last_login_at TEXT,
      password_changed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_display_name TEXT NOT NULL DEFAULT '',
      actor_username TEXT NOT NULL DEFAULT '',
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      action TEXT NOT NULL,
      summary_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS audit_logs_actor_created_idx ON audit_logs(actor_user_id, created_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS equipment (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      metric TEXT NOT NULL,
      lab TEXT NOT NULL,
      location TEXT NOT NULL,
      owner TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('available', 'reserved', 'maintenance', 'disabled', 'retired')),
      icon TEXT NOT NULL DEFAULT '◇',
      thumb TEXT NOT NULL DEFAULT 'thumb-orange',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY,
      equipment_id TEXT NOT NULL REFERENCES equipment(id),
      reservation_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      people INTEGER NOT NULL CHECK (people BETWEEN 1 AND 12),
      purpose TEXT NOT NULL,
      requester_name TEXT NOT NULL,
      requester_lab TEXT NOT NULL,
      requester_user_id TEXT REFERENCES users(id),
      status TEXT NOT NULL CHECK (status IN ('approved', 'cancelled', 'in_use', 'completed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (start_at < end_at)
    );

    CREATE INDEX IF NOT EXISTS reservations_equipment_time_idx
      ON reservations(equipment_id, start_at, end_at);

    CREATE TABLE IF NOT EXISTS meeting_rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 500),
      location TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_reservations (
      id TEXT PRIMARY KEY,
      meeting_room_id TEXT NOT NULL REFERENCES meeting_rooms(id),
      reservation_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      people INTEGER NOT NULL CHECK (people BETWEEN 1 AND 500),
      purpose TEXT NOT NULL,
      requester_name TEXT NOT NULL,
      requester_lab TEXT NOT NULL,
      requester_user_id TEXT REFERENCES users(id),
      status TEXT NOT NULL CHECK (status IN ('approved', 'cancelled', 'in_use', 'completed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (start_at < end_at)
    );

    CREATE INDEX IF NOT EXISTS room_reservations_room_time_idx
      ON room_reservations(meeting_room_id, start_at, end_at);

    CREATE TRIGGER IF NOT EXISTS room_reservations_no_overlap_insert
    BEFORE INSERT ON room_reservations
    WHEN NEW.status IN ('approved', 'in_use')
      AND EXISTS (
        SELECT 1 FROM room_reservations
        WHERE meeting_room_id = NEW.meeting_room_id
          AND status IN ('approved', 'in_use')
          AND NEW.start_at < end_at
          AND NEW.end_at > start_at
      )
    BEGIN
      SELECT RAISE(ABORT, 'room_reservation_conflict');
    END;

    CREATE TABLE IF NOT EXISTS maintenance_records (
      id TEXT PRIMARY KEY,
      equipment_id TEXT NOT NULL REFERENCES equipment(id),
      type TEXT NOT NULL CHECK (type IN ('repair', 'maintenance')),
      status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'completed')),
      record_date TEXT NOT NULL,
      description TEXT NOT NULL,
      cost REAL NOT NULL DEFAULT 0 CHECK (cost >= 0),
      created_by_user_id TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS maintenance_records_equipment_date_idx
      ON maintenance_records(equipment_id, record_date DESC, created_at DESC);

    CREATE TRIGGER IF NOT EXISTS maintenance_records_sync_equipment_insert
    AFTER INSERT ON maintenance_records
    WHEN NEW.status IN ('open', 'in_progress')
    BEGIN
      UPDATE equipment
      SET status = 'maintenance', updated_at = NEW.updated_at
      WHERE id = NEW.equipment_id AND status = 'available';
    END;

    CREATE TRIGGER IF NOT EXISTS maintenance_records_sync_equipment_update
    AFTER UPDATE OF status ON maintenance_records
    BEGIN
      UPDATE equipment
      SET status = 'maintenance', updated_at = NEW.updated_at
      WHERE id = NEW.equipment_id
        AND NEW.status IN ('open', 'in_progress')
        AND status = 'available';
      UPDATE equipment
      SET status = 'available', updated_at = NEW.updated_at
      WHERE id = NEW.equipment_id
        AND NEW.status = 'completed'
        AND status = 'maintenance'
        AND NOT EXISTS (
          SELECT 1 FROM maintenance_records
          WHERE equipment_id = NEW.equipment_id
            AND status IN ('open', 'in_progress')
        );
    END;

    CREATE TRIGGER IF NOT EXISTS equipment_prevent_active_maintenance_override
    BEFORE UPDATE OF status ON equipment
    WHEN NEW.status = 'available'
      AND EXISTS (
        SELECT 1 FROM maintenance_records
        WHERE equipment_id = NEW.id
          AND status IN ('open', 'in_progress')
      )
    BEGIN
      SELECT RAISE(ABORT, 'equipment_has_active_maintenance');
    END;

    CREATE TABLE IF NOT EXISTS procurement_records (
      id TEXT PRIMARY KEY,
      equipment_id TEXT REFERENCES equipment(id),
      vendor TEXT NOT NULL,
      procurement_date TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount >= 0),
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')),
      notes TEXT NOT NULL DEFAULT '',
      created_by_user_id TEXT REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS procurement_records_equipment_date_idx
      ON procurement_records(equipment_id, procurement_date DESC, created_at DESC);

    CREATE TRIGGER IF NOT EXISTS reservations_no_overlap_insert
    BEFORE INSERT ON reservations
    WHEN NEW.status IN ('approved', 'in_use')
      AND EXISTS (
        SELECT 1 FROM reservations
        WHERE equipment_id = NEW.equipment_id
          AND status IN ('approved', 'in_use')
          AND NEW.start_at < end_at
          AND NEW.end_at > start_at
      )
    BEGIN
      SELECT RAISE(ABORT, 'reservation_conflict');
    END;
    CREATE TABLE IF NOT EXISTS attendance_imports (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      sheet_name TEXT NOT NULL DEFAULT '',
      source_label TEXT NOT NULL DEFAULT '主门禁',
      total_rows INTEGER NOT NULL DEFAULT 0,
      inserted_rows INTEGER NOT NULL DEFAULT 0,
      duplicate_rows INTEGER NOT NULL DEFAULT 0,
      skipped_rows INTEGER NOT NULL DEFAULT 0,
      date_from TEXT NOT NULL DEFAULT '',
      date_to TEXT NOT NULL DEFAULT '',
      uploaded_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      uploaded_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_events (
      id TEXT PRIMARY KEY,
      import_id TEXT REFERENCES attendance_imports(id) ON DELETE CASCADE,
      source_label TEXT NOT NULL DEFAULT '主门禁',
      dedupe_key TEXT NOT NULL UNIQUE,
      employee_no TEXT NOT NULL DEFAULT '',
      person_name TEXT NOT NULL DEFAULT '',
      card_no TEXT NOT NULL DEFAULT '',
      major_type TEXT NOT NULL DEFAULT '事件',
      minor_type TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL CHECK (category IN ('attendance_pass', 'card_pass', 'auth_fail', 'device_alert', 'device_ops', 'exit_button', 'door_event')),
      event_time TEXT NOT NULL,
      event_date TEXT NOT NULL,
      event_hour INTEGER NOT NULL CHECK (event_hour BETWEEN 0 AND 23),
      event_ts INTEGER NOT NULL,
      remote_host TEXT NOT NULL DEFAULT '',
      door_no TEXT NOT NULL DEFAULT '',
      reader_no TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT '',
      attendance_state TEXT NOT NULL DEFAULT '未定义',
      serial_no TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS attendance_events_date_idx ON attendance_events(event_date DESC, event_ts DESC);
    CREATE INDEX IF NOT EXISTS attendance_events_category_idx ON attendance_events(category, event_date DESC);
    CREATE INDEX IF NOT EXISTS attendance_events_person_idx ON attendance_events(person_name, event_date DESC);
    CREATE INDEX IF NOT EXISTS attendance_events_import_idx ON attendance_events(import_id);
    CREATE INDEX IF NOT EXISTS attendance_events_source_lookup_idx ON attendance_events(source_label, event_time, minor_type, person_name);

    CREATE TABLE IF NOT EXISTS facility_records (
      id TEXT PRIMARY KEY,
      laboratory_id TEXT REFERENCES laboratories(id) ON DELETE SET NULL,
      laboratory_name TEXT NOT NULL DEFAULT '公共区域',
      category TEXT NOT NULL CHECK (category IN ('electricity', 'safety', 'repair', 'environment')),
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('normal', 'attention', 'pending', 'in_progress', 'resolved')),
      metric_value TEXT NOT NULL DEFAULT '',
      metric_unit TEXT NOT NULL DEFAULT '',
      cost REAL NOT NULL DEFAULT 0 CHECK (cost >= 0),
      record_date TEXT NOT NULL,
      handler TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS facility_records_date_idx ON facility_records(record_date DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS facility_records_lab_cat_idx ON facility_records(laboratory_id, category);

    CREATE TABLE IF NOT EXISTS attendance_roster (
      id TEXT PRIMARY KEY,
      student_name TEXT NOT NULL,
      student_no TEXT NOT NULL DEFAULT '',
      employee_no TEXT NOT NULL DEFAULT '',
      advisor_name TEXT NOT NULL DEFAULT '',
      advisor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      advisor_binding_status TEXT NOT NULL DEFAULT 'normal' CHECK (advisor_binding_status IN ('normal', 'review_required')),
      advisor_review_slots TEXT NOT NULL DEFAULT '',
      degree_level TEXT NOT NULL DEFAULT '硕士',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS attendance_roster_advisor_idx ON attendance_roster(advisor_name, advisor_user_id);
    CREATE INDEX IF NOT EXISTS attendance_roster_name_idx ON attendance_roster(student_name, employee_no);

    CREATE TABLE IF NOT EXISTS attendance_roster_advisors (
      roster_id TEXT NOT NULL REFERENCES attendance_roster(id) ON DELETE CASCADE,
      advisor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bound_advisor_name TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (roster_id, advisor_user_id)
    );
    CREATE INDEX IF NOT EXISTS attendance_roster_advisors_user_idx ON attendance_roster_advisors(advisor_user_id);
  `);

  migrateDatabase(database);
  if (seedReferenceData || seedUsers) seedDatabase(database, { includeUsers: seedUsers });
  if (seedDemoOperations) seedDemoOperationsData(database);
  return database;
}

function migrateDatabase(database) {
  const migrations = [
    {
      version: "20260726_three_roles_and_direct_booking",
      run() {
        const reservationColumns = database.prepare("PRAGMA table_info(reservations)").all();
        if (!reservationColumns.some((column) => column.name === "requester_user_id")) {
          database.exec("ALTER TABLE reservations ADD COLUMN requester_user_id TEXT REFERENCES users(id)");
        }
        database.exec(`
          UPDATE users SET role = 'member' WHERE role = 'custodian';
          UPDATE reservations SET status = 'approved' WHERE status = 'pending';
          DROP TRIGGER IF EXISTS reservations_no_overlap_insert;
          DROP TRIGGER IF EXISTS reservations_no_overlap_update;
          CREATE TRIGGER reservations_no_overlap_insert
          BEFORE INSERT ON reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND EXISTS (
              SELECT 1 FROM reservations
              WHERE equipment_id = NEW.equipment_id
                AND status IN ('approved', 'in_use')
                AND NEW.start_at < end_at
                AND NEW.end_at > start_at
            )
          BEGIN
            SELECT RAISE(ABORT, 'reservation_conflict');
          END;
          CREATE TRIGGER reservations_no_overlap_update
          BEFORE UPDATE OF equipment_id, start_at, end_at, status ON reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND EXISTS (
              SELECT 1 FROM reservations
              WHERE id <> NEW.id
                AND equipment_id = NEW.equipment_id
                AND status IN ('approved', 'in_use')
                AND NEW.start_at < end_at
                AND NEW.end_at > start_at
            )
          BEGIN
            SELECT RAISE(ABORT, 'reservation_conflict');
          END;
        `);
      }
    },
    {
      version: "20260726_reject_legacy_roles_and_approval_states",
      run() {
        database.exec(`
          DROP TRIGGER IF EXISTS users_reject_legacy_role_insert;
          DROP TRIGGER IF EXISTS users_reject_legacy_role_update;
          DROP TRIGGER IF EXISTS reservations_reject_approval_state_insert;
          DROP TRIGGER IF EXISTS reservations_reject_approval_state_update;
          CREATE TRIGGER users_reject_legacy_role_insert
          BEFORE INSERT ON users
          WHEN NEW.role NOT IN ('developer', 'admin', 'member')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_role');
          END;
          CREATE TRIGGER users_reject_legacy_role_update
          BEFORE UPDATE OF role ON users
          WHEN NEW.role NOT IN ('developer', 'admin', 'member')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_role');
          END;
          CREATE TRIGGER reservations_reject_approval_state_insert
          BEFORE INSERT ON reservations
          WHEN NEW.status NOT IN ('approved', 'cancelled', 'in_use', 'completed')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_reservation_status');
          END;
          CREATE TRIGGER reservations_reject_approval_state_update
          BEFORE UPDATE OF status ON reservations
          WHEN NEW.status NOT IN ('approved', 'cancelled', 'in_use', 'completed')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_reservation_status');
          END;
        `);
      }
    },
    {
      version: "20260727_business_records",
      run() {
        database.exec(`
          CREATE TABLE IF NOT EXISTS maintenance_records (
            id TEXT PRIMARY KEY,
            equipment_id TEXT NOT NULL REFERENCES equipment(id),
            type TEXT NOT NULL CHECK (type IN ('repair', 'maintenance')),
            status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'completed')),
            record_date TEXT NOT NULL,
            description TEXT NOT NULL,
            cost REAL NOT NULL DEFAULT 0 CHECK (cost >= 0),
            created_by_user_id TEXT REFERENCES users(id),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS maintenance_records_equipment_date_idx
            ON maintenance_records(equipment_id, record_date DESC, created_at DESC);
          CREATE TABLE IF NOT EXISTS procurement_records (
            id TEXT PRIMARY KEY,
            equipment_id TEXT REFERENCES equipment(id),
            vendor TEXT NOT NULL,
            procurement_date TEXT NOT NULL,
            amount REAL NOT NULL CHECK (amount >= 0),
            status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')),
            notes TEXT NOT NULL DEFAULT '',
            created_by_user_id TEXT REFERENCES users(id),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS procurement_records_equipment_date_idx
            ON procurement_records(equipment_id, procurement_date DESC, created_at DESC);
        `);
      }
    },
    {
      version: "20260727_business_record_enums",
      run() {
        database.exec(`
          DROP TRIGGER IF EXISTS maintenance_records_validate_insert;
          DROP TRIGGER IF EXISTS maintenance_records_validate_update;
          DROP TRIGGER IF EXISTS procurement_records_validate_insert;
          DROP TRIGGER IF EXISTS procurement_records_validate_update;
          CREATE TRIGGER maintenance_records_validate_insert
          BEFORE INSERT ON maintenance_records
          WHEN NEW.type NOT IN ('repair', 'maintenance')
            OR NEW.status NOT IN ('open', 'in_progress', 'completed')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_maintenance_record');
          END;
          CREATE TRIGGER maintenance_records_validate_update
          BEFORE UPDATE OF type, status ON maintenance_records
          WHEN NEW.type NOT IN ('repair', 'maintenance')
            OR NEW.status NOT IN ('open', 'in_progress', 'completed')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_maintenance_record');
          END;
          CREATE TRIGGER procurement_records_validate_insert
          BEFORE INSERT ON procurement_records
          WHEN NEW.status NOT IN ('pending', 'accepted', 'rejected')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_procurement_record');
          END;
          CREATE TRIGGER procurement_records_validate_update
          BEFORE UPDATE OF status ON procurement_records
          WHEN NEW.status NOT IN ('pending', 'accepted', 'rejected')
          BEGIN
            SELECT RAISE(ABORT, 'invalid_procurement_record');
          END;
        `);
      }
    },
    {
      version: "20260727_meeting_room_reservations",
      run() {
        database.exec(`
          CREATE TABLE IF NOT EXISTS meeting_rooms (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            code TEXT NOT NULL UNIQUE COLLATE NOCASE,
            capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 500),
            location TEXT NOT NULL DEFAULT '',
            is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS room_reservations (
            id TEXT PRIMARY KEY,
            meeting_room_id TEXT NOT NULL REFERENCES meeting_rooms(id),
            reservation_date TEXT NOT NULL,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL,
            start_at TEXT NOT NULL,
            end_at TEXT NOT NULL,
            people INTEGER NOT NULL CHECK (people BETWEEN 1 AND 500),
            purpose TEXT NOT NULL,
            requester_name TEXT NOT NULL,
            requester_lab TEXT NOT NULL,
            requester_user_id TEXT REFERENCES users(id),
            status TEXT NOT NULL CHECK (status IN ('approved', 'cancelled', 'in_use', 'completed')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            CHECK (start_at < end_at)
          );
          CREATE INDEX IF NOT EXISTS room_reservations_room_time_idx
            ON room_reservations(meeting_room_id, start_at, end_at);
          DROP TRIGGER IF EXISTS room_reservations_no_overlap_insert;
          DROP TRIGGER IF EXISTS room_reservations_no_overlap_update;
          CREATE TRIGGER room_reservations_no_overlap_insert
          BEFORE INSERT ON room_reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND EXISTS (
              SELECT 1 FROM room_reservations
              WHERE meeting_room_id = NEW.meeting_room_id
                AND status IN ('approved', 'in_use')
                AND NEW.start_at < end_at
                AND NEW.end_at > start_at
            )
          BEGIN
            SELECT RAISE(ABORT, 'room_reservation_conflict');
          END;
          CREATE TRIGGER room_reservations_no_overlap_update
          BEFORE UPDATE OF meeting_room_id, start_at, end_at, status ON room_reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND EXISTS (
              SELECT 1 FROM room_reservations
              WHERE id <> NEW.id
                AND meeting_room_id = NEW.meeting_room_id
                AND status IN ('approved', 'in_use')
                AND NEW.start_at < end_at
                AND NEW.end_at > start_at
            )
          BEGIN
            SELECT RAISE(ABORT, 'room_reservation_conflict');
          END;
        `);
      }
    },
    {
      version: "20260727_operation_audit",
      run() {
        database.exec(`
          CREATE TABLE IF NOT EXISTS audit_logs (
            id TEXT PRIMARY KEY,
            actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
            actor_display_name TEXT NOT NULL DEFAULT '',
            actor_username TEXT NOT NULL DEFAULT '',
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            action TEXT NOT NULL,
            summary_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at DESC, id DESC);
          CREATE INDEX IF NOT EXISTS audit_logs_actor_created_idx ON audit_logs(actor_user_id, created_at DESC, id DESC);
        `);
      }
    },
    {
      version: "20260729_meeting_room_availability_guards",
      run() {
        database.exec(`
          DROP TRIGGER IF EXISTS meeting_rooms_protect_future_reservations;
          DROP TRIGGER IF EXISTS room_reservations_require_active_room_insert;
          DROP TRIGGER IF EXISTS room_reservations_require_active_room_update;
          DROP TRIGGER IF EXISTS room_reservations_enforce_capacity_insert;
          DROP TRIGGER IF EXISTS room_reservations_enforce_capacity_update;
          CREATE TRIGGER meeting_rooms_protect_future_reservations
          BEFORE UPDATE OF is_active ON meeting_rooms
          WHEN OLD.is_active = 1 AND NEW.is_active = 0
            AND EXISTS (
              SELECT 1 FROM room_reservations
              WHERE meeting_room_id = OLD.id
                AND status IN ('approved', 'in_use')
                AND end_at > STRFTIME('%Y-%m-%dT%H:%M:%fZ', 'now')
            )
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_has_future_reservations');
          END;
          CREATE TRIGGER room_reservations_require_active_room_insert
          BEFORE INSERT ON room_reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND NOT EXISTS (SELECT 1 FROM meeting_rooms WHERE id = NEW.meeting_room_id AND is_active = 1)
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_unavailable');
          END;
          CREATE TRIGGER room_reservations_require_active_room_update
          BEFORE UPDATE OF meeting_room_id, status ON room_reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND NOT EXISTS (SELECT 1 FROM meeting_rooms WHERE id = NEW.meeting_room_id AND is_active = 1)
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_unavailable');
          END;
          CREATE TRIGGER room_reservations_enforce_capacity_insert
          BEFORE INSERT ON room_reservations
          WHEN NOT EXISTS (SELECT 1 FROM meeting_rooms WHERE id = NEW.meeting_room_id AND NEW.people <= capacity)
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_capacity_exceeded');
          END;
          CREATE TRIGGER room_reservations_enforce_capacity_update
          BEFORE UPDATE OF meeting_room_id, people ON room_reservations
          WHEN NOT EXISTS (SELECT 1 FROM meeting_rooms WHERE id = NEW.meeting_room_id AND NEW.people <= capacity)
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_capacity_exceeded');
          END;
        `);
      }
    },
    {
      version: "20260729_meeting_room_capacity_guard",
      run() {
        database.exec(`
          DROP TRIGGER IF EXISTS meeting_rooms_protect_reservation_capacity;
          CREATE TRIGGER meeting_rooms_protect_reservation_capacity
          BEFORE UPDATE OF capacity ON meeting_rooms
          WHEN EXISTS (
            SELECT 1 FROM room_reservations
            WHERE meeting_room_id = OLD.id
              AND status IN ('approved', 'in_use')
              AND end_at > STRFTIME('%Y-%m-%dT%H:%M:%fZ', 'now')
              AND people > NEW.capacity
          )
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_capacity_conflict');
          END;
        `);
      }
    },
    {
      version: "20260802_room_reservation_capacity_status_guard",
      run() {
        database.exec(`
          DROP TRIGGER IF EXISTS room_reservations_enforce_capacity_insert;
          DROP TRIGGER IF EXISTS room_reservations_enforce_capacity_update;
          CREATE TRIGGER room_reservations_enforce_capacity_insert
          BEFORE INSERT ON room_reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND NOT EXISTS (SELECT 1 FROM meeting_rooms WHERE id = NEW.meeting_room_id AND NEW.people <= capacity)
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_capacity_exceeded');
          END;
          CREATE TRIGGER room_reservations_enforce_capacity_update
          BEFORE UPDATE OF meeting_room_id, people, status ON room_reservations
          WHEN NEW.status IN ('approved', 'in_use')
            AND NOT EXISTS (SELECT 1 FROM meeting_rooms WHERE id = NEW.meeting_room_id AND NEW.people <= capacity)
          BEGIN
            SELECT RAISE(ABORT, 'meeting_room_capacity_exceeded');
          END;
        `);
      }
    },
    {
      version: "20261224_attendance_and_property",
      run() {
        database.exec(`
          CREATE TABLE IF NOT EXISTS attendance_imports (
            id TEXT PRIMARY KEY,
            file_name TEXT NOT NULL,
            sheet_name TEXT NOT NULL DEFAULT '',
            source_label TEXT NOT NULL DEFAULT '主门禁',
            total_rows INTEGER NOT NULL DEFAULT 0,
            inserted_rows INTEGER NOT NULL DEFAULT 0,
            duplicate_rows INTEGER NOT NULL DEFAULT 0,
            skipped_rows INTEGER NOT NULL DEFAULT 0,
            date_from TEXT NOT NULL DEFAULT '',
            date_to TEXT NOT NULL DEFAULT '',
            uploaded_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
            uploaded_by_name TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS attendance_events (
            id TEXT PRIMARY KEY,
            import_id TEXT REFERENCES attendance_imports(id) ON DELETE CASCADE,
            source_label TEXT NOT NULL DEFAULT '主门禁',
            dedupe_key TEXT NOT NULL UNIQUE,
            employee_no TEXT NOT NULL DEFAULT '',
            person_name TEXT NOT NULL DEFAULT '',
            card_no TEXT NOT NULL DEFAULT '',
            major_type TEXT NOT NULL DEFAULT '事件',
            minor_type TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL CHECK (category IN ('attendance_pass', 'card_pass', 'auth_fail', 'device_alert', 'device_ops', 'exit_button', 'door_event')),
            event_time TEXT NOT NULL,
            event_date TEXT NOT NULL,
            event_hour INTEGER NOT NULL CHECK (event_hour BETWEEN 0 AND 23),
            event_ts INTEGER NOT NULL,
            remote_host TEXT NOT NULL DEFAULT '',
            door_no TEXT NOT NULL DEFAULT '',
            reader_no TEXT NOT NULL DEFAULT '',
            direction TEXT NOT NULL DEFAULT '',
            attendance_state TEXT NOT NULL DEFAULT '未定义',
            serial_no TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS attendance_events_date_idx ON attendance_events(event_date DESC, event_ts DESC);
          CREATE INDEX IF NOT EXISTS attendance_events_category_idx ON attendance_events(category, event_date DESC);
          CREATE INDEX IF NOT EXISTS attendance_events_person_idx ON attendance_events(person_name, event_date DESC);
          CREATE INDEX IF NOT EXISTS attendance_events_import_idx ON attendance_events(import_id);
          CREATE TABLE IF NOT EXISTS facility_records (
            id TEXT PRIMARY KEY,
            laboratory_id TEXT REFERENCES laboratories(id) ON DELETE SET NULL,
            laboratory_name TEXT NOT NULL DEFAULT '公共区域',
            category TEXT NOT NULL CHECK (category IN ('electricity', 'safety', 'repair', 'environment')),
            title TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('normal', 'attention', 'pending', 'in_progress', 'resolved')),
            metric_value TEXT NOT NULL DEFAULT '',
            metric_unit TEXT NOT NULL DEFAULT '',
            cost REAL NOT NULL DEFAULT 0 CHECK (cost >= 0),
            record_date TEXT NOT NULL,
            handler TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS facility_records_date_idx ON facility_records(record_date DESC, created_at DESC);
          CREATE INDEX IF NOT EXISTS facility_records_lab_cat_idx ON facility_records(laboratory_id, category);
        `);
      }
    },
    {
      version: "20261224_attendance_roster_and_advisors",
      run() {
        database.exec(`
          CREATE TABLE IF NOT EXISTS attendance_roster (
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
          CREATE INDEX IF NOT EXISTS attendance_roster_advisor_idx ON attendance_roster(advisor_name, advisor_user_id);
          CREATE INDEX IF NOT EXISTS attendance_roster_name_idx ON attendance_roster(student_name, employee_no);
        `);
      }
    },
    {
      version: "20261230_attendance_roster_advisors_and_constraints",
      run() {
        database.exec(`
          CREATE INDEX IF NOT EXISTS attendance_events_source_lookup_idx
          ON attendance_events(source_label, event_time, minor_type, person_name);

          CREATE TABLE IF NOT EXISTS attendance_roster_advisors (
            roster_id TEXT NOT NULL REFERENCES attendance_roster(id) ON DELETE CASCADE,
            advisor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            bound_advisor_name TEXT NOT NULL DEFAULT '',
            binding_source TEXT NOT NULL DEFAULT 'auto',
            PRIMARY KEY (roster_id, advisor_user_id)
          );
          CREATE INDEX IF NOT EXISTS attendance_roster_advisors_user_idx ON attendance_roster_advisors(advisor_user_id);

          CREATE TABLE IF NOT EXISTS attendance_roster_employee_history (
            employee_no TEXT NOT NULL,
            roster_id TEXT NOT NULL,
            student_name TEXT NOT NULL DEFAULT '',
            student_no TEXT NOT NULL DEFAULT '',
            recorded_at TEXT NOT NULL,
            restore_eligible INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (employee_no, roster_id)
          );
          CREATE INDEX IF NOT EXISTS attendance_roster_emp_hist_no_idx ON attendance_roster_employee_history(employee_no);

          CREATE TABLE IF NOT EXISTS attendance_roster_emp_audit_cursor (
            audit_id TEXT PRIMARY KEY,
            processed_at TEXT NOT NULL
          );
        `);

        const linkCols = database.prepare("PRAGMA table_info(attendance_roster_advisors)").all();
        if (!linkCols.some((col) => col.name === "bound_advisor_name")) {
          database.exec("ALTER TABLE attendance_roster_advisors ADD COLUMN bound_advisor_name TEXT NOT NULL DEFAULT ''");
        }
        if (!linkCols.some((col) => col.name === "binding_source")) {
          database.exec("ALTER TABLE attendance_roster_advisors ADD COLUMN binding_source TEXT NOT NULL DEFAULT 'auto'");
        }
        const histCols = database.prepare("PRAGMA table_info(attendance_roster_employee_history)").all();
        if (!histCols.some((col) => col.name === "student_no")) {
          database.exec("ALTER TABLE attendance_roster_employee_history ADD COLUMN student_no TEXT NOT NULL DEFAULT ''");
        }
        if (!histCols.some((col) => col.name === "restore_eligible")) {
          database.exec("ALTER TABLE attendance_roster_employee_history ADD COLUMN restore_eligible INTEGER NOT NULL DEFAULT 1");
        }
        const rosterCols = database.prepare("PRAGMA table_info(attendance_roster)").all();
        if (!rosterCols.some((col) => col.name === "advisor_binding_status")) {
          database.exec("ALTER TABLE attendance_roster ADD COLUMN advisor_binding_status TEXT NOT NULL DEFAULT 'normal'");
        }
        if (!rosterCols.some((col) => col.name === "advisor_review_slots")) {
          database.exec("ALTER TABLE attendance_roster ADD COLUMN advisor_review_slots TEXT NOT NULL DEFAULT ''");
        }
        if (!rosterCols.some((col) => col.name === "row_version")) {
          database.exec("ALTER TABLE attendance_roster ADD COLUMN row_version INTEGER NOT NULL DEFAULT 1");
        }

        // Count across ALL users (active AND inactive) so deactivated explicit owners are never silently transferred to namesake accounts.
        const allUsers = database.prepare("SELECT id, display_name, is_active FROM users").all();
        const userById = new Map(allUsers.map((u) => [u.id, u]));
        const allNameCounts = new Map();
        for (const u of allUsers) {
          allNameCounts.set(u.display_name, (allNameCounts.get(u.display_name) || 0) + 1);
        }
        const uniqueActiveByName = new Map();
        for (const u of allUsers) {
          if (u.is_active && allNameCounts.get(u.display_name) === 1) {
            uniqueActiveByName.set(u.display_name, u.id);
          }
        }
        const renamedUserIds = new Set();
        const historicalUserIdsByName = new Map();
        const recordHistoricalName = (name, uid) => {
          const clean = String(name || "").trim();
          if (!clean || !uid) return;
          if (!historicalUserIdsByName.has(clean)) historicalUserIdsByName.set(clean, new Set());
          historicalUserIdsByName.get(clean).add(uid);
        };
        for (const u of allUsers) {
          recordHistoricalName(u.display_name, u.id);
        }
        try {
          const userAudits = database.prepare(
            "SELECT entity_id, action, summary_json FROM audit_logs WHERE entity_type = 'user' AND action IN ('user.create', 'user.update')"
          ).all();
          for (const log of userAudits) {
            try {
              const summary = JSON.parse(log.summary_json || "{}");
              if (log.action === "user.create") {
                recordHistoricalName(summary?.displayName, log.entity_id);
              } else {
                const beforeName = summary?.before?.displayName;
                const afterName = summary?.after?.displayName;
                recordHistoricalName(beforeName, log.entity_id);
                recordHistoricalName(afterName, log.entity_id);
                if (beforeName && afterName && beforeName !== afterName) {
                  renamedUserIds.add(log.entity_id);
                }
              }
            } catch { /* ignore malformed legacy audit JSON */ }
          }
        } catch { /* audit_logs unavailable */ }
        const hasAnyNamesakeConflict = (name) => {
          const clean = String(name || "").trim();
          if (!clean) return false;
          if ((allNameCounts.get(clean) || 0) > 1) return true;
          const histSet = historicalUserIdsByName.get(clean);
          return Boolean(histSet && histSet.size > 1);
        };
        for (const [name] of [...uniqueActiveByName.entries()]) {
          if (hasAnyNamesakeConflict(name)) uniqueActiveByName.delete(name);
        }

        const insertLink = database.prepare(
          "INSERT OR IGNORE INTO attendance_roster_advisors (roster_id, advisor_user_id, bound_advisor_name, binding_source) VALUES (?, ?, ?, 'auto')"
        );
        const updateLegacyAdvisor = database.prepare(
          "UPDATE attendance_roster SET advisor_user_id = ?, advisor_binding_status = ?, advisor_review_slots = ? WHERE id = ?"
        );
        const rows = database.prepare("SELECT id, advisor_name, advisor_user_id FROM attendance_roster").all();
        for (const row of rows) {
          const parts = String(row.advisor_name || "")
            .split(/[/／、,，;；]+/)
            .map((part) => part.trim())
            .filter(Boolean);
          const uniqueParts = [...new Set(parts)];
          const boundEntries = new Map(); // userId -> boundAdvisorName
          const occupiedNames = new Set();
          let validExplicitId = null;
          let bindingStatus = "normal";
          let reviewSlotsJson = "";

          if (row.advisor_user_id) {
            const explicitUser = userById.get(row.advisor_user_id);
            const matchesName = explicitUser && (!uniqueParts.length || uniqueParts.includes(explicitUser.display_name));
            const isLegacyJointExplicit = uniqueParts.length > 1;
            const explicitWasRenamed = Boolean(explicitUser && renamedUserIds.has(explicitUser.id));
            const hasNamesakeConflict = Boolean(explicitUser && hasAnyNamesakeConflict(explicitUser.display_name));
            if (matchesName && !isLegacyJointExplicit && !explicitWasRenamed && !hasNamesakeConflict) {
              // Single-advisor legacy binding whose account matches the slot name, has no rename history,
              // and has never shared its display name with another account (current or historical audit).
              boundEntries.set(explicitUser.id, explicitUser.display_name);
              occupiedNames.add(explicitUser.display_name);
              validExplicitId = explicitUser.id;
            } else {
              // Legacy joint-advisor records lacked per-slot bound_advisor_name in v1.6.0, or the explicit account
              // was renamed/mismatched/had current or historical namesake accounts (v1.6.0 auto-picked without confirmation):
              // conservatively quarantine every current advisor slot individually.
              bindingStatus = "review_required";
              reviewSlotsJson = uniqueParts.length ? JSON.stringify(uniqueParts) : "";
            }
          }
          if (bindingStatus === "normal") {
            const migrationReviewSlots = [];
            for (const part of uniqueParts) {
              if (occupiedNames.has(part)) continue;
              const uniqueId = uniqueActiveByName.get(part);
              if (uniqueId) {
                boundEntries.set(uniqueId, part);
                occupiedNames.add(part);
              } else if (hasAnyNamesakeConflict(part)) {
                migrationReviewSlots.push(part);
              }
            }
            if (migrationReviewSlots.length > 0) {
              bindingStatus = "review_required";
              reviewSlotsJson = JSON.stringify(migrationReviewSlots);
            }
            for (const [uid, boundName] of boundEntries.entries()) {
              insertLink.run(row.id, uid, boundName);
            }
          }
          const syncedLegacyId = validExplicitId || (boundEntries.size === 1 ? [...boundEntries.keys()][0] : null);
          updateLegacyAdvisor.run(syncedLegacyId, bindingStatus, reviewSlotsJson, row.id);
        }

        const dupStudentNos = database.prepare(`
          SELECT student_no FROM attendance_roster
          WHERE TRIM(student_no) <> ''
          GROUP BY student_no HAVING COUNT(*) > 1
        `).all();
        if (dupStudentNos.length === 0) {
          database.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS attendance_roster_student_no_unique
            ON attendance_roster(student_no)
            WHERE TRIM(student_no) <> ''
          `);
        }
      }
    }
  ];

  for (const migration of migrations) {
    if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(migration.version)) continue;
    database.exec("BEGIN IMMEDIATE");
    try {
      migration.run();
      database.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(migration.version, new Date().toISOString());
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  reconcileAttendanceEmployeeHistory(database);
  reconcileAttendanceAdvisorLinks(database);

  const reconciliationTime = new Date().toISOString();
  database.prepare("UPDATE equipment SET status = 'available', updated_at = ? WHERE status = 'reserved'")
    .run(reconciliationTime);
  database.prepare(`
    UPDATE equipment
    SET status = 'maintenance', updated_at = ?
    WHERE status = 'available'
      AND EXISTS (
        SELECT 1 FROM maintenance_records
        WHERE equipment_id = equipment.id
          AND status IN ('open', 'in_progress')
      )
  `).run(reconciliationTime);
}

function parseReviewSlotsStrict(rawSlots, bindingStatus, fallbackParts = []) {
  const fallback = [...new Set(fallbackParts.map((item) => String(item || "").trim()).filter(Boolean))];
  const text = String(rawSlots ?? "").trim();
  const isReview = bindingStatus === "review_required";
  if (!text) {
    if (isReview && fallback.length > 0) {
      return { slots: fallback, needsRepair: true };
    }
    return { slots: [], needsRepair: false };
  }
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return { slots: fallback, needsRepair: true };
    }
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
      return { slots: [...new Set([...uniqueValid, ...fallback])], needsRepair: true };
    }
    if (isReview && uniqueValid.length === 0 && fallback.length > 0) {
      return { slots: fallback, needsRepair: true };
    }
    if (!isReview && uniqueValid.length === 0) {
      return { slots: [], needsRepair: true };
    }
    return { slots: uniqueValid, needsRepair: false };
  } catch {
    return { slots: fallback, needsRepair: true };
  }
}

function parseBatchImportCouldUpdate(summary) {
  if (!summary || typeof summary !== "object") return true;
  if (!Object.hasOwn(summary, "updated")) return true;
  const updatedCount = Number(summary.updated);
  return !Number.isFinite(updatedCount) || updatedCount > 0;
}

function reconcileAttendanceEmployeeHistory(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS attendance_roster_employee_history (
      employee_no TEXT NOT NULL,
      roster_id TEXT NOT NULL,
      student_name TEXT NOT NULL DEFAULT '',
      student_no TEXT NOT NULL DEFAULT '',
      recorded_at TEXT NOT NULL,
      restore_eligible INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (employee_no, roster_id)
    );
    CREATE INDEX IF NOT EXISTS attendance_roster_emp_hist_no_idx
      ON attendance_roster_employee_history(employee_no);
    CREATE TABLE IF NOT EXISTS attendance_roster_emp_audit_cursor (
      audit_id TEXT PRIMARY KEY,
      processed_at TEXT NOT NULL
    );
  `);
  const histCols = database.prepare("PRAGMA table_info(attendance_roster_employee_history)").all();
  if (!histCols.some((col) => col.name === "student_no")) {
    database.exec("ALTER TABLE attendance_roster_employee_history ADD COLUMN student_no TEXT NOT NULL DEFAULT ''");
  }
  if (!histCols.some((col) => col.name === "restore_eligible")) {
    database.exec("ALTER TABLE attendance_roster_employee_history ADD COLUMN restore_eligible INTEGER NOT NULL DEFAULT 1");
  }
  const rosterCols = database.prepare("PRAGMA table_info(attendance_roster)").all();
  if (!rosterCols.some((col) => col.name === "row_version")) {
    database.exec("ALTER TABLE attendance_roster ADD COLUMN row_version INTEGER NOT NULL DEFAULT 1");
  }

  database.exec("BEGIN IMMEDIATE");
  try {
    // 1) Process ONLY unprocessed attendance_roster audit logs (initial v1.6.0 upgrade or rollback-to-v1.6.0 window):
    //    record any explicitly audited employee_no as non-restorable history and bump row_version on legacy edits.
    const unprocessedAudits = database.prepare(`
      SELECT a.id, a.entity_id, a.action, a.summary_json, a.created_at
      FROM audit_logs a
      LEFT JOIN attendance_roster_emp_audit_cursor c ON c.audit_id = a.id
      WHERE a.entity_type = 'attendance_roster' AND c.audit_id IS NULL
      ORDER BY a.created_at ASC, a.id ASC
    `).all();

    if (unprocessedAudits.length > 0) {
      const nowIso = new Date().toISOString();
      const upsertLegacyHist = database.prepare(`
        INSERT INTO attendance_roster_employee_history (
          employee_no, roster_id, student_name, student_no, recorded_at, restore_eligible
        ) VALUES (?, ?, ?, ?, ?, 0)
        ON CONFLICT(employee_no, roster_id) DO UPDATE SET
          student_name = CASE WHEN excluded.student_name <> '' THEN excluded.student_name ELSE attendance_roster_employee_history.student_name END,
          student_no = CASE WHEN excluded.student_no <> '' THEN excluded.student_no ELSE attendance_roster_employee_history.student_no END,
          restore_eligible = 0
        WHERE (excluded.student_name <> '' AND attendance_roster_employee_history.student_name <> excluded.student_name)
           OR (excluded.student_no <> '' AND attendance_roster_employee_history.student_no <> excluded.student_no)
           OR attendance_roster_employee_history.restore_eligible <> 0
      `);
      const demoteRestoreEligible = database.prepare(
        "UPDATE attendance_roster_employee_history SET restore_eligible = 0 WHERE roster_id = ? AND restore_eligible <> 0"
      );
      const markProcessed = database.prepare(
        "INSERT OR IGNORE INTO attendance_roster_emp_audit_cursor (audit_id, processed_at) VALUES (?, ?)"
      );
      const unprocessedEditedEntityIds = new Set();
      let hadUnprocessedBatchUpdateImport = false;

      for (const row of unprocessedAudits) {
        try {
          const summary = JSON.parse(row.summary_json || "{}");
          const emp = String(summary?.employeeNo || "").trim();
          const studentName = String(summary?.studentName || "").trim();
          const studentNo = String(summary?.studentNo || "").trim();
          const eventAt = row.created_at || nowIso;

          if (row.action === "attendance_roster.import" && parseBatchImportCouldUpdate(summary)) {
            hadUnprocessedBatchUpdateImport = true;
          }
          if (row.action === "attendance_roster.update" && row.entity_id) {
            unprocessedEditedEntityIds.add(row.entity_id);
            demoteRestoreEligible.run(row.entity_id);
          }
          if (row.action === "attendance_roster.delete" && row.entity_id) {
            demoteRestoreEligible.run(row.entity_id);
          }
          if (emp && row.entity_id) {
            upsertLegacyHist.run(emp, row.entity_id, studentName, studentNo, eventAt);
          }
        } catch { /* ignore malformed JSON */ }
        markProcessed.run(row.id, nowIso);
      }

      if (hadUnprocessedBatchUpdateImport) {
        database.exec("UPDATE attendance_roster SET row_version = row_version + 1");
      } else if (unprocessedEditedEntityIds.size > 0) {
        const bumpVersion = database.prepare("UPDATE attendance_roster SET row_version = row_version + 1 WHERE id = ?");
        for (const eid of unprocessedEditedEntityIds) bumpVersion.run(eid);
      }
    }

    // 2) Authoritative sync of live rows holding non-empty employee_no (zero DB writes on subsequent restarts).
    const liveWithEmp = database.prepare(`
      SELECT id, student_name, TRIM(student_no) AS student_no, TRIM(employee_no) AS emp, updated_at
      FROM attendance_roster
      WHERE TRIM(employee_no) <> ''
    `).all();
    if (liveWithEmp.length > 0) {
      const existingHistMap = new Map();
      const histRows = database.prepare(
        "SELECT employee_no, roster_id, student_name, student_no, restore_eligible FROM attendance_roster_employee_history"
      ).all();
      for (const h of histRows) {
        existingHistMap.set(`${String(h.employee_no || "").trim()}\0${h.roster_id}`, h);
      }
      const upsertLiveHist = database.prepare(`
        INSERT INTO attendance_roster_employee_history (
          employee_no, roster_id, student_name, student_no, recorded_at, restore_eligible
        ) VALUES (?, ?, ?, ?, ?, 1)
        ON CONFLICT(employee_no, roster_id) DO UPDATE SET
          student_name = excluded.student_name,
          student_no = excluded.student_no,
          restore_eligible = 1
      `);
      for (const row of liveWithEmp) {
        const prev = existingHistMap.get(`${row.emp}\0${row.id}`);
        const unchanged = Boolean(
          prev &&
          prev.student_name === row.student_name &&
          prev.student_no === row.student_no &&
          Number(prev.restore_eligible) === 1
        );
        if (!unchanged) {
          upsertLiveHist.run(row.emp, row.id, row.student_name, row.student_no, row.updated_at);
        }
      }
    }

    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function reconcileAttendanceAdvisorLinks(database) {
  const linkCols = database.prepare("PRAGMA table_info(attendance_roster_advisors)").all();
  if (!linkCols.some((col) => col.name === "binding_source")) {
    database.exec("ALTER TABLE attendance_roster_advisors ADD COLUMN binding_source TEXT NOT NULL DEFAULT 'auto'");
  }
  const rosterCols = database.prepare("PRAGMA table_info(attendance_roster)").all();
  if (!rosterCols.some((col) => col.name === "row_version")) {
    database.exec("ALTER TABLE attendance_roster ADD COLUMN row_version INTEGER NOT NULL DEFAULT 1");
  }
  // Acquire RESERVED write lock BEFORE reading snapshot so concurrent admin rebindings (e.g. live API vs CLI import)
  // can never be overwritten by a stale startup-reconciliation snapshot.
  database.exec("BEGIN IMMEDIATE");
  try {
    const rows = database.prepare(
      "SELECT id, advisor_name, advisor_user_id, advisor_binding_status, advisor_review_slots FROM attendance_roster"
    ).all();
    if (!rows.length) {
      database.exec("COMMIT");
      return;
    }

    const allLinks = database.prepare(
      "SELECT roster_id, advisor_user_id, bound_advisor_name, binding_source FROM attendance_roster_advisors"
    ).all();
    const linksByRoster = new Map();
    for (const link of allLinks) {
      if (!linksByRoster.has(link.roster_id)) linksByRoster.set(link.roster_id, []);
      linksByRoster.get(link.roster_id).push(link);
    }

    const allUsers = database.prepare("SELECT id, display_name, is_active FROM users").all();
    const userById = new Map(allUsers.map((u) => [u.id, u]));
    const allNameCounts = new Map();
    const historicalUserIdsByName = new Map();
    const recordHistoricalName = (name, uid) => {
      const clean = String(name || "").trim();
      if (!clean || !uid) return;
      if (!historicalUserIdsByName.has(clean)) historicalUserIdsByName.set(clean, new Set());
      historicalUserIdsByName.get(clean).add(uid);
    };
    for (const u of allUsers) {
      allNameCounts.set(u.display_name, (allNameCounts.get(u.display_name) || 0) + 1);
      recordHistoricalName(u.display_name, u.id);
    }
    const renamedUserIds = new Set();
    try {
      const userAudits = database.prepare(
        "SELECT entity_id, action, summary_json FROM audit_logs WHERE entity_type = 'user' AND action IN ('user.create', 'user.update')"
      ).all();
      for (const log of userAudits) {
        try {
          const summary = JSON.parse(log.summary_json || "{}");
          if (log.action === "user.create") {
            recordHistoricalName(summary?.displayName, log.entity_id);
          } else {
            recordHistoricalName(summary?.before?.displayName, log.entity_id);
            recordHistoricalName(summary?.after?.displayName, log.entity_id);
            if (summary?.before?.displayName && summary?.after?.displayName && summary.before.displayName !== summary.after.displayName) {
              renamedUserIds.add(log.entity_id);
            }
          }
        } catch { /* ignore malformed JSON */ }
      }
    } catch { /* audit_logs unavailable */ }

    const hasAnyNamesakeConflict = (name) => {
      const clean = String(name || "").trim();
      if (!clean) return false;
      if ((allNameCounts.get(clean) || 0) > 1) return true;
      const histSet = historicalUserIdsByName.get(clean);
      return Boolean(histSet && histSet.size > 1);
    };
    const uniqueActiveByName = new Map();
    for (const u of allUsers) {
      if (u.is_active && !hasAnyNamesakeConflict(u.display_name)) {
        uniqueActiveByName.set(u.display_name, u.id);
      }
    }

    const driftedRows = [];
    for (const row of rows) {
      const parts = [...new Set(
        String(row.advisor_name || "")
          .split(/[/／、,，;；]+/)
          .map((part) => part.trim())
          .filter(Boolean)
      )];
      const partSet = new Set(parts);
      const links = linksByRoster.get(row.id) || [];
      const linkUserIds = new Set(links.map((l) => l.advisor_user_id));
      const occupiedLinkSlots = new Set(links.map((l) => l.bound_advisor_name).filter(Boolean));

      const parsedSlots = parseReviewSlotsStrict(row.advisor_review_slots, row.advisor_binding_status || "normal", parts);
      const existingReviewSlots = parsedSlots.slots;
      const existingReviewSet = new Set(existingReviewSlots);

      const hasStaleLinkSlot = links.some(
        (l) =>
          !l.bound_advisor_name ||
          !partSet.has(l.bound_advisor_name) ||
          existingReviewSet.has(l.bound_advisor_name) ||
          !userById.has(l.advisor_user_id) ||
          ((l.binding_source || "auto") !== "explicit" && hasAnyNamesakeConflict(l.bound_advisor_name))
      );
      const hasClearedAdvisor = parts.length === 0 && (Boolean(row.advisor_user_id) || links.length > 0 || Boolean(row.advisor_review_slots));
      const hasUnlinkedLegacyUser = Boolean(row.advisor_user_id && !linkUserIds.has(row.advisor_user_id));
      const hasSingleLinkLegacyMismatch = Boolean(links.length === 1 && row.advisor_user_id !== links[0].advisor_user_id);
      const hasStaleReviewSlot = parsedSlots.needsRepair || existingReviewSlots.some((s) => !partSet.has(s));
      const hasStatusMismatch = existingReviewSlots.length > 0 && row.advisor_binding_status !== "review_required";
      const hasUnreconciledSlot = parts.some((part) => {
        if (occupiedLinkSlots.has(part) || existingReviewSet.has(part)) return false;
        if (hasAnyNamesakeConflict(part)) return true;
        const uniqueId = uniqueActiveByName.get(part);
        return Boolean(uniqueId && !linkUserIds.has(uniqueId));
      });

      if (
        hasStaleLinkSlot ||
        hasClearedAdvisor ||
        hasUnlinkedLegacyUser ||
        hasSingleLinkLegacyMismatch ||
        hasStaleReviewSlot ||
        hasStatusMismatch ||
        hasUnreconciledSlot
      ) {
        driftedRows.push({ row, parts, partSet, links, linkUserIds, existingReviewSlots });
      }
    }
    if (!driftedRows.length) {
      database.exec("COMMIT");
      return;
    }

    const deleteLinks = database.prepare("DELETE FROM attendance_roster_advisors WHERE roster_id = ?");
    const insertLink = database.prepare(
      "INSERT OR IGNORE INTO attendance_roster_advisors (roster_id, advisor_user_id, bound_advisor_name, binding_source) VALUES (?, ?, ?, ?)"
    );
    const updateRoster = database.prepare(
      "UPDATE attendance_roster SET advisor_user_id = ?, advisor_binding_status = ?, advisor_review_slots = ?, row_version = row_version + 1 WHERE id = ?"
    );

    const canKeepExistingLink = (link, partSet, reviewSlots) => {
      const slotName = link.bound_advisor_name || "";
      if (!slotName || !partSet.has(slotName) || reviewSlots.has(slotName)) return false;
      if (!userById.has(link.advisor_user_id)) return false;
      const source = link.binding_source === "explicit" ? "explicit" : "auto";
      if (source !== "explicit" && hasAnyNamesakeConflict(slotName)) return false;
      return true;
    };

    for (const { row, parts, partSet, links, linkUserIds, existingReviewSlots } of driftedRows) {
      const boundEntries = new Map(); // userId -> { boundName, source }
      const occupiedSlots = new Set();
      const reviewSlots = new Set(existingReviewSlots.filter((slot) => partSet.has(slot)));
      let bindingStatus = "normal";
      let reviewSlotsJson = "";
      let nextLegacyId = null;

      if (parts.length === 0) {
        nextLegacyId = null;
        bindingStatus = row.advisor_user_id ? "review_required" : "normal";
        reviewSlotsJson = "";
      } else if (row.advisor_user_id) {
        const explicitUser = userById.get(row.advisor_user_id);
        const existingVerifiedPrimary = links.find(
          (l) => l.advisor_user_id === row.advisor_user_id && canKeepExistingLink(l, partSet, reviewSlots)
        );
        if (existingVerifiedPrimary && explicitUser) {
          const primarySource = existingVerifiedPrimary.binding_source === "explicit" ? "explicit" : "auto";
          boundEntries.set(existingVerifiedPrimary.advisor_user_id, {
            boundName: existingVerifiedPrimary.bound_advisor_name,
            source: primarySource
          });
          occupiedSlots.add(existingVerifiedPrimary.bound_advisor_name);
          for (const prev of links) {
            if (!canKeepExistingLink(prev, partSet, reviewSlots)) continue;
            if (occupiedSlots.has(prev.bound_advisor_name)) continue;
            boundEntries.set(prev.advisor_user_id, {
              boundName: prev.bound_advisor_name,
              source: prev.binding_source === "explicit" ? "explicit" : "auto"
            });
            occupiedSlots.add(prev.bound_advisor_name);
          }
          for (const part of parts) {
            if (occupiedSlots.has(part) || reviewSlots.has(part)) continue;
            const uniqueId = uniqueActiveByName.get(part);
            if (uniqueId && !boundEntries.has(uniqueId)) {
              boundEntries.set(uniqueId, { boundName: part, source: "auto" });
              occupiedSlots.add(part);
            } else if (hasAnyNamesakeConflict(part)) {
              reviewSlots.add(part);
            }
          }
          const remainingReview = [...reviewSlots];
          if (remainingReview.length) {
            bindingStatus = "review_required";
            reviewSlotsJson = JSON.stringify(remainingReview);
          }
          nextLegacyId = existingVerifiedPrimary.advisor_user_id;
        } else {
          const isNewUnlinkedId = !linkUserIds.has(row.advisor_user_id);
          const matchesName = explicitUser && parts.includes(explicitUser.display_name);
          const isJointExplicit = parts.length > 1;
          const explicitWasRenamed = Boolean(explicitUser && renamedUserIds.has(explicitUser.id));
          const hasNamesakeConflict = Boolean(explicitUser && hasAnyNamesakeConflict(explicitUser.display_name));
          const conflictsWithExistingOwner = Boolean(
            explicitUser &&
            links.some((l) => l.bound_advisor_name === explicitUser.display_name && l.advisor_user_id !== explicitUser.id)
          );
          const conflictsWithQuarantine = Boolean(explicitUser && reviewSlots.has(explicitUser.display_name));
          const prevOwnLink = links.find((l) => l.advisor_user_id === row.advisor_user_id);
          const isUnconfirmedAutoNamesake = Boolean(
            hasNamesakeConflict && (!prevOwnLink || prevOwnLink.binding_source !== "explicit")
          );
          if (
            matchesName &&
            !isJointExplicit &&
            !explicitWasRenamed &&
            !(isNewUnlinkedId && hasNamesakeConflict) &&
            !isUnconfirmedAutoNamesake &&
            !conflictsWithExistingOwner &&
            !conflictsWithQuarantine
          ) {
            boundEntries.set(explicitUser.id, {
              boundName: explicitUser.display_name,
              source: prevOwnLink?.binding_source === "explicit" ? "explicit" : "auto"
            });
            occupiedSlots.add(explicitUser.display_name);
            nextLegacyId = explicitUser.id;
          } else {
            bindingStatus = "review_required";
            reviewSlotsJson = JSON.stringify(parts);
          }
        }
      } else {
        for (const prev of links) {
          if (!canKeepExistingLink(prev, partSet, reviewSlots)) continue;
          if (occupiedSlots.has(prev.bound_advisor_name)) continue;
          boundEntries.set(prev.advisor_user_id, {
            boundName: prev.bound_advisor_name,
            source: prev.binding_source === "explicit" ? "explicit" : "auto"
          });
          occupiedSlots.add(prev.bound_advisor_name);
        }
        for (const part of parts) {
          if (occupiedSlots.has(part) || reviewSlots.has(part)) continue;
          const uniqueId = uniqueActiveByName.get(part);
          if (uniqueId && !boundEntries.has(uniqueId)) {
            boundEntries.set(uniqueId, { boundName: part, source: "auto" });
            occupiedSlots.add(part);
          } else if (hasAnyNamesakeConflict(part)) {
            reviewSlots.add(part);
          }
        }
        const remainingReview = [...reviewSlots];
        if (remainingReview.length) {
          bindingStatus = "review_required";
          reviewSlotsJson = JSON.stringify(remainingReview);
        }
        nextLegacyId = boundEntries.size === 1 ? [...boundEntries.keys()][0] : null;
      }

      const currentLinkSig = links
        .map((l) => `${l.advisor_user_id}\0${l.bound_advisor_name || ""}\0${l.binding_source === "explicit" ? "explicit" : "auto"}`)
        .sort()
        .join("\n");
      const nextLinkSig = [...boundEntries.entries()]
        .map(([uid, info]) => `${uid}\0${info.boundName || ""}\0${info.source}`)
        .sort()
        .join("\n");
      const linksChanged = currentLinkSig !== nextLinkSig;
      const rowChanged =
        (row.advisor_user_id || null) !== (nextLegacyId || null) ||
        (row.advisor_binding_status || "normal") !== bindingStatus ||
        String(row.advisor_review_slots || "") !== reviewSlotsJson;

      if (linksChanged) {
        deleteLinks.run(row.id);
        for (const [uid, info] of boundEntries.entries()) {
          insertLink.run(row.id, uid, info.boundName, info.source);
        }
      }
      if (rowChanged) {
        updateRoster.run(nextLegacyId, bindingStatus, reviewSlotsJson, row.id);
      }
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function seedDatabase(database, { includeUsers = true } = {}) {
  const now = new Date().toISOString();

  database.exec("BEGIN IMMEDIATE");
  try {
    // Seed the built-in spaces only for a genuinely empty database. Once an
    // administrator has created or renamed a space, reopening the database
    // must not reintroduce stale defaults alongside the persisted data.
    const laboratoryCount = database.prepare("SELECT COUNT(*) AS count FROM laboratories").get().count;
    if (laboratoryCount === 0) {
      const insertLaboratory = database.prepare(`
        INSERT INTO laboratories (id, code, name, alias, sort_order, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      `);
      laboratorySeeds.forEach((laboratory, index) => {
        insertLaboratory.run(randomUUID(), laboratory.code, laboratory.name, laboratory.alias, index + 1, now, now);
      });
    }

    if (includeUsers) {
      const insertUser = database.prepare(`
        INSERT OR IGNORE INTO users (
          id, username, display_name, role, laboratory_id, password_hash, password_salt,
          must_change_password, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, 1, 1, ?, ?)
      `);
      for (const user of userSeeds) {
        const password = hashPassword(INITIAL_PASSWORD);
        insertUser.run(randomUUID(), user.username, user.displayName, user.role, password.hash, password.salt, now, now);
      }
    }

    database.prepare(`
      INSERT OR IGNORE INTO meeting_rooms (id, name, code, capacity, location, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `).run(randomUUID(), "3楼会议室", "MEETING-3F", 12, "3楼", now, now);

    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function seedDemoOperationsData(database) {
  const alreadySeeded = database.prepare("SELECT value FROM app_settings WHERE key = 'demo_operations_seeded'").get();
  const rosterAlreadySeeded = database.prepare("SELECT value FROM app_settings WHERE key = 'demo_roster_seeded'").get();
  if (alreadySeeded?.value === "1" && rosterAlreadySeeded?.value === "1") return;
  const hasImports = database.prepare("SELECT COUNT(*) AS count FROM attendance_imports").get().count > 0;
  const hasRoster = database.prepare("SELECT COUNT(*) AS count FROM attendance_roster").get().count > 0;
  const now = new Date();
  const nowIso = now.toISOString();

  function formatDayOffset(daysAgo) {
    const d = new Date(now.getTime() - daysAgo * 86_400_000);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(d);
    const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${map.year}-${map.month}-${map.day}`;
  }

  database.exec("BEGIN IMMEDIATE");
  try {
    if (!hasImports) {
      const importId = randomUUID();
      const sourceLabel = "主门禁 · 1号门";
      const demoMembers = [
        { no: "101", name: "示例成员01", days: [13, 12, 11, 10, 9, 7, 6, 5, 4, 3, 2, 1, 0], late: true },
        { no: "102", name: "示例成员02", days: [13, 12, 10, 9, 8, 6, 5, 4, 2, 1, 0], late: true },
        { no: "103", name: "示例成员03", days: [12, 11, 10, 8, 6, 5, 4, 3, 1, 0], late: false },
        { no: "104", name: "示例成员04", days: [13, 11, 9, 7, 6, 4, 3, 2, 0], late: false },
        { no: "105", name: "示例成员05", days: [12, 10, 9, 6, 5, 3, 2, 1], late: true },
        { no: "106", name: "示例成员06", days: [11, 9, 7, 5, 4, 2, 1, 0], late: false },
        { no: "107", name: "示例成员07", days: [10, 8, 6, 4, 2, 0], late: false },
        { no: "108", name: "示例成员08", days: [9, 6, 4, 3, 1], late: false }
      ];
      const events = [];
      let serial = 1;
      const addEvent = (daysAgo, clock, fields) => {
        const eventDate = formatDayOffset(daysAgo);
        const eventTime = `${eventDate} ${clock}`;
        const eventHour = Number(clock.slice(0, 2));
        const eventTs = Date.parse(`${eventDate}T${clock}+08:00`);
        events.push({
          id: randomUUID(),
          dedupeKey: `demo-${serial}`,
          employeeNo: fields.employeeNo || "",
          personName: fields.personName || "",
          cardNo: fields.cardNo || "",
          majorType: fields.majorType || "事件",
          minorType: fields.minorType || "人脸认证通过",
          category: fields.category || "attendance_pass",
          eventTime,
          eventDate,
          eventHour,
          eventTs,
          doorNo: fields.doorNo ?? "1",
          readerNo: fields.readerNo ?? "1",
          direction: fields.direction ?? "IN",
          attendanceState: fields.attendanceState || "未定义",
          serialNo: String(serial++)
        });
      };

      for (let d = 13; d >= 0; d -= 1) {
        demoMembers.forEach((member, idx) => {
          if (!member.days.includes(d)) return;
          const morningMin = String(15 + ((d * 7 + idx * 11) % 42)).padStart(2, "0");
          const morningHour = idx % 3 === 0 ? "08" : "09";
          addEvent(d, `${morningHour}:${morningMin}:12`, { employeeNo: member.no, personName: member.name, attendanceState: "上班" });
          // Simulate Hikvision rapid 2-second burst punch to showcase automatic 60s deduplication.
          if ((d + idx) % 3 === 0) {
            addEvent(d, `${morningHour}:${morningMin}:14`, { employeeNo: member.no, personName: member.name, attendanceState: "上班" });
          }
          if ((d + idx) % 2 === 0) {
            const noonMin = String(10 + ((d * 5 + idx * 13) % 45)).padStart(2, "0");
            addEvent(d, `13:${noonMin}:08`, { employeeNo: member.no, personName: member.name, attendanceState: "上班" });
          }
          const leaveHour = member.late && (d + idx) % 2 === 0 ? (idx === 0 && d % 4 === 0 ? "23" : "21") : "18";
          const leaveMin = String(10 + ((d * 9 + idx * 7) % 46)).padStart(2, "0");
          addEvent(d, `${leaveHour}:${leaveMin}:26`, { employeeNo: member.no, personName: member.name, attendanceState: "下班" });
        });

        // Exit button and unbound card passes
        addEvent(d, "12:18:04", { minorType: "开门按钮按下", category: "exit_button", readerNo: "", direction: "" });
        addEvent(d, "17:52:30", { minorType: "开门按钮按下", category: "exit_button", readerNo: "", direction: "" });
        if (d % 2 === 0) {
          addEvent(d, "14:22:15", { cardNo: "DEMO-CARD-0001", minorType: "合法卡认证通过", category: "card_pass" });
        }
        if (d % 3 === 0) {
          addEvent(d, "16:08:40", { minorType: "人脸认证失败", category: "auth_fail" });
        }
        if (d === 12 || d === 5 || d === 1) {
          addEvent(d, "03:20:10", { majorType: "异常", minorType: "网络断开", category: "device_alert", doorNo: "", readerNo: "", direction: "" });
          addEvent(d, "03:20:32", { majorType: "异常", minorType: "网络恢复", category: "device_alert", doorNo: "", readerNo: "", direction: "" });
        }
        if (d === 8) {
          addEvent(d, "10:15:00", { majorType: "报警", minorType: "设备防拆报警", category: "device_alert", doorNo: "", readerNo: "", direction: "" });
        }
      }
      // Include two fictional test-account entries to showcase the "exclude test account" switch.
      addEvent(12, "12:48:17", { employeeNo: "1", personName: "测试", attendanceState: "未定义" });
      addEvent(12, "13:05:51", { employeeNo: "1", personName: "测试", attendanceState: "上班" });

      const dateFrom = formatDayOffset(13);
      const dateTo = formatDayOffset(0);
      database.prepare(`
        INSERT INTO attendance_imports (
          id, file_name, sheet_name, source_label, total_rows, inserted_rows, duplicate_rows, skipped_rows,
          date_from, date_to, uploaded_by_user_id, uploaded_by_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, NULL, ?, ?)
      `).run(importId, "示例门禁考勤数据_近14天.xlsx", "事件列表", sourceLabel, events.length, events.length, dateFrom, dateTo, "本地演示数据", nowIso);

      const insertEvent = database.prepare(`
        INSERT OR IGNORE INTO attendance_events (
          id, import_id, source_label, dedupe_key, employee_no, person_name, card_no,
          major_type, minor_type, category, event_time, event_date, event_hour, event_ts,
          remote_host, door_no, reader_no, direction, attendance_state, serial_no, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)
      `);
      for (const item of events) {
        insertEvent.run(
          item.id, importId, sourceLabel, item.dedupeKey, item.employeeNo, item.personName, item.cardNo,
          item.majorType, item.minorType, item.category, item.eventTime, item.eventDate, item.eventHour, item.eventTs,
          item.doorNo, item.readerNo, item.direction, item.attendanceState, item.serialNo, nowIso
        );
      }
    }

    if (!hasRoster && rosterAlreadySeeded?.value !== "1") {
      const demoRoster = [
        { name: "示例成员01", studentNo: "DEMO101", employeeNo: "101", advisor: "示例导师甲", level: "博士" },
        { name: "示例成员02", studentNo: "DEMO102", employeeNo: "102", advisor: "示例导师甲", level: "硕士" },
        { name: "示例成员03", studentNo: "DEMO103", employeeNo: "103", advisor: "示例导师甲", level: "硕士" },
        { name: "示例成员04", studentNo: "DEMO104", employeeNo: "104", advisor: "示例导师甲", level: "博士" },
        { name: "示例成员09", studentNo: "DEMO105", employeeNo: "109", advisor: "示例导师甲", level: "硕士" },
        { name: "示例成员05", studentNo: "DEMO106", employeeNo: "105", advisor: "示例导师乙", level: "硕士" },
        { name: "示例成员06", studentNo: "DEMO107", employeeNo: "106", advisor: "示例导师乙", level: "博士" },
        { name: "示例成员07", studentNo: "DEMO108", employeeNo: "107", advisor: "示例导师乙", level: "硕士" },
        { name: "示例成员08", studentNo: "DEMO109", employeeNo: "108", advisor: "示例导师乙", level: "硕士" },
        { name: "示例成员10", studentNo: "DEMO110", employeeNo: "110", advisor: "示例导师乙", level: "博士" }
      ];
      const insertRoster = database.prepare(`
        INSERT INTO attendance_roster (
          id, student_name, student_no, employee_no, advisor_name, advisor_user_id,
          degree_level, is_active, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, 1, '本地演示示例名单', ?, ?)
      `);
      for (const item of demoRoster) {
        insertRoster.run(randomUUID(), item.name, item.studentNo, item.employeeNo, item.advisor, item.level, nowIso, nowIso);
      }
    }

    database.prepare("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('demo_operations_seeded', '1', ?)").run(nowIso);
    database.prepare("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('demo_roster_seeded', '1', ?)").run(nowIso);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
