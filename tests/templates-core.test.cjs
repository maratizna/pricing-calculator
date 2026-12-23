'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const templates = require('../templates-core.js');
function memory(initial) {
  const values = { ...initial };
  return { getItem: key => values[key] || null, setItem: (key, value) => { values[key] = String(value); }, values };
}
test('сохраняет старые инструменты и пакеты, не меняя прежние данные', () => {
  const source = JSON.stringify({ tools: [{ id: 'ut', name: 'U Topy', tokens: 177, tokenPrice: 0.2035 }] });
  const reports = JSON.stringify({ reports: { a: { tariffs: [{ id: 'x', name: 'SYntx', tokens: 1100, price: 2899 }] } } });
  const storage = memory({ 'pricing-calculator-v3': source, 'pricing-calculator-reports-v1': reports });
  const result = templates.read(storage);
  assert.equal(result.expenses.length, 2);
  assert.equal(result.expenses[0].qty, 177);
  assert.equal(result.expenses[0].price, 0.2035);
  assert.equal(result.expenses[1].price, 2899 / 1100);
  assert.equal(storage.values['pricing-calculator-v3'], source);
  assert.equal(storage.values['pricing-calculator-reports-v1'], reports);
  assert.deepEqual(templates.read(storage), result);
});
test('импорт дополняет шаблоны, не перезаписывая имеющиеся', () => {
  const current = { services: [{ id: 'same', name: 'Текущий' }], expenses: [] };
  const incoming = { services: [{ id: 'same', name: 'Старый' }, { id: 'new', name: 'Новый' }], expenses: [] };
  const result = templates.merge(current, incoming);
  assert.equal(result.added, 1);
  assert.deepEqual(result.data.services.map(item => item.name), ['Текущий', 'Новый']);
});
