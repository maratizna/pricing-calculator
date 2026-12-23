(function (global) {
  'use strict';
  // Сервисы и покупки токенов: средняя или последняя цена токена, остаток. Хранится локально.
  var KEY = 'pricing-calculator-services-v1';
  var TPL_KEY = 'pricing-calculator-templates-v1';
  var REPORTS_KEY = 'pricing-calculator-reports-v1';
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (v === null || v === undefined) return 0;
    var n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.'));
    return isFinite(n) ? n : 0;
  }
  function uid(prefix) { return (prefix || 'service') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
  function cleanName(v) { return String(v === null || v === undefined ? '' : v).trim().slice(0, 120); }
  function normalizePurchase(p) {
    p = p && typeof p === 'object' ? p : {};
    return { id: p.id ? String(p.id) : uid('buy'), tokens: Math.max(0, num(p.tokens)), cost: Math.max(0, num(p.cost)), date: p.date ? String(p.date).slice(0, 10) : '' };
  }
  function normalizeOperation(o, index) {
    o = o && typeof o === 'object' ? o : {};
    var name = cleanName(o.name);
    if (!name) name = 'Операция ' + (index + 1);
    return { id: o.id ? String(o.id) : uid('op'), name: name, tokens: Math.max(0, num(o.tokens)) };
  }
  function normalizeService(s) {
    s = s && typeof s === 'object' ? s : {};
    var manual = s.manualRemaining;
    if (manual === '' || manual === null || manual === undefined) manual = null;
    else { manual = num(manual); if (!isFinite(manual) || manual < 0) manual = null; }
    return {
      id: s.id ? String(s.id) : uid('service'),
      name: cleanName(s.name) || 'Сервис',
      mode: s.mode === 'average' || s.mode === 'latest' ? s.mode : '',
      purchases: Array.isArray(s.purchases) ? s.purchases.filter(function (p) { return p && typeof p === 'object'; }).map(normalizePurchase) : [],
      operations: Array.isArray(s.operations) ? s.operations.filter(function (o) { return o && typeof o === 'object'; }).map(normalizeOperation) : [],
      manualRemaining: manual
    };
  }
  function normalize(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    return {
      version: 2,
      mode: raw.mode === 'latest' ? 'latest' : 'average',
      services: Array.isArray(raw.services) ? raw.services.filter(function (s) { return s && typeof s === 'object'; }).map(normalizeService) : []
    };
  }
  function empty() { return { version: 2, mode: 'average', services: [] }; }
  // Однократная миграция старых пакетов (тарифов отчётов и шаблонов расходов) в сервисы.
  function migrate(storage) {
    var out = empty();
    function add(name, tokens, cost, date) {
      name = cleanName(name); tokens = num(tokens); cost = num(cost);
      if (!name || tokens <= 0) return;
      var key = name.toLocaleLowerCase('ru-RU');
      for (var i = 0; i < out.services.length; i++) {
        var svc = out.services[i];
        if (svc.name.toLocaleLowerCase('ru-RU') !== key) continue;
        if (svc.purchases.some(function (p) { return qtyClose(p.tokens, tokens) && qtyClose(p.cost, cost); })) return;
        svc.purchases.push(normalizePurchase({ tokens: tokens, cost: cost, date: date }));
        return;
      }
      out.services.push(normalizeService({ name: name, purchases: [{ tokens: tokens, cost: cost, date: date }] }));
    }
    function qtyClose(a, b) { return Math.abs(num(a) - num(b)) < 1e-9; }
    try {
      var tpl = JSON.parse(storage.getItem(TPL_KEY) || '{}');
      (Array.isArray(tpl.expenses) ? tpl.expenses : []).forEach(function (e) {
        if (e && e.name && num(e.packageTokens) > 0) add(e.name, e.packageTokens, e.packageCost, '');
      });
      var saved = JSON.parse(storage.getItem(REPORTS_KEY) || '{}');
      var reports = saved && saved.reports && typeof saved.reports === 'object' ? saved.reports : {};
      Object.keys(reports).forEach(function (rid) {
        var rep = reports[rid] || {};
        (Array.isArray(rep.tariffs) ? rep.tariffs : []).forEach(function (t) {
          if (t && t.name && num(t.tokens) > 0) add(t.name, t.tokens, t.price, '');
        });
      });
    } catch (e) { /* пустая миграция */ }
    return out;
  }
  function read(storage) {
    try {
      var raw = storage.getItem(KEY);
      if (raw) return normalize(JSON.parse(raw));
      var result = migrate(storage);
      storage.setItem(KEY, JSON.stringify(result));
      return result;
    } catch (e) { return empty(); }
  }
  function write(storage, data) { storage.setItem(KEY, JSON.stringify(normalize(data))); }
  function totalTokens(service) {
    var sum = 0; (service && Array.isArray(service.purchases) ? service.purchases : []).forEach(function (p) { sum += Math.max(0, num(p.tokens)); }); return sum;
  }
  function totalCost(service) {
    var sum = 0; (service && Array.isArray(service.purchases) ? service.purchases : []).forEach(function (p) { sum += Math.max(0, num(p.cost)); }); return sum;
  }
  function averageRate(service) { var t = totalTokens(service); return t > 0 ? totalCost(service) / t : null; }
  function latestPurchase(service) {
    var list = service && Array.isArray(service.purchases) ? service.purchases : [];
    for (var i = list.length - 1; i >= 0; i--) if (num(list[i].tokens) > 0) return list[i];
    return null;
  }
  function latestRate(service) { var p = latestPurchase(service); return p ? num(p.cost) / num(p.tokens) : null; }
  function modeFor(service, store) { return service && (service.mode === 'average' || service.mode === 'latest') ? service.mode : (store && store.mode === 'latest' ? 'latest' : 'average'); }
  function priceFor(service, store) {
    var mode = modeFor(service, store);
    var rate = mode === 'latest' ? latestRate(service) : averageRate(service);
    if (rate === null) rate = mode === 'latest' ? averageRate(service) : latestRate(service);
    return rate;
  }
  function find(store, id) {
    var list = store && Array.isArray(store.services) ? store.services : [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }
  function findOperation(service, id) {
    var list = service && Array.isArray(service.operations) ? service.operations : [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }
  function consumedInReport(report, serviceId) {
    if (!report || typeof report !== 'object' || !serviceId) return 0;
    var sum = 0;
    function walk(items) {
      (Array.isArray(items) ? items : []).forEach(function (it) {
        if (it && String(it.serviceId || '') === String(serviceId)) sum += Math.max(0, num(it.qty));
      });
    }
    walk(report.expenseItems);
    var tasks = report.tasks && typeof report.tasks === 'object' ? report.tasks : {};
    Object.keys(tasks).forEach(function (tid) {
      var rt = tasks[tid] || {};
      walk(rt.expenseItems);
      var subs = rt.subs && typeof rt.subs === 'object' ? rt.subs : {};
      Object.keys(subs).forEach(function (sid) { walk(subs[sid] && subs[sid].expenseItems); });
    });
    return sum;
  }
  function consumedByService(reports, serviceId) {
    var map = reports && typeof reports === 'object' ? reports : {};
    var sum = 0;
    Object.keys(map).forEach(function (rid) { sum += consumedInReport(map[rid], serviceId); });
    return sum;
  }
  function consumedAll(reports) {
    var map = reports && typeof reports === 'object' ? reports : {};
    var out = {};
    Object.keys(map).forEach(function (rid) {
      var report = map[rid]; if (!report || typeof report !== 'object') return;
      function walk(items) {
        (Array.isArray(items) ? items : []).forEach(function (it) {
          if (!it || !it.serviceId) return;
          var id = String(it.serviceId);
          out[id] = (out[id] || 0) + Math.max(0, num(it.qty));
        });
      }
      walk(report.expenseItems);
      var tasks = report.tasks && typeof report.tasks === 'object' ? report.tasks : {};
      Object.keys(tasks).forEach(function (tid) {
        var rt = tasks[tid] || {};
        walk(rt.expenseItems);
        var subs = rt.subs && typeof rt.subs === 'object' ? rt.subs : {};
        Object.keys(subs).forEach(function (sid) { walk(subs[sid] && subs[sid].expenseItems); });
      });
    });
    return out;
  }
  function remaining(service, consumed) {
    if (service && service.manualRemaining !== null && service.manualRemaining !== undefined) return Math.max(0, num(service.manualRemaining));
    return totalTokens(service) - Math.max(0, num(consumed));
  }
  function merge(current, incoming) {
    var out = normalize(JSON.parse(JSON.stringify(current || {})));
    var added = 0;
    var inc = normalize(incoming);
    inc.services.forEach(function (item) {
      if (!item.id || out.services.some(function (s) { return String(s.id) === String(item.id); })) return;
      out.services.push(item); added++;
    });
    return { data: out, added: added };
  }
  var api = { KEY: KEY, read: read, write: write, id: function () { return uid('service'); }, opId: function () { return uid('op'); }, empty: empty, normalize: normalize, normalizeOperation: normalizeOperation, findOperation: findOperation,
    totalTokens: totalTokens, totalCost: totalCost, averageRate: averageRate, latestPurchase: latestPurchase, latestRate: latestRate,
    modeFor: modeFor, priceFor: priceFor, find: find, consumedInReport: consumedInReport, consumedByService: consumedByService,
    consumedAll: consumedAll, remaining: remaining, merge: merge };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.PricingServices = api;
})(typeof window !== 'undefined' ? window : globalThis);
