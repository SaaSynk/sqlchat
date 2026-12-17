import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const catalog = JSON.parse(await readFile(new URL('./pulse-catalog.json', import.meta.url), 'utf8'));
const migration = await readFile(new URL('./source-view-snapshot.sql', import.meta.url), 'utf8');

test('catalog matches the source view projections', () => {
  for (const dataset of catalog.datasets) {
    const escaped = dataset.name.replaceAll('.', '\\.');
    const match = migration.match(new RegExp(`CREATE VIEW ${escaped} AS\\s+SELECT ([\\s\\S]*?)\\s+FROM `));
    assert.ok(match, `missing view ${dataset.name}`);
    const projected = match[1].split(',').map(column => column.trim().split('.').at(-1));
    assert.deepEqual(dataset.columns, projected);
  }
});

test('optional source migration matches the catalog', { skip: !process.env.FRU_PULSE_MIGRATION }, async () => {
  const source = await readFile(process.env.FRU_PULSE_MIGRATION, 'utf8');
  for (const dataset of catalog.datasets) {
    const escaped = dataset.name.replaceAll('.', '\\.');
    const match = source.match(new RegExp(`CREATE VIEW ${escaped} AS\\s+SELECT ([\\s\\S]*?)\\s+FROM `));
    assert.ok(match, `missing view ${dataset.name}`);
    assert.deepEqual(dataset.columns, match[1].split(',').map(column => column.trim().split('.').at(-1)));
  }
});

test('examples acknowledge nulls and lack of history', () => {
  assert.ok(catalog.constraints.some(value => value.includes('NULL is not zero')));
  assert.ok(catalog.example_questions.some(value => value.supported === false));
  assert.ok(catalog.example_questions.find(value => value.question.includes('stale')).checks[0].includes('NULL'));
});
