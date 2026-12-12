import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync('static/focus_workspace.js','utf8');
const scope = { window: {} };
vm.runInNewContext(source, scope, { filename: 'focus_workspace.js' });
const { createFocusWorkspaceController } = scope.window.MCBEFocusWorkspaceFactory;

class Element {
  constructor() {
    this.listeners = {};
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.value = "";
  }
  addEventListener(type, cb) { (this.listeners[type] ||= []).push(cb); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key]; }
  dispatch(type, data) { for (const cb of this.listeners[type] || []) cb({ target: this, ...data }); }
  focus() { this.focused = true; }
  contains(node) { return node === this; }
}

function workspace() {
  const nodes = {};
  for (const id of [
    "playersList", "playerManagerSearch", "playerManagerCount", "playerManagerSearchEmpty",
    "playerSummaryName", "statHealth", "statFoodLevel", "statXpLevel", "focusSummaryPlayerName",
    "focusVitalHealth", "focusVitalFood", "focusVitalXp", "serverStatusBadge", "statusStackButton",
    "focusServerStatusText", "focusServerStatusHint", "focusSettingsToggle", "focusSettingsPanel",
    "focusSettingsMenu", "focusServerStatusPanel", "languageSelect",
  ]) nodes[id] = new Element();
  nodes.focusSettingsPanel.hidden = nodes.focusServerStatusPanel.hidden = true;
  const rows = ["Steve", "Alex"].map((name, i) => ({
    style: {}, dataset: { playerKey: "key-" + i }, querySelector: () => ({ textContent: name }),
  }));
  nodes.playersList.querySelectorAll = () => rows;
  const doc = new Element();
  doc.body = { classList: new Set() };
  doc.body.classList.contains = doc.body.classList.has;
  doc.getElementById = id => nodes[id];
  const translations = JSON.parse(fs.readFileSync("static/i18n/en.json", "utf8"));
  const win = { t: key => nodes.languageSelect.value === "en" ? translations[key] : key };
  const controller = createFocusWorkspaceController({ doc, win, observerFactory: () => ({ observe() {} }) });
  controller.wire();
  return { ...nodes, doc, rows, controller };
}

test("the player manager filters names and keys and reports empty searches", () => {
  const h = workspace();
  for (const [query, visible] of [["aL", 1], ["KEY-0", 0], ["missing", -1]]) {
    h.playerManagerSearch.value = query;
    h.playerManagerSearch.dispatch("input");
    assert.equal(h.rows.findIndex(row => row.style.display !== "none"), visible);
    assert.equal(h.playerManagerSearchEmpty.hidden, visible >= 0);
    assert.equal(h.playerManagerCount.textContent, (visible >= 0 ? 1 : 0) + " / 2");
  }
  h.playerManagerSearch.value = "";
  h.controller.sync();
  assert.equal(h.playerManagerCount.textContent, "2 / 2");
});

test("the idle inspector masks stale form data and updates from current values", () => {
  const h = workspace();
  h.statHealth.value = "18.5";
  h.statXpLevel.value = "9";
  h.statFoodLevel.value = "invalid";
  h.playerSummaryName.textContent = "Player A";
  h.controller.updateFacts();
  assert.equal(h.focusVitalHealth.textContent, "—");
  h.doc.body.classList.add("app-player-loaded");
  h.controller.sync();
  assert.equal(h.focusSummaryPlayerName.textContent, "Player A");
  assert.equal(h.focusVitalHealth.textContent, "18.5");
  assert.equal(h.focusVitalXp.textContent, "9");
  assert.equal(h.focusVitalFood.textContent, "—");
  h.statHealth.value = "17";
  h.doc.dispatch("input", { target: { id: "statHealth" } });
  assert.equal(h.focusVitalHealth.textContent, "17");
});

test("settings are wired once and Escape or an outside click closes the menu", () => {
  const h = workspace();
  h.controller.wire();
  h.focusSettingsToggle.dispatch("click");
  assert.equal(h.focusSettingsPanel.hidden, false);
  h.doc.dispatch("keydown", { key: "Escape" });
  assert.equal(h.focusSettingsToggle.focused, true);
  assert.equal(h.focusSettingsToggle.getAttribute("aria-expanded"), "false");
  h.focusSettingsToggle.dispatch("click");
  h.doc.dispatch("click");
  assert.equal(h.focusSettingsPanel.hidden, true);
});

test("confirmation, blocking and a failed check remain distinguishable in both languages", () => {
  const h = workspace();
  const badge = h.serverStatusBadge;
  badge.textContent = "Server: unbekannt";
  badge.title = "Hinweis";
  badge.classList = { contains: name => name === "blocked" };
  for (const locale of ["de", "en"]) {
    h.languageSelect.value = locale;
    badge.dataset.confirmBeforeWrite = "false";
    h.controller.updateFocusStatusLabels();
    assert.equal(badge.dataset.focusLabel, locale === "de" ? "Schreiben gesperrt" : "Writing locked");
    badge.dataset.confirmBeforeWrite = "true";
    h.doc.body.classList.delete("app-world-loaded");
    h.controller.updateFocusStatusLabels();
    assert.equal(badge.dataset.focusLabel, locale === "de" ? "Server ungeprüft" : "Server unverified");
    h.doc.body.classList.add("app-world-loaded");
    h.controller.updateFocusStatusLabels();
    assert.equal(badge.dataset.focusLabel, locale === "de" ? "Bestätigung nötig" : "Confirmation required");
    assert.equal(h.focusServerStatusText.textContent, badge.textContent);
    assert.equal(h.focusServerStatusHint.textContent, badge.title);
    assert.equal(badge.getAttribute("role"), "button");
  }
  badge.classList = { contains: name => name === "status-check-failed" };
  h.controller.updateFocusStatusLabels();
  assert.equal(badge.dataset.focusLabel, "Check failed");
});
