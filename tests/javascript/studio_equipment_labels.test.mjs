import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const template = readFileSync(new URL('../../templates/index.html', import.meta.url), 'utf8');
const english = JSON.parse(readFileSync(new URL('../../static/i18n/en.json', import.meta.url), 'utf8'));

const slots = [
  ['103', 'Helm'],
  ['102', 'Brust'],
  ['101', 'Beine'],
  ['100', 'Füße'],
  ['-106', 'Nebenhand'],
];

test('each equipment slot has a translated caption', () => {
  for (const [id, label] of slots) {
    const slot = template.match(new RegExp(`<div class="inventory-slot (?:armor|offhand)-slot" data-slot="${id}"[^>]*>([\\s\\S]*?)<\\/div>\\s*<span class="studio-equipment-label" aria-hidden="true">\\{\\{ t\\("${label}"\\) \\}\\}<\\/span>`));
    assert.ok(slot, `Missing translated label for equipment slot ${id}`);
    assert.ok(english[label], `English translation missing: ${label}`);
  }
});
