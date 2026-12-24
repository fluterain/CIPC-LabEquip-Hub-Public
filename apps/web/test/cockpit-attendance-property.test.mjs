import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

test("cockpit and attendance views are wired for all roles", () => {
  for (const [view, id] of [["cockpit", "cockpit-view"], ["attendance", "attendance-view"]]) {
    assert.match(html, new RegExp(`data-view="${view}"`));
    assert.match(html, new RegExp(`id="${id}"`));
    for (const role of ["developer", "admin", "member"]) {
      assert.match(app, new RegExp(`${role}:\\s*\\{[^}]*views:\\s*\\[[^\\]]*"${view}"`));
    }
  }
  assert.doesNotMatch(html, /id="property-view"/);
  assert.doesNotMatch(html, /id="facility-modal"/);
  assert.match(app, /function renderCockpit\(\)/);
  assert.match(app, /function renderAttendance\(\)/);
  assert.match(css, /\.cockpit-stage\s*\{/);
  assert.match(css, /body\.cockpit-fullscreen \.sidebar/);
});

test("attendance import and roster modals preserve accessible dialog contracts", () => {
  for (const modalId of ["attendance-import-modal", "roster-modal", "roster-import-modal"]) {
    assert.match(html, new RegExp(`id="${modalId}"[^>]+aria-hidden="true"[^>]+inert`));
  }
  assert.match(html, /data-cockpit-theme="light"/);
  assert.match(html, /data-cockpit-theme="dark"/);
  assert.match(html, /data-attendance-tab="report"/);
  assert.match(html, /data-attendance-tab="advisor"/);
  assert.match(html, /id="att-advisor-chips"/);
  assert.match(html, /id="att-report-months-host"/);
  assert.match(html, /id="att-report-advisor"/);
  assert.doesNotMatch(html, /部重实验室运行态势驾驶舱/);
  assert.match(app, /#attendance-search"\)\?\.addEventListener\("input", debounce/);
  assert.match(app, /apiRequest\("\/attendance\/import"/);
  assert.match(app, /apiRequest\(`\/attendance\/report/);
});
