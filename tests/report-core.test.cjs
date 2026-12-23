'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../report-core.js');

const record = {
  id: 'order', mode: 'project', price: 10000, income: 8900, totalHours: 28,
  revisions: 1, revisionPrice: 1000, form: { tax: 6, travelCost: 500 },
  tasks: [{ id: 't', name: 'Видео', hours: 28, rate: 300, subs: [{ id: 's', name: 'Монтаж', hours: 28, rate: 300 }] }]
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('разные пакеты токенов и расходы в рублях учитываются без потери точности', () => {
  const tariffs = [{ id: 'a', tokens: 14000, price: 2849 }, { id: 'b', tokens: 1100, price: 2899 }];
  const items = [
    { qty: 177, unit: 'токенов', tariffId: 'a', autoPrice: true },
    { qty: 4, unit: 'токенов', tariffId: 'b', autoPrice: true },
    { qty: 1, unit: '₽', price: 50 }
  ];
  const r = core.computeReport(record, { tariffs, tasks: { t: { subs: { s: { expenseItems: items } } } } });
  close(r.directExpenses, 177 * 2849 / 14000 + 4 * 2899 / 1100 + 50);
});

test('доля ответственного сохраняется после нормализации отчёта', () => {
  const r = core.normalizeReport({ tasks: { t: { subs: { s: { responsiblePercent: 37, responsible: 'Алиев Марат' } } } } }, record);
  assert.equal(r.tasks.t.subs.s.responsiblePercent, 37);
  assert.equal(core.normalizeReport(r, record).tasks.t.subs.s.responsiblePercent, 37);
});

test('правки облагаются налогом, нулевая цена может переопределить план', () => {
  const r = core.computeReport(record, { actualRevisions: 2 });
  close(r.clientPrice, 11000);
  close(r.netIncome, 9840);
  const free = core.computeReport(record, { actualRevisions: 2, revisionPrice: 0 });
  assert.equal(free.revisionBill, 0);
  assert.equal(free.revisionRateSource, 'report');
});

test('старые заказы сохраняют количество правок из формы', () => {
  const old = { ...record, revisions: undefined, revisionPrice: undefined, form: { ...record.form, revisions: 2, revisionPrice: 300 } };
  const result = core.computeReport(old, { actualRevisions: 3 });
  assert.equal(result.revisionBill, 300);
});

test('команда оплачивается из дохода либо добавляется клиенту с налогом', () => {
  const team = [{ id: 'p', name: 'Анна', percent: 10 }, { id: 'self', name: 'Алиев Марат', percent: 50 }];
  const deducted = core.computeReport(record, { team });
  close(deducted.teamTotal, 1000);
  close(deducted.clientPrice, 10000);
  close(deducted.netIncome, 7900);
  const billed = core.computeReport(record, { team, teamPricingMode: 'client' });
  close(billed.clientPrice, 10000 + 1000 / 0.94);
  close(billed.netIncome, 8900);
  close(billed.remaining, billed.netIncome);
});
