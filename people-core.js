(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PricingPeopleCore = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var STORAGE_KEY = 'pricing-calculator-people-v1';

  function text(v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 160); }
  function nameKey(v) { return text(v, 160).toLocaleLowerCase('ru-RU'); }
  function finite(v, fallback) { var n = Number(v); return Number.isFinite(n) && n > 0 ? n : (fallback || 0); }
  function uid() { return 'person-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
  function empty() { return { version: 1, people: [] }; }

  function normalizePerson(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var name = text(raw.name, 160);
    if (!name) return null;
    var updatedRaw = finite(raw.updatedAt, 0);
    var createdAt = finite(raw.createdAt, updatedRaw || Date.now());
    var updatedAt = Math.max(createdAt, updatedRaw || createdAt);
    return {
      id: text(raw.id, 100) || uid(),
      name: name,
      note: text(raw.note, 300),
      createdAt: createdAt,
      updatedAt: Math.max(createdAt, updatedAt),
      lastUsedAt: finite(raw.lastUsedAt, 0),
      lastContext: text(raw.lastContext, 240)
    };
  }

  function normalizeStore(raw) {
    var list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.people) ? raw.people : []);
    var out = empty();
    var byKey = {};
    var usedIds = {};
    list.forEach(function (item) {
      var p = normalizePerson(item);
      if (!p) return;
      if (usedIds[p.id]) p.id = uid();
      var key = nameKey(p.name);
      if (byKey[key]) {
        var old = byKey[key];
        var newer = p.updatedAt >= old.updatedAt ? p : old;
        old.name = newer.name; old.note = newer.note || old.note;
        old.createdAt = Math.min(old.createdAt, p.createdAt);
        old.updatedAt = Math.max(old.updatedAt, p.updatedAt);
        var previousLastUsed = old.lastUsedAt;
        old.lastUsedAt = Math.max(old.lastUsedAt, p.lastUsedAt);
        old.lastContext = (p.lastUsedAt > previousLastUsed ? p.lastContext : old.lastContext) || old.lastContext;
        return;
      }
      usedIds[p.id] = true;
      byKey[key] = p;
      out.people.push(p);
    });
    return out;
  }

  function read(storage) {
    try { return normalizeStore(JSON.parse((storage || root.localStorage).getItem(STORAGE_KEY) || '{}')); }
    catch (e) { return empty(); }
  }
  function write(storage, store) {
    var normalized = normalizeStore(store);
    try { (storage || root.localStorage).setItem(STORAGE_KEY, JSON.stringify(normalized)); return true; }
    catch (e) { return false; }
  }
  function findByKey(store, key) {
    for (var i = 0; i < store.people.length; i++) if (nameKey(store.people[i].name) === key) return store.people[i];
    return null;
  }
  function findByName(store, name) { var key = nameKey(name); return key ? findByKey(store, key) : null; }
  function findById(store, id) {
    for (var i = 0; i < store.people.length; i++) if (String(store.people[i].id) === String(id)) return store.people[i];
    return null;
  }

  function add(store, name, opts) {
    opts = opts || {};
    var clean = text(name, 160);
    var key = nameKey(clean);
    if (!key) return null;
    var now = finite(opts.when, Date.now());
    var existing = findByKey(store, key);
    if (existing) {
      if (opts.note !== undefined) existing.note = text(opts.note, 300);
      if (opts.touch) { existing.lastUsedAt = Math.max(existing.lastUsedAt || 0, now); existing.lastContext = text(opts.context, 240) || existing.lastContext; }
      existing.updatedAt = now;
      return { person: existing, created: false };
    }
    var p = normalizePerson({ id: opts.id, name: clean, note: opts.note || '', createdAt: now, updatedAt: now, lastUsedAt: opts.touch ? now : 0, lastContext: opts.touch ? opts.context : '' });
    store.people.push(p);
    return { person: p, created: true };
  }
  function remember(store, name, meta) {
    meta = meta || {};
    return add(store, name, { when: meta.when || Date.now(), context: meta.context || '', touch: true });
  }
  function remove(store, id) {
    var before = store.people.length;
    store.people = store.people.filter(function (p) { return String(p.id) !== String(id); });
    return store.people.length !== before;
  }
  function rename(store, id, name) {
    var p = findById(store, id); var clean = text(name, 160); var key = nameKey(clean);
    if (!p || !key) return { ok: false, reason: 'empty' };
    var clash = findByKey(store, key);
    if (clash && String(clash.id) !== String(p.id)) return { ok: false, reason: 'duplicate', person: clash };
    p.name = clean; p.updatedAt = Date.now();
    return { ok: true, person: p };
  }
  function recency(p) { return Math.max(Number(p.lastUsedAt) || 0, Number(p.createdAt) || 0); }
  function sorted(store, query, limit) {
    var q = nameKey(query);
    var list = store.people.filter(function (p) { return !q || nameKey(p.name).indexOf(q) >= 0; });
    list.sort(function (a, b) { return recency(b) - recency(a) || a.name.localeCompare(b.name, 'ru'); });
    return limit ? list.slice(0, limit) : list;
  }
  function recent(store, limit) {
    return store.people.filter(function (p) { return p.lastUsedAt > 0; }).sort(function (a, b) { return b.lastUsedAt - a.lastUsedAt; }).slice(0, limit || 8);
  }

  // Импорт не затирает более свежие записи этого браузера: имена объединяются без дублей.
  function merge(current, incoming) {
    var store = normalizeStore(current);
    var extra = normalizeStore(incoming);
    var added = 0, updated = 0;
    extra.people.forEach(function (p) {
      var old = findByKey(store, nameKey(p.name));
      if (!old) { store.people.push(p); added++; return; }
      var changed = false;
      if (p.updatedAt > old.updatedAt) { old.name = p.name; old.note = p.note || old.note; old.updatedAt = p.updatedAt; changed = true; }
      if (p.lastUsedAt > old.lastUsedAt) { old.lastUsedAt = p.lastUsedAt; old.lastContext = p.lastContext || old.lastContext; changed = true; }
      if (p.createdAt < old.createdAt) { old.createdAt = p.createdAt; changed = true; }
      if (changed) updated++;
    });
    return { store: store, added: added, updated: updated };
  }

  return { STORAGE_KEY: STORAGE_KEY, empty: empty, normalizeStore: normalizeStore, normalizePerson: normalizePerson, read: read, write: write, findByName: findByName, findById: findById, add: add, remember: remember, remove: remove, rename: rename, sorted: sorted, recent: recent, merge: merge, nameKey: nameKey, normalizeName: text, recency: recency };
}));
