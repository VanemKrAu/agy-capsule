import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { INPUT_PET_CSS, PET_SPRITE_SVG, PET_STATES, SPRITE, buildPetView, createPetImageStore, petSignature } from '../agy-capsule/sidecars/agy_capsule/input_pet.mjs';
import { createPresentation } from '../agy-capsule/sidecars/agy_capsule/ui.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../agy-capsule/sidecars/agy_capsule/settings.mjs';
import { buildRuntimeBundle } from '../agy-capsule/sidecars/agy_capsule/deck_injector.mjs';

const presentation = createPresentation();

test('input pet is off by default and its settings are validated', () => {
  assert.equal(DEFAULT_SETTINGS.inputPet, false);
  const next = normalizeSettings({ inputPet: true, inputPetKind: 'dragon', inputPetSize: 300, inputPetImages: ['done', 'nope', 'idle'] });
  assert.deepEqual([next.inputPet, next.inputPetKind, next.inputPetSize, next.inputPetImages], [true, 'sprite', 64, ['idle', 'done']]);
});

test('pet view words every mood and only lists pictures in custom mode', () => {
  const images = { idle: { key: 'a', dataUrl: 'data:image/png;base64,AA' } };
  const sprite = buildPetView({ prefs: { ...DEFAULT_SETTINGS, language: 'zh-CN' }, presentation, images });
  assert.equal(sprite.kind, 'sprite');
  assert.deepEqual(sprite.images, {});
  assert.deepEqual(Object.keys(sprite.labels), PET_STATES);
  assert.equal(sprite.labels.done, '完成啦！');
  const custom = buildPetView({ prefs: { ...DEFAULT_SETTINGS, inputPetKind: 'custom' }, presentation, images });
  assert.deepEqual(custom.images, { idle: 'a' });
  assert.notEqual(petSignature(sprite), petSignature(custom));
});

test('pixel sprite has every mood layer and fits its grid', () => {
  for (const layer of ['open', 'happy', 'shut', 'half', 'mouth', 'frown', 'zz', 'heart', 'spark', 'drop', 'hands']) {
    assert.ok(PET_SPRITE_SVG.includes(`class="${layer}"`), layer);
  }
  assert.ok(SPRITE.edge > 0 && SPRITE.edge < SPRITE.height);
});

test('pet pictures are stored per state and listed back', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pet-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createPetImageStore(dir);
  const gif = 'data:image/gif;base64,' + Buffer.from('GIF89a' + '\0'.repeat(10), 'latin1').toString('base64');
  assert.deepEqual(store.save('running', gif), { ok: true });
  assert.deepEqual(store.save('party', gif), { error: 'state' });
  assert.deepEqual(store.present(), ['running']);
  assert.deepEqual(readdirSync(dir), ['pet-running.gif']);
  store.remove('running');
  assert.deepEqual(store.present(), []);
});

test('runtime bundle carries the input pet', () => {
  const { code } = buildRuntimeBundle(1);
  assert.ok(code.includes('createInputPetRuntime') && code.includes('applyInputPet'));
  assert.match(INPUT_PET_CSS, /:host\{[^}]*z-index:0\b/, 'input pet stays at z-index 0 so higher-z native popups paint above it');
  assert.doesNotThrow(() => new Function(code));
});
