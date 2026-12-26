import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync("static/world_status_view.js", "utf8");
const template = fs.readFileSync("templates/index.html", "utf8");
const english = JSON.parse(fs.readFileSync("static/i18n/en.json", "utf8"));

function viewForLanguage(language) {
  const t = (text) => language === "en" ? english[text] ?? text : text;
  const context = { window: { t } };
  vm.runInNewContext(source, context, { filename: "static/world_status_view.js" });
  return context.window.MCBEWorldStatusView;
}

function nodes() {
  const bar = {
    style: { display: "none" },
    classes: new Set(["is-empty"]),
  };
  bar.classList = {
    toggle(value, enabled) {
      if (enabled) bar.classes.add(value);
      else bar.classes.delete(value);
    },
  };
  return {
    bar,
    kicker: { textContent: "" },
    name: { textContent: "" },
    path: { textContent: "", title: "" },
    safetyNote: { textContent: "old", style: { display: "inline-flex" } },
    loadButton: { disabled: false },
    copyButton: { disabled: false },
    openButton: { disabled: false, title: "" },
  };
}

test("Studio has a localized, non-interactive selection placeholder from first render", () => {
  assert.match(template, /class="selected-world-bar is-empty" id="selectedWorldBar"/);
  assert.match(template, /id="selectedWorldName"[^>]*>\{\{ t\("Keine Welt ausgewählt"\) \}\}/);
  assert.match(template, /id="selectedWorldPath"[^>]*>\{\{ t\("Wähle unten eine Welt aus, um sie zu laden\."\) \}\}/);
  assert.match(template, /id="btnLoad"[^>]*disabled/);
  assert.match(template, /id="btnCopySelectedWorldPath"[^>]*disabled/);
  assert.match(template, /id="btnOpenSelectedWorld"[^>]*disabled/);
});

test("world groups always show folders and keep the loaded row separate from selection", () => {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync("static/world_cards_view.js", "utf8"), context);
  const worlds = [
    { name: "Survival", folder: "Survival", path: "/a/Survival", source: "A" },
    { name: "Build", folder: "Build", path: "/b/Build", source: "B" },
    { name: "Build", folder: "Copy & Test", path: "/b/copy", source: "B" },
  ];
  const options = {
    sourceLabelForWorld: world => world.source,
    loadedWorldPath: worlds[0].path,
    selectedPath: worlds[1].path,
  };
  const { worldCardsHtml } = context.window.MCBEWorldCardsView;
  const [first, second] = worldCardsHtml(worlds, options).split("</section>");
  assert.match(first, /world-folder-heading">Ordner/);
  assert.match(first, /<code>Survival<\/code>/);
  assert.doesNotMatch(first, /Ausgewählt/);
  assert.match(first, /aria-selected="false".*aria-label="Survival · Geladen"/);
  assert.match(first, /world-card-loaded">Geladen/);
  assert.match(second, /world-folder-heading">Ordner/);
  assert.match(second, /<code>Build<\/code>/);
  assert.match(second, /aria-label="Build · \/b\/Build"/);
  assert.match(second, /<code>Copy &amp; Test<\/code>/);
  assert.match(second, /world-card-action">Ausgewählt/);
  assert.doesNotMatch(second, /Geladen/);
  const mixed = worldCardsHtml(worlds.slice(0, 2), { ...options, groupBySource: false });
  assert.match(mixed, /world-source-heading">Quelle/);
  assert.match(mixed, /world-folder-heading">Ordner/);
  assert.match(mixed, /<code>Survival<\/code>/);
  assert.match(mixed, /<code>Build<\/code>/);
});

for (const language of ["de", "en"]) {
  test(`World selection updates content, state and actions without replacing nodes (${language})`, () => {
    const view = viewForLanguage(language);
    const ui = nodes();
    const empty = view.selectedWorldBarModel({selectedWorld: null});
    assert.equal(empty.visible, false);
    assert.equal(empty.loadDisabled, true);
    assert.equal(empty.copyDisabled, true);
    assert.equal(empty.openDisabled, true);
    assert.equal(empty.name, language === "de" ? "Keine Welt ausgewählt" : "No world selected");
    assert.equal(empty.pathText, language === "de" ? "Wähle unten eine Welt aus, um sie zu laden." : "Select a world below to load it.");
    assert.equal(view.applySelectedWorldBarModel(ui, empty), false);
    assert.equal(ui.bar.classes.has("is-empty"), true);
    assert.equal(ui.loadButton.disabled, true);
    assert.equal(ui.copyButton.disabled, true);
    assert.equal(ui.openButton.disabled, true);
    assert.equal(ui.kicker.textContent, language === "de" ? "Welt auswählen" : "Choose world");
    const selected = view.selectedWorldBarModel({selectedWorld: {name: "Survival", folder: "world123", path: "C:/world123"}});
    assert.equal(view.applySelectedWorldBarModel(ui, selected), true);
    assert.equal(ui.bar.classes.has("is-empty"), false);
    assert.equal(ui.loadButton.disabled, false);
    assert.equal(ui.copyButton.disabled, false);
    assert.equal(ui.openButton.disabled, false);
    assert.equal(ui.name.textContent, "Survival");
    assert.equal(ui.path.textContent, (language === "de" ? "Suchergebnis" : "Search result") + " · world123");
    assert.equal(ui.kicker.textContent, language === "de" ? "Ausgewählt" : "Selected");
    const docker = view.selectedWorldBarModel({selectedWorld: {name: "Survival", path: "/srv/world123"}, isDocker: true});
    view.applySelectedWorldBarModel(ui, docker);
    assert.equal(ui.loadButton.disabled, false);
    assert.equal(ui.openButton.disabled, true);
    view.applySelectedWorldBarModel(ui, empty);
    assert.equal(ui.bar.classes.has("is-empty"), true);
    assert.equal(ui.loadButton.disabled, true);
    assert.equal(ui.copyButton.disabled, true);
    assert.equal(ui.openButton.disabled, true);
    assert.equal(ui.name.textContent, empty.name);
    assert.equal(ui.safetyNote.textContent, "");
  });
}
