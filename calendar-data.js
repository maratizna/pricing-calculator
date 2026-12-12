(function (global) {
  'use strict';

  var STORAGE_KEY = 'pricing-calendar-v1';
  var VERSION = 1;

  var MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  var MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  var WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  var WEEKDAYS_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
  var MODES = {
    planned: {
      label: 'Только рабочие дни',
      short: 'Рабочие дни, отмеченные как отдых',
      hint: 'Считаются только дни из графика, которые вы отметили как отдых. Неотмеченные дни не учитываются.'
    },
    marked: {
      label: 'Все отмеченные',
      short: 'Все дни, отмеченные как отдых',
      hint: 'Считаются все отметки «отдых», включая выходные. Неотмеченные дни не учитываются.'
    },
    outside: {
      label: 'Всё вне графика',
      short: 'Выходные и отмеченный отдых',
      hint: 'Считаются все выходные по графику даже без отметки, плюс отмеченный отдых в рабочие дни. Отмеченная работа в выходной вычитается.'
    }
  };

  function pad(value) { return ('0' + value).slice(-2); }

  function keyOf(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function parseKey(key) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!match) return null;
    var year = Number(match[1]);
    var month = Number(match[2]) - 1;
    var day = Number(match[3]);
    var date = new Date(year, month, day, 12, 0, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
    return date;
  }

  function weekdayIndex(date) { return (date.getDay() + 6) % 7; }

  function todayKey() { return keyOf(new Date()); }

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function normalizeWorkdays(raw) {
    if (!Array.isArray(raw)) return [0, 1, 2, 3, 4];
    var seen = {};
    var out = [];
    raw.forEach(function (value) {
      var day = Number(value);
      if (day >= 0 && day <= 6 && !seen[day]) {
        seen[day] = true;
        out.push(day);
      }
    });
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function normalizeMarks(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach(function (key) {
      var date = parseKey(key);
      var status = raw[key];
      if (date && (status === 'work' || status === 'off')) out[key] = status;
    });
    return out;
  }

  function normalize(raw) {
    var data = raw && typeof raw === 'object' ? raw : {};
    return {
      version: VERSION,
      workdays: normalizeWorkdays(data.workdays),
      marks: normalizeMarks(data.marks),
      countMode: MODES[data.countMode] ? data.countMode : 'planned'
    };
  }

  function load() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return normalize(null);
      return normalize(JSON.parse(raw));
    } catch (error) {
      return normalize(null);
    }
  }

  function save(data) {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalize(data)));
      return true;
    } catch (error) {
      return false;
    }
  }

  function monthMatrix(year, month) {
    var first = new Date(year, month, 1, 12, 0, 0, 0);
    var start = new Date(year, month, 1 - weekdayIndex(first), 12, 0, 0, 0);
    var days = [];
    for (var i = 0; i < 42; i += 1) {
      var date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 12, 0, 0, 0);
      days.push(date);
    }
    return days;
  }

  function isSameMonth(date, year, month) {
    return date.getFullYear() === year && date.getMonth() === month;
  }

  function workdayCount(year, workdays) {
    var list = normalizeWorkdays(workdays);
    var total = 0;
    var date = new Date(year, 0, 1, 12, 0, 0, 0);
    var end = new Date(year + 1, 0, 1, 12, 0, 0, 0);
    while (date < end) {
      if (list.indexOf(weekdayIndex(date)) !== -1) total += 1;
      date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 12, 0, 0, 0);
    }
    return total;
  }

  function stats(raw, year) {
    var data = normalize(raw);
    var mode = data.countMode;
    var total = 0;
    var workdaysInYear = 0;
    var offMarks = 0;
    var workMarks = 0;
    var markedDays = 0;
    var date = new Date(year, 0, 1, 12, 0, 0, 0);
    var end = new Date(year + 1, 0, 1, 12, 0, 0, 0);
    while (date < end) {
      var key = keyOf(date);
      var isWork = data.workdays.indexOf(weekdayIndex(date)) !== -1;
      var mark = data.marks[key] || '';
      if (isWork) workdaysInYear += 1;
      if (mark === 'off') offMarks += 1;
      if (mark === 'work') workMarks += 1;
      if (mark) markedDays += 1;

      if (mode === 'planned') {
        if (isWork && mark === 'off') total += 1;
      } else if (mode === 'marked') {
        if (mark === 'off') total += 1;
      } else {
        if (!isWork && mark !== 'work') total += 1;
        if (isWork && mark === 'off') total += 1;
      }
      date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 12, 0, 0, 0);
    }
    var weeks = Math.min(51, total / 7);
    var factor = 52 / (52 - weeks);
    return {
      year: year,
      mode: mode,
      days: total,
      weeks: weeks,
      factor: factor,
      workdays: workdaysInYear,
      offMarks: offMarks,
      workMarks: workMarks,
      markedDays: markedDays
    };
  }

  function factorForDays(days) {
    var weeks = clamp(Number(days) / 7, 0, 51);
    return 52 / (52 - weeks);
  }

  function labelOfMode(mode) { return (MODES[mode] || MODES.planned).label; }

  function shortOfMode(mode) { return (MODES[mode] || MODES.planned).short; }

  function hintOfMode(mode) { return (MODES[mode] || MODES.planned).hint; }

  function formatMonth(year, month) { return MONTHS[month] + ' ' + year; }

  function formatMonthGen(year, month) { return MONTHS_GEN[month] + ' ' + year; }

  function formatDate(date) {
    return date.getDate() + ' ' + MONTHS_GEN[date.getMonth()] + ' ' + date.getFullYear();
  }

  function weekdayName(date) { return WEEKDAYS_FULL[weekdayIndex(date)]; }

  function shortWeekday(date) { return WEEKDAYS[weekdayIndex(date)]; }

  function plural(value, one, few, many) {
    var n = Math.abs(Number(value) || 0);
    var a = n % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }

  global.PricingCalendar = {
    STORAGE_KEY: STORAGE_KEY,
    VERSION: VERSION,
    MONTHS: MONTHS,
    MONTHS_GEN: MONTHS_GEN,
    WEEKDAYS: WEEKDAYS,
    WEEKDAYS_FULL: WEEKDAYS_FULL,
    MODES: MODES,
    keyOf: keyOf,
    parseKey: parseKey,
    todayKey: todayKey,
    weekdayIndex: weekdayIndex,
    normalize: normalize,
    load: load,
    save: save,
    monthMatrix: monthMatrix,
    isSameMonth: isSameMonth,
    workdayCount: workdayCount,
    stats: stats,
    factorForDays: factorForDays,
    labelOfMode: labelOfMode,
    shortOfMode: shortOfMode,
    hintOfMode: hintOfMode,
    formatMonth: formatMonth,
    formatMonthGen: formatMonthGen,
    formatDate: formatDate,
    weekdayName: weekdayName,
    shortWeekday: shortWeekday,
    plural: plural
  };
})(window);
