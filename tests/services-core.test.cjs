'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const services = require('../services-core.js');
function memory(initial) { const values = { ...initial }; return { getItem: k => values[k] || null, setItem: (k, v) => { values[k] = String(v); }, values }; }
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('средняя и последняя цена токена по покупкам, остаток', () => {
  const svc = services.normalize({ services: [{ name: 'Видео', purchases: [{ tokens: 100, cost: 1000 }, { tokens: 100, cost: 500 }] }] }).services[0];
  close(services.averageRate(svc), 7.5);
  close(services.latestRate(svc), 5);
  assert.equal(services.totalTokens(svc), 200);
  assert.equal(services.totalCost(svc), 1500);
  close(services.priceFor(svc, { mode: 'average' }), 7.5);
  close(services.priceFor(svc, { mode: 'latest' }), 5);
  assert.equal(services.remaining(svc, 50), 150);
  svc.manualRemaining = 42;
  assert.equal(services.remaining(svc, 50), 42);
  close(services.priceFor({ ...svc, mode: 'latest' }, { mode: 'average' }), 5);
});

test('расход токенов считается по всем отчётам во всех строках', () => {
  const reports = {
    a: { expenseItems: [{ serviceId: 's1', qty: 100 }], tasks: { t1: { expenseItems: [{ serviceId: 's1', qty: 30 }], subs: { q1: { expenseItems: [{ serviceId: 's1', qty: 4 }, { serviceId: 's2', qty: 10 }] } } } } },
    b: { tasks: { t2: { subs: { q2: { expenseItems: [{ serviceId: 's1', qty: 7 }] } } } } },
    c: { expenseItems: [{ name: 'без сервиса', qty: 999 }] }
  };
  assert.equal(services.consumedByService(reports, 's1'), 141);
  assert.deepEqual(services.consumedAll(reports), { s1: 141, s2: 10 });
});

test('миграция старых пакетов из тарифов отчётов и шаблонов', () => {
  const storage = memory({
    'pricing-calculator-templates-v1': JSON.stringify({ services: [], expenses: [{ name: 'Креатор', packageTokens: 100, packageCost: 50 }] }),
    'pricing-calculator-reports-v1': JSON.stringify({ reports: { a: { tariffs: [{ name: 'Видео', tokens: 14000, price: 2849 }, { name: 'Креатор', tokens: 100, price: 50 }] } } })
  });
  const store = services.read(storage);
  assert.equal(store.services.length, 2);
  assert.equal(store.services[0].name, 'Креатор');
  assert.equal(store.services[1].name, 'Видео');
  assert.equal(services.totalTokens(store.services[1]), 14000);
  close(services.averageRate(store.services[1]), 2849 / 14000);
  const again = services.read(storage);
  assert.deepEqual(again, store);
  assert.ok(storage.values['pricing-calculator-services-v1']);
});

test('ручной остаток, пустые покупки и слияние без перезаписи', () => {
  const svc = services.normalize({ services: [{ name: 'Пустой', purchases: [], manualRemaining: 0 }] }).services[0];
  assert.equal(services.averageRate(svc), null);
  assert.equal(services.remaining(svc, 10), 0);
  const merged = services.merge({ services: [{ id: 'a', name: 'A', purchases: [] }] }, { services: [{ id: 'a', name: 'Old' }, { id: 'b', name: 'B', purchases: [{ tokens: 10, cost: 20 }] }] });
  assert.equal(merged.added, 1);
  assert.equal(merged.data.services.length, 2);
});
