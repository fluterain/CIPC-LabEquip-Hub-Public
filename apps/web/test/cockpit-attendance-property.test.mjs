import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

test("cockpit, attendance, and equipment-booking views are wired for all roles", () => {
  for (const [view, id] of [["cockpit", "cockpit-view"], ["attendance", "attendance-view"], ["equipment-booking", "equipment-booking-view"]]) {
    assert.match(html, new RegExp(`data-view="${view}"`));
    assert.match(html, new RegExp(`id="${id}"`));
    for (const role of ["developer", "admin", "member"]) {
      assert.match(app, new RegExp(`${role}:\\s*\\{[^}]*views:\\s*\\[[^\\]]*"${view}"`));
    }
  }
  assert.doesNotMatch(html, /id="property-view"/);
  assert.doesNotMatch(html, /id="facility-modal"/);
  assert.doesNotMatch(html, /id="cockpit-open-import"/);
  assert.match(html, /最新 7 天/);
  assert.match(html, /最新 30 天/);
  assert.match(app, /function renderCockpit\(\)/);
  assert.match(app, /function renderAttendance\(\)/);
  assert.match(app, /function renderEquipmentBooking\(\)/);
  assert.match(css, /\.cockpit-stage\s*\{/);
  assert.match(css, /body\.cockpit-fullscreen \.sidebar/);
  assert.match(css, /\.dual-upload-grid\s*\{/);
  assert.match(css, /\.compact-date\s*\{\s*display:\s*inline-flex;\s*align-items:\s*center;/);
});

test("attendance dual-door import and role-scoped controls preserve accessible contracts", () => {
  for (const modalId of ["attendance-import-modal", "roster-modal", "roster-import-modal"]) {
    assert.match(html, new RegExp(`id="${modalId}"[^>]+aria-hidden="true"[^>]+inert`));
  }
  assert.match(html, /id="attendance-import-title">导入门禁记录</);
  assert.match(html, /id="attendance-import-file-3f"/);
  assert.match(html, /id="attendance-import-file-4f"/);
  assert.match(html, /3楼门禁/);
  assert.match(html, /4楼门禁/);
  assert.match(html, /class="[^"]*manager-only[^"]*" id="open-roster-import"/);
  assert.match(html, /class="[^"]*manager-only[^"]*" id="open-attendance-import"/);
  assert.match(html, /class="[^"]*manager-only[^"]*" id="attendance-tabs-switch"/);
  assert.match(html, /id="att-member-unbound-banner"/);
  assert.match(html, /data-cockpit-theme="light"/);
  assert.match(html, /data-cockpit-theme="dark"/);
  assert.match(html, /data-attendance-tab="report"/);
  assert.match(html, /data-attendance-tab="advisor"/);
  assert.match(html, /id="att-advisor-chips"/);
  assert.match(html, /id="att-report-months-host"/);
  assert.match(html, /id="att-report-advisor"/);
  assert.doesNotMatch(html, /部重实验室运行态势驾驶舱/);
  assert.match(app, /#attendance-search"\)\?\.addEventListener\("input", debounce/);
  assert.match(app, /#equipment-booking-search"\)\?\.addEventListener\("input", debounce/);
  assert.match(app, /apiRequest\("\/attendance\/import"/);
  assert.match(app, /apiRequest\(`\/attendance\/report/);
});
