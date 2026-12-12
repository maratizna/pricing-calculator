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
  var el = {};
  var openTasks = {};

  var moneyFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  var numFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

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
    return moneyFmt.format(Math.round(n)) + ' ₽';
  }

  function fmtNum(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) n = 0;
    return numFmt.format(n);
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
    if (t && Array.isArray(t.subs) && t.subs.length) {
      var subHours = 0;
      var subWork = 0;
      t.subs.forEach(function (s) {
        var h = Math.max(0, num(s.hours));
        subHours += h;
        subWork += h * Math.max(0, num(s.rate));
      });
      return { hours: subHours, work: subWork, rate: subHours > 0 ? subWork / subHours : 0, subs: t.subs.length };
    }
    var hours = Math.max(0, num(t && t.hours));
    var rate = Math.max(0, num(t && t.rate));
    return { hours: hours, work: hours * rate, rate: rate, subs: 0 };
  }

  function projectStats() {
    var hours = 0;
    var work = 0;
    var subCount = 0;
    state.tasks.forEach(function (t) {
      var st = taskStats(t);
      hours += st.hours;
      work += st.work;
      subCount += st.subs;
    });
    return { hours: hours, work: work, subCount: subCount };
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

  function defaultForm() {
    return {
      service: 'video', clientName: '', hours: 4, rate: 2500, travelHours: 1, travelCost: 500,
      urgency: 0, revisions: 0, tax: 6, nonWorkingWeeks: 6, subsMonthly: 0, equipment: 0,
      ordersPerMonth: 4, goalMonthly: 40000, markup: 20, minPrice: 10000,
      internIncome: 18000, internHours: 12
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

  function normalizeTask(t) {
    if (!t || typeof t !== 'object') return null;
    return {
      id: t.id || uid(),
      name: String(t.name || ''),
      hours: Math.max(0, num(t.hours)),
      rate: Math.max(0, num(t.rate)),
      subs: Array.isArray(t.subs) ? t.subs.map(normalizeSub).filter(Boolean) : []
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
    var direct = travelCost + materials + toolsMoney;
    var orders = Math.max(1, num(f.ordersPerMonth));
    var subs = subsTotal();
    var equip = Math.max(0, num(f.equipment));
    var orderShare = (subs + equip) / orders;
    var cost = workTotal + direct + orderShare;
    var markup = clamp(num(f.markup), 0, 500);
    var markupAmount = cost * markup / 100;
    var base = cost + markupAmount;
    var weeks = clamp(num(f.nonWorkingWeeks), 0, 51);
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
      work: work, urgency: urgency, urgencyAmount: urgencyAmount, revisions: revisions, revisionsAmount: revisionsAmount,
      workTotal: workTotal, toolsMoney: toolsMoney, materials: materials, travelCost: travelCost,
      direct: direct, orderShare: orderShare, cost: cost, markup: markup, markupAmount: markupAmount,
      base: base, seasonFactor: seasonFactor, gross: gross, tax: tax, taxAmount: taxAmount,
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
    if (c.direct > 0) bdRow(list, 'Генерация и расходы', fmtMoney(c.direct));
    if (c.orderShare > 0) bdRow(list, 'Подписки и оборудование', fmtMoney(c.orderShare));
    if (c.markupAmount > 0) bdRow(list, 'Наценка ' + fmtNum(c.markup) + '%', '+' + fmtMoney(c.markupAmount));
    if (c.taxAmount > 0) bdRow(list, 'Налог ' + fmtNum(c.tax) + '%', '+' + fmtMoney(c.taxAmount));
    if (c.gross - c.base > 0.5) bdRow(list, 'Простои: ' + fmtNum(num(state.form.nonWorkingWeeks)) + ' нед', '+' + fmtMoney(c.gross - c.base));
    if (c.minApplied) bdRow(list, 'Минимум (расчёт давал ' + fmtMoney(c.raw) + ')', fmtMoney(c.price));
    bdRow(list, 'Итого клиенту', fmtMoney(c.price), true);

    el.bdIncome.textContent = fmtMoney(c.income);
    el.sumBadge.textContent = c.minApplied ? 'минимум' : 'себестоимость + наценка';
    el.summaryHint.textContent = c.minApplied
      ? 'Сработал минимум: по расчёту выходило ' + fmtMoney(c.raw) + ', подняли до ' + fmtMoney(c.price) + '.'
      : 'Цена — работа, расходы, наценка, налог и простои. Налог уже включён в сумму для клиента.';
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
    var isOpen = openTasks[task.id] !== undefined ? !!openTasks[task.id] : hasSubs;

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
    toggle.setAttribute('aria-label', isOpen ? 'Свернуть подзадачи' : 'Показать подзадачи');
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
    return box;
  }

  function renderTasks() {
    if (!el.tasksList) return;
    while (el.tasksList.firstChild) el.tasksList.removeChild(el.tasksList.firstChild);
    state.tasks.forEach(function (t) {
      if (!t.id) t.id = uid();
      if (!Array.isArray(t.subs)) t.subs = [];
      el.tasksList.appendChild(createTaskRow(t));
      var isOpen = openTasks[t.id] !== undefined ? !!openTasks[t.id] : t.subs.length > 0;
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
    var sum = row.querySelector('.task-sum strong');
    if (hours) hours.value = String(Math.round(metrics.hours * 100) / 100);
    if (rate) rate.value = String(Math.round(metrics.rate));
    if (sum) sum.textContent = fmtMoney(metrics.work);
  }

  function findSub(task, subId) {
    if (!task || !Array.isArray(task.subs)) return null;
    for (var i = 0; i < task.subs.length; i++) if (task.subs[i].id === subId) return task.subs[i];
    return null;
  }

  function onTasksInput(event) {
    var target = event.target;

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

  function onTasksClick(event) {
    var btn = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');

    if (action === 'toggle-task') {
      var toggleRow = btn.closest('.task-row');
      if (!toggleRow) return;
      var id = toggleRow.getAttribute('data-id');
      var current = openTasks[id] !== undefined ? !!openTasks[id] : (findTask(id) && findTask(id).subs.length > 0);
      openTasks[id] = !current;
      renderTasks();
      return;
    }

    if (action === 'add-sub') {
      var box = btn.closest('.subtasks');
      if (box) addSubtask(box.getAttribute('data-task-id'));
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
    state.tasks.push({ id: uid(), name: '', hours: 1, rate: Math.max(0, num(preset.rate)), subs: [] });
    renderTasks();
    renderForm();
    recalc();
    scheduleSave();
    var inputs = el.tasksList.querySelectorAll('.task-name');
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  function applyModeToUI() {
    var project = isProject();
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
        subs: []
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
  function renderForm() {
    var keys = ['service', 'clientName', 'hours', 'rate', 'travelHours', 'travelCost', 'urgency', 'revisions',
      'tax', 'nonWorkingWeeks', 'equipment', 'ordersPerMonth', 'goalMonthly', 'markup', 'minPrice',
      'internIncome', 'internHours'];
    keys.forEach(function (key) {
      var node = $(key);
      if (!node) return;
      node.value = state.form[key] == null ? '' : String(state.form[key]);
    });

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
      'tax', 'nonWorkingWeeks', 'equipment', 'ordersPerMonth', 'goalMonthly', 'markup', 'minPrice',
      'internIncome', 'internHours'];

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

    el.clientName.addEventListener('input', function () {
      state.form.clientName = el.clientName.value;
      scheduleSave();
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

  function renderHistory() {
    var body = el.historyBody;
    while (body.firstChild) body.removeChild(body.firstChild);
    el.historyEmpty.hidden = state.history.length > 0;

    state.history.forEach(function (record) {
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
      tr.appendChild(historyCell(fmtMoney(record.income)));
      tr.appendChild(historyCell(fmtMoney(record.eff)));
      tr.appendChild(tdDel);
      body.appendChild(tr);
    });
  }

  function onHistoryClick(event) {
    var target = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target) return;
    var id = target.getAttribute('data-id');
    var record = null;
    for (var i = 0; i < state.history.length; i++) if (state.history[i].id === id) record = state.history[i];
    if (!record) return;

    if (target.getAttribute('data-action') === 'load') {
      loadRecord(record);
      return;
    }

    state.history = state.history.filter(function (r) { return r.id !== id; });
    renderHistory();
    persist();
    toast('Запись удалена');
  }

  function csvCell(value) {
    var s = String(value == null ? '' : value);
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
    var lines = ['Дата;Время;Заказ;Услуга;Часы;Цена;На руки;₽/ч;Налог %;Наценка %;Минимум ₽;Подписки;Задачи'];
    state.history.forEach(function (record) {
      var date = new Date(record.createdAt || Date.now());
      lines.push([
        csvCell(date.toLocaleDateString('ru-RU')),
        csvCell(date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })),
        csvCell(record.client || ''),
        csvCell(record.serviceLabel || ''),
        csvCell(Math.round((record.totalHours || 0) * 100) / 100),
        csvCell(Math.round(record.price || 0)),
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
      version: 3,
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

  function openClientOffer() {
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
    var terms = [
      ['Срок', 'по согласованию'],
      ['Предоплата', '50%'],
      ['Правки', revisions > 0 ? fmtNum(revisions) + ' ' + pluralRounds(revisions) : '1 круг']
    ];
    var includes = [];
    if (c.direct > 0) includes.push('материалы и генерация');
    includes.push('подготовка и согласование');
    if (revisions > 0) includes.push('правки');

    var date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
    var title = client || service.label;
    var scopeHtml = scope.map(function (item) {
      return '<li>' + escapeHtml(item) + '</li>';
    }).join('');
    var termsHtml = terms.map(function (pair) {
      return '<div><b>' + escapeHtml(pair[0]) + '</b><span>' + escapeHtml(pair[1]) + '</span></div>';
    }).join('');

    var css = [
      '@page{size:A4;margin:18mm 16mm}',
      '*{box-sizing:border-box}',
      'body{margin:0;background:#F4F4F5;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;font-size:14px;line-height:1.55}',
      '.sheet{max-width:760px;margin:24px auto;background:#fff;padding:44px 48px;box-shadow:0 8px 40px rgba(24,24,27,.08)}',
      '.top{display:flex;justify-content:space-between;gap:24px;align-items:flex-start;border-bottom:1px solid #E4E4E7;padding-bottom:18px}',
      '.brand{font-weight:700;letter-spacing:-.01em}',
      '.brand span{color:#2563EB}',
      '.date{color:#6B6B73;font-size:12px;text-align:right}',
      '.kicker{margin:34px 0 6px;color:#2563EB;font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}',
      'h1{font-size:30px;line-height:1.12;letter-spacing:-.03em;margin:0 0 10px}',
      '.for{color:#3F3F46;margin:0 0 28px}',
      '.scope h2,.terms h2{font-size:11px;text-transform:uppercase;letter-spacing:.12em;color:#6B6B73;margin:0 0 10px;font-weight:700}',
      '.scope ul{margin:0;padding:0;list-style:none;border-top:1px solid #E4E4E7}',
      '.scope li{padding:12px 0;border-bottom:1px solid #E4E4E7}',
      '.total{margin:30px 0 8px;padding:22px 24px;background:#18181B;color:#fff;display:flex;justify-content:space-between;align-items:flex-end;gap:20px}',
      '.total span{color:#A1A1AA;font-size:11px;text-transform:uppercase;letter-spacing:.1em}',
      '.total strong{font-size:34px;line-height:1;letter-spacing:-.03em;white-space:nowrap}',
      '.included{color:#3F3F46;margin:0 0 30px;font-size:13px}',
      '.terms{border-top:1px solid #E4E4E7;padding-top:18px}',
      '.terms-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}',
      '.terms-grid div{display:flex;flex-direction:column;gap:4px}',
      '.terms-grid b{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#6B6B73;font-weight:700}',
      '.terms-grid span{font-size:14px}',
      '.foot{margin-top:34px;color:#6B6B73;font-size:11px;border-top:1px solid #E4E4E7;padding-top:14px}',
      '.actions{max-width:760px;margin:24px auto 0;display:flex;justify-content:flex-end;gap:8px}',
      '.actions button{border:1px solid #18181B;background:#18181B;color:#fff;border-radius:8px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer}',
      '@media print{body{background:#fff}.sheet{box-shadow:none;margin:0;max-width:none;padding:0}.actions{display:none}.total{break-inside:avoid}.scope li{break-inside:avoid}}',
      '@media(max-width:640px){.sheet{margin:0;padding:28px 22px}.total strong{font-size:28px}.terms-grid{grid-template-columns:1fr}}'
    ].join('');

    var html = '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escapeHtml('Смета — ' + title) + '</title><style>' + css + '</style></head><body>' +
      '<div class="actions"><button type="button" onclick="window.print()">Печать / PDF</button></div>' +
      '<main class="sheet">' +
      '<div class="top"><div class="brand"><span>₽</span> Смета</div><div class="date">' + escapeHtml(date) + '</div></div>' +
      '<p class="kicker">Коммерческое предложение</p>' +
      '<h1>' + escapeHtml(title) + '</h1>' +
      '<p class="for">' + (client ? 'Заказчик: ' + escapeHtml(client) : 'Услуга: ' + escapeHtml(service.label)) + '</p>' +
      '<section class="scope"><h2>Состав работ</h2><ul>' + scopeHtml + '</ul></section>' +
      '<div class="total"><span>Стоимость</span><strong>' + fmtMoney(c.price) + '</strong></div>' +
      '<p class="included">В стоимость входит: ' + escapeHtml(includes.join(', ')) + '.</p>' +
      '<section class="terms"><h2>Условия</h2><div class="terms-grid">' + termsHtml + '</div></section>' +
      '<p class="foot">Предложение действительно 7 дней. Итоговая смета фиксируется после согласования состава работ.</p>' +
      '</main></body></html>';

    var win = window.open('', '_blank');
    if (!win) {
      toast('Браузер заблокировал окно. Разрешите всплывающие окна для этой страницы.');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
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
      if (data.ui && data.ui.collapsed && typeof data.ui.collapsed === 'object') {
        state.ui = { collapsed: data.ui.collapsed };
      }
      if (Array.isArray(data.tools) && data.tools.length) state.tools = data.tools.map(normalizeTool);
      if (Array.isArray(data.items)) state.items = data.items.map(normalizeItem).filter(Boolean);
      if (Array.isArray(data.history)) state.history = data.history.filter(Boolean).slice(0, MAX_HISTORY);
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
      map[record.id] = record;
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

  function applyCollapsed() {
    if (!state.ui || typeof state.ui !== 'object') state.ui = { collapsed: {} };
    if (!state.ui.collapsed || typeof state.ui.collapsed !== 'object') state.ui.collapsed = {};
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
    if (!state.ui) state.ui = { collapsed: {} };
    if (!state.ui.collapsed) state.ui.collapsed = {};
    state.ui.collapsed[key] = !state.ui.collapsed[key];
    applyCollapsed();
    scheduleSave();
  }

  function collectEls() {
    var ids = ['saveStatus', 'resetBtn', 'service', 'clientName', 'hours', 'rate', 'travelHours', 'travelCost',
      'urgency', 'revisions', 'items', 'itemsEmpty', 'addToolBtn', 'addMoneyBtn', 'catalog', 'toolsList',
      'addToolDefBtn', 'tax', 'nonWorkingWeeks', 'subsMonthly', 'equipment', 'ordersPerMonth', 'goalMonthly',
      'markup', 'minPrice', 'internDetails', 'internIncome', 'internHours', 'floorHint', 'priceValue',
      'priceBadge', 'priceHint', 'kpiIncome', 'kpiRate', 'kpiOrders', 'detailsList', 'bdIncome', 'summaryHint', 'sumBadge',
      'tasksLine', 'saveBtn', 'offerBtn', 'copyBtn', 'scrollHistoryBtn', 'goalLine', 'goalSub', 'rateChip', 'floorNote', 'exportCsvBtn',
      'exportJsonBtn', 'importJsonBtn', 'importFile', 'connectFileBtn', 'clearHistoryBtn', 'fileStatus',
      'historyBody', 'historyEmpty', 'mobilePrice', 'mobileSaveBtn', 'toast', 'hoursRange', 'hoursInput', 'rateRange',
      'rateInput', 'sliderNote', 'priceSliders', 'modeSwitch', 'tasksCard', 'tasksList', 'tasksEmpty', 'tasksTotal',
      'addTaskBtn', 'heroTasks', 'subsList', 'subsEmpty', 'subsTotal', 'addSubBtn', 'history'];
    ids.forEach(function (id) { el[id] = $(id); });
  }

  function init() {
    collectEls();
    loadLocal();
    applyCollapsed();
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
