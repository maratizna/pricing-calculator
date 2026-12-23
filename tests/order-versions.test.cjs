'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const versions = require('../order-versions.js');
const reportCore = require('../report-core.js');

const order = { id: 'order', mode: 'project', price: 10000, income: 9000, totalHours: 4, form: { hours: 4, rate: 2000, travelHours: 0, travelCost: 0, tax: 6 }, items: [], tasks: [{ id: 'a', name: 'Монтаж', hours: 4, rate: 2000, subs: [], expenses: [] }], executors: ['Света'], versions: [] };
test('задачи отчёта не изменяют исходный заказ и переносятся в отдельный снимок', () => {
  const report = { taskStructure: [...order.tasks, { id: 'b', name: 'Генерация', hours: 0, rate: 2000, subs: [], expenses: [] }], tasks: { a: { actualHours: 5 }, b: { actualHours: 3, expenseItems: [{ name: 'Токены', qty: 177, unit: 'токенов', price: 0.2035 }] } } };
  const before = JSON.stringify(order);
  const view = versions.withReportTasks(order, report);
  assert.equal(view.tasks.length, 2);
  const actual = versions.reportDraft(order, report, reportCore).snapshot;
  assert.equal(actual.tasks.length, 2);
  assert.equal(actual.tasks[0].hours, 5);
  assert.equal(actual.tasks[1].hours, 3);
  assert.equal(actual.tasks[1].expenses[0].name, 'Токены');
  assert.equal(actual.tasks[1].expenses[0].price, 0.2035);
  assert.deepEqual(actual.executors, ['Света']);
  assert.equal(JSON.stringify(order), before);
  assert.equal(actual.versions, undefined);
});
test('общие часы по отчёту не дублируют детальные часы задач', () => {
  const report = { actualHours: 12, tasks: { a: { actualHours: 5 } } };
  const result = versions.reportDraft(order, report, reportCore);
  const hours = result.snapshot.tasks.reduce((sum, t) => sum + reportCore.plannedTask(t).hours, 0);
  assert.equal(hours, 12);
  assert.ok(result.warnings.some(message => message.includes('отдельной задачей')));
});
test('общие расходы по отчёту заменяют расходы задач и не дублируют их', () => {
  const report = { actualExpenses: 100, expenseItems: [{ name: 'Общий расход', qty: 1, price: 50 }], tasks: { a: { actualExpenses: 500 } } };
  const actual = versions.reportDraft(order, report, reportCore).snapshot;
  assert.deepEqual(actual.tasks[0].expenses, []);
  assert.equal(actual.items.reduce((sum, item) => sum + item.qty * item.price, 0), 150);
  assert.equal(actual.items[1].name, 'Общий расход');
});
test('импорт старой копии не удаляет новые версии и не перезаписывает свежую', () => {
  const result = versions.mergeLists([{ id: '1', name: 'Новая', updatedAt: 5 }, { id: '2', name: 'Ещё одна', updatedAt: 10 }], [{ id: '1', name: 'Старая', updatedAt: 3 }]);
  assert.deepEqual(result.map(v => v.name), ['Новая', 'Ещё одна']);
});
