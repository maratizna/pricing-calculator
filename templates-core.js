(function (global) {
  'use strict';
  var KEY = 'pricing-calculator-templates-v1';
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function id() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }
  function clean(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    return { version: 1, services: Array.isArray(raw.services) ? raw.services : [], expenses: Array.isArray(raw.expenses) ? raw.expenses : [] };
  }
  function read(storage) {
    try {
      var current = storage.getItem(KEY);
      if (current) return clean(JSON.parse(current));
      var result = clean(null);
      var draft = JSON.parse(storage.getItem('pricing-calculator-v3') || '{}');
      (Array.isArray(draft.tools) ? draft.tools : []).forEach(function (tool) {
        if (!tool || !tool.name) return;
        result.expenses.push({ id: id(), name: String(tool.name), unit: 'токенов', qty: Math.max(0, Number(tool.tokens) || 0), price: Math.max(0, Number(tool.tokenPrice) || 0), packageTokens: 0, packageCost: 0 });
      });
      var saved = JSON.parse(storage.getItem('pricing-calculator-reports-v1') || '{}');
      Object.keys(saved.reports || {}).forEach(function (key) {
        var report = saved.reports[key] || {};
        (Array.isArray(report.tariffs) ? report.tariffs : []).forEach(function (tariff) {
          if (!tariff || !tariff.name || !(Number(tariff.tokens) > 0)) return;
          var duplicate = result.expenses.some(function (e) { return e.name === tariff.name && Number(e.packageTokens) === Number(tariff.tokens) && Number(e.packageCost) === Number(tariff.price); });
          if (!duplicate) result.expenses.push({ id: id(), name: String(tariff.name), unit: 'токенов', qty: 1, price: Number(tariff.price) / Number(tariff.tokens), packageTokens: Number(tariff.tokens), packageCost: Number(tariff.price) || 0 });
        });
      });
      storage.setItem(KEY, JSON.stringify(result));
      return result;
    } catch (e) { return clean(null); }
  }
  function write(storage, data) { storage.setItem(KEY, JSON.stringify(clean(data))); }
  function merge(current, incoming) {
    var out = copy(clean(current)), added = 0;
    ['services', 'expenses'].forEach(function (key) {
      clean(incoming)[key].forEach(function (item) {
        if (!item || typeof item !== 'object' || !item.id) return;
        if (out[key].some(function (existing) { return existing.id === item.id; })) return;
        out[key].push(copy(item)); added++;
      });
    });
    return { data: out, added: added };
  }
  var api = { KEY: KEY, read: read, write: write, merge: merge, id: id };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.PricingTemplates = api;
})(typeof window !== 'undefined' ? window : globalThis);
