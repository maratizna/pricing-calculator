(function (global) {
  'use strict';

  // Чистая модель отчёта: план из сметы, факт, тарифы токенов и доли команды.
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
  function isTokenUnit(unit) {
    return String(unit || '').toLowerCase().indexOf('токен') >= 0;
  }
  // Составные расходы отчёта: строки «название · количество · единица · цена» (+ тариф для токенов).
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
        price: Math.max(0, num(hasQty ? e.price : e.amount)),
        tariffId: String(e.tariffId === undefined || e.tariffId === null ? '' : e.tariffId).slice(0, 80),
        serviceId: String(e.serviceId === undefined || e.serviceId === null ? '' : e.serviceId).slice(0, 80),
        autoPrice: !!e.autoPrice
      };
    });
  }
  // Тарифы токенов: «пакет N токенов за M ₽».
  function normalizeTariffs(list) {
    if (!Array.isArray(list)) return [];
    var seen = {};
    return list.filter(function (t) { return t && typeof t === 'object'; }).map(function (t) {
      var id = t.id !== undefined && t.id !== null && String(t.id) ? String(t.id) : uid('tariff');
      while (seen[id]) id = uid('tariff');
      seen[id] = true;
      return {
        id: id,
        name: String(t.name === undefined || t.name === null ? '' : t.name).slice(0, 60) || 'Пакет',
        tokens: Math.max(0, num(t.tokens)),
        price: Math.max(0, num(t.price))
      };
    });
  }
  // Ставка тарифа: ₽ за 1 токен, null если тариф не найден.
  function tariffRate(tariffs, tariffId) {
    var list = Array.isArray(tariffs) ? tariffs : [];
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(tariffId)) {
        var tokens = Math.max(0, num(list[i].tokens));
        if (tokens <= 0) return null;
        return Math.max(0, num(list[i].price)) / tokens;
      }
    }
    return null;
  }
  // Деньги строки по тарифу: null, если строка не токен-ная или тариф не выбран.
  function lineMoney(line, tariffs) {
    if (!line || !isTokenUnit(line.unit)) return null;
    var rate = tariffRate(tariffs, line.tariffId);
    if (rate === null) return null;
    return Math.max(0, num(line.qty)) * rate;
  }
  function itemMoney(line, tariffs) {
    var q = Math.max(0, num(line && line.qty));
    var p = Math.max(0, num(line && line.price));
    if (p > 0) return q * p;
    var m = lineMoney(line, tariffs);
    return m === null ? q * p : m;
  }
  function expenseItemsSum(items, tariffs) {
    var sum = 0;
    (Array.isArray(items) ? items : []).forEach(function (e) { sum += itemMoney(e, tariffs); });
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
    return {
      hours: hours, direct: direct, price: Math.max(0, num(record.price)), income: num(record.income),
      revisions: Math.max(0, num(record.revisions != null ? record.revisions : form.revisions)),
      revisionPrice: Math.max(0, num(record.revisionPrice != null ? record.revisionPrice : form.revisionPrice)),
      tasks: taskMap
    };
  }
  // Явная стоимость задачи для клиента. null — не задана, доля считается как раньше.
  function taskCostOverride(task) {
    if (!task || typeof task !== 'object') return null;
    var v = task.reportCost;
    if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) return null;
    if (typeof v !== 'number' && typeof v !== 'string') return null;
    var n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
    if (!isFinite(n)) return null;
    return Math.max(0, n);
  }
  function shares(record) {
    var tasks = getProjectTasks(record);
    var price = Math.max(0, num(record && record.price));
    var out = { project: price, tasks: {}, subs: {} };
    if (!tasks.length) return out;
    var weights = tasks.map(function (t) { var p = plannedTask(t); return p.work + p.expenses; });
    var total = weights.reduce(function (a, b) { return a + b; }, 0);
    if (total <= 0) { weights = tasks.map(function () { return 1; }); total = weights.length; }
    var baseShares = {};
    var project = price;
    tasks.forEach(function (t, i) {
      baseShares[t.id] = price * weights[i] / total;
      var own = taskCostOverride(t);
      out.tasks[t.id] = own === null ? baseShares[t.id] : own;
      if (own !== null) project += own - baseShares[t.id];
    });
    out.project = Math.max(0, project);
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
  function normalizeSubState(rs) {
    return {
      actualHours: nullableActual(rs.actualHours),
      actualExpenses: nullableActual(rs.actualExpenses),
      expenseItems: normalizeExpenseItems(rs.expenseItems),
      team: normalizeTeam(rs.team),
      kind: rs && (rs.kind === 'fix' || rs.kind === 'add') ? rs.kind : 'work',
      comment: rs && rs.comment !== undefined && rs.comment !== null ? String(rs.comment).slice(0, 4000) : '',
      done: rs && rs.done !== undefined && rs.done !== null ? String(rs.done).slice(0, 500) : '',
      responsible: rs && rs.responsible !== undefined && rs.responsible !== null ? String(rs.responsible).slice(0, 160) : '',
      responsiblePercent: rs && rs.responsiblePercent !== null && rs.responsiblePercent !== undefined && rs.responsiblePercent !== '' ? clamp(num(rs.responsiblePercent), 0, 100) : null
    };
  }
  function applyAutoPrices(items, tariffs) {
    (Array.isArray(items) ? items : []).forEach(function (e) {
      if (e && e.autoPrice && e.tariffId) {
        var rate = tariffRate(tariffs, e.tariffId);
        if (rate !== null) e.price = rate;
      }
    });
    return items;
  }
  // Автоцены строк-сервисов: qty = токены, price = цена токена по сервису (средняя/последняя).
  function applyServicePrices(report, store) {
    if (!report || !store) return false;
    var Services = null;
    try { Services = (typeof global !== 'undefined' ? global : window).PricingServices; } catch (e) { Services = null; }
    if (!Services) return false;
    var changed = false;
    function walk(items) {
      (Array.isArray(items) ? items : []).forEach(function (item) {
        if (!item || !item.serviceId || !item.autoPrice) return;
        var svc = Services.find(store, item.serviceId);
        if (!svc) return;
        var rate = Services.priceFor(svc, store);
        if (rate !== null && rate !== undefined && Math.abs(num(item.price) - rate) > 1e-12) { item.price = rate; changed = true; }
      });
    }
    walk(report.expenseItems);
    Object.keys(report.tasks || {}).forEach(function (tid) {
      var rt = report.tasks[tid] || {};
      walk(rt.expenseItems);
      Object.keys(rt.subs || {}).forEach(function (sid) { walk(rt.subs[sid] && rt.subs[sid].expenseItems); });
    });
    return changed;
  }
  function normalizeReport(raw, record) {
    raw = raw && typeof raw === 'object' ? raw : {};
    record = record || {};
    var tasks = {};
    var tariffs = normalizeTariffs(raw.tariffs);
    var rawTasks = raw.tasks && typeof raw.tasks === 'object' ? raw.tasks : {};
    getProjectTasks(record).forEach(function (t) {
      var rt = rawTasks[t.id] && typeof rawTasks[t.id] === 'object' ? rawTasks[t.id] : {};
      var subs = {};
      var rawSubs = rt.subs && typeof rt.subs === 'object' ? rt.subs : {};
      (Array.isArray(t.subs) ? t.subs : []).forEach(function (s) {
        var rs = rawSubs[s.id] && typeof rawSubs[s.id] === 'object' ? rawSubs[s.id] : {};
        subs[s.id] = normalizeSubState(rs);
      });
      tasks[t.id] = {
        actualHours: nullableActual(rt.actualHours),
        actualExpenses: nullableActual(rt.actualExpenses),
        expenseItems: applyAutoPrices(normalizeExpenseItems(rt.expenseItems), tariffs),
        team: normalizeTeam(rt.team),
        comment: rt.comment !== undefined && rt.comment !== null ? String(rt.comment).slice(0, 4000) : '',
        subs: subs,
        collapsed: !!rt.collapsed
      };
    });
    return {
      version: 2,
      recordId: record.id !== undefined && record.id !== null ? String(record.id) : '',
      includeTeamInCost: raw.includeTeamInCost !== false,
      teamPricingMode: raw.teamPricingMode === 'client' ? 'client' : 'deduct',
      actualHours: nullableActual(raw.actualHours),
      actualExpenses: nullableActual(raw.actualExpenses),
      actualRevisions: nullableActual(raw.actualRevisions),
      revisionPrice: nullableActual(raw.revisionPrice),
      expenseItems: applyAutoPrices(normalizeExpenseItems(raw.expenseItems), tariffs),
      taskStructure: Array.isArray(raw.taskStructure) ? JSON.parse(JSON.stringify(raw.taskStructure)) : null,
      tariffs: tariffs,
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
  // Токен-строка без цены считается по тарифу отчёта.
  function addExpenseItems(combined, items, tariffs) {
    var sum = expenseItemsSum(items, tariffs);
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
    report = normalizeReport(report, record);
    // Структура задач из отчёта главнее снимка заказа: в ней новые задачи и их стоимость.
    var view = record;
    if (Array.isArray(report.taskStructure)) {
      view = Object.assign({}, record, { mode: 'project', tasks: report.taskStructure });
      report = normalizeReport(report, view);
    }
    var planned = plannedSummary(view);
    var sharesObj = shares(view);
    var tasks = getProjectTasks(view);
    var basePrice = sharesObj.project;
    var taskCostDelta = basePrice - planned.price;
    var hasTaskCosts = tasks.some(function (t) { return taskCostOverride(t) !== null; });
    var tariffs = report.tariffs;
    var taskNodes = {}, subNodes = {};
    var fixSubs = 0;
    var tokenInfo = { rated: 0, unrated: 0 };
    tasks.forEach(function (t) {
      var rt = report.tasks[t.id] || {};
      var subs = Array.isArray(t.subs) ? t.subs : [];
      var subMap = {};
      var subHours = [], subExpenses = [];
      subs.forEach(function (s) {
        var rs = rt.subs && rt.subs[s.id] ? rt.subs[s.id] : {};
        if (rs.kind === 'fix') fixSubs += 1;
        (rs.expenseItems || []).forEach(function (line) {
          if (isTokenUnit(line.unit)) {
            if (lineMoney(line, tariffs) !== null) tokenInfo.rated += itemMoney(line, tariffs);
            else if (num(line.price) <= 0) tokenInfo.unrated += 1;
          }
        });
        var hn = combine(rs.actualHours === undefined ? null : rs.actualHours, []);
        var en = addExpenseItems(combine(rs.actualExpenses === undefined ? null : rs.actualExpenses, []), rs.expenseItems, tariffs);
        subMap[s.id] = { hours: hn, expenses: en, state: rs };
        subHours.push(hn.value); subExpenses.push(en.value);
      });
      subNodes[t.id] = subMap;
      (rt.expenseItems || []).forEach(function (line) {
        if (isTokenUnit(line.unit)) {
          if (lineMoney(line, tariffs) !== null) tokenInfo.rated += itemMoney(line, tariffs);
          else if (num(line.price) <= 0) tokenInfo.unrated += 1;
        }
      });
      var th = combine(rt.actualHours === undefined ? null : rt.actualHours, subHours);
      var te = addExpenseItems(combine(rt.actualExpenses === undefined ? null : rt.actualExpenses, subExpenses), rt.expenseItems, tariffs);
      taskNodes[t.id] = { hours: th, expenses: te };
    });
    (report.expenseItems || []).forEach(function (line) {
      if (isTokenUnit(line.unit)) {
        if (lineMoney(line, tariffs) !== null) tokenInfo.rated += itemMoney(line, tariffs);
        else if (num(line.price) <= 0) tokenInfo.unrated += 1;
      }
    });
    var projectHours = combine(report.actualHours, tasks.map(function (t) { return taskNodes[t.id].hours.value; }));
    var projectExpenses = addExpenseItems(combine(report.actualExpenses, tasks.map(function (t) { return taskNodes[t.id].expenses.value; })), report.expenseItems, tariffs);
    var project = { hours: projectHours, expenses: projectExpenses };

    var assignments = [];
    function addTeam(team, scope, taskId, subId, base, scopeLabel) {
      (team || []).forEach(function (p) {
        // Собственная доля — не выплата стороннему исполнителю.
        var personName = String(p.name || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU');
        if (personName === 'алиев марат' || personName === 'марат алиев' || personName === 'марат') return;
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
    var includeTeam = report.teamPricingMode === 'client';
    var effectiveDirect = hasDirectData ? directExpenses : planned.direct;
    var totalExpenses = effectiveDirect + teamTotal;

    // Правки: явное число или подзадачи типа «правка».
    var revisionCount = nullableActual(report.actualRevisions);
    var revisionSource = 'explicit';
    if (revisionCount === null && fixSubs > 0) { revisionCount = fixSubs; revisionSource = 'fix-subs'; }
    var hasRevisionsData = revisionCount !== null;
    // Цена правки: из отчёта, иначе из сметы; 0 = правки не тарифицированы.
    var revisionRate = num(report.revisionPrice);
    var revisionRateSource = 'report';
    if (report.revisionPrice === null || report.revisionPrice === undefined || report.revisionPrice === '') {
      if (num(planned.revisionPrice) > 0) { revisionRate = planned.revisionPrice; revisionRateSource = 'calc'; }
      else { revisionRate = 0; revisionRateSource = 'none'; }
    }
    var revisionExtra = hasRevisionsData ? Math.max(0, revisionCount - planned.revisions) : null;
    var revisionBill = revisionExtra !== null ? revisionExtra * revisionRate : 0;
    var taxRate = clamp(num(record.form && record.form.tax), 0, 60) / 100;
    var teamCharge = includeTeam ? teamTotal / (1 - taxRate) : 0;
    // Стоимость задачи из отчёта меняет базу цены клиенту; налог у доплаты тот же, что у сметы.
    var clientPrice = basePrice + revisionBill + teamCharge;
    var overDirect = Math.max(0, effectiveDirect - planned.direct);
    var savedDirect = Math.max(0, planned.direct - effectiveDirect);
    // Изменение стоимости задач, правки и выплаты облагаются тем же налогом, что и исходная цена.
    var netIncome = planned.income + (taskCostDelta + revisionBill + teamCharge) * (1 - taxRate) - overDirect + savedDirect - teamTotal;
    var remaining = netIncome;
    var hasNetData = hasDirectData || teamTotal > 0 || revisionBill > 0 || Math.abs(taskCostDelta) > 0.005;
    return {
      project: project, tasks: taskNodes, subs: subNodes, planned: planned, shares: sharesObj,
      basePrice: basePrice, taskCostDelta: taskCostDelta, hasTaskCosts: hasTaskCosts,
      assignments: assignments, people: people, peopleCount: peopleCount, teamTotal: teamTotal,
      teamOverPrice: Math.max(0, teamTotal - basePrice),
      includeTeam: includeTeam, teamCharge: teamCharge, hasHoursData: hasHoursData, hasDirectData: hasDirectData,
      actualHours: actualHours, directExpenses: directExpenses, totalExpenses: totalExpenses,
      effectiveDirect: effectiveDirect, remaining: remaining, deltaHours: hasHoursData ? actualHours - planned.hours : null,
      deltaDirect: hasDirectData ? directExpenses - planned.direct : null,
      actualRevisions: revisionCount, hasRevisionsData: hasRevisionsData,
      revisionSource: revisionSource, revisionRate: revisionRate, revisionRateSource: revisionRateSource,
      revisionExtra: revisionExtra, revisionBill: revisionBill,
      clientPrice: clientPrice, netIncome: netIncome, hasNetData: hasNetData,
      netDelta: hasNetData ? netIncome - planned.income : null,
      tokenInfo: tokenInfo, fixSubs: fixSubs,
      deltaRevisions: hasRevisionsData ? revisionCount - planned.revisions : null,
      filled: hasHoursData || hasDirectData || hasRevisionsData || teamTotal > 0
    };
  }

  var api = {
    num: num, clamp: clamp, uid: uid, getProjectTasks: getProjectTasks, expenseLineSum: expenseLineSum,
    isTokenUnit: isTokenUnit, normalizeExpenseItems: normalizeExpenseItems, expenseItemsSum: expenseItemsSum,
    normalizeTariffs: normalizeTariffs, tariffRate: tariffRate, lineMoney: lineMoney, itemMoney: itemMoney,
    plannedTask: plannedTask, plannedSummary: plannedSummary, shares: shares, normalizeTeam: normalizeTeam,
    normalizeReport: normalizeReport, createDefaultReport: createDefaultReport, extraExpensesSum: extraExpensesSum, applyServicePrices: applyServicePrices,
    addExpenseItems: addExpenseItems, taskCostOverride: taskCostOverride,
    percentOver: percentOver, getTeam: getTeam, baseFor: baseFor, computeReport: computeReport
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.PricingReportCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
