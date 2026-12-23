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

test('стоимость задачи меняет цену клиенту, налог и доли команды', () => {
  const changed = { ...record, tasks: [{ ...record.tasks[0], reportCost: 12000 }] };
  const r = core.computeReport(changed, { actualRevisions: 1 });
  close(r.basePrice, 12000);
  close(r.taskCostDelta, 2000);
  close(r.shares.tasks.t, 12000);
  close(r.shares.subs.t.s, 12000);
  close(r.clientPrice, 12000);
  close(r.netIncome, 8900 + 2000 * 0.94);
  assert.equal(r.hasTaskCosts, true);
  assert.equal(r.hasNetData, true);
  const team = [{ id: 'p', name: 'Анна', percent: 10 }];
  close(core.computeReport(changed, { team }).teamTotal, 1200);
  close(core.computeReport(record, {}).basePrice, 10000);
});

test('несколько задач: сумма долей равна стоимости заказа', () => {
  const two = {
    ...record, price: 10000, income: 8900, totalHours: 20,
    tasks: [
      { id: 'a', name: 'А', hours: 10, rate: 500, subs: [] },
      { id: 'b', name: 'Б', hours: 10, rate: 500, subs: [] }
    ]
  };
  const r = core.computeReport(two, { taskStructure: [two.tasks[0], { ...two.tasks[1], reportCost: 3000 }] });
  close(r.basePrice, 8000);
  close(r.taskCostDelta, -2000);
  close(r.shares.tasks.a, 5000);
  close(r.shares.tasks.b, 3000);
  close(r.shares.tasks.a + r.shares.tasks.b, r.shares.project);
  close(r.netIncome, 8900 - 2000 * 0.94);
});

test('новая задача из отчёта входит в цену после указания стоимости', () => {
  const base = { ...record, tasks: [record.tasks[0]] };
  const added = { id: 'new', name: 'Новая', hours: 0, rate: 0, subs: [], reportCost: 2500 };
  const r = core.computeReport(base, { taskStructure: [base.tasks[0], added] });
  close(r.basePrice, 12500);
  close(r.shares.tasks.t, 10000);
  close(r.shares.tasks.new, 2500);
  close(r.clientPrice, 12500);
  close(r.netIncome, 8900 + 2500 * 0.94);
  const zero = core.computeReport(base, { taskStructure: [base.tasks[0], { ...added, reportCost: null }] });
  close(zero.basePrice, 10000);
});

test('некорректная стоимость задачи не ломает расчёт, строка с пробелами читается', () => {
  assert.equal(core.taskCostOverride({ reportCost: '12 000' }), 12000);
  assert.equal(core.taskCostOverride({ reportCost: 'abc' }), null);
  assert.equal(core.taskCostOverride({ reportCost: -5 }), 0);
  assert.equal(core.taskCostOverride({ reportCost: null }), null);
  const r = core.computeReport({ ...record, tasks: [{ ...record.tasks[0], reportCost: 'abc' }] }, {});
  close(r.basePrice, 10000);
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
