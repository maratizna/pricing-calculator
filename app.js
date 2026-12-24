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
    executors: [],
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
  // Что показывать в верхней карточке цены: факт из отчёта или смету. Не сохраняется:
  // при открытии заказа по умолчанию показываем факт, если он уже заполнен.
  var priceMethod = 'fact';
  var el = {};
  var openTasks = {};
  var openHistory = {};
  var dragTaskId = null;

  var moneyFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  var numFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  var preciseFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 });

  function $(id) { return document.getElementById(id); }

  function num(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    var n = parseFloat(String(value == null ? '' : value).replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  }

  // Арифметика для сумм: только числа и + - * / со скобками, без eval.
  function evalFormula(value) {
    var src = String(value == null ? '' : value).trim().replace(/\s+/g, '').replace(/,/g, '.').replace(/[×хх]/gi, '*').replace(/[÷:]/g, '/');
    if (!src) return 0;
    var pos = 0;
    function expr() {
      var v = term();
      while (src[pos] === '+' || src[pos] === '-') {
        var op = src[pos++];
        var b = term();
        v = op === '+' ? v + b : v - b;
      }
      return v;
    }
    function term() {
      var v = factor();
      while (src[pos] === '*' || src[pos] === '/') {
        var op = src[pos++];
        var b = factor();
        if (op === '/' && b === 0) throw new Error('Деление на ноль');
        v = op === '*' ? v * b : v / b;
      }
      return v;
    }
    function factor() {
      if (src[pos] === '+' || src[pos] === '-') {
        var sign = src[pos++];
        var v = factor();
        return sign === '-' ? -v : v;
      }
      if (src[pos] === '(') {
        pos++;
        var inner = expr();
        if (src[pos] !== ')') throw new Error('Не закрыта скобка');
        pos++;
        return inner;
      }
      var m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(src.slice(pos));
      if (!m) throw new Error('Ожидается число');
      pos += m[0].length;
      var n = Number(m[0]);
      if (!Number.isFinite(n)) throw new Error('Слишком большое число');
      return n;
    }
    var result = expr();
    if (pos < src.length) throw new Error('Непонятный знак');
    if (!Number.isFinite(result)) throw new Error('Результат не число');
    return Math.round((result + Number.EPSILON) * 1e6) / 1e6;
  }

  function calcInputError(input, message) {
    input.classList.add('calc-invalid');
    input.setAttribute('aria-invalid', 'true');
    if (message) toast(message);
  }

  function calcInputOk(input, value) {
    input.classList.remove('calc-invalid');
    input.removeAttribute('aria-invalid');
    input.value = String(value);
    input._calcLast = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function commitCalcInput(input, announce) {
    if (!input || !input.hasAttribute || !input.hasAttribute('data-calc')) return false;
    var raw = input.value;
    try {
      var result = evalFormula(raw);
      if (result < 0) throw new Error('Число не может быть отрицательным');
      if (result > 1e15) throw new Error('Слишком большое число');
      var changed = raw.trim() !== String(result);
      input.classList.remove('calc-invalid');
      input.removeAttribute('aria-invalid');
      input._calcLast = result;
      if (changed) calcInputOk(input, result);
      if (announce && changed) toast(raw.trim() + ' = ' + fmtNum(result));
      return true;
    } catch (e) {
      var fallback = typeof input._calcLast === 'number' && Number.isFinite(input._calcLast) ? input._calcLast : num(input.value);
      calcInputOk(input, fallback);
      calcInputError(input, (input.getAttribute('aria-label') || 'Поле') + ': ' + (e.message || 'неверное выражение') + '. Вернул ' + fmtNum(fallback) + '.');
      return false;
    }
  }

  function markCalcInput(input) {
    input.type = 'text';
    input.setAttribute('data-calc', '1');
    input.setAttribute('inputmode', 'decimal');
    input.setAttribute('autocomplete', 'off');
    return input;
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
      urgency: 0, revisions: 0, revisionPrice: 0, tax: 6, nonWorkingWeeks: 6, downtimeUnit: 'weeks', downtimeSource: 'manual', downtimeYear: new Date().getFullYear(), subsMonthly: 0, equipment: 0,
      ordersPerMonth: 4, goalMonthly: 40000, markup: 20, minPrice: 10000,
      internIncome: 18000, internHours: 12,
      orderNote: '',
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
      price: Math.max(0, num(it.price)),
      unit: String(it.unit || it.templateUnit || '').slice(0, 24)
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
    var hasQty = e.qty !== undefined || e.price !== undefined;
    return {
      id: e.id || uid(),
      name: String(e.name || ''),
      qty: Math.max(0, num(hasQty ? e.qty : 1)),
      unit: String(e.unit || (hasQty ? 'шт' : '₽')).slice(0, 24),
      price: Math.max(0, num(hasQty ? e.price : e.amount))
    };
  }

  function expenseSum(row) { return Math.max(0, num(row && row.qty)) * Math.max(0, num(row && row.price)); }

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

  function renderBreakdown(c, actual) {
    var list = el.detailsList;
    while (list.firstChild) list.removeChild(list.firstChild);

    if (actual) {
      if (actual.hasHours) bdRow(list, 'Часов по факту', fmtHours(actual.hours));
      if (actual.hasExpenses) bdRow(list, 'Прямые расходы по факту', fmtMoney(actual.expenses));
      if (actual.hasRevisions) bdRow(list, 'Правки по факту', fmtNum(actual.revisions) + ' ' + pluralRounds(num(actual.revisions)));
      bdRow(list, 'Цена клиенту по факту', fmtMoney(actual.price), true);
      el.bdIncome.textContent = fmtMoney(actual.income);
      el.sumBadge.textContent = 'по факту · из отчёта';
      el.summaryHint.textContent = 'Цифры из «Факта по заказу». Чтобы изменить смету, переключитесь на «По смете».';
      return;
    }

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
    el.sumBadge.textContent = c.minApplied ? 'минимум' : 'работа + расходы + наценка';
    el.summaryHint.textContent = c.minApplied
      ? 'Сработал минимум: по расчёту выходило ' + fmtMoney(c.raw) + ', подняли до ' + fmtMoney(c.price) + '.'
      : 'Цена — работа, расходы, наценка, налог и простои. Налог уже включён в сумму для клиента.';
  }

  function psPercent(part, total) {
    if (!(part > 0) || !(total > 0)) return '0%';
    var p = part / total * 100;
    return (p < 10 ? p.toFixed(1) : p.toFixed(0)).replace('.', ',') + '%';
  }

  function renderPriceStructure(c, actual) {
    var root = el.priceStructure;
    if (!root) return;
    if (actual) { renderActualPriceStructure(actual); return; }
    if (!(c.price > 0) || !isFinite(c.price)) {
      root.hidden = true;
      root.innerHTML = '';
      return;
    }
    var rows = [
      { key: 'work', name: 'Работа', value: Math.max(0, c.workTotal) },
      { key: 'expenses', name: 'Расходы', value: Math.max(0, c.direct + c.orderShare) },
      { key: 'markup', name: 'Наценка', value: Math.max(0, c.markupAmount) },
      { key: 'tax', name: 'Налог', value: Math.max(0, c.taxAmount) },
      { key: 'downtime', name: 'Простои', value: Math.max(0, c.gross - c.base) }
    ];
    var baseRowsTotal = 0;
    rows.forEach(function (row) { baseRowsTotal += row.value; });
    if (c.minApplied) rows.push({ key: 'minimum', name: 'Минимум', value: Math.max(0, c.price - baseRowsTotal) });
    var total = 0;
    rows.forEach(function (row) { total += row.value; });
    if (!(total > 0)) { root.hidden = true; root.innerHTML = ''; return; }
    // Округляем части методом наибольших остатков: их сумма должна совпасть
    // с показанной ценой, иначе легенда отличается от итога на рубль.
    var shown = rows.map(function (row) { return Math.max(0, Math.floor(row.value + 1e-7)); });
    var shownTotal = shown.reduce(function (sum, value) { return sum + value; }, 0);
    var remainder = Math.round(total) - shownTotal;
    var order = rows.map(function (row, index) { return { index: index, fraction: row.value - shown[index] }; })
      .sort(function (a, b) { return b.fraction - a.fraction; });
    for (var i = 0; i < order.length && remainder > 0; i++) { shown[order[i].index]++; remainder--; }
    for (var j = order.length - 1, left = -remainder; j >= 0 && left > 0; j--) {
      if (shown[order[j].index] > 0) { shown[order[j].index]--; left--; }
    }
    var bar = '<div class="ps-bar" aria-hidden="true">' + rows.filter(function (row) { return row.value > 0.004; }).map(function (row) {
      return '<span class="ps-seg ps-' + row.key + '" style="width:' + (row.value / total * 100).toFixed(2) + '%"></span>';
    }).join('') + '</div>';
    var legend = '<ul class="ps-legend">' + rows.map(function (row, index) {
      return '<li class="ps-item ps-' + row.key + (row.value > 0.004 ? '' : ' is-zero') + '">' +
        '<span class="ps-swatch" aria-hidden="true"></span>' +
        '<span class="ps-name">' + row.name + '</span>' +
        '<span class="ps-pct">' + psPercent(row.value, total) + '</span>' +
        '<span class="ps-value">' + fmtMoney(shown[index]) + '</span>' +
        '</li>';
    }).join('') + '</ul>';
    root.innerHTML = '<div class="ps-head"><span class="ps-title">Структура цены</span></div>' + bar + legend;
    root.hidden = false;
  }

  var formulaStepOpen = {};

  function renderActualPriceStructure(actual) {
    var root = el.priceStructure;
    if (!root) return;
    if (!(actual.price > 0) || !isFinite(actual.price) || actual.income < 0 || actual.income > actual.price) {
      root.hidden = true;
      root.innerHTML = '';
      return;
    }
    var rows = [
      { key: 'fact-net', name: 'Вам на руки', value: Math.max(0, actual.income) },
      { key: 'fact-costs', name: 'Расходы, налоги и команда', value: Math.max(0, actual.price - actual.income) }
    ];
    var total = 0;
    rows.forEach(function (row) { total += row.value; });
    if (!(total > 0)) { root.hidden = true; root.innerHTML = ''; return; }
    var shown = rows.map(function (row) { return Math.max(0, Math.floor(row.value + 1e-7)); });
    var shownTotal = shown.reduce(function (sum, value) { return sum + value; }, 0);
    var remainder = Math.round(total) - shownTotal;
    var order = rows.map(function (row, index) { return { index: index, fraction: row.value - shown[index] }; })
      .sort(function (a, b) { return b.fraction - a.fraction; });
    for (var i = 0; i < order.length && remainder > 0; i++) { shown[order[i].index]++; remainder--; }
    for (var j = order.length - 1, left = -remainder; j >= 0 && left > 0; j--) {
      if (shown[order[j].index] > 0) { shown[order[j].index]--; left--; }
    }
    var bar = '<div class="ps-bar" aria-hidden="true">' + rows.filter(function (row) { return row.value > 0.004; }).map(function (row) {
      return '<span class="ps-seg ps-' + row.key + '" style="width:' + (row.value / total * 100).toFixed(2) + '%"></span>';
    }).join('') + '</div>';
    var legend = '<ul class="ps-legend">' + rows.map(function (row, index) {
      return '<li class="ps-item ps-' + row.key + (row.value > 0.004 ? '' : ' is-zero') + '">' +
        '<span class="ps-swatch" aria-hidden="true"></span>' +
        '<span class="ps-name">' + row.name + '</span>' +
        '<span class="ps-pct">' + psPercent(row.value, total) + '</span>' +
        '<span class="ps-value">' + fmtMoney(shown[index]) + '</span>' +
        '</li>';
    }).join('') + '</ul>';
    root.innerHTML = '<div class="ps-head"><span class="ps-title">Структура цены</span><span class="ps-note">по факту из отчёта</span></div>' + bar + legend;
    root.hidden = false;
  }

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
    if (pinPanel) closePinPanels({ restoreFocus: false });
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
    var totals = lastFormula.totals || { price: c.price, income: c.income, eff: c.eff };
    return (lastFormula.title || 'Формула цены') + '\n\n' + lastFormula.master + '\n\nШаги:\n' + lastFormula.steps.join('\n') +
      '\n\nИтог: клиенту ' + fmtMoney(totals.price) + ', на руки ' + fmtMoney(totals.income) + ', за час ' + fmtMoney(totals.eff) + '.';
  }

  function renderFormula(c, actual) {
    if (!el.formulaSteps) return;
    if (el.formulaCostLabel) el.formulaCostLabel.textContent = 'Работа и расходы';
    if (el.formulaNote) el.formulaNote.textContent = '10 шагов с вашими числами — нажмите на значение, чтобы изменить';
    if (actual) { renderActualFormula(c, actual); return; }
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

    steps.push(formulaStep('cost', '06', 'Работа, расходы и наценка', fmtMoney(c.base),
      '(' + fmtMoney(c.workTotal) + ' + ' + fmtMoney(c.direct) + ' + ' + fmtMoney(c.orderShare) + ') = ' +
        fmtMoney(c.cost) + ' × (1 + ' + formulaBtn(fmtNum(c.markup), 'markup', 'Изменить наценку') + '%) = <strong>' + fmtMoney(c.base) + '</strong>',
      formulaRow('Работа с надбавками', fmtMoney(c.workTotal)) +
        formulaRow('Прямые расходы', fmtMoney(c.direct)) +
        formulaRow('Доля подписок', fmtMoney(c.orderShare)) +
        formulaRow('Работа и расходы', fmtMoney(c.cost)) +
        formulaRow('Наценка ' + fmtNum(c.markup) + '%', fmtMoney(c.markupAmount), 'markup') +
        formulaRow('База с наценкой', fmtMoney(c.base)),
      '(' + fmtMoney(c.workTotal) + ' + ' + fmtMoney(c.direct) + ' + ' + fmtMoney(c.orderShare) + ') = ' + fmtMoney(c.cost) + ' × (1 + ' + fmtNum(c.markup) + '%) = ' + fmtMoney(c.base),
      'Наценка применяется к работе, расходам и доле подписок.'));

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

    lastFormula = { master: master, steps: steps.map(function (step) { return step.plain; }), totals: { price: c.price, income: c.income, eff: c.eff } };
  }

  function renderActualFormula(c, actual) {
    var steps = [];
    var revisionsText = actual.hasRevisions ? fmtNum(actual.revisions) + ' ' + pluralRounds(num(actual.revisions)) : '—';
    var factRows = formulaRow('Цена клиенту по смете', fmtMoney(c.price)) +
      formulaRow('Цена клиенту по факту', fmtMoney(actual.price));
    if (actual.hasHours) factRows += formulaRow('Часов по факту', fmtHours(actual.hours));
    if (actual.hasExpenses) factRows += formulaRow('Прямые расходы по факту', fmtMoney(actual.expenses));
    if (actual.hasRevisions) factRows += formulaRow('Правки по факту', revisionsText);
    var factPlain = 'Смета ' + fmtMoney(c.price) + '; по факту ' + fmtMoney(actual.price) +
      (actual.hasHours ? '; часов ' + fmtHours(actual.hours) : '') +
      (actual.hasExpenses ? '; прямых расходов ' + fmtMoney(actual.expenses) : '') +
      (actual.hasRevisions ? '; правок ' + fmtNum(actual.revisions) : '');
    steps.push(formulaStep('fact', '01', 'Цена по факту', fmtMoney(actual.price),
      'Смета: <strong>' + fmtMoney(c.price) + '</strong> → по факту: <strong>' + fmtMoney(actual.price) + '</strong>',
      factRows, factPlain,
      'Данные из «Факта по заказу». Часы — все фактические часы проекта; пустые поля отчёта заменяются значениями сметы.'));

    var deductions = actual.price - actual.income;
    steps.push(formulaStep('income', '02', 'На руки', fmtMoney(actual.income),
      '<strong>' + fmtMoney(actual.price) + '</strong> − ' + fmtMoney(deductions) + ' (расходы, налоги и команда) = <strong>' + fmtMoney(actual.income) + '</strong>',
      formulaRow('Цена клиенту', fmtMoney(actual.price)) +
        formulaRow('Расходы, налоги и команда', fmtMoney(deductions)) +
        formulaRow('На руки', fmtMoney(actual.income)),
      fmtMoney(actual.price) + ' − ' + fmtMoney(deductions) + ' = ' + fmtMoney(actual.income),
      '«Расходы, налоги и команда» — всё, что отчёт вычитает из цены клиенту: прямые траты, налог и выплаты команде.'));

    if (actual.hours > 0) {
      steps.push(formulaStep('hourly', '03', 'За час', fmtMoney(actual.eff) + '/ч',
        '<strong>' + fmtMoney(actual.income) + '</strong> / <strong>' + fmtHours(actual.hours) + '</strong> = <strong>' + fmtMoney(actual.eff) + '/ч</strong>',
        formulaRow('На руки', fmtMoney(actual.income)) + formulaRow('Часов по факту', fmtHours(actual.hours)) +
          formulaRow('За час', fmtMoney(actual.eff)),
        fmtMoney(actual.income) + ' / ' + fmtHours(actual.hours) + ' = ' + fmtMoney(actual.eff) + '/ч'));
    } else {
      steps.push(formulaStep('hourly', '03', 'За час', '—', 'Часов по факту нет — ставку в час не считаем.',
        formulaRow('На руки', fmtMoney(actual.income)) + formulaRow('Часов', '—'),
        'часов нет: ставка не считается'));
    }

    if (actual.income > 0 && actual.goal > 0) {
      steps.push(formulaStep('goal', '04', 'До цели', actual.ordersNeeded + ' ' + plural(actual.ordersNeeded),
        'ceil(<strong>' + fmtMoney(actual.goal) + '</strong> / <strong>' + fmtMoney(actual.income) + '</strong>) = <strong>' + actual.ordersNeeded + ' ' + plural(actual.ordersNeeded) + '</strong>',
        formulaRow('Цель в месяц', fmtMoney(actual.goal)) +
          formulaRow('На руки с заказа', fmtMoney(actual.income)) +
          formulaRow('Нужно заказов', actual.ordersNeeded + ' ' + plural(actual.ordersNeeded)) +
          formulaRow('Оборот', fmtMoney(actual.ordersNeeded * actual.price)),
        fmtMoney(actual.goal) + ' / ' + fmtMoney(actual.income) + ' = ' + actual.ordersNeeded,
        'Столько фактических заказов нужно в месяц, чтобы выйти на цель по деньгам на руки.'));
    } else {
      steps.push(formulaStep('goal', '04', 'До цели', '—',
        'Цель ' + fmtMoney(actual.goal) + ' / на руки ' + fmtMoney(actual.income) + ' — не делится.',
        formulaRow('Цель в месяц', fmtMoney(actual.goal)) + formulaRow('На руки с заказа', fmtMoney(actual.income)) +
          formulaRow('Нужно заказов', '—'),
        'цель или доход на руки равны нулю — заказы не считаются',
        'Нужны положительный доход на руки и заданная цель в месяц.'));
    }

    var master = 'По факту из отчёта:\n' +
      '  Клиенту = ' + fmtMoney(actual.price) + '\n' +
      '  На руки = ' + fmtMoney(actual.income) + '\n' +
      '  Часов = ' + fmtHours(actual.hours) + '\n' +
      '  За час = ' + fmtMoney(actual.eff) + '/ч' +
      (actual.goal > 0 && actual.income > 0 ? '\n  До цели = ' + actual.ordersNeeded + ' ' + plural(actual.ordersNeeded) : '');
    el.formulaSteps.innerHTML = steps.map(function (step) { return step.html; }).join('');
    el.formulaMaster.textContent = master;
    el.formulaMode.textContent = 'по факту · из отчёта';
    if (el.formulaCostLabel) el.formulaCostLabel.textContent = 'Расходы, налоги и команда';
    if (el.formulaNote) el.formulaNote.textContent = 'Фактические числа из отчёта — без пересчёта сметы.';
    el.formulaCost.textContent = fmtMoney(Math.max(0, deductions));
    el.formulaPrice.textContent = fmtMoney(actual.price);
    el.formulaIncome.textContent = fmtMoney(actual.income);
    el.formulaEff.textContent = fmtMoney(actual.eff);
    el.formulaMinNote.textContent = 'Данные обновляются при сохранении в «Факте по заказу».';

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
    lastFormula = { title: 'Формула по факту', master: master, steps: steps.map(function (step) { return step.plain; }), totals: { price: actual.price, income: actual.income, eff: actual.eff } };
  }

  function syncPriceMethodUi(hasFacts, useFact) {
    if (!el.priceMethod) return;
    el.priceMethod.hidden = !hasFacts;
    var btns = el.priceMethod.querySelectorAll('[data-price-method]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-price-method') === (useFact ? 'fact' : 'plan');
      btns[i].classList.toggle('is-active', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function recalc() {
    var c = compute();
    lastCalc = c;

    var recordForPrice = currentSourceRecord();
    var hasReportFacts = !!recordForPrice && reportFactsAvailable(recordForPrice);
    var actual = actualViewFor(recordForPrice, c);
    syncPriceMethodUi(hasReportFacts, !!actual);
    el.priceBadge.classList.toggle('is-fact', !!actual);

    if (actual) {
      el.priceValue.textContent = fmtMoney(actual.price);
      el.mobilePrice.textContent = fmtMoney(actual.price);
      el.priceBadge.textContent = 'по факту';
      el.priceHint.textContent = 'По факту из отчёта: ' + (actual.hasHours ? fmtHours(actual.hours) + ' · ' : '') +
        'на руки ' + fmtMoney(actual.income) + '. Смета: ' + fmtMoney(c.price) + '.';
      el.kpiIncome.textContent = fmtMoney(actual.income);
      el.kpiRate.textContent = fmtMoney(actual.eff) + '/ч';
      el.kpiOrders.textContent = actual.ordersNeeded > 0 ? actual.ordersNeeded + ' ' + plural(actual.ordersNeeded) : '—';
      el.kpiIncome.style.color = actual.income < 0 ? '#FCA5A5' : '';
      renderBreakdown(c, actual);
      renderPriceStructure(c, actual);
      renderFormula(c, actual);
      if (el.tasksLine) el.tasksLine.hidden = true;
      if (actual.ordersNeeded > 0) {
        el.goalLine.textContent = 'Чтобы выйти на ' + fmtMoney(actual.goal) + ', нужно ' + actual.ordersNeeded + ' ' + plural(actual.ordersNeeded) + '.';
        el.goalSub.textContent = 'Выручка ' + fmtMoney(actual.ordersNeeded * actual.price) + ', на руки ' + fmtMoney(actual.ordersNeeded * actual.income) + '.';
      } else {
        el.goalLine.textContent = actual.income <= 0 ? 'При этих вводных цель не считается: на руки выходит ноль или минус.' : 'Задайте цель в месяц и время работы.';
        el.goalSub.textContent = 'Цель задаётся в блоке «Налог, подписки и простои».';
      }
      var factRatio = c.floor > 0 ? actual.eff / c.floor : 0;
      el.rateChip.textContent = '×' + factRatio.toFixed(1).replace('.', ',') + ' от пола';
      el.rateChip.classList.toggle('is-good', actual.eff > 0 && factRatio >= 1);
      el.rateChip.classList.toggle('is-warn', actual.eff <= 0 || factRatio < 1);
      el.floorNote.textContent = fmtMoney(num(state.form.internIncome)) + ' за ' + fmtNum(num(state.form.internHours)) + ' ч/нед — ' + fmtMoney(c.floor) + '/ч.' +
        (actual.eff > 0 ? ' Факт даёт ' + fmtMoney(actual.eff) + '/ч.' : '');
      el.floorHint.textContent = 'Пол: ' + fmtMoney(c.floor) + '/ч. Ниже этой ставки подработка хуже стажировки.';
      return;
    }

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
    renderPriceStructure(c);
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
    if (it.unit) return 'Единица: ' + it.unit + ' · цена за единицу сохранена в заказе';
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
    markCalcInput(qty);
    qty.min = '0';
    qty.step = '1';
    qty.value = String(it.qty);
    qty.setAttribute('data-field', 'qty');
    qty.setAttribute('aria-label', it.unit ? 'Количество: ' + it.unit : 'Количество запусков');
    qty.title = it.unit ? 'Количество: ' + it.unit : (it.kind === 'money' ? 'Расход считается целиком' : 'Сколько запусков');
    qty.disabled = it.kind === 'money';

    var price = document.createElement('input');
    price.className = 'input item-price';
    markCalcInput(price);
    price.min = '0';
    price.step = '10';
    price.value = String(it.price);
    price.setAttribute('data-field', 'price');
    price.setAttribute('aria-label', it.unit ? 'Цена за единицу' : (it.kind === 'tool' ? 'Цена за запуск' : 'Сумма расхода'));
    price.title = it.unit ? 'Цена за единицу' : (it.kind === 'tool' ? 'Цена за один запуск' : 'Сумма расхода');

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
    markCalcInput(price);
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

    var drag = document.createElement('button');
    drag.type = 'button';
    drag.className = 'task-drag-handle';
    drag.draggable = true;
    drag.setAttribute('data-drag-handle', '1');
    drag.title = 'Перетащить задачу';
    drag.setAttribute('aria-label', 'Перетащить задачу: ' + (task.name || 'без названия'));
    drag.textContent = '⋮⋮';
    nameCell.appendChild(drag);

    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'task-toggle';
    toggle.setAttribute('data-action', 'toggle-task');
    toggle.setAttribute('data-task-id', task.id);
    toggle.setAttribute('aria-controls', 'subtasks-' + task.id);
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
    markCalcInput(hours);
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
    markCalcInput(rate);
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

    var actions = document.createElement('div');
    actions.className = 'task-actions';
    [
      { action: 'move-task-up', label: '↑', title: 'Поднять задачу выше', aria: 'Поднять задачу выше' },
      { action: 'move-task-down', label: '↓', title: 'Опустить задачу ниже', aria: 'Опустить задачу ниже' },
      { action: 'remove', label: '×', title: 'Убрать задачу', aria: 'Убрать задачу' }
    ].forEach(function (item, idx) {
      var actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'icon-btn' + (idx === 2 ? ' task-remove' : ' task-move');
      actionBtn.textContent = item.label;
      actionBtn.title = item.title;
      actionBtn.setAttribute('aria-label', item.aria);
      actionBtn.setAttribute('data-action', item.action);
      actions.appendChild(actionBtn);
    });

    row.appendChild(nameCell);
    row.appendChild(hoursWrap);
    row.appendChild(rateWrap);
    row.appendChild(sum);
    row.appendChild(actions);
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
    markCalcInput(hours);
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
    markCalcInput(rate);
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

    var qty = document.createElement('input');
    qty.className = 'input task-expense-qty';
    markCalcInput(qty);
    qty.value = String(num(exp.qty));
    qty.placeholder = 'Кол-во';
    qty.title = 'Количество (можно формулу, например 2 + 1)';
    qty.setAttribute('data-field', 'qty');
    qty.setAttribute('aria-label', 'Количество');

    var unit = document.createElement('input');
    unit.className = 'input task-expense-unit';
    unit.type = 'text';
    unit.value = exp.unit || 'шт';
    unit.placeholder = 'ед.';
    unit.maxLength = 24;
    unit.title = 'Единица: шт, токенов, символов, минут…';
    unit.setAttribute('data-field', 'unit');
    unit.setAttribute('aria-label', 'Единица измерения');

    var priceWrap = document.createElement('div');
    priceWrap.className = 'input-wrap task-expense-price-wrap';
    var price = document.createElement('input');
    price.className = 'input task-expense-price';
    markCalcInput(price);
    price.value = String(num(exp.price));
    price.placeholder = 'Цена';
    price.title = 'Цена за единицу';
    price.setAttribute('data-field', 'price');
    price.setAttribute('aria-label', 'Цена за единицу');
    var rub = document.createElement('span');
    rub.className = 'unit';
    rub.textContent = '₽';
    priceWrap.appendChild(price);
    priceWrap.appendChild(rub);

    var sum = document.createElement('div');
    sum.className = 'task-expense-sum';
    var strong = document.createElement('strong');
    strong.textContent = fmtMoney(expenseSum(exp));
    sum.appendChild(strong);

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.textContent = '×';
    del.title = 'Убрать расход';
    del.setAttribute('aria-label', 'Убрать расход задачи');
    del.setAttribute('data-action', 'remove-task-expense');

    row.appendChild(name);
    row.appendChild(qty);
    row.appendChild(unit);
    row.appendChild(priceWrap);
    row.appendChild(sum);
    row.appendChild(del);
    return row;
  }

  function buildSubtasks(task) {
    var box = document.createElement('div');
    box.className = 'subtasks';
    box.id = 'subtasks-' + task.id;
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
    total.textContent = fmtMoney(taskExpenseSum(task));
    head.appendChild(label);
    head.appendChild(total);
    expenses.appendChild(head);

    (task.expenses || []).forEach(function (exp) {
      expenses.appendChild(createTaskExpenseRow(task, exp));
    });

    var addExpense = document.createElement('button');
    addExpense.type = 'button';
    addExpense.className = 'btn btn-ghost btn-small task-expense-add';
    addExpense.textContent = '+ Расход';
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
      var item = document.createElement('div');
      item.className = 'task-item';
      item.setAttribute('data-id', t.id);
      item.appendChild(createTaskRow(t));
      var isOpen = openTasks[t.id] !== undefined ? !!openTasks[t.id] : (t.subs.length > 0 || t.expenses.length > 0);
      if (isOpen) item.appendChild(buildSubtasks(t));
      el.tasksList.appendChild(item);
    });
    if (el.tasksEmpty) el.tasksEmpty.hidden = state.tasks.length > 0;
    updateMoveButtons();
    updateTasksTotals();
  }

  function updateMoveButtons() {
    if (!el.tasksList) return;
    var items = el.tasksList.querySelectorAll('.task-item');
    for (var i = 0; i < items.length; i++) {
      var up = items[i].querySelector('[data-action="move-task-up"]');
      var down = items[i].querySelector('[data-action="move-task-down"]');
      if (up) up.disabled = i === 0;
      if (down) down.disabled = i === items.length - 1;
    }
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
    var hasSubs = metrics.subs > 0;
    if (hours) {
      hours.disabled = hasSubs;
      hours.title = hasSubs ? 'Сумма часов по подзадачам' : 'Часы на задачу';
      if (document.activeElement !== hours) hours.value = String(Math.round(metrics.hours * 100) / 100);
    }
    if (rate) {
      rate.disabled = hasSubs;
      rate.title = hasSubs ? 'Средняя ставка по подзадачам' : 'Ставка задачи';
      if (document.activeElement !== rate) rate.value = String(Math.round(metrics.rate));
    }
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
    var nameCell = row.querySelector('.task-name-cell');
    if (nameCell) {
      var count = nameCell.querySelector('.sub-count');
      if (hasSubs) {
        if (!count) {
          count = document.createElement('span');
          count.className = 'sub-count';
          var chip = nameCell.querySelector('.task-expense-chip');
          nameCell.insertBefore(count, chip);
        }
        count.textContent = String(metrics.subs);
        count.title = metrics.subs + ' ' + pluralSubs(metrics.subs);
        count.setAttribute('aria-label', metrics.subs + ' ' + pluralSubs(metrics.subs));
      } else if (count) {
        count.remove();
      }
      var drag = nameCell.querySelector('.task-drag-handle');
      if (drag) drag.setAttribute('aria-label', 'Перетащить задачу: ' + (task.name || 'без названия'));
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
      else if (expenseField === 'qty') expense.qty = Math.max(0, num(target.value));
      else if (expenseField === 'unit') expense.unit = target.value.slice(0, 24);
      else if (expenseField === 'price') expense.price = Math.max(0, num(target.value));
      var expSum = expenseRow.querySelector('.task-expense-sum strong');
      if (expSum) expSum.textContent = fmtMoney(expenseSum(expense));
      var expBox = expenseRow.closest('.task-expenses');
      var expTotal = expBox ? expBox.querySelector('.task-expenses-head strong') : null;
      if (expTotal) expTotal.textContent = fmtMoney(taskExpenseSum(expenseTask));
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
    refreshTaskRow(task);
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
    var sub = {
      id: uid(),
      name: '',
      hours: first ? Math.max(0, num(task.hours)) : 1,
      rate: first ? Math.max(0, num(task.rate)) : Math.round(metrics.rate || num(task.rate) || 0)
    };
    task.subs.push(sub);
    openTasks[task.id] = true;
    var item = el.tasksList.querySelector('.task-item[data-id="' + task.id + '"]');
    var box = item ? item.querySelector('.subtasks') : null;
    var addedRow = null;
    if (!box && item) {
      box = buildSubtasks(task);
      item.appendChild(box);
      addedRow = box.querySelector('.sub-row-task[data-sub-id="' + sub.id + '"]');
    } else if (box) {
      var hint = box.querySelector('.subtask-hint');
      if (hint) hint.remove();
      addedRow = createSubRow(task, sub);
      var actions = box.querySelector('.row-actions');
      box.insertBefore(addedRow, actions || box.querySelector('.task-expenses'));
    }
    refreshTaskRow(task);
    renderForm();
    recalc();
    scheduleSave();
    toast(first ? 'Задача разбита: правьте часы и ставку в подзадачах' : 'Подзадача добавлена');
    if (addedRow) {
      var nameInput = addedRow.querySelector('.sub-name');
      if (nameInput) nameInput.focus({ preventScroll: true });
    }
  }

  function addTaskExpense(taskId) {
    var task = findTask(taskId);
    if (!task) return;
    if (!Array.isArray(task.expenses)) task.expenses = [];
    var exp = { id: uid(), name: '', qty: 1, unit: 'шт', price: 0 };
    task.expenses.push(exp);
    openTasks[task.id] = true;
    var item = el.tasksList.querySelector('.task-item[data-id="' + task.id + '"]');
    var box = item ? item.querySelector('.subtasks') : null;
    var addedRow = null;
    if (!box && item) {
      box = buildSubtasks(task);
      item.appendChild(box);
      addedRow = box.querySelector('.task-expense-row[data-expense-id="' + exp.id + '"]');
    } else if (box) {
      var expBox = box.querySelector('.task-expenses');
      addedRow = createTaskExpenseRow(task, exp);
      expBox.insertBefore(addedRow, expBox.querySelector('.task-expense-add'));
    }
    refreshTaskRow(task);
    recalc();
    scheduleSave();
    toast('Доп. расход добавлен к задаче');
    if (addedRow) {
      var expenseName = addedRow.querySelector('.task-expense-name');
      if (expenseName) expenseName.focus({ preventScroll: true });
    }
  }

  function setTaskExpanded(taskId, open) {
    var item = el.tasksList.querySelector('.task-item[data-id="' + taskId + '"]');
    if (!item) return;
    openTasks[taskId] = !!open;
    var controls = item.querySelectorAll('.task-row [data-action="toggle-task"]');
    for (var i = 0; i < controls.length; i++) {
      controls[i].setAttribute('aria-expanded', open ? 'true' : 'false');
      controls[i].setAttribute('aria-label', open ? 'Свернуть детали задачи' : 'Показать детали задачи');
    }
    var box = item.querySelector('.subtasks');
    if (open) {
      if (!box) {
        var task = findTask(taskId);
        if (task) item.appendChild(buildSubtasks(task));
      }
    } else if (box) {
      box.remove();
    }
  }

  function moveTask(taskId, delta) {
    var index = state.tasks.findIndex(function (t) { return t.id === taskId; });
    var nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= state.tasks.length) return;
    var item = el.tasksList.querySelector('.task-item[data-id="' + taskId + '"]');
    if (!item) return;
    state.tasks.splice(nextIndex, 0, state.tasks.splice(index, 1)[0]);
    var items = el.tasksList.querySelectorAll('.task-item');
    if (delta < 0) el.tasksList.insertBefore(item, items[index - 1]);
    else el.tasksList.insertBefore(item, items[index + 1].nextElementSibling);
    updateMoveButtons();
    recalc();
    scheduleSave();
    var same = item.querySelector('[data-action="' + (delta < 0 ? 'move-task-up' : 'move-task-down') + '"]');
    if (same && same.disabled) same = item.querySelector('[data-action="' + (delta < 0 ? 'move-task-down' : 'move-task-up') + '"]');
    if (same) same.focus({ preventScroll: true });
  }

  function onTasksClick(event) {
    var btn = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');

    if (action === 'toggle-task') {
      var toggleRow = btn.closest('.task-row');
      if (!toggleRow) return;
      var id = toggleRow.getAttribute('data-id');
      setTaskExpanded(id, btn.getAttribute('aria-expanded') !== 'true');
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

    if (action === 'move-task-up' || action === 'move-task-down') {
      var item = btn.closest('.task-item');
      if (item) moveTask(item.getAttribute('data-id'), action === 'move-task-up' ? -1 : 1);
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
      var expBox = expenseRow.closest('.task-expenses');
      expenseRow.remove();
      var expTotal = expBox ? expBox.querySelector('.task-expenses-head strong') : null;
      if (expTotal) expTotal.textContent = fmtMoney(taskExpenseSum(expenseTask));
      refreshTaskRow(expenseTask);
      updateTasksTotals();
      recalc();
      scheduleSave();
      return;
    }

    if (action === 'remove-sub') {
      var subRow = btn.closest('.sub-row-task');
      if (!subRow) return;
      var task = findTask(subRow.getAttribute('data-task-id'));
      if (!task) return;
      var subBox = subRow.closest('.subtasks');
      if (task.subs.length === 1) {
        var metrics = taskStats(task);
        task.hours = Math.round(metrics.hours * 100) / 100;
        task.rate = Math.round(metrics.rate);
      }
      task.subs = task.subs.filter(function (s) { return s.id !== subRow.getAttribute('data-sub-id'); });
      subRow.remove();
      if (!task.subs.length && subBox) {
        var hint = document.createElement('p');
        hint.className = 'subtask-hint';
        hint.textContent = 'Разбейте задачу на части — часы и ставка сложатся из подзадач.';
        subBox.insertBefore(hint, subBox.querySelector('.row-actions'));
      }
      refreshTaskRow(task);
      updateTasksTotals();
      renderForm();
      recalc();
      scheduleSave();
      return;
    }

    if (action === 'remove') {
      var taskRow = btn.closest('.task-item');
      if (!taskRow) return;
      var removedId = taskRow.getAttribute('data-id');
      state.tasks = state.tasks.filter(function (t) { return t.id !== removedId; });
      taskRow.remove();
      delete openTasks[removedId];
      if (el.tasksEmpty) el.tasksEmpty.hidden = state.tasks.length > 0;
      updateMoveButtons();
      updateTasksTotals();
      renderForm();
      recalc();
      scheduleSave();
    }
  }

  var dragOriginalOrder = [];
  var dragDropped = false;

  function onTasksDragStart(event) {
    var handle = event.target.closest ? event.target.closest('.task-drag-handle') : null;
    if (!handle) return;
    var item = handle.closest('.task-item');
    if (!item) return;
    dragTaskId = item.getAttribute('data-id');
    dragDropped = false;
    dragOriginalOrder = Array.prototype.map.call(el.tasksList.querySelectorAll('.task-item'), function (node) { return node.getAttribute('data-id'); });
    item.classList.add('is-dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      try { event.dataTransfer.setData('text/plain', dragTaskId); } catch (e) { /* браузер может запретить */ }
    }
  }

  function onTasksDragOver(event) {
    if (!dragTaskId) return;
    var dragging = el.tasksList.querySelector('.task-item[data-id="' + dragTaskId + '"]');
    var over = event.target.closest ? event.target.closest('.task-item') : null;
    if (!dragging || !over || over === dragging || !el.tasksList.contains(over)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    var rect = over.getBoundingClientRect();
    var before = event.clientY < rect.top + rect.height / 2;
    el.tasksList.insertBefore(dragging, before ? over : over.nextElementSibling);
  }

  function finishTaskDrag() {
    var dragging = el.tasksList.querySelector('.task-item.is-dragging');
    if (dragging) dragging.classList.remove('is-dragging');
    var byId = {};
    state.tasks.forEach(function (t) { byId[t.id] = t; });
    var ordered = [];
    var nodes = el.tasksList.querySelectorAll('.task-item');
    for (var i = 0; i < nodes.length; i++) {
      var t = byId[nodes[i].getAttribute('data-id')];
      if (t) ordered.push(t);
    }
    if (ordered.length === state.tasks.length) state.tasks = ordered;
    updateMoveButtons();
    recalc();
    scheduleSave();
  }

  function restoreTaskDrag() {
    var byId = {};
    var nodes = el.tasksList.querySelectorAll('.task-item');
    for (var i = 0; i < nodes.length; i++) {
      byId[nodes[i].getAttribute('data-id')] = nodes[i];
      nodes[i].classList.remove('is-dragging');
    }
    dragOriginalOrder.forEach(function (id) {
      if (byId[id]) el.tasksList.appendChild(byId[id]);
    });
  }

  function onTasksDrop(event) {
    if (!dragTaskId) return;
    event.preventDefault();
    dragDropped = true;
    finishTaskDrag();
    dragTaskId = null;
    dragOriginalOrder = [];
  }

  function onTasksDragEnd() {
    if (!dragTaskId) return;
    dragTaskId = null;
    if (!dragDropped) restoreTaskDrag();
    dragDropped = false;
    dragOriginalOrder = [];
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
    var item = {
      id: uid(),
      kind: 'tool',
      toolId: tool.id,
      name: tool.name,
      qty: 1,
      price: Math.round(tool.tokens * tool.tokenPrice)
    };
    state.items.unshift(item);
    // Вставляем только новую строку: остальные поля и позиция прокрутки остаются на месте.
    var row = createItemRow(item);
    el.items.insertBefore(row, el.items.firstChild);
    if (el.itemsEmpty) el.itemsEmpty.hidden = true;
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
    markCalcInput(tokens);
    tokens.min = '0';
    tokens.step = '1';
    tokens.value = String(tool.tokens);
    tokens.setAttribute('data-field', 'tokens');
    tokens.setAttribute('aria-label', 'Токенов за запуск');
    tokens.title = 'Токенов за запуск';

    var tokenPrice = document.createElement('input');
    tokenPrice.className = 'input tool-tokenprice';
    markCalcInput(tokenPrice);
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
    var keys = ['service', 'clientName', 'orderNote', 'hours', 'rate', 'travelHours', 'travelCost', 'urgency', 'revisions', 'revisionPrice',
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
    var numeric = ['hours', 'rate', 'travelHours', 'travelCost', 'urgency', 'revisions', 'revisionPrice',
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
      if (event.key === STORAGE_KEY && event.newValue) {
        try {
          var incoming = JSON.parse(event.newValue);
          if (Array.isArray(incoming.history)) {
            state.history = incoming.history.map(normalizeRecord).filter(Boolean).slice(0, MAX_HISTORY);
            renderHistory(); updateFactSync(); recalc();
          }
        } catch (e) { console.warn('Не удалось обновить историю', e); }
      }
      if (event.key === 'pricing-calendar-v1' && state.form.downtimeSource === 'calendar') {
        renderDowntime();
        recalc();
      }
      if (event.key === 'pricing-calculator-timer-v1') updateHistoryTimerBadges();
    });

    window.addEventListener('pageshow', function () {
      if (state.form.downtimeSource === 'calendar') {
        renderDowntime();
      }
      recalc();
      updateHistoryTimerBadges();
    });

    el.clientName.addEventListener('input', function () {
      state.form.clientName = el.clientName.value;
      scheduleSave();
    });
    if (el.orderNote) {
      el.orderNote.addEventListener('input', function () {
        state.form.orderNote = el.orderNote.value;
        scheduleSave();
      });
    }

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
    var price = Math.max(0, factPriceOf(record));
    var status = record.paymentStatus;
    var amount = Math.max(0, num(record.paidAmount));
    if (status === 'paid' && (record.paidAmount === undefined || record.paidAmount === null)) amount = Math.max(0, num(record.price));
    if (!PAY_LABELS[status]) {
      status = amount > 0 ? (amount >= price ? 'paid' : 'partial') : 'pending';
    }
    if (status === 'paid' && amount < price) status = amount > 0 ? 'partial' : 'pending';
    if (status === 'partial' && amount >= price && price > 0) status = 'paid';
    record.paymentStatus = status;
    record.paidAmount = status === 'pending' ? 0 : amount;
    if (record.paidAmount > 0 && !record.paidAt) record.paidAt = record.createdAt || Date.now();
    if (record.paymentStatus === 'pending') record.paidAt = null;
    return record;
  }

  function normalizeRecord(record) {
    if (!record || typeof record !== 'object') return null;
    if (record.note == null) record.note = String((record.form && record.form.orderNote) || '');
    else record.note = String(record.note);
    record.extraExpenses = Array.isArray(record.extraExpenses)
      ? record.extraExpenses.map(function (e) {
        if (!e || typeof e !== 'object') return null;
        var hasQty = e.qty !== undefined || e.price !== undefined;
        return {
          id: e.id || uid(), name: String(e.name || ''),
          qty: Math.max(0, num(hasQty ? e.qty : 1)), unit: String(e.unit || (hasQty ? 'шт' : '₽')).slice(0, 24),
          price: Math.max(0, num(hasQty ? e.price : e.amount))
        };
      }).filter(Boolean)
      : [];
    return normalizePayment(record);
  }

  function extraExpenseSum(record) {
    var total = 0;
    if (record && Array.isArray(record.extraExpenses)) record.extraExpenses.forEach(function (e) { total += expenseSum(e); });
    return total;
  }

  // Расходы после оформления сметы не переписывают её цену — только фактический остаток.
  function netOf(record) { return num(record && record.income) - extraExpenseSum(record); }
  function netRateOf(record) { return num(record && record.totalHours) > 0 ? netOf(record) / num(record.totalHours) : 0; }

  // Если по заказу есть отчёт, в истории сначала показываем факт из него.
  function reportFactsOf(record) {
    var f = record && record.reportFacts;
    return f && typeof f === 'object' ? f : null;
  }
  function factPriceOf(record) {
    var f = reportFactsOf(record);
    return f && f.clientPrice != null && isFinite(Number(f.clientPrice)) ? num(f.clientPrice) : num(record && record.price);
  }
  function factNetOf(record) {
    var f = reportFactsOf(record);
    return f && f.netIncome != null && isFinite(Number(f.netIncome)) ? num(f.netIncome) : netOf(record);
  }
  function factHoursOf(record) {
    var f = reportFactsOf(record);
    return f && f.hours != null && isFinite(Number(f.hours)) ? num(f.hours) : num(record && record.totalHours);
  }
  function factNetRateOf(record) {
    var h = factHoursOf(record);
    return h > 0 ? factNetOf(record) / h : 0;
  }

  function currentSourceRecord() {
    if (!state.sourceRecordId) return null;
    for (var i = 0; i < state.history.length; i++) {
      if (state.history[i].id === state.sourceRecordId) return state.history[i];
    }
    return null;
  }

  function reportFactsAvailable(record) {
    var f = reportFactsOf(record);
    return !!(f && (f.hours != null || f.expenses != null || f.revisions != null || f.netIncome != null) &&
      f.clientPrice != null && isFinite(Number(f.clientPrice)));
  }

  // Фактический взгляд на заказ. Возвращает null, если у заказа нет заполненного
  // факта или пользователь явно выбрал смету — тогда верхняя карточка считается как раньше.
  function actualViewFor(record, c) {
    if (!record || priceMethod === 'plan' || !reportFactsAvailable(record)) return null;
    var f = reportFactsOf(record);
    var hours = factHoursOf(record), price = factPriceOf(record), income = factNetOf(record);
    return {
      facts: f, record: record, price: price, hours: hours, income: income,
      eff: hours > 0 ? income / hours : 0,
      hasHours: f.hours != null && isFinite(Number(f.hours)),
      hasExpenses: f.expenses != null && isFinite(Number(f.expenses)),
      hasRevisions: f.revisions != null && isFinite(Number(f.revisions)),
      expenses: f.expenses != null && isFinite(Number(f.expenses)) ? num(f.expenses) : null,
      revisions: f.revisions != null && isFinite(Number(f.revisions)) ? num(f.revisions) : null,
      goal: c.goal,
      ordersNeeded: c.goal > 0 && income > 0 ? Math.ceil(c.goal / income) : 0
    };
  }

  function paidOf(record) {
    if (!record) return 0;
    if (record.paymentStatus === 'paid' || record.paymentStatus === 'partial') return Math.max(0, num(record.paidAmount));
    return 0;
  }

  function setPaymentStatus(record, status) {
    if (!record) return;
    var price = Math.max(0, factPriceOf(record));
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

  function currentRecordFromForm(c, existing) {
    var project = isProject() && state.tasks.length > 0;
    return {
      id: existing ? existing.id : uid(),
      createdAt: existing ? existing.createdAt : Date.now(),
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
      revisions: Math.max(0, num(state.form.revisions)),
      revisionPrice: Math.max(0, num(state.form.revisionPrice)),
      note: String(state.form.orderNote || ''),
      extraExpenses: [],
      form: Object.assign({}, state.form),
      items: state.items.map(function (it) { return Object.assign({}, it); }),
      executors: state.executors.slice()
    };
  }
  function saveRecord() {
    var c = compute();
    if (c.totalHours <= 0 && c.direct <= 0) { toast('Сначала укажите время или расходы'); return; }
    var existing = null, idx = -1;
    if (state.sourceRecordId) {
      for (var i = 0; i < state.history.length; i++) {
        if (state.history[i].id === state.sourceRecordId) { existing = state.history[i]; idx = i; break; }
      }
    }
    var record = currentRecordFromForm(c, existing);
    if (existing) {
      if (state.sourceVersionId) {
        var version = (existing.versions || []).find(function (v) { return v.id === state.sourceVersionId; });
        if (!version) { toast('Версия не найдена — выберите заказ заново'); return; }
        version.snapshot = window.PricingVersions.snapshot(record); version.updatedAt = Date.now();
        state.history[idx] = existing;
        renderHistory(); updateFactSync(); persist(); toast('Версия обновлена; первоначальная смета сохранена'); return;
      }
      // Загруженный расчёт перезаписывает свою запись: ссылка на отчёт и оплаты остаются.
      record.paymentStatus = existing.paymentStatus;
      record.paidAmount = existing.paidAmount;
      record.paidAt = existing.paidAt;
      record.extraExpenses = existing.extraExpenses || [];
      record.reportFacts = existing.reportFacts;
      record.versions = existing.versions || [];
      refreshRecordFacts(record);
      state.history[idx] = record;
      toast('Расчёт обновлён в истории — тот же заказ');
    } else {
      record.paymentStatus = 'pending';
      record.paidAmount = 0;
      record.paidAt = null;
      state.history.unshift(record);
      state.sourceRecordId = record.id;
      toast('Расчёт сохранён в историю');
    }
    state.history = state.history.slice(0, MAX_HISTORY);
    renderHistory();
    updateFactSync();
    persist();
  }

  function loadRecord(record, versionId) {
    if (!record) return;
    priceMethod = 'fact';
    state.sourceRecordId = record.id;
    var version = versionId && (record.versions || []).find(function (v) { return v.id === versionId; });
    state.sourceVersionId = version ? version.id : null;
    var selected = version ? Object.assign({}, record, version.snapshot || {}) : record;
    state.form = Object.assign(defaultForm(), selected.form || {});
    // Комментарий мог быть дополнен в истории уже после сохранения снимка формы.
    if (typeof selected.note === 'string') state.form.orderNote = selected.note;
    if (!SERVICES[state.form.service]) state.form.service = 'video';
    state.mode = selected.mode === 'project' ? 'project' : 'order';
    state.tasks = Array.isArray(selected.tasks) ? selected.tasks.map(normalizeTask).filter(Boolean) : [];
    if (Array.isArray(selected.subs)) {
      state.subs = selected.subs.map(normalizeSubscription).filter(Boolean);
    } else if (num(selected.form && selected.form.subsMonthly) > 0) {
      state.subs = [{ id: uid(), name: 'Подписки', price: Math.max(0, num(selected.form.subsMonthly)) }];
    } else {
      state.subs = [];
    }
    openTasks = {};
    state.items = Array.isArray(selected.items) ? selected.items.map(normalizeItem).filter(Boolean) : [];
    state.executors = Array.isArray(selected.executors) ? selected.executors.slice() : [];
    renderExecutors();
    applyModeToUI();
    renderForm();
    renderTasks();
    renderSubs();
    renderItems();
    recalc();
    scheduleSave();
    updateFactSync();
    renderOrderPicker();
    if (window.scrollTo) window.scrollTo({ top: 0, behavior: 'smooth' });
    toast(version ? 'Открыта версия: ' + version.name : 'Открыта первоначальная смета');
  }

  function refreshRecordFacts(record) {
    if (!window.PricingReportCore) return;
    var saved = readReportsStore()[record.id];
    if (!saved) return;
    var fact = window.PricingReportCore.computeReport(window.PricingVersions.withReportTasks(record, saved), saved);
    record.reportFacts = { updatedAt: saved.updatedAt || Date.now(), hours: fact.hasHoursData ? fact.actualHours : null,
      expenses: fact.hasDirectData ? fact.directExpenses : null, revisions: fact.hasRevisionsData ? fact.actualRevisions : null,
      revisionPrice: fact.revisionRate, clientPrice: fact.clientPrice, netIncome: fact.hasNetData ? fact.netIncome : null };
  }

  // Факт из отчёта: карточка-подсказка над кнопкой сохранения.
  function updateFactSync() {
    if (!el.factSyncCard) return;
    var facts = null;
    if (state.sourceRecordId) {
      for (var i = 0; i < state.history.length; i++) {
        if (state.history[i].id === state.sourceRecordId) { facts = state.history[i].reportFacts || null; break; }
      }
    }
    if (!facts || (facts.hours == null && facts.expenses == null && facts.revisions == null && facts.netIncome == null)) {
      el.factSyncCard.hidden = true;
      return;
    }
    var parts = [];
    var savedOrder = state.history.find(function (record) { return record.id === state.sourceRecordId; });
    function difference(actual, planned, format) { var d = num(actual) - num(planned); return Math.abs(d) < 0.005 ? 'без изменений' : (d > 0 ? '+' : '−') + format(Math.abs(d)); }
    if (facts.hours != null) parts.push('часы: план ' + fmtNum(savedOrder.totalHours) + ', факт ' + fmtNum(facts.hours) + ' ч (' + difference(facts.hours, savedOrder.totalHours, fmtHours) + ')');
    if (facts.expenses != null && window.PricingReportCore) { var direct = window.PricingReportCore.plannedSummary(savedOrder).direct; parts.push('расходы: план ' + fmtMoney(direct) + ', факт ' + fmtMoney(facts.expenses) + ' (' + difference(facts.expenses, direct, fmtMoney) + ')'); }
    if (facts.revisions != null) parts.push('правки: план ' + fmtNum(savedOrder.revisions != null ? savedOrder.revisions : savedOrder.form && savedOrder.form.revisions) + ', факт ' + fmtNum(facts.revisions));
    var text = 'Сравнение с первоначальной сметой: ' + parts.join(' · ') + '.';
    if (facts.clientPrice != null) text += ' Клиенту: план ' + fmtMoney(savedOrder.price) + ', факт ' + fmtMoney(facts.clientPrice) + '.';
    if (facts.netIncome != null) text += ' На руки: план ' + fmtMoney(savedOrder.income) + ', факт ' + fmtMoney(facts.netIncome) + ' (' + difference(facts.netIncome, savedOrder.income, fmtMoney) + ').';
    el.factSyncText.textContent = text;
    el.factSyncBtn.hidden = !state.sourceVersionId;
    el.factSyncLink.href = 'report.html?record=' + encodeURIComponent(state.sourceRecordId);
    el.factSyncCard.hidden = false;
  }

  function applyFactSync() {
    if (!state.sourceRecordId) return;
    if (!state.sourceVersionId) { toast('Сначала создайте отдельную версию расчёта'); return; }
    var record = null;
    for (var i = 0; i < state.history.length; i++) {
      if (state.history[i].id === state.sourceRecordId) { record = state.history[i]; break; }
    }
    if (!record || !record.reportFacts) return;
    var facts = record.reportFacts;
    var applied = [];
    if (facts.hours != null) {
      var workHours = Math.max(0, num(facts.hours) - num(state.form.travelHours));
      if (isProject() && state.tasks.length) {
        toast('Часы в отчёте — по всему проекту, распределяйте по задачам вручную');
      } else {
        state.form.hours = workHours;
        applied.push('часы ' + fmtNum(workHours) + ' ч');
      }
    }
    if (facts.revisions != null) {
      state.form.revisions = facts.revisions;
      applied.push('правки ' + fmtNum(facts.revisions));
    }
    if (facts.revisionPrice != null) {
      state.form.revisionPrice = facts.revisionPrice;
      applied.push('цена правки ' + fmtMoney(facts.revisionPrice));
    }
    renderForm();
    recalc();
    scheduleSave();
    updateFactSync();
    toast(applied.length ? 'Перенесено из отчёта: ' + applied.join(' · ') : 'Часы уже совпадают с отчётом');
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
      billed += Math.max(0, factPriceOf(record));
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
      markCalcInput(amount);
      amount.min = '0';
      amount.max = String(Math.round(factPriceOf(record)));
      amount.step = '50';
      amount.value = String(Math.round(paidOf(record)));
      amount.setAttribute('data-action', 'paid-amount');
      amount.setAttribute('data-id', record.id);
      amount.setAttribute('aria-label', 'Сколько уже получено, рублей');
      amount.title = 'Сколько уже получено из ' + fmtMoney(factPriceOf(record));
      var amountUnit = document.createElement('span');
      amountUnit.className = 'unit';
      amountUnit.textContent = '₽';
      amountWrap.appendChild(amount);
      amountWrap.appendChild(amountUnit);
      wrap.appendChild(amountWrap);
    }

    td.appendChild(wrap);
    td.title = 'Получено ' + fmtMoney(paidOf(record)) + ' из ' + fmtMoney(factPriceOf(record));
    return td;
  }

  function historyExtraRow(record, expense) {
    var row = document.createElement('div');
    row.className = 'history-extra-row';
    row.setAttribute('data-expense-id', expense.id);
    var id = escapeHtml(record.id);
    var eid = escapeHtml(expense.id);
    row.innerHTML =
      '<input class="input hist-extra-name" type="text" maxlength="120" placeholder="Что купили или оплатили" aria-label="Название расхода после сметы">' +
      '<input class="input hist-extra-qty" type="text" data-calc="1" inputmode="decimal" autocomplete="off" aria-label="Количество">' +
      '<input class="input hist-extra-unit" type="text" maxlength="24" aria-label="Единица измерения" placeholder="шт">' +
      '<div class="input-wrap hist-extra-price-wrap"><input class="input hist-extra-price" type="text" data-calc="1" inputmode="decimal" autocomplete="off" aria-label="Цена за единицу"><span class="unit">₽</span></div>' +
      '<span class="history-extra-sum" aria-label="Сумма расхода">0 ₽</span>' +
      '<button class="icon-btn history-extra-del" type="button" data-action="remove-history-expense" data-id="' + id + '" data-expense-id="' + eid + '" aria-label="Удалить расход после сметы" title="Удалить расход">×</button>';
    var name = row.querySelector('.hist-extra-name');
    var qty = row.querySelector('.hist-extra-qty');
    var unit = row.querySelector('.hist-extra-unit');
    var price = row.querySelector('.hist-extra-price');
    name.value = expense.name || '';
    qty.value = String(expense.qty);
    unit.value = expense.unit || 'шт';
    price.value = String(expense.price);
    [name, qty, unit, price].forEach(function (input) {
      input.setAttribute('data-action', 'history-extra');
      input.setAttribute('data-id', id);
      input.setAttribute('data-field', input === name ? 'name' : (input === qty ? 'qty' : (input === unit ? 'unit' : 'price')));
    });
    row.querySelector('.history-extra-sum').textContent = fmtMoney(expenseSum(expense));
    return row;
  }

  function versionMoment(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function historyVersionRow(record, version) {
    var snap = (version && version.snapshot) || record;
    var name = version ? String(version.name || 'Версия') : 'Первоначальная смета';
    var isActual = !!(version && version.kind === 'actual');
    var tag = version ? (isActual ? 'по факту' : 'план') : 'основа';
    var updated = !!(version && version.updatedAt);
    var moment = version ? versionMoment(updated ? version.updatedAt : version.createdAt) : versionMoment(record.createdAt);
    var when = moment ? (version ? (updated ? 'изменена ' : 'создана ') : 'создана ') + moment : '';
    var href = 'index.html?record=' + encodeURIComponent(record.id) + (version ? '&version=' + encodeURIComponent(version.id) : '');
    return '<li class="history-version">' +
      '<div class="history-version-main">' +
        '<div class="history-version-title"><span class="history-version-name">' + escapeHtml(name) + '</span><span class="history-version-tag' + (isActual ? ' is-actual' : '') + '">' + tag + '</span></div>' +
        '<div class="history-version-meta">' + fmtMoney(snap.price) + ' · ' + fmtNum(snap.totalHours) + ' ч' + (when ? ' · ' + when : '') + '</div>' +
      '</div>' +
      '<a class="btn btn-ghost btn-small history-version-open" href="' + href + '" aria-label="Открыть в расчёте и обновить: ' + escapeHtml(name) + '">Открыть и обновить</a>' +
    '</li>';
  }

  function historyVersionsHtml(record) {
    var versions = Array.isArray(record.versions) ? record.versions.filter(function (v) { return v && v.id; }) : [];
    if (!versions.length) return '';
    return '<div class="history-versions">' +
      '<div class="history-versions-head"><h4>Версии сметы</h4><span>' + (versions.length + 1) + '</span></div>' +
      '<p class="history-versions-help">Нажмите «Открыть и обновить», измените расчёт и сохраните — в истории обновится только выбранная версия.</p>' +
      '<ul class="history-version-list">' + historyVersionRow(record, null) + versions.map(function (version) { return historyVersionRow(record, version); }).join('') + '</ul>' +
    '</div>';
  }

  function buildHistoryDetail(record) {
    var wrap = document.createElement('div');
    wrap.className = 'history-detail';
    wrap.id = 'history-detail-' + record.id;
    var eid = escapeHtml(record.id);
    var facts = record.reportFacts || null;
    var factParts = [];
    if (facts) {
      if (facts.clientPrice != null) factParts.push('цена клиенту ' + fmtMoney(facts.clientPrice));
      if (facts.netIncome != null) factParts.push('на руки ' + fmtMoney(facts.netIncome));
      if (facts.hours != null) factParts.push('часы ' + fmtNum(facts.hours) + ' ч');
      if (facts.expenses != null) factParts.push('расходы ' + fmtMoney(facts.expenses));
      if (facts.revisions != null) factParts.push('правок ' + fmtNum(facts.revisions));
    }
    var factsHtml = factParts.length
      ? '<div class="history-fact-report"><dt>Факт из отчёта</dt><dd>' + escapeHtml(factParts.join(' · ')) + '</dd></div>'
      : '';
    var composition = [];
    if (Array.isArray(record.tasks) && record.tasks.length) {
      record.tasks.forEach(function (task) {
        var st = taskStats(task);
        composition.push('<li><span>' + escapeHtml(task.name || 'задача') + (task.id ? '<span class="history-task-time" data-timer-task="' + escapeHtml(task.id) + '" data-timer-record="' + eid + '" hidden></span>' : '') + '</span><b>' + fmtHours(st.hours) + ' × ' + fmtMoney(st.rate) + ' = ' + fmtMoney(st.work) + '</b></li>');
        (task.subs || []).forEach(function (sub) {
          composition.push('<li class="history-line-sub"><span>— ' + escapeHtml(sub.name || 'подзадача') + '</span><b>' + fmtHours(sub.hours) + ' × ' + fmtMoney(sub.rate) + '</b></li>');
        });
        (task.expenses || []).forEach(function (exp) {
          if (!String(exp.name || '').trim() && expenseSum(exp) <= 0) return;
          composition.push('<li class="history-line-sub"><span>— ' + escapeHtml(exp.name || 'расход задачи') + (expenseSum(exp) > 0 ? ' · ' + fmtNum(exp.qty) + ' ' + escapeHtml(exp.unit || 'шт') : '') + '</span><b>' + fmtMoney(expenseSum(exp)) + '</b></li>');
        });
      });
    } else {
      composition.push('<li><span>' + escapeHtml(record.serviceLabel || 'заказ') + '</span><b>' + fmtHours(record.totalHours) + '</b></li>');
    }
    (record.items || []).forEach(function (it) {
      if (!String(it.name || '').trim() && itemSum(it) <= 0) return;
      composition.push('<li class="history-line-item"><span>' + escapeHtml(it.name || (it.kind === 'tool' ? 'генерация' : 'материал')) + ' · ' + fmtNum(it.qty) + ' × ' + fmtMoney(it.price) + '</span><b>' + fmtMoney(itemSum(it)) + '</b></li>');
    });
    wrap.innerHTML =
      '<div class="history-detail-main">' +
        historyVersionsHtml(record) +
        '<label class="history-detail-label" for="history-note-' + eid + '">Комментарий к заказу <span>виден только вам</span></label>' +
        '<textarea class="textarea history-note" id="history-note-' + eid + '" rows="3" maxlength="4000" data-action="history-note" data-id="' + eid + '" placeholder="Что важно помнить по этому заказу: договорённости с клиентом, правки, пожелания…"></textarea>' +
        '<details class="details history-estimate"><summary>Состав сметы на момент оформления</summary>' +
          '<ul class="history-lines">' + composition.join('') + '</ul>' +
        '</details>' +
      '</div>' +
      '<div class="history-detail-costs">' +
        '<div class="history-detail-head"><h4>Расходы после сметы</h4><button class="btn btn-ghost btn-small" type="button" data-action="add-history-expense" data-id="' + eid + '">+ Добавить расход</button></div>' +
        '<p class="history-detail-help">Только для вас. Цена в смете не меняется, а эти траты уменьшают фактический доход.</p>' +
        '<div class="history-extra-list"></div>' +
        '<p class="history-extra-empty">Пока пусто. Добавьте трату, если после сметы докупали материалы, оплачивали токены или дорогу.</p>' +
        '<dl class="history-facts">' +
          '<div><dt>Цена в смете</dt><dd>' + fmtMoney(record.price) + '</dd></div>' +
          '<div><dt>Доход по смете</dt><dd>' + fmtMoney(record.income) + '</dd></div>' +
          '<div><dt>Расходы после сметы</dt><dd data-history-extra-total>−' + fmtMoney(extraExpenseSum(record)) + '</dd></div>' +
          '<div class="history-fact-net"><dt>На руки фактически</dt><dd data-history-net>' + fmtMoney(netOf(record)) + '</dd></div>' +
          factsHtml +
        '</dl>' +
      '</div>';
    wrap.querySelector('.history-note').value = record.note || '';
    wrap.querySelector('.history-extra-empty').hidden = (record.extraExpenses || []).length > 0;
    var list = wrap.querySelector('.history-extra-list');
    (record.extraExpenses || []).forEach(function (expense) { list.appendChild(historyExtraRow(record, expense)); });
    return wrap;
  }

  function createHistoryDetailRow(record) {
    var tr = document.createElement('tr');
    tr.className = 'history-detail-row';
    tr.setAttribute('data-id', record.id);
    tr.hidden = !openHistory[record.id];
    var td = document.createElement('td');
    td.colSpan = 9;
    td.appendChild(buildHistoryDetail(record));
    tr.appendChild(td);
    return tr;
  }

  function refreshHistoryNumbers(record) {
    var main = el.historyBody.querySelector('.history-row[data-id="' + record.id + '"]');
    if (!main) return;
    var incomeCell = main.querySelector('[data-cell="income"]');
    var effCell = main.querySelector('[data-cell="eff"]');
    var extra = extraExpenseSum(record);
    var facts = reportFactsOf(record);
    var factNet = facts && facts.netIncome != null;
    var net = factNetOf(record);
    if (incomeCell) {
      incomeCell.textContent = fmtMoney(net);
      incomeCell.title = factNet
        ? 'По отчёту по факту: ' + fmtMoney(net) + ' · по смете: ' + fmtMoney(netOf(record))
        : (extra > 0 ? 'По смете ' + fmtMoney(record.income) + ', после расходов ' + fmtMoney(extra) : '');
    }
    if (effCell) {
      effCell.textContent = fmtMoney(factNetRateOf(record));
      effCell.title = 'Фактически: ' + fmtMoney(net) + ' ÷ ' + fmtHours(factHoursOf(record));
    }
    var detail = el.historyBody.querySelector('.history-detail-row[data-id="' + record.id + '"]');
    if (!detail) return;
    var total = detail.querySelector('[data-history-extra-total]');
    if (total) total.textContent = '−' + fmtMoney(extra);
    var netEl = detail.querySelector('[data-history-net]');
    if (netEl) netEl.textContent = fmtMoney(net);
    var empty = detail.querySelector('.history-extra-empty');
    if (empty) empty.hidden = record.extraExpenses.length > 0;
  }

  function renderHistory() {
    renderOrderPicker();
    var body = el.historyBody;
    while (body.firstChild) body.removeChild(body.firstChild);
    el.historyEmpty.hidden = state.history.length > 0;
    var live = {};
    state.history.forEach(function (r) { live[r.id] = true; });
    Object.keys(openHistory).forEach(function (id) { if (!live[id]) delete openHistory[id]; });

    state.history.forEach(function (record) {
      normalizeRecord(record);
      var tr = document.createElement('tr');
      tr.className = 'history-row';
      tr.setAttribute('data-id', record.id);
      var date = new Date(record.createdAt || Date.now());

      var tdDate = document.createElement('td');
      tdDate.textContent = date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
      tdDate.title = date.toLocaleString('ru-RU');

      var tdName = document.createElement('td');
      var nameWrap = document.createElement('div');
      nameWrap.className = 'history-name-wrap';
      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'link-btn history-name-btn';
      open.textContent = record.client || record.serviceLabel || 'Без названия';
      open.title = 'Загрузить расчёт в форму';
      open.setAttribute('data-action', 'load');
      open.setAttribute('data-id', record.id);
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'link-btn history-more';
      more.textContent = openHistory[record.id] ? 'Скрыть' : 'Детали';
      more.title = 'Комментарий, состав сметы и расходы после неё';
      more.setAttribute('aria-expanded', openHistory[record.id] ? 'true' : 'false');
      more.setAttribute('aria-controls', 'history-detail-' + record.id);
      more.setAttribute('data-action', 'toggle-history-detail');
      more.setAttribute('data-id', record.id);
      nameWrap.appendChild(open);
      var meta = document.createElement('div');
      meta.className = 'history-name-meta';
      meta.appendChild(more);
      var editLink = document.createElement('a');
      editLink.className = 'link-btn history-edit-link';
      editLink.href = 'index.html?record=' + encodeURIComponent(record.id);
      editLink.textContent = 'Изменить смету';
      editLink.title = 'Открыть расчёт с этой сметой. Сохранение обновит этот же заказ.';
      editLink.setAttribute('aria-label', 'Изменить смету заказа: ' + (record.client || record.serviceLabel || 'заказ'));
      meta.appendChild(editLink);
      var reportLink = document.createElement('a');
      reportLink.className = 'link-btn history-report-link';
      reportLink.href = 'report.html?record=' + encodeURIComponent(record.id);
      reportLink.textContent = 'Факт по заказу';
      reportLink.title = 'Фактическое время, траты и доли команды';
      reportLink.setAttribute('aria-label', 'Открыть «Факт по заказу»: ' + (record.client || record.serviceLabel || 'заказ'));
      meta.appendChild(reportLink);
      var versionsCount = Array.isArray(record.versions) ? record.versions.filter(function (v) { return v && v.id; }).length : 0;
      if (versionsCount) {
        var versionsLink = document.createElement('button');
        versionsLink.type = 'button';
        versionsLink.className = 'link-btn history-version-count';
        versionsLink.textContent = 'Версии: ' + (versionsCount + 1);
        versionsLink.title = 'Открыть версии сметы и обновить нужную';
        versionsLink.setAttribute('data-action', 'toggle-history-detail');
        versionsLink.setAttribute('data-id', record.id);
        meta.appendChild(versionsLink);
      }
      var rf = reportFactsOf(record);
      if (rf && (rf.hours != null || rf.netIncome != null || rf.clientPrice != null)) {
        var factBadge = document.createElement('span');
        factBadge.className = 'history-time-badge history-report-badge';
        factBadge.textContent = 'по отчёту';
        factBadge.title = 'Часы, цена, доход и ₽/ч — из «Факта по заказу»';
        meta.appendChild(factBadge);
      }
      var timeBadge = document.createElement('span');
      timeBadge.className = 'history-time-badge';
      timeBadge.setAttribute('data-timer-record', record.id);
      timeBadge.title = 'Сохранённое время по таймеру';
      timeBadge.hidden = true;
      meta.appendChild(timeBadge);
      nameWrap.appendChild(meta);
      tdName.appendChild(nameWrap);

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
      tr.appendChild(historyCell(fmtNum(factHoursOf(record))));
      var tdPrice = historyCell(fmtMoney(factPriceOf(record)));
      if (reportFactsOf(record) && reportFactsOf(record).clientPrice != null) tdPrice.title = 'Цена клиенту по отчёту: ' + fmtMoney(factPriceOf(record)) + ' · по смете: ' + fmtMoney(record.price);
      tr.appendChild(tdPrice);
      tr.appendChild(createPayCell(record));
      var rowFacts = reportFactsOf(record);
      var rowHasFactNet = rowFacts && rowFacts.netIncome != null;
      var tdIncome = historyCell(fmtMoney(factNetOf(record)));
      tdIncome.setAttribute('data-cell', 'income');
      tdIncome.title = rowHasFactNet ? 'На руки по отчёту: ' + fmtMoney(factNetOf(record)) + ' · по смете: ' + fmtMoney(netOf(record)) : (extraExpenseSum(record) > 0 ? 'По смете ' + fmtMoney(record.income) + ', после расходов ' + fmtMoney(extraExpenseSum(record)) : '');
      var tdEff = historyCell(fmtMoney(factNetRateOf(record)));
      tdEff.setAttribute('data-cell', 'eff');
      tdEff.title = 'Фактически: ' + fmtMoney(factNetOf(record)) + ' ÷ ' + fmtHours(factHoursOf(record));
      tr.appendChild(tdIncome);
      tr.appendChild(tdEff);
      tr.appendChild(tdDel);
      body.appendChild(tr);
      body.appendChild(createHistoryDetailRow(record));
    });
    updateHistoryTimerBadges();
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
    if (action === 'toggle-history-detail') {
      var wasOpen = !!openHistory[record.id];
      if (wasOpen) delete openHistory[record.id]; else openHistory[record.id] = true;
      var detailRow = el.historyBody.querySelector('.history-detail-row[data-id="' + record.id + '"]');
      if (detailRow) detailRow.hidden = wasOpen;
      var toggle = el.historyBody.querySelector('.history-more[data-id="' + record.id + '"]');
      if (toggle) {
        toggle.textContent = wasOpen ? 'Детали' : 'Скрыть';
        toggle.setAttribute('aria-expanded', wasOpen ? 'false' : 'true');
      }
      return;
    }
    if (action === 'add-history-expense') {
      var detailRowAdd = target.closest('.history-detail-row');
      if (!detailRowAdd) return;
      var expense = { id: uid(), name: '', qty: 1, unit: 'шт', price: 0 };
      record.extraExpenses.push(expense);
      var extraList = detailRowAdd.querySelector('.history-extra-list');
      if (extraList) extraList.appendChild(historyExtraRow(record, expense));
      refreshHistoryNumbers(record);
      scheduleSave();
      var newExpenseInput = detailRowAdd.querySelector('.history-extra-row[data-expense-id="' + expense.id + '"] .hist-extra-name');
      if (newExpenseInput) newExpenseInput.focus({ preventScroll: true });
      return;
    }
    if (action === 'remove-history-expense') {
      var expenseRow = target.closest('.history-extra-row');
      if (!expenseRow) return;
      var removedExpenseId = expenseRow.getAttribute('data-expense-id');
      record.extraExpenses = record.extraExpenses.filter(function (e) { return e.id !== removedExpenseId; });
      var detailRowRemove = expenseRow.closest('.history-detail-row');
      expenseRow.remove();
      refreshHistoryNumbers(record);
      scheduleSave();
      if (!record.extraExpenses.length && detailRowRemove) {
        var addBack = detailRowRemove.querySelector('[data-action="add-history-expense"]');
        if (addBack) addBack.focus({ preventScroll: true });
      }
      return;
    }
    if (action === 'load') {
      if (document.body && document.body.getAttribute('data-page') === 'history') {
        window.location.href = 'index.html?record=' + encodeURIComponent(record.id);
        return;
      }
      loadRecord(record);
      return;
    }
    if (action !== 'remove') return;

    state.history = state.history.filter(function (r) { return r.id !== id; });
    removeReportsForIds([id]);
    renderHistory();
    persist();
    toast('Запись удалена');
  }

  function syncStatusSelect(select, status) {
    if (!select) return;
    select.value = status;
    select.className = 'status-select is-' + status;
  }

  function onHistoryInput(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    var id = target.getAttribute('data-id');
    var record = findHistoryRecord(id);
    if (!record) return;
    // Платёж тоже числовое поле: формула фиксируется на Enter/blur и приходит сюда событием input.
    if (target.classList.contains('paid-input')) {
      var paidPrice = Math.max(0, factPriceOf(record));
      var paidAmount = clamp(num(target.value), 0, paidPrice);
      record.paidAmount = paidAmount;
      record.paymentStatus = paidAmount <= 0 ? 'pending' : (paidAmount >= paidPrice ? 'paid' : 'partial');
      record.paidAt = paidAmount > 0 ? (record.paidAt || Date.now()) : null;
      var paidRow = target.closest ? target.closest('tr') : null;
      if (paidRow) syncStatusSelect(paidRow.querySelector('.status-select'), record.paymentStatus);
      updateMonthSummary();
      scheduleSave();
      return;
    }
    if (target.getAttribute('data-action') === 'history-note') {
      record.note = target.value;
      if (record.form && typeof record.form === 'object') record.form.orderNote = target.value;
      scheduleSave();
      return;
    }
    if (target.getAttribute('data-action') !== 'history-extra') return;
    var expenseRow = target.closest('.history-extra-row');
    var detail = target.closest('.history-detail-row');
    if (!expenseRow || !detail) return;
    var expenseId = expenseRow.getAttribute('data-expense-id');
    var expense = null;
    for (var i = 0; i < record.extraExpenses.length; i++) if (record.extraExpenses[i].id === expenseId) expense = record.extraExpenses[i];
    if (!expense) return;
    var field = target.getAttribute('data-field');
    if (field === 'name') expense.name = target.value;
    else if (field === 'unit') expense.unit = target.value;
    else if (field === 'qty') expense.qty = Math.max(0, num(target.value));
    else if (field === 'price') expense.price = Math.max(0, num(target.value));
    var sumEl = expenseRow.querySelector('.history-extra-sum');
    if (sumEl) sumEl.textContent = fmtMoney(expenseSum(expense));
    refreshHistoryNumbers(record);
    scheduleSave();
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
    var lines = ['Дата;Время;Заказ;Услуга;Часы;Цена;Оплата;Получено;На руки;₽/ч;Расходы после сметы;Комментарий;Налог %;Наценка %;Минимум ₽;Подписки;Задачи'];
    state.history.forEach(function (record) {
      normalizePayment(record);
      var date = new Date(record.createdAt || Date.now());
      lines.push([
        csvCell(date.toLocaleDateString('ru-RU')),
        csvCell(date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })),
        csvCell(record.client || ''),
        csvCell(record.serviceLabel || ''),
        csvCell(Math.round(factHoursOf(record) * 100) / 100),
        csvCell(Math.round(factPriceOf(record) || 0)),
        csvCell(PAY_LABELS[record.paymentStatus] || 'Ждём оплату'),
        csvCell(Math.round(paidOf(record))),
        csvCell(Math.round(factNetOf(record))),
        csvCell(Math.round(factNetRateOf(record))),
        csvCell(Array.isArray(record.extraExpenses) && record.extraExpenses.length
          ? fmtMoney(extraExpenseSum(record)) + ': ' + record.extraExpenses.map(function (e) {
            return (e.name || 'расход') + ' ' + fmtNum(num(e.qty)) + ' ' + (e.unit || 'шт') + ' × ' + fmtMoney(num(e.price));
          }).join(' | ')
          : ''),
        csvCell(record.note || ''),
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
            if (st.expenses > 0) {
              text += ' + расходы ' + fmtMoney(st.expenses);
              if (Array.isArray(t.expenses) && t.expenses.length) {
                text += ' [' + t.expenses.map(function (e) {
                  return (e.name || 'расход') + ' ' + fmtNum(num(e.qty)) + ' ' + (e.unit || 'шт') + ' × ' + fmtMoney(num(e.price));
                }).join('; ') + ']';
              }
            }
            return text;
          }).join(' | ')
          : '')
      ].join(';'));
    });
    download('история-расчётов.csv', lines.join('\r\n'), 'text/csv', true);
    toast('CSV скачан');
  }

  var TIMER_STORAGE_KEY = 'pricing-calculator-timer-v1';

  function readTimerStore() {
    try {
      var parsed = JSON.parse(localStorage.getItem(TIMER_STORAGE_KEY) || 'null');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) { return {}; }
  }

  function fmtElapsed(ms) {
    var sec = Math.max(0, Math.floor(Number(ms) / 1000));
    if (sec < 60) return sec + ' с';
    var totalMin = Math.floor(sec / 60);
    var hours = Math.floor(totalMin / 60);
    var min = totalMin % 60;
    if (hours > 0) return hours + ' ч' + (min ? ' ' + min + ' мин' : '');
    var rest = sec % 60;
    return min + ' мин' + (rest ? ' ' + rest + ' с' : '');
  }

  function timerStats(store) {
    var byRecord = {};
    var byTask = {};
    var sessions = store && Array.isArray(store.sessions) ? store.sessions : [];
    sessions.forEach(function (session) {
      if (!session || typeof session !== 'object') return;
      var ms = Number(session.durationMs);
      var recordId = String(session.recordId || '');
      if (!recordId || !Number.isFinite(ms) || ms <= 0) return;
      byRecord[recordId] = (byRecord[recordId] || 0) + ms;
      var taskId = session.taskId ? String(session.taskId) : '';
      var key = recordId + '::' + taskId;
      byTask[key] = (byTask[key] || 0) + ms;
    });
    return { byRecord: byRecord, byTask: byTask };
  }

  function updateHistoryTimerBadges() {
    if (!el.historyBody) return;
    var stats = timerStats(readTimerStore());
    var nodes = el.historyBody.querySelectorAll('[data-timer-record]');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var recordId = node.getAttribute('data-timer-record');
      var taskId = node.getAttribute('data-timer-task');
      var ms = taskId !== null ? (stats.byTask[recordId + '::' + taskId] || 0) : (stats.byRecord[recordId] || 0);
      node.hidden = ms <= 0;
      node.textContent = ms > 0 ? (taskId !== null ? '⏱ ' : 'Время: ') + fmtElapsed(ms) : '';
    }
  }

  var REPORTS_STORAGE_KEY = 'pricing-calculator-reports-v1';

  // Отчёт по факту хранится отдельно от снимка сметы и привязан к id заказа.
  function readReportsStore() {
    try {
      var raw = JSON.parse(localStorage.getItem(REPORTS_STORAGE_KEY) || 'null');
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.reports && typeof raw.reports === 'object' && !Array.isArray(raw.reports)) return raw.reports;
    } catch (e) {}
    return {};
  }
  function reportsForHistory() {
    var stored = readReportsStore();
    var out = {};
    state.history.forEach(function (record) {
      var report = stored[record.id];
      if (report && typeof report === 'object' && !Array.isArray(report)) out[record.id] = report;
    });
    return out;
  }
  function writeReportsStore(reports) {
    try {
      localStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify({ version: 1, reports: reports || {} }));
      return true;
    } catch (e) {
      console.warn('Не удалось сохранить отчёты', e);
      return false;
    }
  }
  function removeReportsForIds(ids) {
    if (!Array.isArray(ids) || !ids.length) return 0;
    var reports = readReportsStore();
    var removed = 0;
    ids.forEach(function (id) {
      var key = String(id);
      if (Object.prototype.hasOwnProperty.call(reports, key)) { delete reports[key]; removed++; }
    });
    if (removed) writeReportsStore(reports);
    return removed;
  }
  function mergeImportedReports(incoming) {
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return 0;
    var live = {};
    state.history.forEach(function (record) { live[record.id] = true; });
    var reports = readReportsStore();
    var changed = 0;
    Object.keys(incoming).forEach(function (id) {
      if (!live[id]) return;
      var report = incoming[id];
      if (!report || typeof report !== 'object' || Array.isArray(report)) return;
      var existing = reports[id];
      if (existing && typeof existing === 'object') {
        // Более старый бэкап не должен затирать свежий отчёт в этом браузере.
        if ((Number(report.updatedAt) || 0) <= (Number(existing.updatedAt) || 0)) return;
      }
      try {
        var copy = JSON.parse(JSON.stringify(report));
        copy.recordId = id;
        reports[id] = copy;
        changed++;
      } catch (e) {}
    });
    if (changed) writeReportsStore(reports);
    return changed;
  }
  // Справочник людей живёт отдельно от заказов: удаление истории его не затрагивает.
  function readPeopleStore() {
    var Core = window.PricingPeopleCore;
    if (!Core) return { version: 1, people: [] };
    try { return Core.read(localStorage); } catch (e) { return Core.empty(); }
  }
  function mergeImportedPeople(incoming) {
    var Core = window.PricingPeopleCore;
    if (!Core || !incoming) return 0;
    try {
      var result = Core.merge(Core.read(localStorage), incoming);
      var changed = result.added + result.updated;
      if (changed) Core.write(localStorage, result.store);
      return changed;
    } catch (e) { return 0; }
  }
  function buildBackupPayload(timeField) {
    var timer = readTimerStore();
    var payload = { app: 'pricing-calculator', version: 7 };
    payload[timeField || 'exportedAt'] = new Date().toISOString();
    payload.history = state.history;
    payload.timerSessions = Array.isArray(timer.sessions) ? timer.sessions : [];
    payload.reports = reportsForHistory();
   payload.people = readPeopleStore();
    if (window.PricingServices) payload.services = window.PricingServices.read(localStorage);
   return payload;
 }

  function exportJson() {
    download('история-расчётов.json', JSON.stringify(buildBackupPayload('exportedAt'), null, 2), 'application/json', false);
    toast('JSON скачан');
  }

  function mergeImportedTimerSessions(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    var raw = readTimerStore();
    var store = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    var existing = Array.isArray(store.sessions) ? store.sessions : [];
    var merged = {};
    existing.forEach(function (session) {
      if (!session || typeof session !== 'object') return;
      if (!session.id) session.id = uid();
      merged[String(session.id)] = session;
    });
    var added = 0;
    list.forEach(function (session) {
      if (!session || typeof session !== 'object') return;
      var duration = Number(session.durationMs);
      if (!Number.isFinite(duration) || duration <= 0) return;
      var sessionId = String(session.id || '') || uid();
      if (merged[sessionId]) return;
      var startedAt = Number(session.startedAt);
      if (!Number.isFinite(startedAt)) startedAt = Date.now() - duration;
      var endedAt = Number(session.endedAt);
      if (!Number.isFinite(endedAt)) endedAt = startedAt + duration;
      merged[sessionId] = {
        id: sessionId,
        recordId: String(session.recordId || ''),
        taskId: session.taskId ? String(session.taskId) : '',
        startedAt: startedAt,
        endedAt: endedAt,
        durationMs: duration,
        recordLabel: String(session.recordLabel || ''),
        taskLabel: String(session.taskLabel || '')
      };
      added++;
    });
    if (!added) return 0;
    store.version = 1;
    store.sessions = Object.keys(merged).map(function (key) { return merged[key]; });
    if (!store.selection || typeof store.selection !== 'object') store.selection = { recordId: '', taskId: '' };
    try {
      localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify(store));
    } catch (e) {
      console.warn('Не удалось сохранить замеры таймера', e);
      return 0;
    }
    return added;
  }

  function importJsonFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result || ''));
        var list = Array.isArray(data) ? data : (data && Array.isArray(data.history) ? data.history : []);
        var timerAdded = mergeImportedTimerSessions(data && !Array.isArray(data) ? data.timerSessions : null);
        var incomingReports = data && !Array.isArray(data) ? data.reports : null;
        var peopleChanged = mergeImportedPeople(data && !Array.isArray(data) ? data.people : null);
        var servicesAdded = 0;
        if (data && !Array.isArray(data) && data.services && window.PricingServices) {
          var mergedServices = window.PricingServices.merge(window.PricingServices.read(localStorage), data.services);
          servicesAdded = mergedServices.added;
          if (servicesAdded) window.PricingServices.write(localStorage, mergedServices.data);
        }
       var reportsAdded = 0;
        if (list.length) {
          state.history = mergeHistory(list);
          reportsAdded = mergeImportedReports(incomingReports);
          renderHistory();
          persist();
        } else {
          reportsAdded = mergeImportedReports(incomingReports);
          if (timerAdded) updateHistoryTimerBadges();
        }
        if (!list.length && !timerAdded && !reportsAdded && !peopleChanged && !servicesAdded) {
         toast('В файле нет записей');
         return;
       }
        var parts = [];
        if (list.length) parts.push('записей: ' + list.length);
        if (timerAdded) parts.push('замеров таймера: ' + timerAdded);
        if (reportsAdded) parts.push('отчётов по факту: ' + reportsAdded);
        if (peopleChanged) parts.push('людей в справочнике: ' + peopleChanged);
        if (servicesAdded) parts.push('сервисов: ' + servicesAdded);
       toast('Импортировано ' + parts.join(', '));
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
    var actualSummary = actualViewFor(currentSourceRecord(), c);
    if (actualSummary) {
      var factLines = ['Итог по факту из отчёта:'];
      if (actualSummary.hasHours) factLines.push('Часов по факту: ' + fmtHours(actualSummary.hours));
      if (actualSummary.hasExpenses) factLines.push('Прямые расходы по факту: ' + fmtMoney(actualSummary.expenses));
      if (actualSummary.hasRevisions) factLines.push('Правок по факту: ' + fmtNum(actualSummary.revisions));
      factLines.push('Цена клиенту по факту: ' + fmtMoney(actualSummary.price));
      factLines.push('На руки по факту: ' + fmtMoney(actualSummary.income));
      factLines.push('В час по факту: ' + fmtMoney(actualSummary.eff) + '/ч');
      factLines.push('', 'Смета (план):');
      return factLines.concat(lines).join('\n');
    }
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
    var actualOffer = actualViewFor(currentSourceRecord(), c);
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

    var revisions = actualOffer && actualOffer.hasRevisions ? Math.max(0, num(actualOffer.revisions)) : Math.max(0, num(f.revisions));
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
      p: Math.round(actualOffer ? actualOffer.price : c.price),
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
    var payload = { form: state.form, mode: state.mode, tasks: state.tasks, subs: state.subs, items: state.items, tools: state.tools, executors: state.executors, ui: state.ui, history: state.history, sourceRecordId: state.sourceRecordId || null, sourceVersionId: state.sourceVersionId || null };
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
      if (Array.isArray(data.executors)) state.executors = data.executors.filter(function (name) { return typeof name === 'string'; });
      if (Array.isArray(data.history)) state.history = data.history.filter(Boolean).map(normalizeRecord).filter(Boolean).slice(0, MAX_HISTORY);
      if (data.sourceRecordId && state.history.some(function (r) { return r.id === data.sourceRecordId; })) state.sourceRecordId = data.sourceRecordId;
      if (state.sourceRecordId && data.sourceVersionId) state.sourceVersionId = data.sourceVersionId;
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
      if (map[record.id]) record.versions = window.PricingVersions.mergeLists(map[record.id].versions, record.versions);
      map[record.id] = normalizeRecord(record);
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
      var payload = JSON.stringify(buildBackupPayload('updatedAt'), null, 2);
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
          if (data) mergeImportedPeople(data.people);
          if (data && Array.isArray(data.history) && data.history.length) {
            state.history = mergeHistory(data.history);
            mergeImportedTimerSessions(data.timerSessions);
            mergeImportedReports(data.reports);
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
        if (data) mergeImportedPeople(data.people);
        if (data && Array.isArray(data.history) && data.history.length) {
          state.history = mergeHistory(data.history);
          mergeImportedTimerSessions(data.timerSessions);
          mergeImportedReports(data.reports);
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

  function renderOrderPicker() {
    if (!el.orderPicker) return;
    var selected = state.sourceRecordId || '';
    el.orderPicker.replaceChildren(new Option('Новый расчёт', ''));
    state.history.forEach(function (record) {
      var label = new Date(record.createdAt || Date.now()).toLocaleDateString('ru-RU') + ' · ' + (record.client || record.serviceLabel || 'Заказ') + ' · ' + fmtMoney(factPriceOf(record));
      el.orderPicker.add(new Option(label, record.id));
    });
    el.orderPicker.value = selected;
    if (selected && !el.orderPicker.value) { state.sourceRecordId = null; selected = ''; }
    var record = state.history.find(function (r) { return r.id === selected; });
    el.orderVersions.hidden = !record;
    el.versionPicker.replaceChildren(new Option('Первоначальная смета', ''));
    (record && Array.isArray(record.versions) ? record.versions : []).forEach(function (version) { if (version && version.id) el.versionPicker.add(new Option((version.name || 'Версия') + (version.createdAt ? ' · ' + new Date(version.createdAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''), version.id)); });
    el.versionPicker.value = state.sourceVersionId || '';
    if (state.sourceVersionId && !el.versionPicker.value) state.sourceVersionId = null;
    var version = record && (record.versions || []).find(function (v) { return v.id === state.sourceVersionId; });
    el.versionHint.textContent = version ? ((version.kind === 'actual' ? 'Версия по данным отчёта. Цена пересчитана по полям этой версии; исходная цена клиента остаётся в первоначальной смете. ' : 'Изменения сохраняются только в этой версии. ') + (version.warnings || []).join(' ')) : 'Первоначальная смета — основа для отчёта и оплаты.';
    el.orderPickerHint.textContent = selected ? 'Версии относятся к одному заказу; отчёт и оплаты общие.' : 'Новый расчёт ещё не привязан к заказу.';
    el.saveBtn.textContent = selected ? (state.sourceVersionId ? 'Обновить эту версию' : 'Обновить первоначальную смету') : 'Сохранить в историю';
    el.mobileSaveBtn.textContent = selected ? 'Обновить' : 'Сохранить';
  }

  function renderExecutors() {
    if (!el.executorList) return;
    el.executorList.replaceChildren();
    var self = document.createElement('span'); self.className = 'executor-chip'; self.textContent = 'Алиев Марат · ответственный'; el.executorList.appendChild(self);
    state.executors.forEach(function (name, index) {
      var chip = document.createElement('span'); chip.className = 'executor-chip'; chip.appendChild(document.createTextNode(name));
      var remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Убрать исполнителя ' + name); remove.dataset.executorIndex = String(index); chip.appendChild(remove); el.executorList.appendChild(chip);
    });
    el.executorCount.textContent = 'Всего исполнителей: ' + (state.executors.length + 1) + ', включая вас.';
    var people = window.PricingPeopleCore ? window.PricingPeopleCore.read(localStorage) : { people: [] };
    el.executorPeople.replaceChildren(); people.people.forEach(function (person) { el.executorPeople.appendChild(new Option(person.name, person.name)); });
  }
  function addExecutors() {
    var people = window.PricingPeopleCore, store = people && people.read(localStorage), added = 0;
    el.executorInput.value.split(/[,;\n]+/).forEach(function (part) {
      var name = part.trim().replace(/\s+/g, ' '); if (!name) return;
      var key = name.toLocaleLowerCase('ru-RU');
      if (key === 'марат' || key === 'алиев марат' || key === 'марат алиев') return;
      if (state.executors.some(function (old) { return old.toLocaleLowerCase('ru-RU') === key; })) return;
      state.executors.push(name.slice(0, 160)); added++;
      if (people) people.remember(store, name, { context: 'Исполнитель заказа' });
    });
    if (people && added) people.write(localStorage, store);
    el.executorInput.value = ''; renderExecutors(); scheduleSave();
    toast(added ? 'Исполнители добавлены' : 'Укажите имя исполнителя');
  }
  function createVersion() {
    var record = state.history.find(function (r) { return r.id === state.sourceRecordId; });
    if (!record) { toast('Сначала сохраните заказ в историю'); return; }
    if (!Array.isArray(record.versions)) record.versions = [];
    var name = el.versionName.value.trim().slice(0, 100) || 'Версия ' + (record.versions.length + 2);
    var version = { id: window.PricingVersions.id(), name: name, kind: 'plan', createdAt: Date.now(), snapshot: window.PricingVersions.snapshot(currentRecordFromForm(compute(), record)) };
    record.versions.push(version); state.sourceVersionId = version.id; el.versionName.value = '';
    renderOrderPicker(); persist(); toast('Версия создана; первоначальная смета сохранена');
  }

  var pinPanel = '';
  var pinLastFocus = null;

  function setPinExpanded(name) {
    if (el.pinFormulaBtn) el.pinFormulaBtn.setAttribute('aria-expanded', name === 'formula' ? 'true' : 'false');
  }

  function closePinPanels(options) {
    if (!pinPanel) return;
    document.body.classList.remove('pin-panel-open', 'pin-formula-open');
    if (el.pinBackdrop) el.pinBackdrop.hidden = true;
    pinPanel = '';
    setPinExpanded('');
    var restoreFocus = !options || options.restoreFocus !== false;
    if (restoreFocus && pinLastFocus && pinLastFocus.isConnected) {
      try { pinLastFocus.focus({ preventScroll: true }); } catch (e) { pinLastFocus.focus(); }
    }
    pinLastFocus = null;
  }

  function openPinPanel(name) {
    if (name !== 'formula') return;
    if (pinPanel === name) { closePinPanels(); return; }
    if (pinPanel) closePinPanels({ restoreFocus: false });
    pinLastFocus = document.activeElement;
    document.body.classList.add('pin-panel-open', 'pin-formula-open');
    if (el.pinBackdrop) el.pinBackdrop.hidden = false;
    if (state.ui && state.ui.collapsed) state.ui.collapsed.formula = false;
    applyCollapsed();
    pinPanel = 'formula';
    setPinExpanded('formula');
    var card = document.getElementById('formula');
    var closeBtn = card && card.querySelector('.formula-pin-close');
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { closeBtn.focus(); } }
  }

  function bindPinTools() {
    if (!el.pinDock) return;
    el.pinDock.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('[data-pin-open]') : null;
      if (!btn) return;
      openPinPanel(btn.getAttribute('data-pin-open'));
    });
    if (el.pinBackdrop) el.pinBackdrop.addEventListener('click', function () { closePinPanels(); });
    document.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      if (target.closest('[data-pin-close]')) {
        if (!pinPanel) return;
        event.preventDefault();
        event.stopPropagation();
        closePinPanels();
        return;
      }
      if (document.body.classList.contains('history-page')) return;
      var link = target.closest('a[href="#formula"]');
      if (link) { event.preventDefault(); openPinPanel('formula'); }
    }, true);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && pinPanel) {
        event.preventDefault();
        event.stopPropagation();
        closePinPanels();
      }
    }, true);
  }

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
    el.orderPicker.addEventListener('change', function () {
      var id = el.orderPicker.value;
      if (!id) { state.sourceRecordId = null; state.sourceVersionId = null; priceMethod = 'fact'; renderOrderPicker(); updateFactSync(); recalc(); scheduleSave(); return; }
      var record = state.history.find(function (r) { return r.id === id; });
      if (!record) { renderOrderPicker(); return; }
      if (!window.confirm('Открыть этот заказ? Текущие поля расчёта будут заменены.')) { renderOrderPicker(); return; }
      loadRecord(record); renderOrderPicker();
    });
    el.versionPicker.addEventListener('change', function () {
      var record = state.history.find(function (r) { return r.id === state.sourceRecordId; });
      if (!record) return;
      var version = el.versionPicker.value;
      if (!window.confirm('Открыть другую версию? Текущие несохранённые поля будут заменены.')) { renderOrderPicker(); return; }
      loadRecord(record, version);
    });
    if (el.priceMethod) {
      el.priceMethod.addEventListener('click', function (event) {
        var button = event.target.closest('[data-price-method]');
        if (!button) return;
        var method = button.getAttribute('data-price-method');
        if (method !== 'fact' && method !== 'plan') return;
        priceMethod = method;
        recalc();
        toast(method === 'fact' ? 'Итог по факту из отчёта' : 'Итог по смете');
      });
    }
    el.createVersionBtn.addEventListener('click', createVersion);
    el.addExecutorBtn.addEventListener('click', addExecutors);
    el.executorInput.addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); addExecutors(); } });
    el.executorList.addEventListener('click', function (event) { var button = event.target.closest('[data-executor-index]'); if (!button) return; state.executors.splice(Number(button.dataset.executorIndex), 1); renderExecutors(); scheduleSave(); });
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
      state.sourceRecordId = null;
      state.sourceVersionId = null;
      priceMethod = 'fact';
      state.mode = 'order';
      state.tasks = [];
      state.subs = [];
      state.items = [];
      state.executors = [];
      openTasks = {};
      applyModeToUI();
      renderForm();
      renderTasks();
      renderSubs();
      renderItems();
      renderExecutors();
      recalc();
      updateFactSync();
      renderOrderPicker();
      persist();
      toast('Форма сброшена');
    });

    el.saveBtn.addEventListener('click', saveRecord);
    el.mobileSaveBtn.addEventListener('click', saveRecord);
    if (el.factSyncBtn) el.factSyncBtn.addEventListener('click', applyFactSync);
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
      window.location.href = 'history.html';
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
      removeReportsForIds(state.history.map(function (record) { return record.id; }));
      state.history = [];
      renderHistory();
      persist();
      toast('История очищена');
    });

    el.historyBody.addEventListener('click', onHistoryClick);
    el.historyBody.addEventListener('change', onHistoryChange);
    el.historyBody.addEventListener('input', onHistoryInput);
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
      var headCard = head.closest('[data-card]');
      if (headCard && headCard.id === 'formula' && document.body.classList.contains('pin-formula-open')) return;
      toggleCard(headCard);
    });
    if (el.tasksList) {
      el.tasksList.addEventListener('input', onTasksInput);
      el.tasksList.addEventListener('click', onTasksClick);
      el.tasksList.addEventListener('dragstart', onTasksDragStart);
      el.tasksList.addEventListener('dragover', onTasksDragOver);
      el.tasksList.addEventListener('drop', onTasksDrop);
      el.tasksList.addEventListener('dragend', onTasksDragEnd);
    }

    document.addEventListener('focusin', function (event) {
      var input = event.target;
      if (input && input.matches && input.matches('[data-calc]')) {
        input._calcLast = num(input.value);
        input.classList.remove('calc-invalid');
        input.removeAttribute('aria-invalid');
      }
    });
    document.addEventListener('input', function (event) {
      var input = event.target;
      if (input && input.matches && input.matches('[data-calc]')) {
        // Запоминаем только разобранное начало числа: «abc» не должно затирать последнее значение на 0.
        if (/^[+-]?(?:\d|[.,]\d)/.test(String(input.value).trim())) input._calcLast = num(input.value);
      }
    });
    document.addEventListener('keydown', function (event) {
      var input = event.target;
      if (!input || !input.matches || !input.matches('[data-calc]')) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        commitCalcInput(input, true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        var previous = typeof input._calcLast === 'number' ? input._calcLast : num(input.value);
        calcInputOk(input, previous);
        input.classList.remove('calc-invalid');
        input.removeAttribute('aria-invalid');
      }
    });
    document.addEventListener('focusout', function (event) {
      var input = event.target;
      if (input && input.matches && input.matches('[data-calc]')) commitCalcInput(input, false);
    });

    el.addMoneyBtn.addEventListener('click', function () {
      var item = { id: uid(), kind: 'money', toolId: '', name: '', qty: 1, price: 0 };
      state.items.unshift(item);
      var row = createItemRow(item);
      el.items.insertBefore(row, el.items.firstChild);
      if (el.itemsEmpty) el.itemsEmpty.hidden = true;
      recalc();
      scheduleSave();
      var input = row.querySelector('.item-name');
      if (input) input.focus({ preventScroll: true });
    });

    el.addToolBtn.addEventListener('click', function () {
      var item = { id: uid(), kind: 'tool', toolId: '', name: '', qty: 1, price: 0 };
      state.items.unshift(item); renderItems(); recalc(); scheduleSave();
      var input = el.items.querySelector('.item-name');
      if (input) input.focus({ preventScroll: true });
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
    var ids = ['saveStatus', 'resetBtn', 'service', 'clientName', 'orderNote', 'hours', 'rate', 'travelHours', 'travelCost',
      'urgency', 'revisions', 'items', 'itemsEmpty', 'addToolBtn', 'addMoneyBtn', 'catalog', 'toolsList',
      'addToolDefBtn', 'tax', 'nonWorkingWeeks', 'downtimeLabel', 'downtimeUnit', 'downtimeReadout', 'downtimeHint', 'downtimeCalendar', 'downtimeWeeksBtn', 'downtimeDaysBtn', 'calendarLink', 'subsMonthly', 'equipment', 'ordersPerMonth', 'goalMonthly',
      'markup', 'minPrice', 'internDetails', 'internIncome', 'internHours', 'floorHint', 'priceValue',
      'priceBadge', 'priceHint', 'priceStructure', 'kpiIncome', 'kpiRate', 'kpiOrders', 'detailsList', 'bdIncome', 'summaryHint', 'sumBadge',
      'tasksLine', 'saveBtn', 'offerBtn', 'copyBtn', 'scrollHistoryBtn', 'goalLine', 'goalSub', 'rateChip', 'floorNote', 'exportCsvBtn',
      'exportJsonBtn', 'importJsonBtn', 'importFile', 'connectFileBtn', 'clearHistoryBtn', 'fileStatus',
      'historyBody', 'historyEmpty', 'mobilePrice', 'mobileSaveBtn', 'toast', 'hoursRange', 'hoursInput', 'rateRange',
      'rateInput', 'sliderNote', 'priceSliders', 'modeSwitch', 'tasksCard', 'tasksList', 'tasksEmpty', 'tasksTotal',
      'addTaskBtn', 'heroTasks', 'subsList', 'subsEmpty', 'subsTotal', 'addSubBtn', 'history',
      'factSyncCard', 'factSyncText', 'factSyncBtn', 'factSyncLink', 'orderPicker', 'orderPickerHint', 'orderVersions', 'versionPicker', 'versionHint', 'versionName', 'createVersionBtn', 'executorInput', 'executorPeople', 'addExecutorBtn', 'executorList', 'executorCount',
      'quickModeBtn', 'summaryMonth', 'monthLabel', 'monthBilled', 'monthReceived', 'monthPending',
      'monthCount', 'monthBar', 'monthNote', 'formulaSteps', 'formulaMaster', 'formulaMode', 'formulaCost',
      'formulaPrice', 'formulaIncome', 'formulaEff', 'formulaMinNote', 'formulaToggleAllBtn', 'formulaCopyBtn',
      'pinDock', 'pinBackdrop', 'pinFormulaBtn', 'priceMethod', 'formulaCostLabel', 'formulaNote'];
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
    bindPinTools();
    renderForm();
    renderTasks();
    renderItems();
    renderTools();
    renderSubs();
    renderHistory();
    updateFactSync();
    renderExecutors();
    try {
      var params = new URLSearchParams(window.location.search), requested = params.get('record'), version = params.get('version');
      var selectedRecord = requested && state.history.find(function (r) { return String(r.id) === requested; });
      if (selectedRecord) { loadRecord(selectedRecord, version); window.history.replaceState(null, '', window.location.pathname + window.location.hash); }
    } catch (e) { console.warn('Не удалось открыть версию', e); }
    recalc();
    initFile();
    document.documentElement.setAttribute('data-app-ready', '1');
    try {
      if (window.location.hash === '#formula' && !document.body.classList.contains('history-page')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        openPinPanel('formula');
      }
    } catch (e) { console.warn('Не удалось открыть формулу', e); }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
