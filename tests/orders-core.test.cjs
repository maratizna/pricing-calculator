'use strict';
const assert = require('node:assert/strict');
const O = require('../orders-core.js');

let pass = 0;
function ok(name, fn) { try { fn(); pass++; console.log('PASS', name); } catch (e) { console.error('FAIL', name); throw e; } }
function storage(seed) {
  const m = new Map(Object.entries(seed || {}));
  return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}
function close(a, b, eps) { assert.ok(Math.abs(a - b) < (eps || 0.01), a + ' vs ' + b); }
function paidOrder(over) {
  const p = Object.assign(O.defaultProfile(), { minPrice: 0 });
  return O.createOrder(p, Object.assign({ title: 'Съёмка', hours: 4, travelHours: 1, travelCost: 500 }, over || {}));
}

ok('профиль: базовая ставка и месячные показатели', () => {
  const d = O.deriveProfile({});
  assert.equal(d.profile.goalMonthly, 40000);
  assert.equal(d.baseRate, 590);
  assert.equal(d.hoursMonth, 46);
  assert.equal(d.ordersPerMonth, 10);
  close(d.seasonFactor, 52 / 46);
  assert.equal(d.internRate, 18000 / (12 * 52 / 12));
  assert.ok(d.internRatio > 1);
});
ok('профиль: нулевая цель, долги, налог', () => {
  const d = O.deriveProfile({ goalMonthly: 0, tax: 0, markup: 0, nonWorkingWeeks: 0, hoursWeek: 10, avgOrderHours: 5 });
  assert.equal(d.baseRate, 0);
  assert.equal(d.ordersPerMonth, 9);
  assert.equal(d.seasonFactor, 1);
  const p = O.deriveProfile({ goalMonthly: 50000, hoursWeek: 10, avgOrderHours: 5, tax: 0, markup: 0, nonWorkingWeeks: 0, subsMonthly: 1000, equipment: 500 });
  // (5000 + 750) / 5 = 1150 — постоянные расходы внутри ставки.
  assert.equal(p.fixedMonthly, 1500);
  close(p.fixedShare, 1500 / 9);
  assert.equal(p.ordersPerMonth, 9);
  assert.equal(p.baseRate, 1120);
});
ok('новый заказ: строки, час, дорога, транспорт', () => {
  const o = paidOrder();
  assert.equal(o.lines.length, 3);
  assert.deepEqual(o.lines.map(l => l.kind), ['work', 'travel', 'expense']);
  assert.equal(o.lines[0].rate, 590);
  assert.equal(o.lines[1].qty, 1);
  assert.equal(o.lines[2].rate, 500);
  assert.equal(o.snapshot.baseRate, 590);
  assert.equal(o.status, 'agreed');
});
ok('расчёт плана: работа, расходы, наценка, налог, простои', () => {
  const o = paidOrder();
  const c = O.calcOrder(o, 'plan', {});
  assert.equal(c.hours, 5);
  close(c.workCost, 2950);
  close(c.direct, 500);
  close(c.fixedShare, 0);
  close(c.cost, 3450);
  close(c.markupAmount, 690);
  close(c.base, 4140);
  close(c.gross, 4140 * 52 / 46);
  close(c.price, (4140 * 52 / 46) / 0.94);
  close(c.taxAmount, c.price * 0.06);
  close(c.downtime, c.gross - c.base);
  close(c.income, c.price - c.taxAmount - c.direct);
  close(c.eff, c.income / 5);
  assert.equal(c.minApplied, false);
  close(c.segments.reduce((a, s) => a + s.value, 0), c.price);
  assert.deepEqual(c.segments.map(s => s.key), ['work', 'expenses', 'markup', 'tax', 'downtime']);
});
ok('фиксированная доля, наценка 0, налог 0, команда в факте', () => {
  const o = paidOrder({ hours: 2, travelHours: 0, travelCost: 0 });
  o.snapshot = { baseRate: 1000, markup: 0, tax: 0, nonWorkingWeeks: 0, minPrice: 0, fixedShare: 100, ordersPerMonth: 1, fixedMonthly: 100 };
  o.lines = O.normalizeOrder({ id: 'x', lines: [
    { id: 'w', kind: 'work', name: 'Работа', qty: 2, rate: 1000 },
    { id: 'e', kind: 'expense', name: 'Материал', qty: 1, unit: 'шт', rate: 500 },
    { id: 't', kind: 'token', name: 'Токены', qty: 100, unit: 'токенов', rate: 2, serviceId: 's1' }
  ] }).lines;
  o.facts = { lines: {}, teams: { w: [{ name: 'Пётр', percent: 10 }] }, updatedAt: 1 };
  const p = O.calcOrder(o, 'plan');
  close(p.price, 2000 + 500 + 200 + 100);
  close(p.income, p.price - 700 - 100);
  close(p.teamTotal, 0);
  const f = O.calcOrder(o, 'fact');
  close(f.teamTotal, 200);
  close(f.income, p.income - 200);
  close(f.price, p.price);
  close(f.eff, f.income / 2);
});
ok('факт: ручная правка важнее таймера, таймер важнее плана', () => {
  const o = paidOrder();
  const work = o.lines.find(l => l.kind === 'work');
  const travel = o.lines.find(l => l.kind === 'travel');
  const tm = { [work.id]: 1.5 * 3600000, [travel.id]: 30 * 60000 };
  o.facts.lines[work.id] = { qty: 3.25 };
  const rows = O.effectiveRows(o, 'fact', tm);
  assert.equal(rows.find(r => r.id === work.id).qty, 3.25);
  assert.equal(rows.find(r => r.id === work.id).source, 'manual');
  assert.equal(rows.find(r => r.id === travel.id).qty, 0.5);
  assert.equal(rows.find(r => r.id === travel.id).source, 'timer');
  assert.equal(rows.find(r => r.id === work.id).changed, true);
  const f = O.calcOrder(o, 'fact', tm);
  assert.equal(f.hours, 3.75);
  assert.ok(O.hasFacts(o, tm));
  assert.ok(O.timerMsByLine(storage({ [O.TIMER_KEY]: JSON.stringify({ sessions: [{ recordId: o.id, taskId: work.id, durationMs: tm[work.id] }] }) }), o.id)[work.id] === tm[work.id]);
});
ok('минимум: сегмент «Минимум» дополняет сумму до цены', () => {
  const o = paidOrder({ hours: 1, travelHours: 0, travelCost: 0 });
  o.snapshot = { baseRate: 100, markup: 0, tax: 10, nonWorkingWeeks: 0, minPrice: 10000, fixedShare: 0, ordersPerMonth: 0, fixedMonthly: 0 };
  o.lines = [{ id: 'w', kind: 'work', name: 'Мини', qty: 1, unit: 'ч', rate: 100 }];
  const c = O.calcOrder(o, 'plan');
  assert.equal(c.minApplied, true);
  assert.equal(c.price, 10000);
  close(c.taxAmount, 1000);
  close(c.income, 9000);
  assert.deepEqual(c.segments.map(s => s.key), ['work', 'expenses', 'markup', 'tax', 'downtime', 'minimum']);
  close(c.segments.reduce((a, s) => a + s.value, 0), 10000);
  close(c.segments.find(s => s.key === 'minimum').value, 8900);
});
ok('округление наибольших остатков даёт сумму итога', () => {
  const vals = [12500, 500, 2600, 1125.6, 2035.4];
  const shown = O.roundParts(vals, Math.round(vals.reduce((a, b) => a + b, 0)));
  assert.equal(shown.reduce((a, b) => a + b, 0), 18761);
  assert.equal(shown[3], 1126);
  assert.equal(shown[4], 2035);
  const shown2 = O.roundParts(vals, 18760);
  assert.equal(shown2.reduce((a, b) => a + b, 0), 18760);
  assert.ok(shown2.every(x => x >= 0));
});
ok('статусы и оплата', () => {
  let o = paidOrder(); o.status = 'in_work'; o.paidAmount = 1000; O.syncPayment(o, 5000);
  assert.equal(o.paymentStatus, 'partial'); assert.equal(O.statusCode(o), 'in_work');
  o.status = 'waiting'; assert.equal(O.statusLabel(O.statusCode(o)), 'Ждёт оплаты');
  o.paidAmount = 5000; o = O.syncPayment(o, 5000);
  assert.equal(O.statusCode(o), 'paid');
  const o2 = paidOrder(); o2.paidAmount = 5000; O.syncPayment(o2, 5000); o2.paidAt = 123;
  assert.equal(O.statusCode(o2), 'paid'); assert.equal(O.statusLabel('paid'), 'Оплачен');
  const o3 = paidOrder(); o3.paidAmount = 5000; O.syncPayment(o3, 3000);
  assert.equal(O.statusCode(o3), 'paid');
  const o4 = paidOrder(); o4.status = 'in_work'; assert.equal(O.statusCode(o4), 'in_work');
  o4.status = 'paid'; o4.paidAmount = 0; O.syncPayment(o4, 5000); assert.equal(O.statusCode(o4), 'waiting');
});
ok('миграция старой проектной сметы', () => {
  const legacy = {
    id: 'r1', createdAt: 100, serviceLabel: 'Чайная «Утро»', client: 'Чайная', mode: 'project',
    tasks: [
      { id: 't1', name: 'Афиша и билеты', subs: [{ id: 's1', name: 'Концепция', hours: 2, rate: 3000 }, { id: 's2', name: 'Финал', hours: 1, rate: 3000 }], expenses: [{ id: 'e1', name: 'Печать', qty: 2, unit: 'шт', price: 100 }] },
      { id: 't2', name: 'Съёмка', hours: 3, rate: 2000, expenses: [{ id: 'e2', name: 'Свет', qty: 1, unit: 'шт', price: 50 }] }
    ],
    items: [{ id: 'i1', name: 'Бумага', qty: 2, unit: 'шт', price: 250 }],
    form: { travelHours: 1, travelCost: 300, urgency: 10, revisions: 2, revisionPrice: 1000, markup: 20, tax: 6, nonWorkingWeeks: 6, minPrice: 10000, ordersPerMonth: 4, equipment: 300, offerDeadline: '3 дня', prepayment: 30, offerValidity: 5 },
    subs: [{ name: 'Подписки', price: 1000 }, { name: 'Софт', price: 500 }],
    paidAmount: 1000, paymentStatus: 'partial'
  };
  const o = O.normalizeOrder(legacy);
  assert.equal(o.id, 'r1'); assert.equal(o.title, 'Чайная «Утро»'); assert.equal(o.legacy, true);
  assert.equal(o.lines.length, 10);
  const work = o.lines.filter(l => l.kind === 'work');
  assert.deepEqual(work.map(w => w.qty), [2, 1, 3]);
  assert.equal(o.lines.find(l => l.kind === 'extra').rate, 1750);
  assert.equal(o.lines.find(l => l.kind === 'revision').rate, 1000);
  assert.equal(o.snapshot.baseRate, 2500);
  assert.equal(o.snapshot.fixedMonthly, 1800);
  assert.equal(o.snapshot.fixedShare, 450);
  assert.equal(o.snapshot.tax, 6);
  assert.equal(o.offer.deadline, '3 дня'); assert.equal(o.offer.prepayment, 30);
  assert.equal(o.paidAmount, 1000); assert.equal(o.status, 'waiting'); assert.equal(o.paymentStatus, 'partial');
  const c = O.calcOrder(o, 'plan');
  assert.equal(c.hours, 7);
  close(c.workCost, 21250); close(c.direct, 1050); close(c.fixedShare, 450);
  close(c.cost, 22750); close(c.markupAmount, 4550); close(c.base, 27300);
  close(c.price, 27300 * 52 / 46 / 0.94);
  const newO = O.normalizeOrder(O.migrateLegacy(legacy));
  assert.equal(newO.lines.length, 10);
});
ok('миграция сохраняет версии и старую смету для отката', () => {
  const legacy = {
    id: 'r-version', createdAt: 100, client: 'Заказчик', serviceLabel: 'Проект · 2 задачи', mode: 'project',
    tasks: [{ id: 't1', name: 'Задача', hours: 2, rate: 1000, subs: [] }],
    items: [{ id: 'i1', name: 'Печать', qty: 2, unit: 'шт', price: 150 }],
    form: { hours: 2, rate: 1000, markup: 10, tax: 6 },
    versions: [
      { id: 'v1', name: 'Смета на 35 000', kind: 'plan', createdAt: 200, snapshot: { price: 35000, totalHours: 28, form: { hours: 28, rate: 1000 } } },
      { id: 'v2', name: 'По факту', kind: 'actual', createdAt: 300, snapshot: { price: 33000, totalHours: 50 } }
    ],
    reportFacts: { clientPrice: 30352, netIncome: 16879 },
    extraExpenses: [{ id: 'x1', name: 'Допечатка', price: 500 }],
    paymentStatus: 'partial', paidAmount: 1000
  };
  const st = storage({ [O.HISTORY_KEY]: JSON.stringify({ history: [legacy] }) });
  const migrated = O.readOrders(st)[0];
  assert.equal(migrated.legacy, true);
  assert.equal(migrated.legacyData.versions.length, 2);
  assert.equal(migrated.legacyData.versions[0].snapshot.price, 35000);
  assert.equal(migrated.lines.length, 2);
  O.writeOrders(st, [migrated]);
  const saved = JSON.parse(st.getItem(O.HISTORY_KEY)).history[0];
  // После записи и повторного чтения старый калькулятор снова видит свои поля и версии.
  assert.equal(saved.versions.length, 2);
  assert.equal(saved.versions[1].name, 'По факту');
  assert.equal(saved.form.markup, 10);
  assert.equal(saved.tasks[0].id, 't1');
  assert.deepEqual(saved.items, legacy.items);
  assert.deepEqual(saved.reportFacts, legacy.reportFacts);
  assert.deepEqual(saved.extraExpenses, legacy.extraExpenses);
  assert.equal(saved.serviceLabel, legacy.serviceLabel);
  assert.equal(saved.mode, 'project');
  assert.equal(saved.price, legacy.price);
  assert.equal(saved.legacyData.versions[0].id, 'v1');
  const again = O.readOrders(st)[0];
  assert.equal(again.lines.length, 2);
  assert.equal(again.legacyData.versions.length, 2);
  O.writeOrders(st, [again]);
  assert.equal(JSON.parse(st.getItem(O.HISTORY_KEY)).history[0].versions.length, 2);
});
ok('миграция обычного заказа без задач', () => {
  const raw = { id: 'r2', serviceLabel: 'Видеосъёмка', service: 'video', client: 'Клиент', form: { hours: 4, rate: 2500, travelHours: 1, travelCost: 500, markup: 20, tax: 6, nonWorkingWeeks: 6, minPrice: 10000, ordersPerMonth: 4, urgency: 0, revisions: 1, revisionPrice: 0 } };
  const o = O.migrateLegacy(raw);
  assert.equal(o.lines.filter(l => l.kind === 'work').length, 1);
  assert.equal(o.lines.find(l => l.kind === 'revision').rate, 2500);
  assert.equal(o.lines.find(l => l.kind === 'expense').rate, 500);
  assert.equal(o.title, 'Видеосъёмка');
  close(O.calcOrder(o, 'plan').hours, 5);
});
ok('запись и чтение истории, совместимость с таймером', () => {
  const st = storage({ [O.HISTORY_KEY]: JSON.stringify({ keep: 'да', history: [{ id: 'old', form: { hours: 1, rate: 100 }, serviceLabel: 'Старое' }] }) });
  const arr = O.readOrders(st);
  assert.equal(arr.length, 1); assert.equal(arr[0].legacy, true);
  const o = paidOrder(); o.title = 'Новый'; arr.unshift(o);
  O.writeOrders(st, arr);
  const root = JSON.parse(st.getItem(O.HISTORY_KEY));
  assert.equal(root.keep, 'да'); assert.equal(root.history.length, 2);
  assert.equal(root.history[0].serviceLabel, 'Новый');
  assert.ok(root.history[0].tasks.length >= 2);
  assert.ok(root.history[0].tasks.every(t => t.id && t.name && t.hours >= 0));
  assert.ok(root.history[0].lines.length === 3);
  const back = O.readOrders(st);
  assert.equal(back.length, 2); assert.equal(back[0].title, 'Новый'); assert.equal(back[0].legacy, false);
  assert.equal(back[1].title, 'Старое');
  assert.equal(back[0].price, undefined);
});
ok('зеркало отчёта: фактические токены видны сервисам', () => {
  const st = storage();
  const o = paidOrder({ hours: 1, travelHours: 0, travelCost: 0 });
  o.lines = [{ id: 'w', kind: 'work', name: 'Работа', qty: 1, unit: 'ч', rate: 1000 }, { id: 'tok', kind: 'token', name: 'Kling', qty: 177, unit: 'токенов', rate: 0.2, serviceId: 'svc1' }];
  o.facts.lines.tok = { qty: 200 };
  const f = O.calcOrder(o, 'fact');
  O.writeReportMirror(st, o, f);
  const reps = JSON.parse(st.getItem(O.REPORTS_KEY)).reports;
  assert.equal(reps[o.id].expenseItems.length, 1);
  assert.equal(reps[o.id].expenseItems[0].qty, 200);
  assert.equal(reps[o.id].expenseItems[0].serviceId, 'svc1');
  assert.equal(reps[o.id].expenseItems[0].price, 0.2);
  assert.equal(O.readReports(st)[o.id].orderId, o.id);
  const Services = require('../services-core.js');
  assert.equal(Services.consumedByService(reps, 'svc1'), 200);
  O.removeReport(st, o.id);
  assert.equal(Object.keys(O.readReports(st)).length, 0);
  const legacy = paidOrder(); legacy.legacy = true; const before = Object.keys(O.readReports(st)).length;
  O.writeReportMirror(st, legacy, f); assert.equal(Object.keys(O.readReports(st)).length, before); assert.equal(O.readReports(st)[legacy.id], undefined);
});
ok('payload клиентской сметы не теряет состав и условия', () => {
  const o = paidOrder({ title: 'Афиша для чайной', client: 'Чайная «Утро»' });
  o.offer.performer = 'Алиев Марат'; o.offer.contacts = 'телеграм @marat'; o.offer.prepayment = 30; o.offer.deadline = '4 дня'; o.offer.validity = 9;
  const c = O.calcOrder(o, 'plan');
  const p = O.buildOfferPayload(o, c, O.defaultProfile());
  assert.equal(p.v, 1); assert.equal(p.c, 'Чайная «Утро»'); assert.equal(p.s, 'Афиша для чайной');
  assert.equal(p.p, Math.round(c.price));
  assert.equal(p.sc.length, 3);
  assert.ok(p.sc[0].includes('ч ×'));
  assert.ok(p.sc[2].includes('Транспорт') && p.sc[2].includes('500'));
  assert.equal(p.pf, 'Алиев Марат'); assert.equal(p.ct, 'телеграм @marat');
  const terms = p.t.map(x => x[0]);
  assert.deepEqual(terms, ['Срок', 'Предоплата', 'Правки', 'Смета действует']);
  assert.equal(p.t[3][1], '9 дн.');
  assert.ok(p.i.length >= 2);
  assert.equal(p.d.slice(-1), 'Z');
});
console.log(pass + ' PASS');
