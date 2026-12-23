(function () {
  'use strict';

  var cal = window.PricingCalendar;
  if (!cal) return;

  var els = {};
  var data = cal.load();
  var today = new Date();
  var view = { year: today.getFullYear(), month: today.getMonth() };
  var selected = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12, 0, 0, 0);
  var statusTimer = 0;
  var toastTimer = 0;

  function $(id) { return document.getElementById(id); }

  function dateAt(year, month, day) {
    return new Date(year, month, day, 12, 0, 0, 0);
  }

  function sameDay(a, b) { return cal.keyOf(a) === cal.keyOf(b); }

  function inView(date) { return date.getFullYear() === view.year && date.getMonth() === view.month; }

  function setText(id, value) {
    var node = els[id] || $(id);
    if (node) node.textContent = value;
  }

  function isWorkday(date) { return data.workdays.indexOf(cal.weekdayIndex(date)) !== -1; }

  function statusText(message) {
    setText('calStatus', message);
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(function () {
      setText('calStatus', 'Хранится в браузере');
    }, 1800);
  }

  function toast(message) {
    var node = els.calToast;
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      node.classList.remove('show');
    }, 1600);
  }

  function save(message) {
    var ok = cal.save(data);
    statusText(ok ? 'Сохранено' : 'Не удалось сохранить');
    if (!ok) toast('Браузер не разрешил сохранить календарь');
    else if (message) toast(message);
  }

  function decimal(value, digits) {
    var text = Number(value).toFixed(digits);
    if (digits > 0 && text.slice(-(digits + 1)) === '.' + new Array(digits + 1).join('0')) {
      text = text.slice(0, -(digits + 1));
    }
    return text.replace('.', ',');
  }

  function setView(year, month, date) {
    view.year = year;
    view.month = month;
    if (date) selected = dateAt(date.getFullYear(), date.getMonth(), date.getDate());
    else if (!inView(selected)) selected = dateAt(year, month, 1);
  }

  function shiftMonth(delta) {
    var base = new Date(view.year, view.month + delta, 1, 12, 0, 0, 0);
    var keepDay = selected.getDate();
    var maxDay = new Date(base.getFullYear(), base.getMonth() + 1, 0, 12, 0, 0, 0).getDate();
    var next = dateAt(base.getFullYear(), base.getMonth(), Math.min(keepDay, maxDay));
    setView(base.getFullYear(), base.getMonth(), next);
    renderAll();
  }

  function selectDate(date) {
    selected = dateAt(date.getFullYear(), date.getMonth(), date.getDate());
    view.year = selected.getFullYear();
    view.month = selected.getMonth();
    renderAll();
  }

  function labelFor(date) {
    var pieces = [cal.formatDate(date), cal.weekdayName(date)];
    if (sameDay(date, today)) pieces.push('сегодня');
    if (data.marks[cal.keyOf(date)] === 'work') pieces.push('отмечено: работал');
    else if (data.marks[cal.keyOf(date)] === 'off') pieces.push('отмечено: отдых');
    else pieces.push(isWorkday(date) ? 'по графику: работа' : 'по графику: отдых');
    return pieces.join(', ');
  }

  function renderHeader() {
    setText('calTitle', cal.formatMonth(view.year, view.month));
    setText('miniTitle', cal.formatMonth(view.year, view.month));
  }

  function renderGrid() {
    if (!els.calGrid) return;
    var days = cal.monthMatrix(view.year, view.month);
    var html = '';
    days.forEach(function (date) {
      var key = cal.keyOf(date);
      var outside = !cal.isSameMonth(date, view.year, view.month);
      var weekend = cal.weekdayIndex(date) >= 5;
      var mark = data.marks[key] || '';
      var isToday = sameDay(date, today);
      var isSelected = sameDay(date, selected);
      var classes = ['cal-day'];
      if (outside) classes.push('is-out');
      if (weekend) classes.push('is-weekend');
      if (isToday) classes.push('is-today');
      if (isSelected) classes.push('is-selected');

      var bottom = '';
      if (mark === 'work') bottom = '<span class="cal-day-mark is-work">Работа</span>';
      else if (mark === 'off') bottom = '<span class="cal-day-mark is-off">Отдых</span>';
      else if (!outside && !isWorkday(date)) bottom = '<span class="cal-day-plan-text">выходной</span>';

      html += '<button type="button" class="' + classes.join(' ') + '" data-date="' + key + '"' +
        ' aria-pressed="' + (isSelected ? 'true' : 'false') + '" aria-label="' + labelFor(date) + '">' +
        '<span class="cal-day-head"><span class="cal-day-num">' + date.getDate() + '</span>' +
        (isWorkday(date) ? '<span class="cal-day-plan" aria-hidden="true"></span>' : '') +
        '</span>' + bottom + '</button>';
    });
    els.calGrid.innerHTML = html;
  }

  function renderMini() {
    if (!els.miniGrid) return;
    var days = cal.monthMatrix(view.year, view.month);
    var html = '';
    days.forEach(function (date) {
      var key = cal.keyOf(date);
      var outside = !cal.isSameMonth(date, view.year, view.month);
      var mark = data.marks[key] || '';
      var classes = ['mini-day'];
      if (outside) classes.push('is-out');
      if (sameDay(date, today)) classes.push('is-today');
      if (sameDay(date, selected)) classes.push('is-selected');
      if (mark === 'work') classes.push('has-work');
      if (mark === 'off') classes.push('has-off');
      html += '<button type="button" class="' + classes.join(' ') + '" data-date="' + key + '"' +
        ' aria-label="' + labelFor(date) + '" aria-pressed="' + (sameDay(date, selected) ? 'true' : 'false') + '">' +
        date.getDate() + '</button>';
    });
    els.miniGrid.innerHTML = html;
  }

  function renderWeekdays() {
    if (!els.weekdayPicker) return;
    var html = '';
    cal.WEEKDAYS.forEach(function (name, index) {
      var on = data.workdays.indexOf(index) !== -1;
      html += '<button type="button" class="weekday-btn' + (on ? ' is-on' : '') + '" data-day="' + index + '"' +
        ' aria-pressed="' + (on ? 'true' : 'false') + '" title="' + cal.WEEKDAYS_FULL[index] + '">' + name + '</button>';
    });
    els.weekdayPicker.innerHTML = html;

    var count = cal.workdayCount(view.year, data.workdays);
    setText('workdaysNote', data.workdays.length + ' ' + cal.plural(data.workdays.length, 'рабочий день', 'рабочих дня', 'рабочих дней') +
      ' в неделе, ' + count + ' ' + cal.plural(count, 'день', 'дня', 'дней') + ' в году.');
  }

  function renderModes() {
    if (!els.modeList) return;
    var html = '';
    Object.keys(cal.MODES).forEach(function (mode) {
      var item = cal.MODES[mode];
      html += '<label class="mode-option">' +
        '<input type="radio" name="countMode" value="' + mode + '"' + (data.countMode === mode ? ' checked' : '') + '>' +
        '<span class="mode-radio" aria-hidden="true"></span>' +
        '<span class="mode-body"><span class="mode-name">' + item.label + '</span>' +
        '<span class="mode-desc">' + item.short + '</span></span></label>';
    });
    els.modeList.innerHTML = html;
    setText('modeHint', cal.hintOfMode(data.countMode));
  }

  function renderSelectedDay() {
    var date = selected;
    var mark = data.marks[cal.keyOf(date)] || '';
    var workday = isWorkday(date);

    setText('dayKicker', sameDay(date, today) ? 'Сегодня' : 'Выбранный день');
    setText('dayTitle', date.getDate() + ' ' + cal.MONTHS_GEN[date.getMonth()]);
    setText('dayWeekday', cal.weekdayName(date) + ' · ' + date.getFullYear());
    setText('dayPlan', 'по графику: ' + (workday ? 'работа' : 'отдых'));

    ['work', 'off', ''].forEach(function (value) {
      var button = els.dayActions.querySelector('[data-mark="' + value + '"]');
      if (!button) return;
      button.setAttribute('aria-pressed', mark === value ? 'true' : 'false');
    });

    var note = 'Не отмечен — в простои не попадёт.';
    if (mark === 'work') note = workday ? 'Отмечено: работал. День не считается простоем.' : 'Работа в выходной — день не считается простоем.';
    else if (mark === 'off') note = 'Отмечено: отдых. День попадёт в расчёт, если режим его учитывает.';
    setText('dayNote', note);
  }

  function renderSummary() {
    var stats = cal.stats(data, view.year);
    var days = stats.days;
    var percent = Math.max(0, Math.round((stats.factor - 1) * 100));
    setText('summaryYear', view.year);
    setText('sumDays', days);
    setText('sumDaysWord', cal.plural(days, 'день', 'дня', 'дней'));
    setText('sumWeeks', decimal(stats.weeks, 1) + ' нед');
    setText('sumFactor', '×' + decimal(stats.factor, 2));
    setText('sumWorkdays', stats.workdays);

    var hint;
    if (days === 0) {
      hint = 'Пока нет отметок. Отметьте дни отдыха — они попадут в расчёт цены.';
    } else {
      hint = 'Учтено по режиму «' + cal.shortOfMode(data.countMode) + '». ' +
        'Ставка вырастет примерно на ' + percent + '%.';
    }
    setText('sumHint', hint);

  }

  function renderAll() {
    renderHeader();
    renderGrid();
    renderMini();
    renderWeekdays();
    renderSelectedDay();
    renderSummary();
  }

  function bind() {
    els.calGrid = $('calGrid');
    els.miniGrid = $('miniGrid');
    els.weekdayPicker = $('weekdayPicker');
    els.modeList = $('modeList');
    els.dayActions = $('dayActions');
    els.calToast = $('calToast');
    var cta = document.querySelector('.cal-summary .btn-primary');
    if (cta) cta.addEventListener('click', function () {
      var orders = window.PricingOrders;
      if (!orders) return;
      try {
        var stats = cal.stats(data, view.year);
        var profile = orders.readProfile(window.localStorage);
        profile.nonWorkingWeeks = Math.min(51, Math.round(stats.weeks * 10) / 10);
        orders.writeProfile(window.localStorage, profile);
      } catch (e) { /* страница ставки откроется и без сохранения */ }
    });

    if (els.calGrid) {
      els.calGrid.addEventListener('click', function (event) {
        var button = event.target.closest('[data-date]');
        if (!button) return;
        var date = cal.parseKey(button.getAttribute('data-date'));
        if (date) selectDate(date);
      });
    }

    if (els.miniGrid) {
      els.miniGrid.addEventListener('click', function (event) {
        var button = event.target.closest('[data-date]');
        if (!button) return;
        var date = cal.parseKey(button.getAttribute('data-date'));
        if (date) selectDate(date);
      });
    }

    if (els.weekdayPicker) {
      els.weekdayPicker.addEventListener('click', function (event) {
        var button = event.target.closest('[data-day]');
        if (!button) return;
        var day = Number(button.getAttribute('data-day'));
        var index = data.workdays.indexOf(day);
        if (index === -1) data.workdays.push(day);
        else data.workdays.splice(index, 1);
        data.workdays.sort(function (a, b) { return a - b; });
        save();
        renderWeekdays();
        renderGrid();
        renderMini();
        renderSelectedDay();
        renderSummary();
      });
    }

    if (els.modeList) {
      els.modeList.addEventListener('change', function (event) {
        var input = event.target.closest('input[name="countMode"]');
        if (!input) return;
        data.countMode = input.value;
        save();
        setText('modeHint', cal.hintOfMode(data.countMode));
        renderSelectedDay();
        renderSummary();
      });
    }

    if (els.dayActions) {
      els.dayActions.addEventListener('click', function (event) {
        var button = event.target.closest('[data-mark]');
        if (!button) return;
        var mark = button.getAttribute('data-mark');
        var key = cal.keyOf(selected);
        var current = data.marks[key] || '';
        if (!mark || current === mark) delete data.marks[key];
        else data.marks[key] = mark;
        save(mark && current !== mark ? (mark === 'work' ? 'Отмечено: работал' : 'Отмечено: отдых') : 'Отметка снята');
        renderGrid();
        renderMini();
        renderSelectedDay();
        renderSummary();
      });
    }

    ['prevMonth', 'miniPrev'].forEach(function (id) {
      var node = $(id);
      if (node) node.addEventListener('click', function () { shiftMonth(-1); });
    });

    ['nextMonth', 'miniNext'].forEach(function (id) {
      var node = $(id);
      if (node) node.addEventListener('click', function () { shiftMonth(1); });
    });

    var todayBtn = $('todayBtn');
    if (todayBtn) {
      todayBtn.addEventListener('click', function () {
        today = new Date();
        view.year = today.getFullYear();
        view.month = today.getMonth();
        selected = dateAt(today.getFullYear(), today.getMonth(), today.getDate());
        renderAll();
      });
    }

    window.addEventListener('storage', function (event) {
      if (event.key !== cal.STORAGE_KEY) return;
      data = cal.load();
      renderAll();
      statusText('Обновлено из другой вкладки');
    });
  }

  bind();
  renderModes();
  renderAll();
})();
