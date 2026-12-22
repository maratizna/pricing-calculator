(function (global) {
  'use strict';

  // Чистая модель отчёта: план из сметы, факт и доли команды.
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (v === null || v === undefined) return 0;
    var n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.'));
    return isFinite(n) ? n : 0;
  }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function getProjectTasks(record) {
    if (!record || record.mode !== 'project' || !Array.isArray(record.tasks)) return [];
    return record.tasks;
  }
  function expenseLineSum(e) {
    if (!e || typeof e !== 'object') return 0;
    if (e.qty === undefined && e.price === undefined && e.amount !== undefined) return Math.max(0, num(e.amount));
    return Math.max(0, num(e.qty)) * Math.max(0, num(e.price));
  }
  // Составные расходы отчёта: строки «название · количество · единица · цена».
  function normalizeExpenseItems(list) {
    if (!Array.isArray(list)) return [];
    var seen = {};
    return list.filter(function (e) { return e && typeof e === 'object'; }).map(function (e) {
      var id = e.id !== undefined && e.id !== null && String(e.id) ? String(e.id) : uid('expense');
      while (seen[id]) id = uid('expense');
      seen[id] = true;
      var hasQty = e.qty !== undefined || e.price !== undefined;
      return {
        id: id,
        name: String(e.name === undefined || e.name === null ? '' : e.name).slice(0, 200),
        qty: Math.max(0, num(hasQty ? e.qty : 1)),
        unit: String(e.unit === undefined || e.unit === null ? (hasQty ? 'шт' : '₽') : e.unit).slice(0, 24) || 'шт',
        price: Math.max(0, num(hasQty ? e.price : e.amount))
      };
    });
  }
  function expenseItemsSum(items) {
    var sum = 0;
    (Array.isArray(items) ? items : []).forEach(function (e) { sum += Math.max(0, num(e && e.qty)) * Math.max(0, num(e && e.price)); });
    return sum;
  }
  function plannedTask(task) {
    var subs = Array.isArray(task && task.subs) ? task.subs : [];
    var hours = 0, work = 0;
    if (subs.length) {
      subs.forEach(function (s) { var h = Math.max(0, num(s.hours)); hours += h; work += h * Math.max(0, num(s.rate)); });
    } else {
      hours = Math.max(0, num(task && task.hours));
      work = hours * Math.max(0, num(task && task.rate));
    }
    var expenses = 0;
    (Array.isArray(task && task.expenses) ? task.expenses : []).forEach(function (e) { expenses += expenseLineSum(e); });
    return { hours: hours, work: work, expenses: expenses };
  }
  function plannedSummary(record) {
    record = record || {};
    var tasks = getProjectTasks(record);
    var taskMap = {};
    var taskHours = 0, taskExpenses = 0;
    tasks.forEach(function (t) {
      var p = plannedTask(t);
      taskMap[t.id] = p;
      taskHours += p.hours; taskExpenses += p.expenses;
    });
    var form = record.form && typeof record.form === 'object' ? record.form : {};
    var travelCost = Math.max(0, num(form.travelCost));
    var items = 0;
    (Array.isArray(record.items) ? record.items : []).forEach(function (it) { items += Math.max(0, num(it.qty)) * Math.max(0, num(it.price)); });
    var direct = travelCost + items + (tasks.length ? taskExpenses : 0);
    var hours;
    if (record.totalHours !== undefined && record.totalHours !== null) hours = Math.max(0, num(record.totalHours));
    else hours = tasks.length ? taskHours + Math.max(0, num(form.travelHours)) : Math.max(0, num(form.hours)) + Math.max(0, num(form.travelHours));
    return { hours: hours, direct: direct, price: Math.max(0, num(record.price)), income: num(record.income), revisions: Math.max(0, num(record.revisions)), tasks: taskMap };
  }
  function shares(record) {
    var tasks = getProjectTasks(record);
    var price = Math.max(0, num(record && record.price));
    var out = { project: price, tasks: {}, subs: {} };
    if (!tasks.length) return out;
    var weights = tasks.map(function (t) { var p = plannedTask(t); return p.work + p.expenses; });
    var total = weights.reduce(function (a, b) { return a + b; }, 0);
    if (total <= 0) { weights = tasks.map(function () { return 1; }); total = weights.length; }
    tasks.forEach(function (t, i) { out.tasks[t.id] = price * weights[i] / total; });
    tasks.forEach(function (t) {
      var subs = Array.isArray(t.subs) ? t.subs : [];
      var subOut = {}; out.subs[t.id] = subOut;
      if (!subs.length) return;
      var sw = subs.map(function (s) { return Math.max(0, num(s.hours)) * Math.max(0, num(s.rate)); });
      var st = sw.reduce(function (a, b) { return a + b; }, 0);
      if (st <= 0) { sw = subs.map(function () { return 1; }); st = sw.length; }
      var taskShare = out.tasks[t.id] || 0;
      subs.forEach(function (s, j) { subOut[s.id] = taskShare * sw[j] / st; });
    });
    return out;
  }
  function nullableActual(v) {
    if (v === null || v === undefined || v === '') return null;
    return Math.max(0, num(v));
  }
  function normalizeTeam(list) {
    if (!Array.isArray(list)) return [];
    var seen = {};
    return list.filter(function (p) { return p && typeof p === 'object'; }).map(function (p) {
      var id = p.id !== undefined && p.id !== null && String(p.id) ? String(p.id) : uid('person');
      while (seen[id]) id = uid('person');
      seen[id] = true;
      return {
        id: id,
        name: String(p.name === undefined || p.name === null ? '' : p.name).slice(0, 160),
        what: String(p.what === undefined || p.what === null ? '' : p.what).slice(0, 500),
        percent: clamp(num(p.percent), 0, 100)
      };
    });
  }
  function normalizeReport(raw, record) {
    raw = raw && typeof raw === 'object' ? raw : {};
    record = record || {};
    var tasks = {};
    var rawTasks = raw.tasks && typeof raw.tasks === 'object' ? raw.tasks : {};
    getProjectTasks(record).forEach(function (t) {
      var rt = rawTasks[t.id] && typeof rawTasks[t.id] === 'object' ? rawTasks[t.id] : {};
      var subs = {};
      var rawSubs = rt.subs && typeof rt.subs === 'object' ? rt.subs : {};
      (Array.isArray(t.subs) ? t.subs : []).forEach(function (s) {
        var rs = rawSubs[s.id] && typeof rawSubs[s.id] === 'object' ? rawSubs[s.id] : {};
        subs[s.id] = { actualHours: nullableActual(rs.actualHours), actualExpenses: nullableActual(rs.actualExpenses), expenseItems: normalizeExpenseItems(rs.expenseItems), team: normalizeTeam(rs.team) };
      });
      tasks[t.id] = { actualHours: nullableActual(rt.actualHours), actualExpenses: nullableActual(rt.actualExpenses), expenseItems: normalizeExpenseItems(rt.expenseItems), team: normalizeTeam(rt.team), subs: subs };
    });
    return {
      version: 1,
      recordId: record.id !== undefined && record.id !== null ? String(record.id) : '',
      includeTeamInCost: raw.includeTeamInCost !== false,
      actualHours: nullableActual(raw.actualHours),
      actualExpenses: nullableActual(raw.actualExpenses),
      actualRevisions: nullableActual(raw.actualRevisions),
      expenseItems: normalizeExpenseItems(raw.expenseItems),
      team: normalizeTeam(raw.team),
      tasks: tasks,
      updatedAt: raw.updatedAt || null
    };
  }
  function extraExpensesSum(record) {
    var sum = 0;
    (Array.isArray(record && record.extraExpenses) ? record.extraExpenses : []).forEach(function (e) { sum += expenseLineSum(e); });
    return sum;
  }
  function createDefaultReport(record) {
    var report = normalizeReport({}, record);
    var legacy = extraExpensesSum(record);
    if (legacy > 0) report.actualExpenses = legacy; // расходы после сметы уже известны как факт
    return report;
  }
  function sumKnown(vals) {
    var any = false, sum = 0;
    vals.forEach(function (v) { if (typeof v === 'number' && isFinite(v)) { any = true; sum += v; } });
    return { value: sum, any: any };
  }
  function combine(explicit, childVals) {
    var c = sumKnown(childVals);
    if (explicit !== null) return { value: explicit, source: 'own', auto: c.any ? c.value : null, autoKnown: c.any };
    if (c.any) return { value: c.value, source: 'children', auto: c.value, autoKnown: true };
    return { value: null, source: 'none', auto: null, autoKnown: false };
  }
  // Строки расходов прибавляются к прежнему итогу: ручной сумме или сумме нижних уровней.
  function addExpenseItems(combined, items) {
    var sum = expenseItemsSum(items);
    var hasItems = Array.isArray(items) && items.length > 0;
    if (!hasItems) return combined;
    var baseValue = combined.value;
    var source = combined.source;
    if (source === 'none') source = 'items';
    return {
      value: (baseValue === null ? 0 : baseValue) + sum,
      source: source,
      auto: combined.auto,
      autoKnown: combined.autoKnown,
      baseValue: baseValue,
      itemsSum: sum,
      hasItems: true
    };
  }
  function percentOver(team) {
    var sum = 0;
    (team || []).forEach(function (p) { sum += clamp(num(p.percent), 0, 100); });
    return Math.max(0, sum - 100);
  }
  function getTeam(report, scope, taskId, subId) {
    if (!report) return [];
    if (scope === 'project') return report.team;
    if (scope === 'task') return report.tasks && report.tasks[taskId] ? report.tasks[taskId].team : [];
    if (scope === 'sub') return report.tasks && report.tasks[taskId] && report.tasks[taskId].subs && report.tasks[taskId].subs[subId] ? report.tasks[taskId].subs[subId].team : [];
    return [];
  }
  function baseFor(sharesObj, scope, taskId, subId) {
    if (scope === 'project') return sharesObj.project || 0;
    if (scope === 'task') return sharesObj.tasks[taskId] || 0;
    if (scope === 'sub') return sharesObj.subs[taskId] && sharesObj.subs[taskId][subId] || 0;
    return 0;
  }
  function computeReport(record, report) {
    record = record || {};
    report = report || normalizeReport({}, record);
    var planned = plannedSummary(record);
    var sharesObj = shares(record);
    var tasks = getProjectTasks(record);
    var taskNodes = {}, subNodes = {};
    tasks.forEach(function (t) {
      var rt = report.tasks[t.id] || {};
      var subs = Array.isArray(t.subs) ? t.subs : [];
      var subMap = {};
      var subHours = [], subExpenses = [];
      subs.forEach(function (s) {
        var rs = rt.subs && rt.subs[s.id] ? rt.subs[s.id] : {};
        var hn = combine(rs.actualHours === undefined ? null : rs.actualHours, []);
        var en = addExpenseItems(combine(rs.actualExpenses === undefined ? null : rs.actualExpenses, []), rs.expenseItems);
        subMap[s.id] = { hours: hn, expenses: en };
        subHours.push(hn.value); subExpenses.push(en.value);
      });
      subNodes[t.id] = subMap;
      var th = combine(rt.actualHours === undefined ? null : rt.actualHours, subHours);
      var te = addExpenseItems(combine(rt.actualExpenses === undefined ? null : rt.actualExpenses, subExpenses), rt.expenseItems);
      taskNodes[t.id] = { hours: th, expenses: te };
    });
    var projectHours = combine(report.actualHours, tasks.map(function (t) { return taskNodes[t.id].hours.value; }));
    var projectExpenses = addExpenseItems(combine(report.actualExpenses, tasks.map(function (t) { return taskNodes[t.id].expenses.value; })), report.expenseItems);
    var project = { hours: projectHours, expenses: projectExpenses };

    var assignments = [];
    function addTeam(team, scope, taskId, subId, base, scopeLabel) {
      (team || []).forEach(function (p) {
        var percent = clamp(num(p.percent), 0, 100);
        var amount = base * percent / 100;
        assignments.push({ personId: p.id, name: String(p.name || '').trim(), what: String(p.what || '').trim(), percent: percent, scope: scope, taskId: taskId || null, subId: subId || null, base: base, amount: amount, scopeLabel: scopeLabel });
      });
    }
    var projectLabel = record.client || record.serviceLabel || 'Заказ';
    addTeam(report.team, 'project', null, null, sharesObj.project, projectLabel);
    tasks.forEach(function (t) {
      var rt = report.tasks[t.id] || {};
      addTeam(rt.team, 'task', t.id, null, sharesObj.tasks[t.id] || 0, t.name || 'Задача');
      (Array.isArray(t.subs) ? t.subs : []).forEach(function (s) {
        var rs = rt.subs && rt.subs[s.id] ? rt.subs[s.id] : {};
        addTeam(rs.team, 'sub', t.id, s.id, baseFor(sharesObj, 'sub', t.id, s.id), s.name || 'Подзадача');
      });
    });

    var teamTotal = 0, byPerson = {}, peopleCount = 0;
    assignments.forEach(function (a) {
      teamTotal += a.amount;
      if (!a.name && a.percent <= 0 && !a.what) return;
      var key = a.name ? a.name.toLocaleLowerCase('ru-RU') : 'unnamed:' + a.personId;
      if (!byPerson[key]) { byPerson[key] = { key: key, name: a.name || 'Без имени', amount: 0, entries: [] }; peopleCount++; }
      byPerson[key].amount += a.amount;
      byPerson[key].entries.push(a);
    });
    var people = Object.keys(byPerson).map(function (k) { return byPerson[k]; });
    people.sort(function (a, b) { return b.amount - a.amount || a.name.localeCompare(b.name, 'ru'); });

    var hasHoursData = projectHours.value !== null;
    var hasDirectData = projectExpenses.value !== null;
    var actualHours = hasHoursData ? projectHours.value : 0;
    var directExpenses = hasDirectData ? projectExpenses.value : 0;
    var includeTeam = report.includeTeamInCost !== false;
    var totalExpenses = directExpenses + (includeTeam ? teamTotal : 0);
    var effectiveDirect = hasDirectData ? directExpenses : planned.direct;
    var remaining = planned.income + planned.direct - effectiveDirect - teamTotal;
    var actualRevisions = nullableActual(report.actualRevisions);
    var hasRevisionsData = actualRevisions !== null;
    return {
      project: project, tasks: taskNodes, subs: subNodes, planned: planned, shares: sharesObj,
      assignments: assignments, people: people, peopleCount: peopleCount, teamTotal: teamTotal,
      teamOverPrice: Math.max(0, teamTotal - planned.price),
      includeTeam: includeTeam, hasHoursData: hasHoursData, hasDirectData: hasDirectData,
      actualHours: actualHours, directExpenses: directExpenses, totalExpenses: totalExpenses,
      effectiveDirect: effectiveDirect, remaining: remaining, deltaHours: hasHoursData ? actualHours - planned.hours : null,
      deltaDirect: hasDirectData ? directExpenses - planned.direct : null,
      actualRevisions: actualRevisions, hasRevisionsData: hasRevisionsData,
      deltaRevisions: hasRevisionsData ? actualRevisions - planned.revisions : null,
      filled: hasHoursData || hasDirectData || hasRevisionsData || teamTotal > 0
    };
  }

  var api = {
    num: num, clamp: clamp, uid: uid, getProjectTasks: getProjectTasks, expenseLineSum: expenseLineSum,
    normalizeExpenseItems: normalizeExpenseItems, expenseItemsSum: expenseItemsSum,
    plannedTask: plannedTask, plannedSummary: plannedSummary, shares: shares, normalizeTeam: normalizeTeam,
    normalizeReport: normalizeReport, createDefaultReport: createDefaultReport, extraExpensesSum: extraExpensesSum,
    percentOver: percentOver, getTeam: getTeam, baseFor: baseFor, computeReport: computeReport
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.PricingReportCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
