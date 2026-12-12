import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function workspace(width = 1366) {
  const elements = {};
  for (const id of ["layoutCurrentPlayer", "layoutCurrentWorld", "layoutSaveStatus", "worldName", "playerSummaryName", "detailEditorPanel", "multiSelectPanel"]) {
    elements[id] = {
      style: { display: "none" }, textContent: "", scrolls: 0,
      scrollIntoView() { this.scrolls++; }, parentElement: { scrollTop: 150 },
    };
  }
  const body = { classList: { contains: () => false }, dataset: { workflowView: "inventory" } };
  const doc = { body, getElementById: id => elements[id] };
  const frames = [];
  const win = {
    requestAnimationFrame: cb => frames.push(cb), innerWidth: width,
    t: (key, params) => key === "Welt auswählen" ? "Select world" : key.replace("{count}", params?.count),
    get localStorage() { throw new Error("Layout no longer depends on storage"); },
  };
  class Observer {
    constructor(cb) { this.cb = cb; }
    observe(el) { el.changed = this.cb; }
  }
  const source = readFileSync(new URL("../../static/layout_controller.js", import.meta.url), "utf8");
  vm.runInNewContext(source, { window: win, MutationObserver: Observer });
  win.MCBELayoutController.init(doc, win);
  return { body, ...elements, flush: () => frames.splice(0).forEach(cb => cb()) };
}

test("unloaded labels use translations and loaded names stay literal, even if they match a translation key", () => {
  const h = workspace();
  assert.equal(h.layoutCurrentWorld.textContent, "Select world");
  h.worldName.textContent = "Welt auswählen";
  h.playerSummaryName.textContent = "Alex";
  h.body.classList.contains = name => ["app-world-loaded", "app-player-loaded"].includes(name);
  h.worldName.changed();
  assert.equal(h.layoutCurrentWorld.textContent, "Welt auswählen");
  assert.equal(h.layoutCurrentPlayer.textContent, "Alex");
  h.body.classList.contains = () => false;
  h.body.changed();
  assert.equal(h.layoutCurrentPlayer.textContent, "Spieler auswählen");
});

test("pending player stats keep the accepted change count visible", () => {
  const h = workspace();
  assert.equal(h.layoutSaveStatus.textContent, "Keine Änderungen");
  h.body.classList.contains = cls => cls === "app-dirty";
  for (const [count, status] of [[0, "Ungespeicherte Änderungen"], [1, "1 Änderung"], [3, "3 Änderungen"]]) {
    h.body.dataset.changeCount = String(count);
    h.body.changed();
    assert.equal(h.layoutSaveStatus.textContent, status);
  }
  h.body.classList.contains = cls => ["app-dirty", "app-player-loaded"].includes(cls);
  h.body.dataset.statsDraftPending = "true";
  h.body.changed();
  assert.equal(h.layoutSaveStatus.textContent, "3 Änderungen · Spielerwerte offen");
  h.body.dataset.slotDraftPending = "true";
  h.body.changed();
  assert.equal(h.layoutSaveStatus.textContent, "Eingaben offen");
});

for (const width of [390, 1180, 1181, 1440]) {
  test("opening an inspector scrolls only its own surface at " + width, () => {
    const h = workspace(width);
    for (const panel of [h.detailEditorPanel, h.multiSelectPanel]) {
      panel.style.display = "flex";
      panel.changed();
      h.flush();
      panel.changed();
      h.flush();
      assert.equal(panel.scrolls, width <= 1180 ? 1 : 0);
      assert.equal(panel.parentElement.scrollTop, width <= 1180 ? 150 : 0);
    }
  });
}

test("a scheduled scroll is cancelled if the panel or the inventory has closed", () => {
  for (const leaveView of [true, false]) {
    const h = workspace(390);
    const panel = h.detailEditorPanel;
    panel.style.display = "flex";
    panel.changed();
    if (leaveView) h.body.dataset.workflowView = "world";
    else { panel.style.display = "none"; panel.changed(); }
    h.flush();
    assert.equal(panel.scrolls, 0);
  }
});
