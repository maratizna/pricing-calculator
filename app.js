(function () {
  'use strict';

  var STORAGE_KEY = 'pricing-calculator-v3';
  var MAX_HISTORY = 200;

  var SERVICES = {
    video:    { label: 'Видеосъёмка', rate: 2500, hours: 4, travelHours: 1, travelCost: 500, revisions: 0, markup: 20, minPrice: 10000 },
    montage:  { label: 'Монтаж видео', rate: 1500, hours: 3, travelHours: 0, travelCost: 0, revisions: 0, markup: 20, minPrice: 5000 },
    site:     { label: 'Создание сайтов', rate: 2000, hours: 8, travelHours: 0, travelCost: 0, revisions: 2, markup: 25, minPrice: 15000 },
    poster:   { label: 'Афиша и билет', rate: 1100, hours: 4, travelHours: 0, travelCost: 0, revisions: 1, markup: 30, minPrice: 4000, toolId: 'midjourney' },
    retouch:  { label: 'Ретушь', rate: 900, hours: 1.5, travelHours: 0, travelCost: 0, revisions: 0, markup: 35, minPrice: 1500, toolId: 'sd' },
    backdrop: { label: 'Задники и генерация', rate: 1000, hours: 2, travelHours: 0, travelCost: 0, revisions: 1, markup: 40, minPrice: 2500, toolId: 'midjourney' },
    custom:   { label: 'Своя услуга', rate: 1500, hours: 2, travelHours: 0, travelCost: 0, revisions: 0, markup: 20, minPrice: 0 }
  };

  var TOOL_DEFAULTS = [
    { id: 'midjourney', name: 'Midjourney', tokens: 6, tokenPrice: 4 },
    { id: 'sd', name: 'Stable Diffusion', tokens: 8, tokenPrice: 2 },
    { id: 'gpt', name: 'ChatGPT', tokens: 20, tokenPrice: 1 },
    { id: 'kling', name: 'Kling (видео)', tokens: 40, tokenPrice: 3 },
    { id: 'voice', name: 'Озвучка ElevenLabs', tokens: 30, tokenPrice: 5 }
  ];

  var state = {
    form: defaultForm(),
    mode: 'order',
    tasks: [],
    subs: [],
    items: [],
    tools: TOOL_DEFAULTS.map(function (t) { return { id: t.id, name: t.name, tokens: t.tokens, tokenPrice: t.tokenPrice }; }),
    ui: { collapsed: {} },
    history: []
  };

  var fileState = {
    supported: typeof window.showSaveFilePicker === 'function',
    handle: null,
    needsPermission: false
  };

  var saveTimer = null;
  var lastCalc = null;
  var lastFormula = null;
  var el = {};
  var openTasks = {};

  var moneyFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  var numFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  var preciseFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 });

  function $(id) { return document.getElementById(id); }

  function num(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    var n = parseFloat(String(value == null ? '' : value).replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  }

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function fmtMoney(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) n = 0;
    return moneyFmt.format(Math.round(n)) + ' ₽';
  }

  function fmtNum(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) n = 0;
    return numFmt.format(n);
  }

  function fmtPrecise(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) n = 0;
    return preciseFmt.format(n);
  }

  function fmtHours(value) { return fmtNum(value) + ' ч'; }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function plural(n) {
    var a = Math.abs(n) % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return 'заказов';
    if (b === 1) return 'заказ';
    if (b >= 2 && b <= 4) return 'заказа';
    return 'заказов';
  }

  function serviceOf(id) { return SERVICES[id] || SERVICES.video; }

  function isProject() { return state.mode === 'project'; }

  function taskStats(t) {
    var expenses = taskExpenseSum(t);
    if (t && Array.isArray(t.subs) && t.subs.length) {
      var subHours = 0;
      var subWork = 0;
      t.subs.forEach(function (s) {
        var h = Math.max(0, num(s.hours));
        subHours += h;
        subWork += h * Math.max(0, num(s.rate));
      });
      return { hours: subHours, work: subWork, rate: subHours > 0 ? subWork / subHours : 0, subs: t.subs.length, expenses: expenses };
    }
    var hours = Math.max(0, num(t && t.hours));
    var rate = Math.max(0, num(t && t.rate));
    return { hours: hours, work: hours * rate, rate: rate, subs: 0, expenses: expenses };
  }

  function projectStats() {
    var hours = 0;
    var work = 0;
    var subCount = 0;
    var expenses = 0;
    state.tasks.forEach(function (t) {
      var st = taskStats(t);
      hours += st.hours;
      work += st.work;
      subCount += st.subs;
      expenses += st.expenses;
    });
    return { hours: hours, work: work, subCount: subCount, expenses: expenses };
  }

  function subsTotal() {
    var total = 0;
    state.subs.forEach(function (s) { total += Math.max(0, num(s.price)); });
    return total;
  }

  function pluralTasks(n) {
    var a = Math.abs(n) % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return 'задач';
    if (b === 1) return 'задача';
    if (b >= 2 && b <= 4) return 'задачи';
    return 'задач';
  }

  function pluralSubs(n) {
    var a = Math.abs(n) % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return 'подзадач';
    if (b === 1) return 'подзадача';
    if (b >= 2 && b <= 4) return 'подзадачи';
    return 'подзадач';
  }

  function pluralRounds(n) {
    var a = Math.abs(n) % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return 'кругов';
    if (b === 1) return 'круг';
    if (b >= 2 && b <= 4) return 'круга';
    return 'кругов';
  }

  function pluralDays(n) {
    var a = Math.abs(n) % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return 'дней';
    if (b === 1) return 'день';
    if (b >= 2 && b <= 4) return 'дня';
    return 'дней';
  }

  function calendarStats(year) {
    if (!window.PricingCalendar) return null;
    var target = Number(year);
    if (!isFinite(target) || target < 2000 || target > 2100) target = new Date().getFullYear();
    try {
      return window.PricingCalendar.stats(window.PricingCalendar.load(), target);
    } catch (e) {
      console.warn('Не удалось прочитать календарь', e);
      return null;
    }
  }

  function downtimeInfo(f) {
    if (f.downtimeSource === 'calendar') {
      var cs = calendarStats(f.downtimeYear);
      if (cs) {
        return { source: 'calendar', weeks: clamp(cs.weeks, 0, 51), days: cs.days, year: cs.year, mode: cs.mode, unit: f.downtimeUnit === 'days' ? 'days' : 'weeks' };
      }
      var fallbackWeeks = clamp(num(f.nonWorkingWeeks), 0, 51);
      return { source: 'manual', weeks: fallbackWeeks, days: fallbackWeeks * 7, fallback: true, unit: f.downtimeUnit === 'days' ? 'days' : 'weeks' };
    }
    var weeks = clamp(num(f.nonWorkingWeeks), 0, 51);
    return { source: 'manual', weeks: weeks, days: weeks * 7, unit: f.downtimeUnit === 'days' ? 'days' : 'weeks' };
  }

  function fmtWeeks(weeks) { return fmtNum(Math.round(weeks * 100) / 100) + ' нед'; }
  function fmtDays(days) { return fmtNum(Math.round(days)) + ' ' + pluralDays(days); }

  function downtimeBreakdownLabel(c) {
    if (c.downtimeSource === 'calendar') return 'Простои: ' + fmtDays(c.downtimeDays) + ' из календаря';
    if (c.downtimeUnit === 'days') return 'Простои: ' + fmtDays(c.downtimeDays) + ' в году';
    return 'Простои: ' + fmtWeeks(c.downtimeWeeks);
  }

  function defaultForm() {
    return {
      service: 'video', clientName: '', hours: 4, rate: 2500, travelHours: 1, travelCost: 500,
      urgency: 0, revisions: 0, tax: 6, nonWorkingWeeks: 6, downtimeUnit: 'weeks', downtimeSource: 'manual', downtimeYear: new Date().getFullYear(), subsMonthly: 0, equipment: 0,
      ordersPerMonth: 4, goalMonthly: 40000, markup: 20, minPrice: 10000,
      internIncome: 18000, internHours: 12,
      offerDeadline: '5 рабочих дней', prepayment: 50, offerValidity: 7,
      offerClient: '', performer: '', contacts: ''
    };
  }

  function normalizeItem(it) {
    if (!it || typeof it !== 'object') return null;
    return {
      id: it.id || uid(),
      kind: it.kind === 'money' ? 'money' : 'tool',
      toolId: it.toolId || '',
      name: String(it.name || ''),
      qty: Math.max(0, num(it.qty)),
      price: Math.max(0, num(it.price))
    };
  }

  function normalizeSub(s) {
    if (!s || typeof s !== 'object') return null;
    return {
      id: s.id || uid(),
      name: String(s.name || ''),
      hours: Math.max(0, num(s.hours)),
      rate: Math.max(0, num(s.rate))
    };
  }

  function normalizeExpense(e) {
    if (!e || typeof e !== 'object') return null;
    return {
      id: e.id || uid(),
      name: String(e.name || ''),
      amount: Math.max(0, num(e.amount))
    };
  }

  function expenseSum(row) { return Math.max(0, num(row && row.amount)); }

  function taskExpenseSum(t) {
    var total = 0;
    if (t && Array.isArray(t.expenses)) t.expenses.forEach(function (e) { total += expenseSum(e); });
    return total;
  }

  function normalizeTask(t) {
    if (!t || typeof t !== 'object') return null;
    return {
      id: t.id || uid(),
      name: String(t.name || ''),
      hours: Math.max(0, num(t.hours)),
      rate: Math.max(0, num(t.rate)),
      subs: Array.isArray(t.subs) ? t.subs.map(normalizeSub).filter(Boolean) : [],
      expenses: Array.isArray(t.expenses) ? t.expenses.map(normalizeExpense).filter(Boolean) : []
    };
  }

  function normalizeSubscription(s) {
    if (!s || typeof s !== 'object') return null;
    return {
      id: s.id || uid(),
      name: String(s.name || ''),
      price: Math.max(0, num(s.price))
    };
  }

  function normalizeTool(t) {
    return { id: t.id || uid(), name: String(t.name || 'Инструмент'), tokens: Math.max(0, num(t.tokens)), tokenPrice: Math.max(0, num(t.tokenPrice)) };
  }

  function findTool(id) {
    for (var i = 0; i < state.tools.length; i++) { if (state.tools[i].id === id) return state.tools[i]; }
    return null;
  }

  function itemSum(it) { return Math.max(0, num(it.qty)) * Math.max(0, num(it.price)); }
  function compute() {
    var f = state.form;
    var proj = projectStats();
    var project = isProject() && state.tasks.length > 0;
    var hours = project ? proj.hours : Math.max(0, num(f.hours));
    var rate = project
      ? (proj.hours > 0 ? proj.work / proj.hours : Math.max(0, num(f.rate)))
      : Math.max(0, num(f.rate));
    var travelHours = Math.max(0, num(f.travelHours));
    var totalHours = hours + travelHours;
    var work = project ? proj.work + travelHours * rate : totalHours * rate;
    var urgency = clamp(num(f.urgency), 0, 200);
    var urgencyAmount = work * urgency / 100;
    var revisions = Math.max(0, num(f.revisions));
    var revisionsAmount = revisions * rate;
    var workTotal = work + urgencyAmount + revisionsAmount;

    var toolsMoney = 0;
    var materials = 0;
    state.items.forEach(function (it) {
      var sum = itemSum(it);
      if (it.kind === 'tool') toolsMoney += sum; else materials += sum;
    });

    var travelCost = Math.max(0, num(f.travelCost));
    var taskExpenses = project ? proj.expenses : 0;
    var ownExpenses = travelCost + materials + toolsMoney;
    var direct = ownExpenses + taskExpenses;
    var orders = Math.max(1, num(f.ordersPerMonth));
    var subs = subsTotal();
    var equip = Math.max(0, num(f.equipment));
    var orderShare = (subs + equip) / orders;
    var cost = workTotal + direct + orderShare;
    var markup = clamp(num(f.markup), 0, 500);
    var markupAmount = cost * markup / 100;
    var base = cost + markupAmount;
    var downtime = downtimeInfo(f);
    var weeks = downtime.weeks;
    var seasonFactor = 52 / (52 - weeks);
    var gross = base * seasonFactor;
    var tax = clamp(num(f.tax), 0, 60);
    var raw = gross / (1 - tax / 100);
    var minPrice = Math.max(0, num(f.minPrice));
    var minApplied = raw < minPrice;
    var price = minApplied ? minPrice : raw;
    var taxAmount = price * tax / 100;
    var income = price - taxAmount - direct - orderShare;
    var eff = totalHours > 0 ? income / totalHours : 0;
    var goal = Math.max(0, num(f.goalMonthly));
    var ordersNeeded = income > 0 && goal > 0 ? Math.ceil(goal / income) : 0;
    var internIncome = Math.max(0, num(f.internIncome));
    var internHours = Math.max(0.1, num(f.internHours));
    var floor = internIncome / (internHours * 52 / 12);

    return {
      hours: hours, rate: rate, travelHours: travelHours, totalHours: totalHours,
      project: project, taskCount: state.tasks.length, subCount: proj.subCount,
      taskHours: proj.hours, taskWork: proj.work,
      work: work, urgency: urgency, urgencyAmount: urgencyAmount, revisions: revisions, revisionsAmount: revisionsAmount,
      workTotal: workTotal, toolsMoney: toolsMoney, materials: materials, travelCost: travelCost,
      taskExpenses: taskExpenses, ownExpenses: ownExpenses,
      direct: direct, orderShare: orderShare, cost: cost, markup: markup, markupAmount: markupAmount,
      subs: subs, equipment: equip, orders: orders,
      base: base, seasonFactor: seasonFactor, gross: gross, nonWorkingWeeks: weeks, downtimeSource: downtime.source,
      downtimeWeeks: weeks, downtimeDays: downtime.days, downtimeYear: downtime.year, downtimeMode: downtime.mode,
      downtimeUnit: downtime.unit, downtimeFallback: !!downtime.fallback, tax: tax, taxAmount: taxAmount,
      raw: raw, minPrice: minPrice, minApplied: minApplied, price: price, income: income,
      eff: eff, goal: goal, ordersNeeded: ordersNeeded, floor: floor
    };
  }

  function setFill(input) {
    var min = num(input.min);
    var max = num(input.max);
    var value = num(input.value);
    var pct = max > min ? (value - min) / (max - min) * 100 : 0;
    input.style.setProperty('--fill', clamp(pct, 0, 100).toFixed(1) + '%');
  }

  function syncSliders() {
    if (!el.hoursRange) return;
    var proj = projectStats();
    var project = isProject() && state.tasks.length > 0;
    var hours = project ? proj.hours : Math.max(0, num(state.form.hours));
    var rate = project
      ? (proj.hours > 0 ? proj.work / proj.hours : Math.max(0, num(state.form.rate)))
      : Math.max(0, num(state.form.rate));

    el.hoursRange.value = String(clamp(hours, 0, num(el.hoursRange.max)));
    el.rateRange.value = String(clamp(rate, 0, num(el.rateRange.max)));
    setFill(el.hoursRange);
    setFill(el.rateRange);

    if (document.activeElement !== el.hoursInput) el.hoursInput.value = String(Math.round(hours * 100) / 100);
    if (document.activeElement !== el.rateInput) el.rateInput.value = String(Math.round(rate));

    el.hoursInput.disabled = project;
    el.rateInput.disabled = project;
    el.hoursRange.disabled = project;
    el.rateRange.disabled = project;
    if (el.priceSliders) el.priceSliders.classList.toggle('is-static', project);
    if (el.sliderNote) {
      el.sliderNote.textContent = project
        ? 'Часы и ставка складываются из задач проекта.'
        : 'Впишите число или потяните ползунок — пересчитается сразу.';
    }

    if (el.heroTasks) {
      el.heroTasks.hidden = !project;
      if (project) {
        el.heroTasks.textContent = '';
        var shown = state.tasks.slice(0, 4);
        shown.forEach(function (t) {
          var row = document.createElement('div');
          row.className = 'hero-task';
          var name = document.createElement('span');
          name.textContent = t.name || 'задача';
          var val = document.createElement('b');
          val.textContent = fmtHours(taskStats(t).hours);
          row.appendChild(name);
          row.appendChild(val);
          el.heroTasks.appendChild(row);
        });
        var rest = state.tasks.length - shown.length;
        if (rest > 0) {
          var more = document.createElement('div');
          more.className = 'hero-task';
          more.textContent = 'ещё ' + rest + ' ' + pluralTasks(rest);
          el.heroTasks.appendChild(more);
        }
      }
    }
  }

  function bdRow(parent, label, value, strong) {
    var row = document.createElement('div');
    row.className = 'bd-row' + (strong ? ' is-strong' : '');
    var dt = document.createElement('dt');
    dt.textContent = label;
    var dd = document.createElement('dd');
    dd.textContent = value;
    row.appendChild(dt);
    row.appendChild(dd);
    parent.appendChild(row);
  }

  function renderBreakdown(c) {
    var list = el.detailsList;
    while (list.firstChild) list.removeChild(list.firstChild);

    if (c.project) {
      bdRow(list, 'Работа: ' + c.taskCount + ' ' + pluralTasks(c.taskCount) +
        (c.subCount > 0 ? ', ' + c.subCount + ' ' + pluralSubs(c.subCount) : '') + ' · ' + fmtHours(c.totalHours), fmtMoney(c.work));
    } else {
      bdRow(list, 'Работа: ' + fmtHours(c.totalHours) + ' × ' + fmtMoney(c.rate), fmtMoney(c.work));
    }
    if (c.urgencyAmount > 0) bdRow(list, 'Срочность ' + fmtNum(c.urgency) + '%', '+' + fmtMoney(c.urgencyAmount));
    if (c.revisionsAmount > 0) bdRow(list, 'Правки: ' + fmtNum(c.revisions) + ' круг', '+' + fmtMoney(c.revisionsAmount));
    if (c.ownExpenses > 0) bdRow(list, 'Генерация и расходы', fmtMoney(c.ownExpenses));
    if (c.taskExpenses > 0) bdRow(list, 'Расходы в задачах', fmtMoney(c.taskExpenses));
    if (c.orderShare > 0) bdRow(list, 'Подписки и оборудование', fmtMoney(c.orderShare));
    if (c.markupAmount > 0) bdRow(list, 'Наценка ' + fmtNum(c.markup) + '%', '+' + fmtMoney(c.markupAmount));
    if (c.taxAmount > 0) bdRow(list, 'Налог ' + fmtNum(c.tax) + '%', '+' + fmtMoney(c.taxAmount));
    if (c.gross - c.base > 0.5) bdRow(list, downtimeBreakdownLabel(c), '+' + fmtMoney(c.gross - c.base));
    if (c.minApplied) bdRow(list, 'Минимум (расчёт давал ' + fmtMoney(c.raw) + ')', fmtMoney(c.price));
    bdRow(list, 'Итого клиенту', fmtMoney(c.price), true);

    el.bdIncome.textContent = fmtMoney(c.income);
    el.sumBadge.textContent = c.minApplied ? 'минимум' : 'себестоимость + наценка';
    el.summaryHint.textContent = c.minApplied
      ? 'Сработал минимум: по расчёту выходило ' + fmtMoney(c.raw) + ', подняли до ' + fmtMoney(c.price) + '.'
      : 'Цена — работа, расходы, наценка, налог и простои. Налог уже включён в сумму для клиента.';
  }

  var formulaStepOpen = {};

  function formulaBtn(value, focus, label) {
    return '<button class="formula-var" type="button" data-focus="' + focus + '" aria-label="' +
      escapeHtml(label || 'Изменить значение') + '">' + value + '</button>';
  }

  function formulaRow(label, value, focus, labelText) {
    var right = focus
      ? formulaBtn(value, focus, labelText || ('Изменить: ' + label))
      : '<b>' + value + '</b>';
    return '<div class="formula-row"><span>' + label + '</span><span class="formula-row-val">' + right + '</span></div>';
  }

  function formulaStep(key, numText, title, result, line, rows, plain, note) {
    return {
      key: key,
      html: '<details class="formula-step" data-step="' + key + '">' +
        '<summary class="formula-step-head">' +
          '<span class="formula-num">' + numText + '</span>' +
          '<span class="formula-step-title">' + title + '</span>' +
          '<span class="formula-step-result">' + result + '</span>' +
          '<span class="formula-chev" aria-hidden="true"></span>' +
        '</summary>' +
        '<div class="formula-step-body">' +
          '<div class="formula-line">' + line + '</div>' +
          '<div class="formula-rows">' + rows + '</div>' +
          (note ? '<p class="formula-step-note">' + note + '</p>' : '') +
        '</div>' +
      '</details>',
      plain: numText + '. ' + title + ': ' + plain + ' = ' + result + '.'
    };
  }

  function focusFormulaField(id) {
    if (!id) return;
    var node = document.getElementById(id);
    if (!node) return;

    if (node.closest) {
      var card = node.closest('[data-card]');
      if (card && card.classList.contains('is-collapsed')) {
        var cardKey = card.getAttribute('data-card');
        if (cardKey && state.ui && state.ui.collapsed) {
          state.ui.collapsed[cardKey] = false;
          applyCollapsed();
        }
      }
      var details = node.closest('details');
      while (details) {
        details.open = true;
        details = details.parentElement && details.parentElement.closest
          ? details.parentElement.closest('details')
          : null;
      }
    }

    var flashNode = node.id === 'downtimeCalendar' && node.closest ? (node.closest('.downtime-field') || node) : node;
    if (flashNode.scrollIntoView) flashNode.scrollIntoView({ behavior: 'smooth', block: 'center' });

    if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(node.tagName)) {
      window.setTimeout(function () {
        try { node.focus({ preventScroll: true }); } catch (e) { node.focus(); }
      }, 280);
    }

    flashNode.classList.add('is-field-flash');
    window.setTimeout(function () { flashNode.classList.remove('is-field-flash'); }, 1800);
  }

  function updateFormulaToggleLabel() {
    if (!el.formulaSteps || !el.formulaToggleAllBtn) return;
    var nodes = el.formulaSteps.querySelectorAll('.formula-step');
    var anyClosed = false;
    for (var i = 0; i < nodes.length; i++) {
      if (!nodes[i].open) { anyClosed = true; break; }
    }
    el.formulaToggleAllBtn.textContent = anyClosed ? 'Развернуть шаги' : 'Свернуть шаги';
  }

  function formulaPlainText() {
    if (!lastFormula) return '';
    var c = lastCalc || compute();
    return 'Формула цены\n\n' + lastFormula.master + '\n\nШаги:\n' + lastFormula.steps.join('\n') +
      '\n\nИтог: клиенту ' + fmtMoney(c.price) + ', на руки ' + fmtMoney(c.income) + ', за час ' + fmtMoney(c.eff) + '.';
  }

  function renderFormula(c) {
    if (!el.formulaSteps) return;
    var steps = [];
    var hoursFocus = c.project ? 'addTaskBtn' : 'hours';

    steps.push(formulaStep('time', '01', 'Время', fmtHours(c.totalHours),
      formulaBtn(fmtHours(c.hours), hoursFocus, 'Изменить часы работы') + ' работы + ' +
        formulaBtn(fmtHours(c.travelHours), 'travelHours', 'Изменить время в дороге') + ' дороги = <strong>' + fmtHours(c.totalHours) + '</strong>',
      formulaRow('Часы работы', fmtHours(c.hours), hoursFocus, 'Изменить часы работы') +
        formulaRow('Дорога', fmtHours(c.travelHours), 'travelHours', 'Изменить время в дороге') +
        formulaRow('Всего времени', fmtHours(c.totalHours)),
      fmtHours(c.hours) + ' работы + ' + fmtHours(c.travelHours) + ' дороги = ' + fmtHours(c.totalHours),
      c.project ? 'Часы — сумма по всем задачам проекта. Дорога входит в оплачиваемое время.' : 'Дорога входит в оплачиваемое время.'));

    if (c.project) {
      steps.push(formulaStep('work', '02', 'Работа', fmtMoney(c.work),
        '<strong>' + fmtMoney(c.taskWork) + '</strong> по задачам + ' +
          formulaBtn(fmtHours(c.travelHours), 'travelHours', 'Изменить время в дороге') + ' × ' +
          formulaBtn(fmtMoney(c.rate) + '/ч', 'addTaskBtn', 'Изменить ставки в задачах') + ' = <strong>' + fmtMoney(c.work) + '</strong>',
        formulaRow('Работа в задачах', fmtMoney(c.taskWork), 'addTaskBtn', 'Изменить задачи') +
          formulaRow('Часы в задачах', fmtHours(c.taskHours), 'addTaskBtn', 'Изменить задачи') +
          formulaRow('Средняя ставка', fmtMoney(c.rate), 'addTaskBtn', 'Изменить задачи') +
          formulaRow('Дорога', fmtMoney(c.travelHours * c.rate), 'travelHours') +
          formulaRow('Работа', fmtMoney(c.work)),
        fmtMoney(c.taskWork) + ' по задачам + ' + fmtHours(c.travelHours) + ' × ' + fmtMoney(c.rate) + ' = ' + fmtMoney(c.work),
        'Часы и ставка берутся из задач проекта; дорога оплачивается по средней ставке.'));
    } else {
      steps.push(formulaStep('work', '02', 'Работа', fmtMoney(c.work),
        formulaBtn(fmtHours(c.totalHours), 'hours', 'Изменить часы работы') + ' × ' +
          formulaBtn(fmtMoney(c.rate) + '/ч', 'rate', 'Изменить ставку') + ' = <strong>' + fmtMoney(c.work) + '</strong>',
        formulaRow('Время', fmtHours(c.totalHours), 'hours') +
          formulaRow('Ставка', fmtMoney(c.rate), 'rate') +
          formulaRow('Работа', fmtMoney(c.work)),
        fmtHours(c.totalHours) + ' × ' + fmtMoney(c.rate) + ' = ' + fmtMoney(c.work)));
    }

    steps.push(formulaStep('extra', '03', 'Надбавки', fmtMoney(c.workTotal),
      formulaBtn(fmtMoney(c.work), 'hours', 'Изменить работу') + ' работа + ' +
        formulaBtn(fmtMoney(c.urgencyAmount), 'urgency', 'Изменить срочность') + ' срочность + ' +
        formulaBtn(fmtMoney(c.revisionsAmount), 'revisions', 'Изменить правки') + ' правки = <strong>' + fmtMoney(c.workTotal) + '</strong>',
      formulaRow('Работа', fmtMoney(c.work), c.project ? 'addTaskBtn' : 'hours') +
        formulaRow('Срочность ' + fmtNum(c.urgency) + '%', fmtMoney(c.urgencyAmount), 'urgency') +
        formulaRow('Правки: ' + fmtNum(c.revisions) + ' ' + pluralRounds(c.revisions), fmtMoney(c.revisionsAmount), 'revisions') +
        formulaRow('Работа с надбавками', fmtMoney(c.workTotal)),
      fmtMoney(c.work) + ' + ' + fmtMoney(c.urgencyAmount) + ' срочности + ' + fmtMoney(c.revisionsAmount) + ' правок = ' + fmtMoney(c.workTotal)));

    steps.push(formulaStep('direct', '04', 'Прямые расходы', fmtMoney(c.direct),
      formulaBtn(fmtMoney(c.travelCost), 'travelCost', 'Изменить транспорт') + ' транспорт + ' +
        formulaBtn(fmtMoney(c.materials), 'addMoneyBtn', 'Добавить материал') + ' материалы + ' +
        formulaBtn(fmtMoney(c.toolsMoney), 'addToolBtn', 'Добавить инструмент') + ' инструменты + ' +
        formulaBtn(fmtMoney(c.taskExpenses), 'tasksCard', 'Открыть задачи') + ' задачи = <strong>' + fmtMoney(c.direct) + '</strong>',
      formulaRow('Транспорт', fmtMoney(c.travelCost), 'travelCost') +
        formulaRow('Материалы', fmtMoney(c.materials), 'addMoneyBtn') +
        formulaRow('Инструменты и токены', fmtMoney(c.toolsMoney), 'addToolBtn') +
        formulaRow('Доп. расходы задач', fmtMoney(c.taskExpenses), 'tasksCard') +
        formulaRow('Прямые расходы', fmtMoney(c.direct)),
      fmtMoney(c.travelCost) + ' + ' + fmtMoney(c.materials) + ' + ' + fmtMoney(c.toolsMoney) + ' + ' + fmtMoney(c.taskExpenses) + ' = ' + fmtMoney(c.direct),
      'Материалы и инструменты — строки из блоков «Генерация и материалы» и «Инструменты и токены».'));

    steps.push(formulaStep('share', '05', 'Доля подписок', fmtMoney(c.orderShare),
      '(' + formulaBtn(fmtMoney(c.subs), 'addSubBtn', 'Изменить подписки') + ' подписки + ' +
        formulaBtn(fmtMoney(c.equipment), 'equipment', 'Изменить оборудование') + ' оборудование) / ' +
        formulaBtn(fmtNum(c.orders), 'ordersPerMonth', 'Изменить число заказов') + ' ' + plural(c.orders) + ' = <strong>' + fmtMoney(c.orderShare) + '</strong>',
      formulaRow('Подписки', fmtMoney(c.subs), 'addSubBtn') +
        formulaRow('Оборудование', fmtMoney(c.equipment), 'equipment') +
        formulaRow('Заказов в месяц', fmtNum(c.orders), 'ordersPerMonth') +
        formulaRow('Доля на заказ', fmtMoney(c.orderShare)),
      '(' + fmtMoney(c.subs) + ' + ' + fmtMoney(c.equipment) + ') / ' + fmtNum(c.orders) + ' ' + plural(c.orders) + ' = ' + fmtMoney(c.orderShare),
      'Постоянные подписки и оборудование делятся на месячное число заказов.'));

    steps.push(formulaStep('cost', '06', 'Себестоимость и наценка', fmtMoney(c.base),
      '(' + fmtMoney(c.workTotal) + ' + ' + fmtMoney(c.direct) + ' + ' + fmtMoney(c.orderShare) + ') = ' +
        fmtMoney(c.cost) + ' × (1 + ' + formulaBtn(fmtNum(c.markup), 'markup', 'Изменить наценку') + '%) = <strong>' + fmtMoney(c.base) + '</strong>',
      formulaRow('Работа с надбавками', fmtMoney(c.workTotal)) +
        formulaRow('Прямые расходы', fmtMoney(c.direct)) +
        formulaRow('Доля подписок', fmtMoney(c.orderShare)) +
        formulaRow('Себестоимость', fmtMoney(c.cost)) +
        formulaRow('Наценка ' + fmtNum(c.markup) + '%', fmtMoney(c.markupAmount), 'markup') +
        formulaRow('База с наценкой', fmtMoney(c.base)),
      '(' + fmtMoney(c.workTotal) + ' + ' + fmtMoney(c.direct) + ' + ' + fmtMoney(c.orderShare) + ') = ' + fmtMoney(c.cost) + ' × (1 + ' + fmtNum(c.markup) + '%) = ' + fmtMoney(c.base),
      'Наценка применяется ко всей себестоимости: работе, расходам и доле подписок.'));

    var calendarSource = c.downtimeSource === 'calendar';
    var seasonDays = Math.round(c.downtimeDays);
    var seasonDaysText = fmtNum(seasonDays) + ' ' + pluralDays(seasonDays);
    var seasonRowLabel = calendarSource
      ? 'Дней отдыха в календаре'
      : (c.downtimeUnit === 'days' ? 'Нерабочих дней в году' : 'Нерабочих недель');
    var seasonRowValue = calendarSource || c.downtimeUnit === 'days' ? seasonDaysText : fmtNum(c.downtimeWeeks);
    var seasonFocus = calendarSource ? 'downtimeCalendar' : 'nonWorkingWeeks';
    var weeksFocus = calendarSource ? 'downtimeCalendar' : 'nonWorkingWeeks';
    var weeksLabel = calendarSource ? 'Изменить дни в календаре' : 'Изменить нерабочие недели';
    var seasonLead = '';
    if (calendarSource) {
      seasonLead = formulaBtn(seasonDaysText, 'downtimeCalendar', 'Изменить дни в календаре') +
        ' из календаря → ' + fmtPrecise(c.downtimeWeeks) + ' нед → ';
    } else if (c.downtimeUnit === 'days') {
      seasonLead = formulaBtn(seasonDaysText, 'nonWorkingWeeks', 'Изменить нерабочие дни') +
        ' в году → ' + fmtPrecise(c.downtimeWeeks) + ' нед → ';
    }
    var seasonRows = formulaRow(seasonRowLabel, seasonRowValue, seasonFocus);
    if (calendarSource || c.downtimeUnit === 'days') {
      seasonRows += formulaRow('Эквивалент недель', fmtPrecise(c.downtimeWeeks));
    }
    seasonRows += formulaRow('Коэффициент', fmtPrecise(c.seasonFactor)) +
      formulaRow('База с наценкой', fmtMoney(c.base)) +
      formulaRow('С учётом простоев', fmtMoney(c.gross));
    var seasonPlain = calendarSource
      ? 'Календарь за ' + c.downtimeYear + ': ' + seasonDays + ' дней отдыха = ' + fmtPrecise(c.downtimeWeeks) +
        ' нед; 52 / (52 − ' + fmtPrecise(c.downtimeWeeks) + ') = ' + fmtPrecise(c.seasonFactor) + '; ' +
        fmtMoney(c.base) + ' × ' + fmtPrecise(c.seasonFactor) + ' = ' + fmtMoney(c.gross)
      : (c.downtimeUnit === 'days'
        ? seasonDays + ' дней в году = ' + fmtPrecise(c.downtimeWeeks) + ' нед; 52 / (52 − ' + fmtPrecise(c.downtimeWeeks) +
          ') = ' + fmtPrecise(c.seasonFactor) + '; ' + fmtMoney(c.base) + ' × ' + fmtPrecise(c.seasonFactor) + ' = ' + fmtMoney(c.gross)
        : '52 / (52 − ' + fmtNum(c.downtimeWeeks) + ') = ' + fmtPrecise(c.seasonFactor) + '; ' +
          fmtMoney(c.base) + ' × ' + fmtPrecise(c.seasonFactor) + ' = ' + fmtMoney(c.gross));
    var seasonMode = window.PricingCalendar && c.downtimeMode ? window.PricingCalendar.labelOfMode(c.downtimeMode) : '';
    var seasonNote = calendarSource
      ? 'Данные из календаря за ' + c.downtimeYear + (seasonMode ? ', режим: ' + seasonMode : '') +
        '. Отметки работы и отдыха меняются на странице «Календарь».'
      : (c.downtimeUnit === 'days'
        ? 'Дни в месяце переводятся в год: 12 месяцев и 7 дней в неделе. Если не работать ' + fmtNum(c.downtimeWeeks) + ' недель, каждый заказ должен приносить больше на этот коэффициент.'
        : 'Если не работать ' + fmtNum(c.downtimeWeeks) + ' недель в году, каждый заказ должен приносить больше на этот коэффициент.');
    steps.push(formulaStep('season', '07', 'Простои', fmtMoney(c.gross),
      seasonLead + '52 / (52 − ' + formulaBtn(fmtNum(c.downtimeWeeks), weeksFocus, weeksLabel) + ') = ' +
        fmtPrecise(c.seasonFactor) + ' → ' + fmtMoney(c.base) + ' × ' + fmtPrecise(c.seasonFactor) + ' = <strong>' + fmtMoney(c.gross) + '</strong>',
      seasonRows,
      seasonPlain,
      seasonNote));

    steps.push(formulaStep('tax', '08', 'Налог и минимум', fmtMoney(c.price),
      fmtMoney(c.gross) + ' / (1 − ' + formulaBtn(fmtNum(c.tax), 'tax', 'Изменить налог') + '%) = ' +
        fmtMoney(c.raw) + ' → max(' + fmtMoney(c.raw) + ', ' + formulaBtn(fmtMoney(c.minPrice), 'minPrice', 'Изменить минимум') + ') = <strong>' + fmtMoney(c.price) + '</strong>',
      formulaRow('Сумма с простоями', fmtMoney(c.gross)) +
        formulaRow('Налог', fmtNum(c.tax) + '%', 'tax') +
        formulaRow('Расчёт до налога', fmtMoney(c.raw)) +
        formulaRow('Минимум', fmtMoney(c.minPrice), 'minPrice') +
        formulaRow('Итог клиенту', fmtMoney(c.price)) +
        formulaRow('Налог в итоге', fmtMoney(c.taxAmount)),
      fmtMoney(c.gross) + ' / (1 − ' + fmtNum(c.tax) + '%) = ' + fmtMoney(c.raw) + '; max(' + fmtMoney(c.raw) + ', ' + fmtMoney(c.minPrice) + ') = ' + fmtMoney(c.price),
      c.minApplied
        ? 'Сработал минимум: расчёт давал ' + fmtMoney(c.raw) + ', цена поднята до ' + fmtMoney(c.price) + '.'
        : 'Минимум не сработал: расчёт выше ' + fmtMoney(c.minPrice) + '.'));

    steps.push(formulaStep('income', '09', 'На руки', fmtMoney(c.income),
      '<strong>' + fmtMoney(c.price) + '</strong> − ' +
        formulaBtn(fmtMoney(c.taxAmount), 'tax', 'Изменить налог') + ' налог − ' +
        formulaBtn(fmtMoney(c.direct), 'travelCost', 'Изменить расходы') + ' расходы − ' +
        formulaBtn(fmtMoney(c.orderShare), 'ordersPerMonth', 'Изменить заказы') + ' подписки = <strong>' + fmtMoney(c.income) + '</strong>',
      formulaRow('Цена клиенту', fmtMoney(c.price)) +
        formulaRow('Налог', fmtMoney(c.taxAmount), 'tax') +
        formulaRow('Прямые расходы', fmtMoney(c.direct)) +
        formulaRow('Доля подписок', fmtMoney(c.orderShare)) +
        formulaRow('На руки', fmtMoney(c.income)) +
        formulaRow('Время', fmtHours(c.totalHours)) +
        formulaRow('За час', fmtMoney(c.eff)),
      fmtMoney(c.price) + ' − ' + fmtMoney(c.taxAmount) + ' − ' + fmtMoney(c.direct) + ' − ' + fmtMoney(c.orderShare) + ' = ' + fmtMoney(c.income),
      'Это деньги после налога, прямых расходов и доли подписок, но до личных трат.'));

    steps.push(formulaStep('goal', '10', 'Цель', c.income > 0 ? c.ordersNeeded + ' ' + plural(c.ordersNeeded) : '—',
      'ceil(' + formulaBtn(fmtMoney(c.goal), 'goalMonthly', 'Изменить цель') + ' / ' + fmtMoney(c.income) + ') = <strong>' +
        (c.income > 0 ? c.ordersNeeded + ' ' + plural(c.ordersNeeded) : 'цель недостижима') + '</strong>',
      formulaRow('Цель в месяц', fmtMoney(c.goal), 'goalMonthly') +
        formulaRow('На руки с заказа', fmtMoney(c.income)) +
        formulaRow('Нужно заказов', c.income > 0 ? c.ordersNeeded + ' ' + plural(c.ordersNeeded) : '—') +
        formulaRow('Оборот', c.income > 0 ? fmtMoney(c.ordersNeeded * c.price) : '—'),
      fmtMoney(c.goal) + ' / ' + fmtMoney(c.income) + ' = ' + (c.income > 0 ? c.ordersNeeded : 'не делится: на руки ≤ 0'),
      c.income > 0 ? 'Столько заказов в месяц нужно, чтобы выйти на цель по деньгам на руки.' : 'На руки ноль или минус — сначала поднимите цену или уберите расходы.'));

    var master = 'Цена = max( мин. ' + fmtMoney(c.minPrice) + ',\n' +
      '  ((' + fmtMoney(c.workTotal) + ' работа + ' + fmtMoney(c.direct) + ' расходы + ' + fmtMoney(c.orderShare) + ' подписки)\n' +
      '   × (1 + ' + fmtNum(c.markup) + '/100)\n' +
      '   × 52/(52 − ' + fmtNum(c.downtimeWeeks) + ' нед' + (c.downtimeSource === 'calendar' ? ' из календаря' : '') + ')\n' +
      '  ) / (1 − ' + fmtNum(c.tax) + '/100)\n' +
      ') = ' + fmtMoney(c.price) + '\n\n' +
      (c.project
        ? 'Работа = ' + fmtMoney(c.taskWork) + ' по задачам + ' + fmtHours(c.travelHours) + ' × ' + fmtMoney(c.rate) + ' = ' + fmtMoney(c.work) +
          '; + срочность ' + fmtMoney(c.urgencyAmount) + ' и правки ' + fmtMoney(c.revisionsAmount) + ' = ' + fmtMoney(c.workTotal)
        : 'Работа = ' + fmtHours(c.totalHours) + ' × ' + fmtMoney(c.rate) + ' = ' + fmtMoney(c.work) +
          '; + срочность ' + fmtMoney(c.urgencyAmount) + ' и правки ' + fmtMoney(c.revisionsAmount) + ' = ' + fmtMoney(c.workTotal));

    el.formulaSteps.innerHTML = steps.map(function (step) { return step.html; }).join('');
    el.formulaMaster.textContent = master;
    el.formulaMode.textContent = c.project ? 'проект · ' + c.taskCount + ' ' + pluralTasks(c.taskCount) : 'один заказ';
    el.formulaCost.textContent = fmtMoney(c.cost);
    el.formulaPrice.textContent = fmtMoney(c.price);
    el.formulaIncome.textContent = fmtMoney(c.income);
    el.formulaEff.textContent = fmtMoney(c.eff);
    el.formulaMinNote.textContent = c.minApplied
      ? 'Минимум сработал: до него выходило ' + fmtMoney(c.raw) + '.'
      : 'Минимум не сработал: расчёт выше ' + fmtMoney(c.minPrice) + '.';

    var nodes = el.formulaSteps.querySelectorAll('.formula-step');
    for (var i = 0; i < nodes.length; i++) {
      (function (node) {
        var key = node.getAttribute('data-step');
        node.open = formulaStepOpen[key] !== false;
        node.addEventListener('toggle', function () {
          formulaStepOpen[key] = node.open;
          updateFormulaToggleLabel();
        });
      })(nodes[i]);
    }
    updateFormulaToggleLabel();

    lastFormula = { master: master, steps: steps.map(function (step) { return step.plain; }) };
  }

  function recalc() {
    var c = compute();
    lastCalc = c;

    el.priceValue.textContent = fmtMoney(c.price);
    el.mobilePrice.textContent = fmtMoney(c.price);
    el.priceBadge.textContent = c.minApplied ? 'минимум' : (c.urgency > 0 ? 'срочно' : 'расчёт');
    el.priceBadge.classList.toggle('is-min', c.minApplied);

    if (c.totalHours <= 0 && c.direct <= 0) {
      el.priceHint.textContent = 'Укажите время и ставку — цена появится сразу.';
    } else if (c.minApplied) {
      el.priceHint.textContent = 'Поднято до минимума: расчёт давал ' + fmtMoney(c.raw) + '.';
    } else {
      el.priceHint.textContent = fmtHours(c.totalHours) + ' с дорогой · наценка ' + fmtNum(c.markup) + '% · налог ' + fmtNum(c.tax) + '%';
    }

    el.kpiIncome.textContent = fmtMoney(c.income);
    el.kpiRate.textContent = fmtMoney(c.eff) + '/ч';
    el.kpiOrders.textContent = c.ordersNeeded > 0 ? c.ordersNeeded + ' ' + plural(c.ordersNeeded) : '—';
    el.kpiIncome.style.color = c.income < 0 ? '#FCA5A5' : '';

    renderBreakdown(c);
    renderFormula(c);

    if (el.tasksLine) {
      if (c.project) {
        el.tasksLine.hidden = false;
        el.tasksLine.textContent = 'Проект: ' + state.tasks.map(function (t) {
          var st = taskStats(t);
          return (t.name || 'задача') + ' — ' + fmtHours(st.hours) + ', ' + fmtMoney(st.work) +
            (st.subs > 0 ? ' (' + st.subs + ' ' + pluralSubs(st.subs) + ')' : '');
        }).join(' · ');
      } else {
        el.tasksLine.hidden = true;
      }
    }

    if (c.ordersNeeded > 0) {
      el.goalLine.textContent = 'Чтобы выйти на ' + fmtMoney(c.goal) + ', нужно ' + c.ordersNeeded + ' ' + plural(c.ordersNeeded) + '.';
      el.goalSub.textContent = 'Выручка ' + fmtMoney(c.ordersNeeded * c.price) + ', на руки ' + fmtMoney(c.ordersNeeded * c.income) + '.';
    } else {
      el.goalLine.textContent = c.income <= 0 ? 'При этих вводных цель не считается: на руки выходит ноль или минус.' : 'Задайте цель в месяц и время работы.';
      el.goalSub.textContent = 'Цель задаётся в блоке «Налог, подписки и простои».';
    }

    var ratio = c.floor > 0 ? c.eff / c.floor : 0;
    el.rateChip.textContent = '×' + ratio.toFixed(1).replace('.', ',') + ' от пола';
    el.rateChip.classList.toggle('is-good', c.eff > 0 && ratio >= 1);
    el.rateChip.classList.toggle('is-warn', c.eff <= 0 || ratio < 1);

    el.floorNote.textContent = fmtMoney(num(state.form.internIncome)) + ' за ' + fmtNum(num(state.form.internHours)) + ' ч/нед — ' + fmtMoney(c.floor) + '/ч.' +
      (c.eff > 0 ? ' Расчёт даёт ' + fmtMoney(c.eff) + '/ч.' : '');
    el.floorHint.textContent = 'Пол: ' + fmtMoney(c.floor) + '/ч. Ниже этой ставки подработка хуже стажировки.';
  }
  function itemSubtitle(it) {
    if (it.kind === 'money') return 'Расход в рублях';
    var tool = findTool(it.toolId);
    if (!tool) return 'Генерация';
    return fmtNum(tool.tokens) + ' токенов × ' + fmtMoney(tool.tokenPrice) + ' = ' + fmtMoney(tool.tokens * tool.tokenPrice) + ' за запуск';
  }

  function createItemRow(it) {
    var row = document.createElement('div');
    row.className = 'item-row';
    row.setAttribute('data-id', it.id);

    var main = document.createElement('div');
    main.className = 'item-main';

    var name = document.createElement('input');
    name.className = 'input item-name';
    name.type = 'text';
    name.value = it.name;
    name.placeholder = it.kind === 'tool' ? 'Инструмент' : 'Расход';
    name.setAttribute('data-field', 'name');
    name.setAttribute('aria-label', it.kind === 'tool' ? 'Название инструмента' : 'Название расхода');
    main.appendChild(name);

    var sub = document.createElement('p');
    sub.className = 'item-sub';
    sub.textContent = itemSubtitle(it);
    main.appendChild(sub);

    var qty = document.createElement('input');
    qty.className = 'input item-qty';
    qty.type = 'number';
    qty.min = '0';
    qty.step = '1';
    qty.value = String(it.qty);
    qty.setAttribute('data-field', 'qty');
    qty.setAttribute('aria-label', 'Количество запусков');
    qty.title = it.kind === 'money' ? 'Расход считается целиком' : 'Сколько запусков';
    qty.disabled = it.kind === 'money';

    var price = document.createElement('input');
    price.className = 'input item-price';
    price.type = 'number';
    price.min = '0';
    price.step = '10';
    price.value = String(Math.round(it.price));
    price.setAttribute('data-field', 'price');
    price.setAttribute('aria-label', it.kind === 'tool' ? 'Цена за запуск' : 'Сумма расхода');
    price.title = it.kind === 'tool' ? 'Цена за один запуск' : 'Сумма расхода';

    var sum = document.createElement('div');
    sum.className = 'item-sum';
    var strong = document.createElement('strong');
    strong.textContent = fmtMoney(itemSum(it));
    sum.appendChild(strong);

    var del = document.createElement('button');
    del.className = 'icon-btn';
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Удалить';
    del.setAttribute('aria-label', 'Удалить строку');
    del.setAttribute('data-action', 'remove');

    row.appendChild(main);
    row.appendChild(qty);
    row.appendChild(price);
    row.appendChild(sum);
    row.appendChild(del);
    return row;
  }

  function renderItems() {
    var list = el.items;
    while (list.firstChild) list.removeChild(list.firstChild);
    state.items.forEach(function (it) { list.appendChild(createItemRow(it)); });
    el.itemsEmpty.hidden = state.items.length > 0;
  }

  function findItem(id) {
    for (var i = 0; i < state.items.length; i++) if (state.items[i].id === id) return state.items[i];
    return null;
  }

  function findTask(id) {
    for (var i = 0; i < state.tasks.length; i++) if (state.tasks[i].id === id) return state.tasks[i];
    return null;
  }

  function updateTasksTotals() {
    if (!el.tasksTotal) return;
    var proj = projectStats();
    var strong = document.createElement('strong');
    strong.textContent = fmtHours(proj.hours) + ' · ' + fmtMoney(proj.work);
    var note = document.createElement('span');
    note.textContent = proj.hours > 0 ? 'средняя ' + fmtMoney(proj.work / proj.hours) + '/ч' : 'добавьте часы и ставку';
    if (proj.expenses > 0) note.textContent += ' · расходы ' + fmtMoney(proj.expenses);
    el.tasksTotal.textContent = '';
    el.tasksTotal.appendChild(strong);
    el.tasksTotal.appendChild(note);
  }

  function createSubscriptionRow(sub) {
    var row = document.createElement('div');
    row.className = 'sub-row';
    row.setAttribute('data-id', sub.id);

    var name = document.createElement('input');
    name.className = 'input sub-name';
    name.type = 'text';
    name.value = sub.name;
    name.placeholder = 'Например, Midjourney';
    name.setAttribute('data-field', 'name');
    name.setAttribute('aria-label', 'Название подписки');
    name.setAttribute('list', 'subNames');

    var priceWrap = document.createElement('div');
    priceWrap.className = 'input-wrap';
    var price = document.createElement('input');
    price.className = 'input sub-price';
    price.type = 'number';
    price.min = '0';
    price.step = '50';
    price.value = String(Math.round(num(sub.price)));
    price.setAttribute('data-field', 'price');
    price.setAttribute('aria-label', 'Стоимость подписки в месяц');
    var unit = document.createElement('span');
    unit.className = 'unit';
    unit.textContent = '₽/мес';
    priceWrap.appendChild(price);
    priceWrap.appendChild(unit);

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.textContent = '×';
    del.title = 'Убрать подписку';
    del.setAttribute('aria-label', 'Убрать подписку');
    del.setAttribute('data-action', 'remove');

    row.appendChild(name);
    row.appendChild(priceWrap);
    row.appendChild(del);
    return row;
  }

  function renderSubs() {
    if (!el.subsList) return;
    while (el.subsList.firstChild) el.subsList.removeChild(el.subsList.firstChild);
    state.subs.forEach(function (sub) {
      if (!sub.id) sub.id = uid();
      el.subsList.appendChild(createSubscriptionRow(sub));
    });
    if (el.subsEmpty) el.subsEmpty.hidden = state.subs.length > 0;
    updateSubsTotal();
  }

  function updateSubsTotal() {
    if (!el.subsTotal) return;
    var total = subsTotal();
    el.subsTotal.textContent = state.subs.length
      ? 'Итого подписок: ' + fmtMoney(total) + '/мес' +
        (num(state.form.ordersPerMonth) > 0 ? ' · в заказе ' + fmtMoney(total / Math.max(1, num(state.form.ordersPerMonth))) : '')
      : 'Итого подписок: 0 ₽/мес';
  }

  function onSubsInput(event) {
    var row = event.target.closest ? event.target.closest('.sub-row') : null;
    if (!row) return;
    var sub = null;
    for (var i = 0; i < state.subs.length; i++) if (state.subs[i].id === row.getAttribute('data-id')) { sub = state.subs[i]; break; }
    if (!sub) return;
    var field = event.target.getAttribute('data-field');
    if (field === 'name') sub.name = event.target.value;
    else if (field === 'price') sub.price = Math.max(0, num(event.target.value));
    updateSubsTotal();
    recalc();
    scheduleSave();
  }

  function onSubsClick(event) {
    var btn = event.target.closest ? event.target.closest('[data-action="remove"]') : null;
    if (!btn) return;
    var row = btn.closest('.sub-row');
    if (!row) return;
    state.subs = state.subs.filter(function (s) { return s.id !== row.getAttribute('data-id'); });
    renderSubs();
    recalc();
    scheduleSave();
  }

  function addSubscription() {
    state.subs.push({ id: uid(), name: '', price: 0 });
    renderSubs();
    recalc();
    scheduleSave();
    var inputs = el.subsList.querySelectorAll('.sub-name');
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  function createTaskRow(task) {
    var metrics = taskStats(task);
    var hasSubs = task.subs && task.subs.length > 0;
    var hasExpenses = task.expenses && task.expenses.length > 0;
    var isOpen = openTasks[task.id] !== undefined ? !!openTasks[task.id] : (hasSubs || hasExpenses);

    var row = document.createElement('div');
    row.className = 'task-row';
    row.setAttribute('data-id', task.id);

    var nameCell = document.createElement('div');
    nameCell.className = 'task-name-cell';

    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'task-toggle';
    toggle.setAttribute('data-action', 'toggle-task');
    toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    toggle.setAttribute('aria-label', isOpen ? 'Свернуть детали задачи' : 'Показать детали задачи');
    var chev = document.createElement('span');
    chev.className = 'chev';
    chev.setAttribute('aria-hidden', 'true');
    toggle.appendChild(chev);
    nameCell.appendChild(toggle);

    var name = document.createElement('input');
    name.className = 'input task-name';
    name.type = 'text';
    name.value = task.name;
    name.placeholder = 'Например, монтаж';
    name.setAttribute('data-field', 'name');
    name.setAttribute('aria-label', 'Название задачи');
    nameCell.appendChild(name);

    if (hasSubs) {
      var count = document.createElement('span');
      count.className = 'sub-count';
      count.textContent = String(task.subs.length);
      count.title = task.subs.length + ' ' + pluralSubs(task.subs.length);
      count.setAttribute('aria-label', task.subs.length + ' ' + pluralSubs(task.subs.length));
      nameCell.appendChild(count);
    }

    var expenseChip = document.createElement('button');
    expenseChip.type = 'button';
    expenseChip.className = 'task-expense-chip' + (metrics.expenses > 0 ? ' has-value' : '');
    expenseChip.textContent = '₽';
    expenseChip.title = metrics.expenses > 0 ? 'Доп. расходы: ' + fmtMoney(metrics.expenses) : 'Добавить доп. расход к задаче';
    expenseChip.setAttribute('aria-label', metrics.expenses > 0 ? 'Доп. расходы: ' + fmtMoney(metrics.expenses) : 'Добавить доп. расход к задаче');
    expenseChip.setAttribute('data-action', 'toggle-task');
    nameCell.appendChild(expenseChip);

    var hoursWrap = document.createElement('div');
    hoursWrap.className = 'input-wrap task-hours-wrap';
    var hours = document.createElement('input');
    hours.className = 'input task-hours';
    hours.type = 'number';
    hours.min = '0';
    hours.step = '0.5';
    hours.value = String(Math.round(metrics.hours * 100) / 100);
    hours.setAttribute('data-field', 'hours');
    hours.setAttribute('aria-label', 'Часы на задачу');
    hours.disabled = hasSubs;
    if (hasSubs) hours.title = 'Сумма часов по подзадачам';
    var hUnit = document.createElement('span');
    hUnit.className = 'unit';
    hUnit.textContent = 'ч';
    hoursWrap.appendChild(hours);
    hoursWrap.appendChild(hUnit);

    var rateWrap = document.createElement('div');
    rateWrap.className = 'input-wrap task-rate-wrap';
    var rate = document.createElement('input');
    rate.className = 'input task-rate';
    rate.type = 'number';
    rate.min = '0';
    rate.step = '50';
    rate.value = String(Math.round(metrics.rate));
    rate.setAttribute('data-field', 'rate');
    rate.setAttribute('aria-label', 'Ставка задачи');
    rate.disabled = hasSubs;
    if (hasSubs) rate.title = 'Средняя ставка по подзадачам';
    var rUnit = document.createElement('span');
    rUnit.className = 'unit';
    rUnit.textContent = '₽/ч';
    rateWrap.appendChild(rate);
    rateWrap.appendChild(rUnit);

    var sum = document.createElement('div');
    sum.className = 'task-sum';
    var strong = document.createElement('strong');
    strong.textContent = fmtMoney(metrics.work);
    sum.appendChild(strong);
    if (metrics.expenses > 0) {
      var expNote = document.createElement('small');
      expNote.className = 'task-expense-note';
      expNote.textContent = '+' + fmtMoney(metrics.expenses);
      sum.appendChild(expNote);
    }

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.textContent = '×';
    del.title = 'Убрать задачу';
    del.setAttribute('aria-label', 'Убрать задачу');
    del.setAttribute('data-action', 'remove');

    row.appendChild(nameCell);
    row.appendChild(hoursWrap);
    row.appendChild(rateWrap);
    row.appendChild(sum);
    row.appendChild(del);
    return row;
  }

  function createSubRow(task, sub) {
    var row = document.createElement('div');
    row.className = 'sub-row-task';
    row.setAttribute('data-task-id', task.id);
    row.setAttribute('data-sub-id', sub.id);

    var name = document.createElement('input');
    name.className = 'input sub-name';
    name.type = 'text';
    name.value = sub.name;
    name.placeholder = 'Часть задачи';
    name.setAttribute('data-field', 'name');
    name.setAttribute('aria-label', 'Название подзадачи');

    var hoursWrap = document.createElement('div');
    hoursWrap.className = 'input-wrap task-hours-wrap';
    var hours = document.createElement('input');
    hours.className = 'input task-hours';
    hours.type = 'number';
    hours.min = '0';
    hours.step = '0.5';
    hours.value = String(sub.hours);
    hours.setAttribute('data-field', 'hours');
    hours.setAttribute('aria-label', 'Часы на подзадачу');
    var hUnit = document.createElement('span');
    hUnit.className = 'unit';
    hUnit.textContent = 'ч';
    hoursWrap.appendChild(hours);
    hoursWrap.appendChild(hUnit);

    var rateWrap = document.createElement('div');
    rateWrap.className = 'input-wrap task-rate-wrap';
    var rate = document.createElement('input');
    rate.className = 'input task-rate';
    rate.type = 'number';
    rate.min = '0';
    rate.step = '50';
    rate.value = String(sub.rate);
    rate.setAttribute('data-field', 'rate');
    rate.setAttribute('aria-label', 'Ставка подзадачи');
    var rUnit = document.createElement('span');
    rUnit.className = 'unit';
    rUnit.textContent = '₽/ч';
    rateWrap.appendChild(rate);
    rateWrap.appendChild(rUnit);

    var sum = document.createElement('div');
    sum.className = 'task-sum';
    var strong = document.createElement('strong');
    strong.textContent = fmtMoney(Math.max(0, num(sub.hours)) * Math.max(0, num(sub.rate)));
    sum.appendChild(strong);

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.textContent = '×';
    del.title = 'Убрать подзадачу';
    del.setAttribute('aria-label', 'Убрать подзадачу');
    del.setAttribute('data-action', 'remove-sub');

    row.appendChild(name);
    row.appendChild(hoursWrap);
    row.appendChild(rateWrap);
    row.appendChild(sum);
    row.appendChild(del);
    return row;
  }

  function createTaskExpenseRow(task, exp) {
    var row = document.createElement('div');
    row.className = 'task-expense-row';
    row.setAttribute('data-task-id', task.id);
    row.setAttribute('data-expense-id', exp.id);

    var name = document.createElement('input');
    name.className = 'input task-expense-name';
    name.type = 'text';
    name.value = exp.name;
    name.placeholder = 'Например, токены или реквизит';
    name.setAttribute('data-field', 'name');
    name.setAttribute('aria-label', 'Название доп. расхода задачи');

    var wrap = document.createElement('div');
    wrap.className = 'input-wrap';
    var amount = document.createElement('input');
    amount.className = 'input task-expense-amount';
    amount.type = 'number';
    amount.min = '0';
    amount.step = '10';
    amount.value = String(Math.round(expenseSum(exp)));
    amount.setAttribute('data-field', 'amount');
    amount.setAttribute('aria-label', 'Сумма доп. расхода задачи');
    var unit = document.createElement('span');
    unit.className = 'unit';
    unit.textContent = '₽';
    wrap.appendChild(amount);
    wrap.appendChild(unit);

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.textContent = '×';
    del.title = 'Убрать расход';
    del.setAttribute('aria-label', 'Убрать расход задачи');
    del.setAttribute('data-action', 'remove-task-expense');

    row.appendChild(name);
    row.appendChild(wrap);
    row.appendChild(del);
    return row;
  }

  function buildSubtasks(task) {
    var box = document.createElement('div');
    box.className = 'subtasks';
    box.setAttribute('data-task-id', task.id);

    if (!task.subs.length) {
      var hint = document.createElement('p');
      hint.className = 'subtask-hint';
      hint.textContent = 'Разбейте задачу на части — часы и ставка сложатся из подзадач.';
      box.appendChild(hint);
    } else {
      task.subs.forEach(function (sub) { box.appendChild(createSubRow(task, sub)); });
    }

    var actions = document.createElement('div');
    actions.className = 'row-actions subtasks-actions';
    var add = document.createElement('button');
    add.type = 'button';
    add.className = 'btn btn-ghost btn-small';
    add.textContent = '+ Подзадача';
    add.setAttribute('data-action', 'add-sub');
    actions.appendChild(add);
    box.appendChild(actions);

    var expenses = document.createElement('div');
    expenses.className = 'task-expenses';

    var head = document.createElement('div');
    head.className = 'task-expenses-head';
    var label = document.createElement('span');
    label.textContent = 'Доп. расходы задачи';
    var total = document.createElement('strong');
    total.textContent = taskExpenseSum(task) > 0 ? fmtMoney(taskExpenseSum(task)) : '0 ₽';
    head.appendChild(label);
    head.appendChild(total);
    expenses.appendChild(head);

    (task.expenses || []).forEach(function (exp) {
      expenses.appendChild(createTaskExpenseRow(task, exp));
    });

    var addExpense = document.createElement('button');
    addExpense.type = 'button';
    addExpense.className = 'btn btn-ghost btn-small task-expense-add';
    addExpense.textContent = '+ Расход в ₽';
    addExpense.setAttribute('data-action', 'add-task-expense');
    expenses.appendChild(addExpense);

    box.appendChild(expenses);
    return box;
  }

  function renderTasks() {
    if (!el.tasksList) return;
    while (el.tasksList.firstChild) el.tasksList.removeChild(el.tasksList.firstChild);
    state.tasks.forEach(function (t) {
      if (!t.id) t.id = uid();
      if (!Array.isArray(t.subs)) t.subs = [];
      if (!Array.isArray(t.expenses)) t.expenses = [];
      el.tasksList.appendChild(createTaskRow(t));
      var isOpen = openTasks[t.id] !== undefined ? !!openTasks[t.id] : (t.subs.length > 0 || t.expenses.length > 0);
      if (isOpen) el.tasksList.appendChild(buildSubtasks(t));
    });
    if (el.tasksEmpty) el.tasksEmpty.hidden = state.tasks.length > 0;
    updateTasksTotals();
  }

  function refreshTaskRow(task) {
    if (!el.tasksList) return;
    var row = el.tasksList.querySelector('.task-row[data-id="' + task.id + '"]');
    if (!row) return;
    var metrics = taskStats(task);
    var hours = row.querySelector('.task-hours');
    var rate = row.querySelector('.task-rate');
    var sum = row.querySelector('.task-sum');
    var strong = sum ? sum.querySelector('strong') : null;
    if (hours) hours.value = String(Math.round(metrics.hours * 100) / 100);
    if (rate) rate.value = String(Math.round(metrics.rate));
    if (strong) strong.textContent = fmtMoney(metrics.work);
    if (sum) {
      var note = sum.querySelector('.task-expense-note');
      if (metrics.expenses > 0) {
        if (!note) {
          note = document.createElement('small');
          note.className = 'task-expense-note';
          sum.appendChild(note);
        }
        note.textContent = '+' + fmtMoney(metrics.expenses);
      } else if (note) {
        note.remove();
      }
    }
    var chip = row.querySelector('.task-expense-chip');
    if (chip) {
      chip.classList.toggle('has-value', metrics.expenses > 0);
      chip.title = metrics.expenses > 0 ? 'Доп. расходы: ' + fmtMoney(metrics.expenses) : 'Добавить доп. расход к задаче';
      chip.setAttribute('aria-label', metrics.expenses > 0 ? 'Доп. расходы: ' + fmtMoney(metrics.expenses) : 'Добавить доп. расход к задаче');
    }
  }

  function findSub(task, subId) {
    if (!task || !Array.isArray(task.subs)) return null;
    for (var i = 0; i < task.subs.length; i++) if (task.subs[i].id === subId) return task.subs[i];
    return null;
  }

  function findExpense(task, expenseId) {
    if (!task || !Array.isArray(task.expenses)) return null;
    for (var i = 0; i < task.expenses.length; i++) if (task.expenses[i].id === expenseId) return task.expenses[i];
    return null;
  }

  function onTasksInput(event) {
    var target = event.target;

    var expenseRow = target.closest ? target.closest('.task-expense-row') : null;
    if (expenseRow) {
      var expenseTask = findTask(expenseRow.getAttribute('data-task-id'));
      var expense = expenseTask ? findExpense(expenseTask, expenseRow.getAttribute('data-expense-id')) : null;
      if (!expense) return;
      var expenseField = target.getAttribute('data-field');
      if (expenseField === 'name') expense.name = target.value;
      else if (expenseField === 'amount') expense.amount = Math.max(0, num(target.value));
      var expBox = expenseRow.closest('.task-expenses');
      var expTotal = expBox ? expBox.querySelector('.task-expenses-head strong') : null;
      if (expTotal) expTotal.textContent = taskExpenseSum(expenseTask) > 0 ? fmtMoney(taskExpenseSum(expenseTask)) : '0 ₽';
      refreshTaskRow(expenseTask);
      updateTasksTotals();
      recalc();
      scheduleSave();
      return;
    }

    var subRow = target.closest ? target.closest('.sub-row-task') : null;
    if (subRow) {
      var subTask = findTask(subRow.getAttribute('data-task-id'));
      var sub = subTask ? findSub(subTask, subRow.getAttribute('data-sub-id')) : null;
      if (!sub) return;
      var subField = target.getAttribute('data-field');
      if (subField === 'name') sub.name = target.value;
      else if (subField === 'hours') sub.hours = Math.max(0, num(target.value));
      else if (subField === 'rate') sub.rate = Math.max(0, num(target.value));
      var subSum = subRow.querySelector('.task-sum strong');
      if (subSum) subSum.textContent = fmtMoney(Math.max(0, num(sub.hours)) * Math.max(0, num(sub.rate)));
      refreshTaskRow(subTask);
      updateTasksTotals();
      renderForm();
      recalc();
      scheduleSave();
      return;
    }

    var row = target.closest ? target.closest('.task-row') : null;
    if (!row) return;
    var task = findTask(row.getAttribute('data-id'));
    if (!task) return;
    if (task.subs && task.subs.length) return;
    var field = target.getAttribute('data-field');
    if (field === 'name') task.name = target.value;
    else if (field === 'hours') task.hours = Math.max(0, num(target.value));
    else if (field === 'rate') task.rate = Math.max(0, num(target.value));
    var metrics = taskStats(task);
    var sum = row.querySelector('.task-sum strong');
    if (sum) sum.textContent = fmtMoney(metrics.work);
    updateTasksTotals();
    renderForm();
    recalc();
    scheduleSave();
  }

  function addSubtask(taskId) {
    var task = findTask(taskId);
    if (!task) return;
    if (!Array.isArray(task.subs)) task.subs = [];
    var first = task.subs.length === 0;
    var metrics = taskStats(task);
    task.subs.push({
      id: uid(),
      name: '',
      hours: first ? Math.max(0, num(task.hours)) : 1,
      rate: first ? Math.max(0, num(task.rate)) : Math.round(metrics.rate || num(task.rate) || 0)
    });
    openTasks[task.id] = true;
    renderTasks();
    renderForm();
    recalc();
    scheduleSave();
    toast(first ? 'Задача разбита: правьте часы и ставку в подзадачах' : 'Подзадача добавлена');
    var rows = el.tasksList.querySelectorAll('.sub-row-task');
    if (rows.length) {
      var last = rows[rows.length - 1].querySelector('.sub-name');
      if (last) last.focus();
    }
  }

  function addTaskExpense(taskId) {
    var task = findTask(taskId);
    if (!task) return;
    if (!Array.isArray(task.expenses)) task.expenses = [];
    task.expenses.push({ id: uid(), name: '', amount: 0 });
    openTasks[task.id] = true;
    renderTasks();
    recalc();
    scheduleSave();
    var rows = el.tasksList.querySelectorAll('.task-expense-row');
    if (rows.length) {
      var last = rows[rows.length - 1].querySelector('.task-expense-name');
      if (last) last.focus();
    }
    toast('Доп. расход добавлен к задаче');
  }

  function onTasksClick(event) {
    var btn = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');

    if (action === 'toggle-task') {
      var toggleRow = btn.closest('.task-row');
      if (!toggleRow) return;
      var id = toggleRow.getAttribute('data-id');
      var taskForToggle = findTask(id);
      var current = openTasks[id] !== undefined
        ? !!openTasks[id]
        : !!(taskForToggle && ((taskForToggle.subs && taskForToggle.subs.length) || (taskForToggle.expenses && taskForToggle.expenses.length)));
      openTasks[id] = !current;
      renderTasks();
      return;
    }

    if (action === 'add-sub') {
      var box = btn.closest('.subtasks');
      if (box) addSubtask(box.getAttribute('data-task-id'));
      return;
    }

    if (action === 'add-task-expense') {
      var expBox = btn.closest('.subtasks');
      if (expBox) addTaskExpense(expBox.getAttribute('data-task-id'));
      return;
    }

    if (action === 'remove-task-expense') {
      var expenseRow = btn.closest('.task-expense-row');
      if (!expenseRow) return;
      var expenseTask = findTask(expenseRow.getAttribute('data-task-id'));
      if (!expenseTask) return;
      expenseTask.expenses = (expenseTask.expenses || []).filter(function (e) {
        return e.id !== expenseRow.getAttribute('data-expense-id');
      });
      openTasks[expenseTask.id] = true;
      renderTasks();
      recalc();
      scheduleSave();
      return;
    }

    if (action === 'remove-sub') {
      var subRow = btn.closest('.sub-row-task');
      if (!subRow) return;
      var task = findTask(subRow.getAttribute('data-task-id'));
      if (!task) return;
      if (task.subs.length === 1) {
        var metrics = taskStats(task);
        task.hours = Math.round(metrics.hours * 100) / 100;
        task.rate = Math.round(metrics.rate);
      }
      task.subs = task.subs.filter(function (s) { return s.id !== subRow.getAttribute('data-sub-id'); });
      openTasks[task.id] = true;
      renderTasks();
      renderForm();
      recalc();
      scheduleSave();
      return;
    }

    if (action === 'remove') {
      var taskRow = btn.closest('.task-row');
      if (!taskRow) return;
      state.tasks = state.tasks.filter(function (t) { return t.id !== taskRow.getAttribute('data-id'); });
      renderTasks();
      renderForm();
      recalc();
      scheduleSave();
    }
  }

  function addTask() {
    var preset = serviceOf(state.form.service);
    state.tasks.push({ id: uid(), name: '', hours: 1, rate: Math.max(0, num(preset.rate)), subs: [], expenses: [] });
    renderTasks();
    renderForm();
    recalc();
    scheduleSave();
    var inputs = el.tasksList.querySelectorAll('.task-name');
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  function applyModeToUI() {
    var project = isProject();
    document.body.classList.toggle('is-project', project);
    if (el.tasksCard) el.tasksCard.hidden = !project;
    if (el.modeSwitch) {
      var buttons = el.modeSwitch.querySelectorAll('.mode-btn');
      for (var i = 0; i < buttons.length; i++) {
        var on = buttons[i].getAttribute('data-mode') === state.mode;
        buttons[i].classList.toggle('is-active', on);
        buttons[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    if (project && state.tasks.length === 0) {
      var preset = serviceOf(state.form.service);
      state.tasks.push({
        id: uid(),
        name: preset.label,
        hours: Math.max(0, num(state.form.hours)) || 1,
        rate: Math.max(0, num(state.form.rate)),
        subs: [],
        expenses: []
      });
    }
  }

  function setMode(mode) {
    var wasProject = isProject();
    state.mode = mode === 'project' ? 'project' : 'order';
    if (wasProject && !isProject()) {
      var proj = projectStats();
      if (proj.hours > 0) {
        state.form.hours = Math.round(proj.hours * 100) / 100;
        state.form.rate = Math.round(proj.work / proj.hours);
      }
    }
    applyModeToUI();
    renderTasks();
    renderForm();
    recalc();
    persist();
    toast(isProject() ? 'Проект: распишите задачи — цена сложится из них' : 'Считаем как один заказ');
  }

  function addToolItem(tool, silent) {
    if (!tool) return;
    state.items.unshift({
      id: uid(),
      kind: 'tool',
      toolId: tool.id,
      name: tool.name,
      qty: 1,
      price: Math.round(tool.tokens * tool.tokenPrice)
    });
    renderItems();
    recalc();
    scheduleSave();
    if (!silent) toast('Добавлено в смету: ' + tool.name);
  }

  function createToolRow(tool) {
    var row = document.createElement('div');
    row.className = 'tool-row';
    row.setAttribute('data-id', tool.id);

    var add = document.createElement('button');
    add.className = 'icon-btn';
    add.type = 'button';
    add.textContent = '+';
    add.title = 'Добавить в смету';
    add.setAttribute('aria-label', 'Добавить ' + tool.name + ' в смету');
    add.setAttribute('data-action', 'add');

    var name = document.createElement('input');
    name.className = 'input tool-name';
    name.type = 'text';
    name.value = tool.name;
    name.setAttribute('data-field', 'name');
    name.setAttribute('aria-label', 'Название инструмента');

    var tokens = document.createElement('input');
    tokens.className = 'input tool-tokens';
    tokens.type = 'number';
    tokens.min = '0';
    tokens.step = '1';
    tokens.value = String(tool.tokens);
    tokens.setAttribute('data-field', 'tokens');
    tokens.setAttribute('aria-label', 'Токенов за запуск');
    tokens.title = 'Токенов за запуск';

    var tokenPrice = document.createElement('input');
    tokenPrice.className = 'input tool-tokenprice';
    tokenPrice.type = 'number';
    tokenPrice.min = '0';
    tokenPrice.step = '0.5';
    tokenPrice.value = String(tool.tokenPrice);
    tokenPrice.setAttribute('data-field', 'tokenPrice');
    tokenPrice.setAttribute('aria-label', 'Цена токена в рублях');
    tokenPrice.title = '₽ за токен';

    var del = document.createElement('button');
    del.className = 'icon-btn';
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Удалить инструмент';
    del.setAttribute('aria-label', 'Удалить инструмент');
    del.setAttribute('data-action', 'remove');

    row.appendChild(add);
    row.appendChild(name);
    row.appendChild(tokens);
    row.appendChild(tokenPrice);
    row.appendChild(del);
    return row;
  }

  function renderTools() {
    var list = el.toolsList;
    while (list.firstChild) list.removeChild(list.firstChild);
    state.tools.forEach(function (tool) { list.appendChild(createToolRow(tool)); });
  }

  function findToolById(id) {
    for (var i = 0; i < state.tools.length; i++) if (state.tools[i].id === id) return state.tools[i];
    return null;
  }

  function refreshItemSubtitles() {
    var rows = el.items.querySelectorAll('.item-row');
    for (var i = 0; i < rows.length; i++) {
      var item = findItem(rows[i].getAttribute('data-id'));
      if (!item) continue;
      var sub = rows[i].querySelector('.item-sub');
      if (sub) sub.textContent = itemSubtitle(item);
    }
  }
  function downtimeInputValue(weeks, unit) {
    var value = unit === 'days' ? weeks * 7 / 12 : weeks;
    return String(Math.round(value * 100) / 100);
  }

  function renderDowntimeReadout() {
    if (!el.downtimeReadout) return;
    var source = state.form.downtimeSource === 'calendar';
    var unit = state.form.downtimeUnit === 'days' ? 'days' : 'weeks';
    var weeks = clamp(num(state.form.nonWorkingWeeks), 0, 51);
    var cs = source ? calendarStats(state.form.downtimeYear) : null;
    if (source) {
      if (cs) {
        el.downtimeReadout.textContent = 'Из календаря за ' + cs.year + ': ' + fmtDays(cs.days) + ' отдыха → ' + fmtWeeks(cs.weeks) + '.';
        if (el.downtimeHint) el.downtimeHint.textContent = 'Берём отмеченные нерабочие дни из календаря. Режим учёта можно поменять на странице «Календарь».';
      } else {
        el.downtimeReadout.textContent = 'Календарь недоступен — считаю по ручному значению: ' + fmtWeeks(weeks) + '.';
        if (el.downtimeHint) el.downtimeHint.textContent = 'Не удалось прочитать календарь. Пока используется ручное значение.';
      }
      return;
    }
    el.downtimeReadout.textContent = unit === 'days'
      ? fmtNum(weeks * 7 / 12) + ' дн/мес = ' + fmtDays(weeks * 7) + ' в году (' + fmtWeeks(weeks) + ').'
      : fmtWeeks(weeks) + ' = ' + fmtDays(weeks * 7) + ' в году.';
    if (el.downtimeHint) el.downtimeHint.textContent = unit === 'days'
      ? 'Сколько дней в среднем месяце вы не работаете. Недели считаются как дни × 12 / 7.'
      : 'Отпуск, праздники, болезни. Ставка растягивается на рабочие недели.';
  }

  function renderDowntime() {
    if (!el.nonWorkingWeeks) return;
    var source = state.form.downtimeSource === 'calendar';
    var unit = state.form.downtimeUnit === 'days' ? 'days' : 'weeks';
    var weeks = clamp(num(state.form.nonWorkingWeeks), 0, 51);
    var cs = source ? calendarStats(state.form.downtimeYear) : null;
    var shownWeeks = cs ? clamp(cs.weeks, 0, 51) : weeks;
    if (el.downtimeLabel) el.downtimeLabel.textContent = unit === 'days' ? 'Нерабочих дней в месяце' : 'Нерабочих недель в году';
    if (el.downtimeUnit) el.downtimeUnit.textContent = unit === 'days' ? 'дн/мес' : 'нед';
    el.nonWorkingWeeks.min = '0';
    el.nonWorkingWeeks.max = unit === 'days' ? '31' : '51';
    el.nonWorkingWeeks.step = '0.5';
    el.nonWorkingWeeks.value = downtimeInputValue(shownWeeks, unit);
    el.nonWorkingWeeks.disabled = source;
    if (el.downtimeCalendar) el.downtimeCalendar.checked = source;
    if (el.downtimeWeeksBtn) {
      el.downtimeWeeksBtn.classList.toggle('is-active', unit === 'weeks');
      el.downtimeWeeksBtn.setAttribute('aria-pressed', unit === 'weeks' ? 'true' : 'false');
    }
    if (el.downtimeDaysBtn) {
      el.downtimeDaysBtn.classList.toggle('is-active', unit === 'days');
      el.downtimeDaysBtn.setAttribute('aria-pressed', unit === 'days' ? 'true' : 'false');
    }
    renderDowntimeReadout();
  }

  function renderForm() {
    var keys = ['service', 'clientName', 'hours', 'rate', 'travelHours', 'travelCost', 'urgency', 'revisions',
      'tax', 'equipment', 'ordersPerMonth', 'goalMonthly', 'markup', 'minPrice',
      'internIncome', 'internHours', 'offerDeadline', 'prepayment', 'offerValidity', 'offerClient', 'performer', 'contacts'];
    keys.forEach(function (key) {
      var node = $(key);
      if (!node) return;
      node.value = state.form[key] == null ? '' : String(state.form[key]);
    });
    renderDowntime();

    var project = isProject() && state.tasks.length > 0;
    if (project) {
      var proj = projectStats();
      el.hours.value = String(Math.round(proj.hours * 100) / 100);
      el.rate.value = proj.hours > 0 ? String(Math.round(proj.work / proj.hours)) : '';
      el.hours.title = 'Сумма часов по задачам проекта';
      el.rate.title = 'Средняя ставка по задачам проекта';
    } else {
      el.hours.title = '';
      el.rate.title = '';
    }
    el.hours.disabled = project;
    el.rate.disabled = project;
    syncSliders();
  }

  function applyPreset(id) {
    var preset = serviceOf(id);
    if (id !== 'custom') {
      if (!isProject()) {
        state.form.hours = preset.hours;
        state.form.rate = preset.rate;
      }
      state.form.travelHours = preset.travelHours;
      state.form.travelCost = preset.travelCost;
      state.form.revisions = preset.revisions;
      state.form.markup = preset.markup;
      state.form.minPrice = preset.minPrice;
      if (preset.toolId && state.items.length === 0) {
        addToolItem(findToolById(preset.toolId), true);
      }
      renderForm();
      toast(isProject() ? 'Пресет применён: часы и ставка — в задачах' : 'Пресет услуги применён — поправьте под себя');
    }
    recalc();
    scheduleSave();
  }

  function bindFields() {
    var numeric = ['hours', 'rate', 'travelHours', 'travelCost', 'urgency', 'revisions',
      'tax', 'equipment', 'ordersPerMonth', 'goalMonthly', 'markup', 'minPrice',
      'internIncome', 'internHours', 'prepayment', 'offerValidity'];

    numeric.forEach(function (key) {
      var node = $(key);
      if (!node) return;
      node.addEventListener('input', function () {
        state.form[key] = num(node.value);
        if (key === 'hours' || key === 'rate') syncSliders();
        if (key === 'ordersPerMonth') updateSubsTotal();
        recalc();
        scheduleSave();
      });
    });

    if (el.nonWorkingWeeks) {
      el.nonWorkingWeeks.addEventListener('input', function () {
        if (el.nonWorkingWeeks.disabled) return;
        var value = Math.max(0, num(el.nonWorkingWeeks.value));
        var weeks = state.form.downtimeUnit === 'days' ? value * 12 / 7 : value;
        state.form.nonWorkingWeeks = clamp(weeks, 0, 51);
        renderDowntimeReadout();
        recalc();
        scheduleSave();
      });
      el.nonWorkingWeeks.addEventListener('change', function () {
        if (el.nonWorkingWeeks.disabled) return;
        var value = Math.max(0, num(el.nonWorkingWeeks.value));
        state.form.nonWorkingWeeks = clamp(state.form.downtimeUnit === 'days' ? value * 12 / 7 : value, 0, 51);
        renderDowntime();
        recalc();
        scheduleSave();
      });
    }

    if (el.downtimeCalendar) {
      el.downtimeCalendar.addEventListener('change', function () {
        state.form.downtimeSource = el.downtimeCalendar.checked ? 'calendar' : 'manual';
        renderDowntime();
        recalc();
        scheduleSave();
      });
    }

    [['downtimeWeeksBtn', 'weeks'], ['downtimeDaysBtn', 'days']].forEach(function (pair) {
      var button = el[pair[0]];
      if (!button) return;
      button.addEventListener('click', function () {
        state.form.downtimeUnit = pair[1];
        renderDowntime();
        recalc();
        scheduleSave();
      });
    });

    window.addEventListener('storage', function (event) {
      if (event.key === 'pricing-calendar-v1' && state.form.downtimeSource === 'calendar') {
        renderDowntime();
        recalc();
      }
    });

    window.addEventListener('pageshow', function () {
      if (state.form.downtimeSource === 'calendar') {
        renderDowntime();
        recalc();
      }
    });

    el.clientName.addEventListener('input', function () {
      state.form.clientName = el.clientName.value;
      scheduleSave();
    });

    ['offerDeadline', 'offerClient', 'performer', 'contacts'].forEach(function (key) {
      var node = $(key);
      if (!node) return;
      node.addEventListener('input', function () {
        state.form[key] = node.value;
        scheduleSave();
      });
    });

    el.service.addEventListener('change', function () {
      state.form.service = el.service.value;
      applyPreset(state.form.service);
    });

    el.hoursRange.addEventListener('input', function () {
      if (el.hoursRange.disabled) return;
      state.form.hours = num(el.hoursRange.value);
      el.hours.value = el.hoursRange.value;
      syncSliders();
      recalc();
      scheduleSave();
    });

    el.rateRange.addEventListener('input', function () {
      if (el.rateRange.disabled) return;
      state.form.rate = num(el.rateRange.value);
      el.rate.value = el.rateRange.value;
      syncSliders();
      recalc();
      scheduleSave();
    });

    [['hoursInput', 'hours'], ['rateInput', 'rate']].forEach(function (pair) {
      var input = el[pair[0]];
      var key = pair[1];
      input.addEventListener('input', function () {
        if (input.disabled) return;
        state.form[key] = Math.max(0, num(input.value));
        el[key].value = input.value;
        syncSliders();
        recalc();
        scheduleSave();
      });
      input.addEventListener('change', function () {
        if (input.disabled) return;
        state.form[key] = Math.max(0, num(input.value));
        syncSliders();
        recalc();
        scheduleSave();
      });
    });
  }

  function onItemsInput(event) {
    var target = event.target;
    var row = target.closest ? target.closest('.item-row') : null;
    if (!row) return;
    var item = findItem(row.getAttribute('data-id'));
    if (!item) return;
    var field = target.getAttribute('data-field');
    if (field === 'name') item.name = target.value;
    if (field === 'qty') item.qty = Math.max(0, num(target.value));
    if (field === 'price') item.price = Math.max(0, num(target.value));
    var sum = row.querySelector('.item-sum strong');
    if (sum) sum.textContent = fmtMoney(itemSum(item));
    recalc();
    scheduleSave();
  }

  function onItemsClick(event) {
    var btn = event.target.closest ? event.target.closest('[data-action="remove"]') : null;
    if (!btn) return;
    var row = btn.closest('.item-row');
    if (!row) return;
    var id = row.getAttribute('data-id');
    state.items = state.items.filter(function (it) { return it.id !== id; });
    row.remove();
    el.itemsEmpty.hidden = state.items.length > 0;
    recalc();
    scheduleSave();
  }

  function onToolsInput(event) {
    var target = event.target;
    var row = target.closest ? target.closest('.tool-row') : null;
    if (!row) return;
    var tool = findToolById(row.getAttribute('data-id'));
    if (!tool) return;
    var field = target.getAttribute('data-field');
    if (field === 'name') tool.name = target.value;
    if (field === 'tokens') tool.tokens = Math.max(0, num(target.value));
    if (field === 'tokenPrice') tool.tokenPrice = Math.max(0, num(target.value));
    refreshItemSubtitles();
    recalc();
    scheduleSave();
  }

  function onToolsClick(event) {
    var target = event.target;
    var row = target.closest ? target.closest('.tool-row') : null;
    if (!row) return;
    var action = target.getAttribute('data-action');
    var tool = findToolById(row.getAttribute('data-id'));
    if (!tool) return;

    if (action === 'add') {
      addToolItem(tool);
      return;
    }

    if (action === 'remove') {
      state.tools = state.tools.filter(function (t) { return t.id !== tool.id; });
      row.remove();
      refreshItemSubtitles();
      scheduleSave();
      toast('Инструмент удалён из справочника');
    }
  }
  var PAY_LABELS = { pending: 'Ждём оплату', partial: 'Частично', paid: 'Оплачено' };
  var summaryMonth = '';

  function findHistoryRecord(id) {
    for (var i = 0; i < state.history.length; i++) if (state.history[i].id === id) return state.history[i];
    return null;
  }

  function normalizePayment(record) {
    if (!record || typeof record !== 'object') return record;
    var price = Math.max(0, num(record.price));
    var status = record.paymentStatus;
    if (!PAY_LABELS[status]) {
      status = num(record.paidAmount) > 0 ? (num(record.paidAmount) >= price ? 'paid' : 'partial') : 'pending';
    }
    record.paymentStatus = status;
    if (status === 'paid') record.paidAmount = price;
    else if (status === 'pending') record.paidAmount = 0;
    else record.paidAmount = clamp(num(record.paidAmount), 0, price);
    if (record.paidAmount > 0 && !record.paidAt) record.paidAt = record.createdAt || Date.now();
    if (record.paymentStatus === 'pending') record.paidAt = null;
    return record;
  }

  function paidOf(record) {
    if (!record) return 0;
    var price = Math.max(0, num(record.price));
    if (record.paymentStatus === 'paid') return price;
    if (record.paymentStatus === 'partial') return clamp(num(record.paidAmount), 0, price);
    return 0;
  }

  function setPaymentStatus(record, status) {
    if (!record) return;
    var price = Math.max(0, num(record.price));
    if (status === 'paid') {
      record.paymentStatus = 'paid';
      record.paidAmount = price;
      record.paidAt = record.paidAt || Date.now();
    } else if (status === 'partial') {
      record.paymentStatus = 'partial';
      var paid = clamp(num(record.paidAmount), 0, price);
      if (paid <= 0 || paid >= price) paid = Math.round(price / 2);
      record.paidAmount = paid;
      record.paidAt = record.paidAt || Date.now();
    } else {
      record.paymentStatus = 'pending';
      record.paidAmount = 0;
      record.paidAt = null;
    }
    normalizePayment(record);
  }

  function saveRecord() {
    var c = compute();
    if (c.totalHours <= 0 && c.direct <= 0) {
      toast('Сначала укажите время или расходы');
      return;
    }
    var project = isProject() && state.tasks.length > 0;
    var record = {
      id: uid(),
      createdAt: Date.now(),
      service: state.form.service,
      serviceLabel: project ? 'Проект · ' + state.tasks.length + ' ' + pluralTasks(state.tasks.length) : serviceOf(state.form.service).label,
      client: String(state.form.clientName || '').trim(),
      mode: state.mode,
      tasks: JSON.parse(JSON.stringify(state.tasks)),
      subs: state.subs.map(function (s) { return Object.assign({}, s); }),
      totalHours: c.totalHours,
      price: Math.round(c.price),
      income: Math.round(c.income),
      eff: Math.round(c.eff),
      paymentStatus: 'pending',
      paidAmount: 0,
      paidAt: null,
      form: Object.assign({}, state.form),
      items: state.items.map(function (it) { return Object.assign({}, it); })
    };
    state.history.unshift(record);
    state.history = state.history.slice(0, MAX_HISTORY);
    renderHistory();
    persist();
    toast('Расчёт сохранён в историю');
  }

  function loadRecord(record) {
    if (!record) return;
    state.form = Object.assign(defaultForm(), record.form || {});
    if (!SERVICES[state.form.service]) state.form.service = 'video';
    state.mode = record.mode === 'project' ? 'project' : 'order';
    state.tasks = Array.isArray(record.tasks) ? record.tasks.map(normalizeTask).filter(Boolean) : [];
    if (Array.isArray(record.subs)) {
      state.subs = record.subs.map(normalizeSubscription).filter(Boolean);
    } else if (num(record.form && record.form.subsMonthly) > 0) {
      state.subs = [{ id: uid(), name: 'Подписки', price: Math.max(0, num(record.form.subsMonthly)) }];
    } else {
      state.subs = [];
    }
    openTasks = {};
    state.items = Array.isArray(record.items) ? record.items.map(normalizeItem).filter(Boolean) : [];
    applyModeToUI();
    renderForm();
    renderTasks();
    renderSubs();
    renderItems();
    recalc();
    scheduleSave();
    if (window.scrollTo) window.scrollTo({ top: 0, behavior: 'smooth' });
    toast('Расчёт загружен в форму');
  }

  function historyCell(text) {
    var td = document.createElement('td');
    td.textContent = text;
    return td;
  }

  function monthKeyOf(ts) {
    var d = new Date(ts || Date.now());
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
  }

  function monthLabelOf(key) {
    var parts = String(key).split('-');
    var date = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
    var text = date.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function updateMonthSummary() {
    if (!el.summaryMonth) return;
    var keys = [];
    state.history.forEach(function (record) {
      var key = monthKeyOf(record.createdAt);
      if (keys.indexOf(key) === -1) keys.push(key);
    });
    keys.sort().reverse();
    var currentKey = monthKeyOf(Date.now());
    if (!summaryMonth || keys.indexOf(summaryMonth) === -1) {
      summaryMonth = keys.indexOf(currentKey) !== -1 ? currentKey : (keys[0] || currentKey);
    }

    var options = keys.slice();
    if (options.indexOf(currentKey) === -1) options.push(currentKey);
    options.sort().reverse();

    while (el.summaryMonth.firstChild) el.summaryMonth.removeChild(el.summaryMonth.firstChild);
    options.forEach(function (key) {
      var option = document.createElement('option');
      option.value = key;
      option.textContent = monthLabelOf(key);
      el.summaryMonth.appendChild(option);
    });
    el.summaryMonth.value = summaryMonth;

    var billed = 0;
    var received = 0;
    var count = 0;
    var paidCount = 0;
    var partialCount = 0;
    state.history.forEach(function (record) {
      if (monthKeyOf(record.createdAt) !== summaryMonth) return;
      normalizePayment(record);
      billed += Math.max(0, num(record.price));
      received += paidOf(record);
      count += 1;
      if (record.paymentStatus === 'paid') paidCount += 1;
      if (record.paymentStatus === 'partial') partialCount += 1;
    });

    var pending = Math.max(0, billed - received);
    el.monthLabel.textContent = monthLabelOf(summaryMonth);
    el.monthBilled.textContent = fmtMoney(billed);
    el.monthReceived.textContent = fmtMoney(received);
    el.monthPending.textContent = fmtMoney(pending);
    el.monthCount.textContent = String(count);
    el.monthBar.style.width = (billed > 0 ? Math.min(100, received / billed * 100) : 0).toFixed(1) + '%';
    if (!count) {
      el.monthNote.textContent = 'В этом месяце пока нет сохранённых заказов.';
    } else {
      el.monthNote.textContent = 'Получено ' + Math.round(billed > 0 ? received / billed * 100 : 0) +
        '% выставленного. Оплачено полностью: ' + paidCount + ' из ' + count +
        (partialCount > 0 ? ', частично: ' + partialCount : '') + '.';
    }
  }

  function createPayCell(record) {
    var td = document.createElement('td');
    td.className = 'pay-cell';
    var wrap = document.createElement('div');
    wrap.className = 'pay-wrap';

    var select = document.createElement('select');
    select.className = 'status-select is-' + record.paymentStatus;
    select.setAttribute('data-action', 'status');
    select.setAttribute('data-id', record.id);
    select.setAttribute('aria-label', 'Статус оплаты заказа');
    Object.keys(PAY_LABELS).forEach(function (key) {
      var option = document.createElement('option');
      option.value = key;
      option.textContent = PAY_LABELS[key];
      select.appendChild(option);
    });
    select.value = record.paymentStatus;
    wrap.appendChild(select);

    if (record.paymentStatus === 'partial') {
      var amountWrap = document.createElement('div');
      amountWrap.className = 'input-wrap paid-wrap';
      var amount = document.createElement('input');
      amount.className = 'input paid-input';
      amount.type = 'number';
      amount.min = '0';
      amount.max = String(Math.round(num(record.price)));
      amount.step = '50';
      amount.value = String(Math.round(paidOf(record)));
      amount.setAttribute('data-action', 'paid-amount');
      amount.setAttribute('data-id', record.id);
      amount.setAttribute('aria-label', 'Сколько уже получено, рублей');
      amount.title = 'Сколько уже получено из ' + fmtMoney(record.price);
      var amountUnit = document.createElement('span');
      amountUnit.className = 'unit';
      amountUnit.textContent = '₽';
      amountWrap.appendChild(amount);
      amountWrap.appendChild(amountUnit);
      wrap.appendChild(amountWrap);
    }

    td.appendChild(wrap);
    td.title = 'Получено ' + fmtMoney(paidOf(record)) + ' из ' + fmtMoney(record.price);
    return td;
  }

  function renderHistory() {
    var body = el.historyBody;
    while (body.firstChild) body.removeChild(body.firstChild);
    el.historyEmpty.hidden = state.history.length > 0;

    state.history.forEach(function (record) {
      normalizePayment(record);
      var tr = document.createElement('tr');
      var date = new Date(record.createdAt || Date.now());

      var tdDate = document.createElement('td');
      tdDate.textContent = date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
      tdDate.title = date.toLocaleString('ru-RU');

      var tdName = document.createElement('td');
      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'link-btn';
      open.textContent = record.client || record.serviceLabel || 'Без названия';
      open.title = 'Загрузить расчёт в форму';
      open.setAttribute('data-action', 'load');
      open.setAttribute('data-id', record.id);
      tdName.appendChild(open);

      var tdDel = document.createElement('td');
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn history-del';
      del.textContent = '×';
      del.title = 'Удалить запись';
      del.setAttribute('aria-label', 'Удалить запись');
      del.setAttribute('data-action', 'remove');
      del.setAttribute('data-id', record.id);
      tdDel.appendChild(del);

      tr.appendChild(tdDate);
      tr.appendChild(tdName);
      tr.appendChild(historyCell(record.serviceLabel || ''));
      tr.appendChild(historyCell(fmtNum(record.totalHours)));
      tr.appendChild(historyCell(fmtMoney(record.price)));
      tr.appendChild(createPayCell(record));
      tr.appendChild(historyCell(fmtMoney(record.income)));
      tr.appendChild(historyCell(fmtMoney(record.eff)));
      tr.appendChild(tdDel);
      body.appendChild(tr);
    });
    updateMonthSummary();
  }

  function onHistoryClick(event) {
    var target = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target) return;
    var id = target.getAttribute('data-id');
    var record = null;
    for (var i = 0; i < state.history.length; i++) if (state.history[i].id === id) record = state.history[i];
    if (!record) return;

    var action = target.getAttribute('data-action');
    if (action === 'load') {
      loadRecord(record);
      return;
    }
    if (action !== 'remove') return;

    state.history = state.history.filter(function (r) { return r.id !== id; });
    renderHistory();
    persist();
    toast('Запись удалена');
  }

  function syncStatusSelect(select, status) {
    if (!select) return;
    select.value = status;
    select.className = 'status-select is-' + status;
  }

  function onHistoryChange(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    var id = target.getAttribute('data-id');
    if (!id) return;
    var record = findHistoryRecord(id);
    if (!record) return;

    if (target.classList.contains('status-select')) {
      setPaymentStatus(record, target.value);
      renderHistory();
      persist();
      return;
    }

    if (target.classList.contains('paid-input')) {
      var price = Math.max(0, num(record.price));
      var amount = clamp(num(target.value), 0, price);
      record.paidAmount = amount;
      record.paymentStatus = amount <= 0 ? 'pending' : (amount >= price ? 'paid' : 'partial');
      record.paidAt = amount > 0 ? (record.paidAt || Date.now()) : null;
      if (event.type === 'change') target.value = String(Math.round(amount));
      var row = target.closest ? target.closest('tr') : null;
      if (row) syncStatusSelect(row.querySelector('.status-select'), record.paymentStatus);
      updateMonthSummary();
      persist();
      if (event.type === 'change') renderHistory();
    }
  }

  function csvCell(value) {
    var s = String(value == null ? '' : value).replace(/ /g, ' ');
    if (s.indexOf(';') !== -1 || s.indexOf('"') !== -1 || s.indexOf('\n') !== -1) {
      return '"' + s.split('"').join('""') + '"';
    }
    return s;
  }

  function download(filename, text, mime, withBom) {
    var blob = new Blob([withBom ? '\ufeff' + text : text], { type: mime + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function exportCsv() {
    if (!state.history.length) {
      toast('История пока пуста');
      return;
    }
    var lines = ['Дата;Время;Заказ;Услуга;Часы;Цена;Оплата;Получено;На руки;₽/ч;Налог %;Наценка %;Минимум ₽;Подписки;Задачи'];
    state.history.forEach(function (record) {
      normalizePayment(record);
      var date = new Date(record.createdAt || Date.now());
      lines.push([
        csvCell(date.toLocaleDateString('ru-RU')),
        csvCell(date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })),
        csvCell(record.client || ''),
        csvCell(record.serviceLabel || ''),
        csvCell(Math.round((record.totalHours || 0) * 100) / 100),
        csvCell(Math.round(record.price || 0)),
        csvCell(PAY_LABELS[record.paymentStatus] || 'Ждём оплату'),
        csvCell(Math.round(paidOf(record))),
        csvCell(Math.round(record.income || 0)),
        csvCell(Math.round(record.eff || 0)),
        csvCell(num(record.form && record.form.tax)),
        csvCell(num(record.form && record.form.markup)),
        csvCell(num(record.form && record.form.minPrice)),
        csvCell(Array.isArray(record.subs) && record.subs.length
          ? record.subs.map(function (s) { return (s.name || 'подписка') + ' ' + fmtMoney(s.price) + '/мес'; }).join(' | ')
          : ''),
        csvCell(record.tasks && record.tasks.length
          ? record.tasks.map(function (t) {
            var st = taskStats(t);
            var text = (t.name || 'задача') + ' ' + fmtNum(st.hours) + ' ч × ' + fmtMoney(st.rate) + ' = ' + fmtMoney(st.work);
            if (t.subs && t.subs.length) {
              text += ' [' + t.subs.map(function (s) {
                return (s.name || 'часть') + ' ' + fmtNum(s.hours) + ' ч × ' + fmtMoney(s.rate);
              }).join('; ') + ']';
            }
            if (st.expenses > 0) text += ' + расходы ' + fmtMoney(st.expenses);
            return text;
          }).join(' | ')
          : '')
      ].join(';'));
    });
    download('история-расчётов.csv', lines.join('\r\n'), 'text/csv', true);
    toast('CSV скачан');
  }

  function exportJson() {
    var payload = {
      app: 'pricing-calculator',
      version: 4,
      exportedAt: new Date().toISOString(),
      history: state.history
    };
    download('история-расчётов.json', JSON.stringify(payload, null, 2), 'application/json', false);
    toast('JSON скачан');
  }

  function importJsonFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result || ''));
        var list = Array.isArray(data) ? data : (data && Array.isArray(data.history) ? data.history : []);
        if (!list.length) {
          toast('В файле нет записей');
          return;
        }
        state.history = mergeHistory(list);
        renderHistory();
        persist();
        toast('Импортировано записей: ' + list.length);
      } catch (e) {
        toast('Не удалось прочитать JSON');
      }
    };
    reader.onerror = function () { toast('Не удалось прочитать файл'); };
    reader.readAsText(file);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
        resolve();
      } catch (e) {
        reject(e);
      }
      area.remove();
    });
  }

  function summaryText() {
    var c = lastCalc || compute();
    var lines = [
      'Заказ: ' + (state.form.clientName || serviceOf(state.form.service).label),
      'Услуга: ' + (c.project ? 'проект из ' + state.tasks.length + ' ' + pluralTasks(state.tasks.length) : serviceOf(state.form.service).label),
      'Время: ' + fmtHours(c.hours) + (c.travelHours > 0 ? ' + дорога ' + fmtHours(c.travelHours) : ''),
      'Ставка: ' + (c.project ? 'средняя ' : '') + fmtMoney(c.rate) + '/ч',
      'Работа: ' + fmtMoney(c.workTotal)
    ];

    if (c.project) {
      lines.splice(2, 0, 'Задачи:');
      var taskLines = [];
      state.tasks.forEach(function (t) {
        var st = taskStats(t);
        taskLines.push('— ' + (t.name || 'задача') + ': ' + fmtHours(st.hours) + ' × ' + fmtMoney(st.rate) + ' = ' + fmtMoney(st.work));
        if (st.subs > 0) {
          t.subs.forEach(function (s) {
            taskLines.push('   · ' + (s.name || 'подзадача') + ': ' + fmtHours(s.hours) + ' × ' + fmtMoney(s.rate) + ' = ' + fmtMoney(num(s.hours) * num(s.rate)));
          });
        }
        if (st.expenses > 0) {
          taskLines.push('   + расходы: ' + fmtMoney(st.expenses));
          (t.expenses || []).forEach(function (e) {
            if (String(e.name || '').trim()) taskLines.push('     · ' + e.name + ': ' + fmtMoney(expenseSum(e)));
          });
        }
      });
      lines.splice.apply(lines, [3, 0].concat(taskLines));
    }

    lines.push('Расходы на заказ: ' + fmtMoney(c.direct));

    if (state.subs.length) {
      lines.push('Подписки:');
      state.subs.forEach(function (s) {
        lines.push('— ' + (s.name || 'подписка') + ': ' + fmtMoney(s.price) + '/мес');
      });
      lines.push('Итого подписок: ' + fmtMoney(subsTotal()) + '/мес');
    }

    lines.push(
      'Подписки и оборудование в заказе: ' + fmtMoney(c.orderShare),
      'Наценка: ' + fmtNum(c.markup) + '%',
      'Налог: ' + fmtNum(c.tax) + '%',
      'Цена клиенту: ' + fmtMoney(c.price),
      'На руки: ' + fmtMoney(c.income),
      'В час: ' + fmtMoney(c.eff) + '/ч'
    );
    return lines.join('\n');
  }

  function utf8ToBase64Url(text) {
    var bytes = new TextEncoder().encode(text);
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function buildOfferData() {
    var c = lastCalc || compute();
    var f = state.form;
    var service = serviceOf(f.service);
    var client = String(f.clientName || '').trim();
    var scope = [];
    if (c.project) {
      state.tasks.forEach(function (t) {
        var name = String(t.name || 'Задача').trim();
        var subs = [];
        (t.subs || []).forEach(function (s) {
          var sub = String(s.name || '').trim();
          if (sub) subs.push(sub);
        });
        scope.push(subs.length ? name + ' — ' + subs.join(', ') : name);
      });
    }
    if (!scope.length) scope.push(service.label);

    var revisions = Math.max(0, num(f.revisions));
    var offerClient = String(f.offerClient || '').trim();
    var terms = [];
    if (offerClient) terms.push(['Клиент', offerClient]);
    terms.push(
      ['Срок', String(f.offerDeadline || '').trim() || 'по согласованию'],
      ['Предоплата', fmtNum(clamp(num(f.prepayment), 0, 100)) + '%'],
      ['Правки', revisions > 0 ? fmtNum(revisions) + ' ' + pluralRounds(revisions) : '1 круг'],
      ['Смета действует', fmtNum(Math.max(1, num(f.offerValidity))) + ' дн.']
    );

    var includes = [];
    if (c.taskExpenses > 0) includes.push('доп. расходы по задачам');
    if (c.ownExpenses > 0) includes.push('материалы и генерация');
    includes.push('подготовка и согласование');
    if (revisions > 0) includes.push('правки');

    return {
      v: 1,
      c: client,
      s: service.label,
      sc: scope,
      p: Math.round(c.price),
      d: new Date().toISOString(),
      t: terms,
      i: includes,
      pf: String(f.performer || '').trim(),
      ct: String(f.contacts || '').trim()
    };
  }

  function offerLink() {
    var base = location.href.split('#')[0].split('?')[0];
    if (/\/$/.test(base)) base += 'offer.html';
    else base = base.replace(/[^\/]*$/, 'offer.html');
    return base + '#d=' + utf8ToBase64Url(JSON.stringify(buildOfferData()));
  }

  function openClientOffer() {
    var url = offerLink();
    var win = window.open(url, '_blank');
    if (!win) {
      toast('Браузер заблокировал окно. Разрешите всплывающие окна для этой страницы.');
      return;
    }
    win.focus();
    copyText(url).then(function () {
      toast('Смета открыта: ссылка скопирована, можно отправить клиенту');
    }).catch(function () {
      toast('Смета открыта в новой вкладке');
    });
  }

  function persist() {
    var payload = { form: state.form, mode: state.mode, tasks: state.tasks, subs: state.subs, items: state.items, tools: state.tools, ui: state.ui, history: state.history };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      el.saveStatus.textContent = 'Черновик сохранён';
    } catch (e) {
      el.saveStatus.textContent = 'Не удалось сохранить в браузере';
    }
    writeHistoryFile(false);
  }

  function scheduleSave() {
    el.saveStatus.textContent = 'Сохраняю…';
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      persist();
    }, 350);
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return;
      if (data.form) state.form = Object.assign(defaultForm(), data.form);
      if (data.mode === 'project') state.mode = 'project';
      if (Array.isArray(data.tasks)) state.tasks = data.tasks.map(normalizeTask).filter(Boolean);
      if (Array.isArray(data.subs)) {
        state.subs = data.subs.map(normalizeSubscription).filter(Boolean);
      } else if (num(data.form && data.form.subsMonthly) > 0) {
        state.subs = [{ id: uid(), name: 'Подписки', price: Math.max(0, num(data.form.subsMonthly)) }];
      }
      state.form.subsMonthly = 0;
      if (data.ui && typeof data.ui === 'object') {
        state.ui = {
          collapsed: data.ui.collapsed && typeof data.ui.collapsed === 'object' ? data.ui.collapsed : {},
          quick: data.ui.quick === true
        };
      }
      if (Array.isArray(data.tools) && data.tools.length) state.tools = data.tools.map(normalizeTool);
      if (Array.isArray(data.items)) state.items = data.items.map(normalizeItem).filter(Boolean);
      if (Array.isArray(data.history)) state.history = data.history.filter(Boolean).map(normalizePayment).slice(0, MAX_HISTORY);
    } catch (e) {
      console.warn('Не удалось прочитать черновик', e);
    }
  }
  function mergeHistory(extra) {
    var map = {};
    var all = state.history.concat(Array.isArray(extra) ? extra : []);
    all.forEach(function (record) {
      if (!record || typeof record !== 'object') return;
      if (!record.id) record.id = uid();
      map[record.id] = normalizePayment(record);
    });
    return Object.keys(map).map(function (key) { return map[key]; }).sort(function (a, b) {
      return (b.createdAt || 0) - (a.createdAt || 0);
    }).slice(0, MAX_HISTORY);
  }

  function idbOpen() {
    return new Promise(function (resolve, reject) {
      if (!('indexedDB' in window)) { reject(new Error('no-indexeddb')); return; }
      var req = indexedDB.open('pricing-calculator', 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbGet(key) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('kv', 'readonly');
        var req = tx.objectStore('kv').get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function idbSet(key, value) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function updateFileStatus() {
    if (!fileState.supported) {
      el.fileStatus.textContent = 'Браузер не умеет писать в файл. Скачайте JSON, чтобы сохранить историю.';
      el.connectFileBtn.hidden = true;
      return;
    }
    el.connectFileBtn.hidden = false;
    if (!fileState.handle) {
      el.fileStatus.textContent = 'История хранится в этом браузере. Подключите файл — и она будет записываться на диск автоматически.';
      return;
    }
    el.fileStatus.textContent = fileState.needsPermission
      ? 'Файл «' + fileState.handle.name + '» ждёт разрешения: нажмите «Подключить файл» ещё раз.'
      : 'Файл «' + fileState.handle.name + '» подключён: история записывается автоматически.';
  }

  function writeHistoryFile(force) {
    var handle = fileState.handle;
    if (!handle) return Promise.resolve();
    return handle.queryPermission({ mode: 'readwrite' }).then(function (perm) {
      if (perm !== 'granted') {
        if (!force) {
          fileState.needsPermission = true;
          updateFileStatus();
          return null;
        }
        return handle.requestPermission({ mode: 'readwrite' }).then(function (next) {
          if (next !== 'granted') {
            fileState.needsPermission = true;
            updateFileStatus();
            return null;
          }
          return 'ok';
        });
      }
      return 'ok';
    }).then(function (stateName) {
      if (stateName !== 'ok') return null;
      fileState.needsPermission = false;
      var payload = JSON.stringify({
        app: 'pricing-calculator',
        version: 3,
        updatedAt: new Date().toISOString(),
        history: state.history
      }, null, 2);
      return handle.createWritable().then(function (writer) {
        return writer.write(payload).then(function () { return writer.close(); });
      });
    }).then(function () {
      updateFileStatus();
    }).catch(function (e) {
      console.warn('Не удалось записать файл', e);
    });
  }

  function initFile() {
    if (!fileState.supported) {
      updateFileStatus();
      return Promise.resolve();
    }
    el.connectFileBtn.hidden = false;
    return idbGet('history-file').then(function (handle) {
      if (!handle) {
        updateFileStatus();
        return null;
      }
      fileState.handle = handle;
      return handle.queryPermission({ mode: 'readwrite' }).then(function (perm) {
        if (perm !== 'granted') {
          fileState.needsPermission = true;
          updateFileStatus();
          return null;
        }
        return handle.getFile().then(function (file) {
          return file.text();
        }).then(function (text) {
          if (!text) return null;
          var data = JSON.parse(text);
          if (data && Array.isArray(data.history) && data.history.length) {
            state.history = mergeHistory(data.history);
            renderHistory();
            persist();
          }
          return null;
        }).catch(function () { return null; });
      });
    }).catch(function (e) {
      console.warn('Файл истории недоступен', e);
      updateFileStatus();
    });
  }

  function connectFile() {
    if (!fileState.supported) return;
    window.showSaveFilePicker({
      suggestedName: 'история-расчётов.json',
      types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }]
    }).then(function (handle) {
      if (!handle) return;
      return handle.getFile().then(function (file) {
        return file.text();
      }).then(function (text) {
        if (!text) return;
        var data = JSON.parse(text);
        if (data && Array.isArray(data.history) && data.history.length) {
          state.history = mergeHistory(data.history);
          renderHistory();
        }
      }).catch(function () { return; }).then(function () {
        fileState.handle = handle;
        fileState.needsPermission = false;
        return idbSet('history-file', handle);
      }).then(function () {
        return writeHistoryFile(true);
      }).then(function () {
        toast('Файл подключён: история пишется автоматически');
        updateFileStatus();
      });
    }).catch(function (e) {
      if (e && e.name === 'AbortError') return;
      console.warn(e);
      toast('Не удалось подключить файл');
    });
  }

  var toastTimer = null;

  function toast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.remove('show');
      toastTimer = null;
    }, 2600);
  }

  function bindButtons() {
    if (el.quickModeBtn) {
      el.quickModeBtn.addEventListener('click', function () {
        state.ui.quick = !(state.ui && state.ui.quick);
        applyQuickMode();
        scheduleSave();
        toast(state.ui.quick ? 'Быстрый режим: только основное' : 'Показаны все блоки');
      });
    }

    el.resetBtn.addEventListener('click', function () {
      if (!window.confirm('Сбросить форму? История заказов останется.')) return;
      state.form = defaultForm();
      state.mode = 'order';
      state.tasks = [];
      state.subs = [];
      state.items = [];
      openTasks = {};
      applyModeToUI();
      renderForm();
      renderTasks();
      renderSubs();
      renderItems();
      recalc();
      persist();
      toast('Форма сброшена');
    });

    el.saveBtn.addEventListener('click', saveRecord);
    el.mobileSaveBtn.addEventListener('click', saveRecord);
    if (el.offerBtn) el.offerBtn.addEventListener('click', openClientOffer);

    el.copyBtn.addEventListener('click', function () {
      copyText(summaryText()).then(function () {
        toast('Расчёт скопирован');
      }).catch(function () {
        toast('Не удалось скопировать');
      });
    });

    if (el.formulaSteps) {
      el.formulaSteps.addEventListener('click', function (event) {
        var btn = event.target.closest ? event.target.closest('[data-focus]') : null;
        if (!btn || !el.formulaSteps.contains(btn)) return;
        event.preventDefault();
        focusFormulaField(btn.getAttribute('data-focus'));
      });
    }

    if (el.formulaToggleAllBtn) {
      el.formulaToggleAllBtn.addEventListener('click', function () {
        if (!el.formulaSteps) return;
        var nodes = el.formulaSteps.querySelectorAll('.formula-step');
        var allOpen = true;
        for (var i = 0; i < nodes.length; i++) {
          if (!nodes[i].open) { allOpen = false; break; }
        }
        for (var j = 0; j < nodes.length; j++) {
          nodes[j].open = !allOpen;
          formulaStepOpen[nodes[j].getAttribute('data-step')] = !allOpen;
        }
        el.formulaToggleAllBtn.textContent = allOpen ? 'Развернуть шаги' : 'Свернуть шаги';
      });
    }

    if (el.formulaCopyBtn) {
      el.formulaCopyBtn.addEventListener('click', function () {
        copyText(formulaPlainText()).then(function () {
          toast('Формула скопирована');
        }).catch(function () {
          toast('Не удалось скопировать');
        });
      });
    }

    el.scrollHistoryBtn.addEventListener('click', function () {
      if (el.history.scrollIntoView) el.history.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    el.exportCsvBtn.addEventListener('click', exportCsv);
    el.exportJsonBtn.addEventListener('click', exportJson);

    el.importJsonBtn.addEventListener('click', function () { el.importFile.click(); });
    el.importFile.addEventListener('change', function () {
      importJsonFile(el.importFile.files && el.importFile.files[0]);
      el.importFile.value = '';
    });

    el.connectFileBtn.addEventListener('click', connectFile);

    el.clearHistoryBtn.addEventListener('click', function () {
      if (!state.history.length) { toast('История уже пуста'); return; }
      if (!window.confirm('Очистить всю историю? Это необратимо.')) return;
      state.history = [];
      renderHistory();
      persist();
      toast('История очищена');
    });

    el.historyBody.addEventListener('click', onHistoryClick);
    el.historyBody.addEventListener('change', onHistoryChange);
    el.historyBody.addEventListener('input', onHistoryChange);
    if (el.summaryMonth) {
      el.summaryMonth.addEventListener('change', function () {
        summaryMonth = el.summaryMonth.value;
        updateMonthSummary();
      });
    }
    el.items.addEventListener('input', onItemsInput);
    el.items.addEventListener('click', onItemsClick);
    el.toolsList.addEventListener('input', onToolsInput);
    el.toolsList.addEventListener('click', onToolsClick);

    if (el.modeSwitch) {
      el.modeSwitch.addEventListener('click', function (event) {
        var btn = event.target.closest ? event.target.closest('[data-mode]') : null;
        if (!btn) return;
        var mode = btn.getAttribute('data-mode');
        if (mode === state.mode) return;
        setMode(mode);
      });
    }

    if (el.addTaskBtn) el.addTaskBtn.addEventListener('click', addTask);
    if (el.addSubBtn) el.addSubBtn.addEventListener('click', addSubscription);
    if (el.subsList) {
      el.subsList.addEventListener('input', onSubsInput);
      el.subsList.addEventListener('click', onSubsClick);
    }

    document.addEventListener('click', function (event) {
      var head = event.target.closest ? event.target.closest('.card-head') : null;
      if (!head) return;
      toggleCard(head.closest('[data-card]'));
    });
    if (el.tasksList) {
      el.tasksList.addEventListener('input', onTasksInput);
      el.tasksList.addEventListener('click', onTasksClick);
    }

    el.addMoneyBtn.addEventListener('click', function () {
      state.items.unshift({ id: uid(), kind: 'money', toolId: '', name: '', qty: 1, price: 0 });
      renderItems();
      recalc();
      scheduleSave();
      var inputs = el.items.querySelectorAll('.item-name');
      if (inputs.length) inputs[0].focus();
    });

    el.addToolBtn.addEventListener('click', function () {
      var tool = state.tools[0];
      if (!tool) { toast('Сначала добавьте инструмент в справочник'); return; }
      addToolItem(tool);
    });

    el.addToolDefBtn.addEventListener('click', function () {
      state.tools.push({ id: uid(), name: 'Новый инструмент', tokens: 10, tokenPrice: 1 });
      renderTools();
      scheduleSave();
    });
  }

  function applyQuickMode() {
    if (!state.ui || typeof state.ui !== 'object') state.ui = { collapsed: {}, quick: false };
    var on = state.ui.quick === true;
    document.body.classList.toggle('quick-mode', on);
    if (el.quickModeBtn) {
      el.quickModeBtn.textContent = on ? 'Обычный' : 'Быстро';
      el.quickModeBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function applyCollapsed() {
    if (!state.ui || typeof state.ui !== 'object') state.ui = { collapsed: {}, quick: false };
    if (!state.ui.collapsed || typeof state.ui.collapsed !== 'object') state.ui.collapsed = {};
    if (typeof state.ui.quick !== 'boolean') state.ui.quick = false;
    var cards = document.querySelectorAll('[data-card]');
    for (var i = 0; i < cards.length; i++) {
      var key = cards[i].getAttribute('data-card');
      var collapsed = state.ui.collapsed[key] === true;
      cards[i].classList.toggle('is-collapsed', collapsed);
      var btn = cards[i].querySelector('.card-toggle');
      if (btn) {
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        btn.setAttribute('aria-label', collapsed ? 'Развернуть блок' : 'Свернуть блок');
      }
    }
  }

  function toggleCard(card) {
    if (!card) return;
    var key = card.getAttribute('data-card');
    if (!key) return;
    if (!state.ui) state.ui = { collapsed: {}, quick: false };
    if (!state.ui.collapsed) state.ui.collapsed = {};
    if (typeof state.ui.quick !== 'boolean') state.ui.quick = false;
    state.ui.collapsed[key] = !state.ui.collapsed[key];
    applyCollapsed();
    scheduleSave();
  }

  function collectEls() {
    var ids = ['saveStatus', 'resetBtn', 'service', 'clientName', 'hours', 'rate', 'travelHours', 'travelCost',
      'urgency', 'revisions', 'items', 'itemsEmpty', 'addToolBtn', 'addMoneyBtn', 'catalog', 'toolsList',
      'addToolDefBtn', 'tax', 'nonWorkingWeeks', 'downtimeLabel', 'downtimeUnit', 'downtimeReadout', 'downtimeHint', 'downtimeCalendar', 'downtimeWeeksBtn', 'downtimeDaysBtn', 'calendarLink', 'subsMonthly', 'equipment', 'ordersPerMonth', 'goalMonthly',
      'markup', 'minPrice', 'internDetails', 'internIncome', 'internHours', 'floorHint', 'priceValue',
      'priceBadge', 'priceHint', 'kpiIncome', 'kpiRate', 'kpiOrders', 'detailsList', 'bdIncome', 'summaryHint', 'sumBadge',
      'tasksLine', 'saveBtn', 'offerBtn', 'copyBtn', 'scrollHistoryBtn', 'goalLine', 'goalSub', 'rateChip', 'floorNote', 'exportCsvBtn',
      'exportJsonBtn', 'importJsonBtn', 'importFile', 'connectFileBtn', 'clearHistoryBtn', 'fileStatus',
      'historyBody', 'historyEmpty', 'mobilePrice', 'mobileSaveBtn', 'toast', 'hoursRange', 'hoursInput', 'rateRange',
      'rateInput', 'sliderNote', 'priceSliders', 'modeSwitch', 'tasksCard', 'tasksList', 'tasksEmpty', 'tasksTotal',
      'addTaskBtn', 'heroTasks', 'subsList', 'subsEmpty', 'subsTotal', 'addSubBtn', 'history',
      'quickModeBtn', 'summaryMonth', 'monthLabel', 'monthBilled', 'monthReceived', 'monthPending',
      'monthCount', 'monthBar', 'monthNote', 'formulaSteps', 'formulaMaster', 'formulaMode', 'formulaCost',
      'formulaPrice', 'formulaIncome', 'formulaEff', 'formulaMinNote', 'formulaToggleAllBtn', 'formulaCopyBtn'];
    ids.forEach(function (id) { el[id] = $(id); });
  }

  function applyDowntimeQuery() {
    var changed = false;
    try {
      var params = new URLSearchParams(window.location.search);
      if (params.get('downtime') === 'calendar' && state.form.downtimeSource !== 'calendar') {
        state.form.downtimeSource = 'calendar';
        changed = true;
      }
      var year = Number(params.get('year'));
      if (isFinite(year) && year >= 2000 && year <= 2100 && Math.round(year) !== Number(state.form.downtimeYear)) {
        state.form.downtimeYear = Math.round(year);
        changed = true;
      }
    } catch (e) {
      console.warn('Не удалось прочитать параметры адреса', e);
    }
    if (changed) scheduleSave();
  }

  function init() {
    collectEls();
    loadLocal();
    applyDowntimeQuery();
    applyCollapsed();
    applyQuickMode();
    applyModeToUI();
    bindFields();
    bindButtons();
    renderForm();
    renderTasks();
    renderItems();
    renderTools();
    renderSubs();
    renderHistory();
    recalc();
    initFile();
    document.documentElement.setAttribute('data-app-ready', '1');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
