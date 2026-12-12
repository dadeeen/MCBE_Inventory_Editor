import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const template = readFileSync(new URL('../../templates/index.html', import.meta.url), 'utf8');

const count = (text, pattern) => [...text.matchAll(pattern)].length;

test('context selectors and global save action have one instance in logical tab order', () => {
  assert.equal(count(template, /id="layoutCurrentWorld"/g), 1);
  assert.equal(count(template, /id="layoutCurrentPlayer"/g), 1);
  assert.equal(count(template, /id="layoutSaveAction"/g), 1);
  assert.equal(count(template, /class="layout-context-bar"/g), 1);
  assert.equal(count(template, /class="app-section-nav app-workflow-nav"/g), 1);
  assert.ok(template.indexOf('id="layoutCurrentPlayer"') < template.indexOf('<nav'));
  assert.ok(template.indexOf('</nav>') < template.indexOf('id="layoutSaveAction"'));
  for (const view of ["world", "player", "save"]) {
    assert.equal(count(template, new RegExp('data-workflow-view="' + view + '"', 'g')), 1);
  }
  assert.doesNotMatch(template, /id="layoutSelect"|option value="minecraft"/);
});

test('visible navigation has no redundant grouping headings', () => {
  assert.doesNotMatch(template, />\s*\{\{ t\("(Kontext|Bearbeiten|Verwalten|Optional)"\) \}\}\s*</);
  assert.match(template, /class="layout-context-name">\{\{ t\("Welt"\) \}\}/);
  assert.match(template, /class="layout-context-name">\{\{ t\("Spieler"\) \}\}/);
  assert.match(template, /data-workflow-view="inventory"/);
  assert.match(template, /data-workflow-view="player-edit"/);
  assert.match(template, /data-workflow-view="mounts"/);
});

test('studio places the load action before the scrolling list in reading order', () => {
  assert.match(template, /id="selectedWorldBar"[\s\S]*?id="btnLoad"[\s\S]*?id="worldList"[\s\S]*?id="btnScanPaths"/);
});
