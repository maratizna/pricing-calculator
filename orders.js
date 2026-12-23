(function () {
  'use strict';
  var O = window.PricingOrders, UI = window.OrdersUI;
  if (!O || !UI) return;
  var storage = window.localStorage;
  var state = { filter: 'all' };
  var filters = [
    { id: 'all', label: 'Все', test: function () { return true; } },
    { id: 'agreed', label: 'Согласованы', test: function (o) { return o.status === 'agreed'; } },
    { id: 'in_work', label: 'В работе', test: function (o) { return o.status === 'in_work'; } },
    { id: 'waiting', label: 'Ждут оплату', test: function (o) { return o.status === 'waiting'; } },
    { id: 'paid', label: 'Оплачены', test: function (o) { return o.status === 'paid'; } }
  ];
  function byId(id) { return document.getElementById(id); }
  function rowHtml(o) {
    var timerMs = O.timerMsByLine(storage, o.id);
    var isFact = O.hasFacts(o, timerMs);
    var c = O.calcOrder(o, isFact ? 'fact' : 'plan', timerMs);
    var hours = c.hours ? O.fmtNum(c.hours) + ' ч' : 'часы не указаны';
    var meta = [o.client, UI.dateShort(o.updatedAt), hours].filter(Boolean).join(' · ');
    var paid = '';
    if (Number(o.paidAmount) > 0 && o.status !== 'paid') paid = 'получено ' + UI.money(o.paidAmount);
    else if (o.status === 'paid') paid = 'оплачен полностью';
    var mark = (isFact ? 'по факту' : 'по плану') + (paid ? ' · ' + paid : '');
    return '<a class="ord-row" href="order.html?id=' + encodeURIComponent(o.id) + '">' +
      '<div class="ord-row-main"><span class="ord-row-title">' + UI.esc(o.title || 'Заказ') + '</span>' +
      '<span class="ord-row-meta">' + UI.esc(meta) + '</span></div>' +
      UI.statusBadge(o.status) +
      '<div class="ord-row-money">' + UI.money(c.price) + '<span class="ord-row-mark">' + UI.esc(mark) + '</span></div>' +
      '<span class="ord-row-arrow" aria-hidden="true">→</span>' +
    '</a>';
  }
  function render() {
    var orders = O.readOrders(storage).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    var filtersEl = byId('orderFilters'), area = byId('ordersArea'), note = byId('orderNote');
    if (!filtersEl || !area || !note) return;
    filtersEl.innerHTML = filters.map(function (f) {
      var count = orders.filter(f.test).length;
      return '<button type="button" class="ord-filter" data-filter="' + f.id + '" aria-pressed="' + (state.filter === f.id ? 'true' : 'false') + '">' + UI.esc(f.label) + ' · ' + count + '</button>';
    }).join('');
    var active = filters.filter(function (f) { return f.id === state.filter; })[0] || filters[0];
    var shown = orders.filter(active.test);
    if (!orders.length) {
      note.textContent = '';
      area.innerHTML = '<div class="ord-empty"><h2>Пока нет заказов</h2><p>Создайте первый заказ: укажите, что делаете, сколько часов займёт работа и выезд. Ставка возьмётся из «Моей ставки».</p><a class="ord-btn ord-btn--primary" href="order.html?new=1">+ Новый заказ</a></div>';
      return;
    }
    if (!shown.length) {
      note.textContent = 'В этом статусе пока пусто.';
      area.innerHTML = '<div class="ord-list"><div class="ord-empty"><h2>Здесь пока ничего нет</h2><p>Выберите другой статус или создайте новый заказ.</p></div></div>';
      return;
    }
    note.textContent = shown.length === 1 ? '1 заказ' : shown.length + ' заказов';
    area.innerHTML = '<div class="ord-list">' + shown.map(rowHtml).join('') + '</div>';
  }
  function init() {
    var filtersEl = byId('orderFilters');
    if (filtersEl) filtersEl.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-filter]') : null;
      if (!btn) return;
      state.filter = btn.getAttribute('data-filter') || 'all';
      render();
    });
    render();
    document.documentElement.setAttribute('data-app-ready', '1');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
