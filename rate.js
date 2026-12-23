(function () {
  'use strict';
  var O = window.PricingOrders;
  var root = document.getElementById('rateRoot');
  if (!O || !root) return;
  var storage = window.localStorage;
  var fields = ['goalMonthly', 'hoursWeek', 'avgOrderHours', 'markup', 'tax', 'nonWorkingWeeks', 'minPrice', 'subsMonthly', 'equipment', 'internIncome', 'internHours', 'performer', 'contacts'];
  var inputs = {};
  var saveTimer = 0, statusTimer = 0;
  var status = document.getElementById('rateStatus');
  function fmt(n, digits) {
    return Number(n || 0).toLocaleString('ru-RU', { maximumFractionDigits: digits === undefined ? 1 : digits });
  }
  function money(n) { return fmt(Math.round(Number(n) || 0), 0) + ' ₽'; }
  function byId(id) { return document.getElementById(id); }
  function setText(id, text) { var n = byId(id); if (n) n.textContent = text; }
  function setStatus(text) { if (status) status.textContent = text; }
  function fill(profile) {
    fields.forEach(function (name) {
      var input = inputs[name];
      if (!input) return;
      input.value = profile[name] === null || profile[name] === undefined ? '' : profile[name];
    });
  }
  function readForm() {
    var raw = {};
    fields.forEach(function (name) {
      var input = inputs[name];
      if (!input) return;
      raw[name] = (name === 'performer' || name === 'contacts') ? input.value : O.num(input.value);
    });
    return O.normalizeProfile(raw);
  }
  function paint() {
    var d = O.deriveProfile(readForm());
    var p = d.profile;
    setText('rateValue', money(d.baseRate) + '/ч');
    setText('rateSub', 'При ' + fmt(p.goalMonthly, 0) + ' ₽ на руки и ' + fmt(p.hoursWeek) + ' ч в неделю');
    var facts = [
      ['Часов в месяц', fmt(d.hoursMonth) + ' ч'],
      ['Заказов в месяц', fmt(d.ordersPerMonth, 0) + ' по ' + fmt(p.avgOrderHours) + ' ч'],
      ['Наценка', fmt(p.markup) + '%'],
      ['Налог или комиссия', fmt(p.tax) + '%'],
      ['Простои в году', fmt(p.nonWorkingWeeks) + ' нед · ×' + fmt(d.seasonFactor, 2)],
      ['Постоянные расходы', money(d.fixedMonthly) + '/мес'],
      ['Их доля в заказе', money(d.fixedShare)]
    ];
    var factsEl = byId('rateFacts');
    if (factsEl) {
      factsEl.innerHTML = '';
      facts.forEach(function (pair) {
        var li = document.createElement('li');
        var span = document.createElement('span'); span.textContent = pair[0];
        var strong = document.createElement('strong'); strong.textContent = pair[1];
        li.appendChild(span); li.appendChild(strong); factsEl.appendChild(li);
      });
    }
    var intern = byId('rateIntern');
    if (intern) {
      if (p.internIncome > 0 && p.internHours > 0) {
        intern.hidden = false;
        intern.innerHTML = 'На стажировке: <strong>' + fmt(d.internRate, 0) + ' ₽/ч</strong> · ваша ставка ' + (d.internRate > 0 ? 'в ' + fmt(d.internRatio, 1) + ' раза выше' : '—');
      } else { intern.hidden = true; intern.textContent = ''; }
    }
  }
  function saveNow() {
    window.clearTimeout(saveTimer); saveTimer = 0;
    var profile = readForm();
    try { O.writeProfile(storage, profile); } catch (e) { setStatus('Не удалось сохранить в браузере'); return; }
    setStatus('Сохранено в браузере');
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(function () { setStatus('Сохраняется автоматически'); }, 1800);
  }
  function onInput() {
    paint();
    setStatus('Сохраняю…');
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 400);
  }
  function init() {
    fields.forEach(function (name) { inputs[name] = root.querySelector('[data-rate-field="' + name + '"]'); });
    fill(O.readProfile(storage));
    paint();
    setStatus('Сохраняется автоматически');
    root.addEventListener('input', function (event) { if (event.target && event.target.hasAttribute && event.target.hasAttribute('data-rate-field')) onInput(); });
    root.addEventListener('change', function (event) { if (event.target && event.target.hasAttribute && event.target.hasAttribute('data-rate-field')) paint(); });
    var reset = byId('rateReset');
    if (reset) reset.addEventListener('click', function () {
      fill(O.defaultProfile());
      paint();
      saveNow();
      setStatus('Исходные значения сохранены');
    });
    window.addEventListener('pagehide', function () { if (saveTimer) saveNow(); });
  }
  init();
  document.documentElement.setAttribute('data-app-ready', '1');
})();