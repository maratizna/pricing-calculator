/* Ядро календаря: разбор iCalendar (ICS) и повторяющихся событий.
   Работает в браузере (window.PricingCalendarCore) и в Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PricingCalendarCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DAY = 86400000;
  var WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  var formatters = Object.create(null);

  function getFormatter(tz) {
    if (!formatters[tz]) {
      formatters[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    }
    return formatters[tz];
  }

  function normalizeTzid(tzid) {
    var t = String(tzid || '').trim().replace(/^"|"$/g, '');
    if (!t) return null;
    var m = /Tzfile\/([^\/]+)$/i.exec(t);
    if (m) t = m[1];
    if (/^(UTC|GMT|Etc\/UTC|Etc\/GMT)$/i.test(t)) return 'UTC';
    try {
      getFormatter(t);
      return t;
    } catch (error) {
      return null;
    }
  }

  function zonedTimeToUtc(y, mo, d, h, mi, s, tz) {
    var target = Date.UTC(y, mo - 1, d, h, mi, s);
    if (!tz || tz === 'UTC') return target;
    var dtf = getFormatter(tz);
    var guess = target;
    for (var i = 0; i < 4; i++) {
      var parts = dtf.formatToParts(new Date(guess));
      var values = {};
      for (var j = 0; j < parts.length; j++) {
        if (parts[j].type !== 'literal') values[parts[j].type] = Number(parts[j].value);
      }
      var asUtc = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
      var diff = asUtc - target;
      if (diff === 0) break;
      guess -= diff;
    }
    return guess;
  }

  function unfold(text) {
    return String(text || '').replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      .replace(/\n[ \t]/g, '');
  }

  function parseContentLine(line) {
    var quoted = false;
    var idx = -1;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === '"') quoted = !quoted;
      else if (ch === ':' && !quoted) { idx = i; break; }
    }
    if (idx < 0) return null;
    var left = line.slice(0, idx);
    var value = line.slice(idx + 1);
    var parts = left.split(';');
    var name = parts.shift().trim().toUpperCase();
    if (!name) return null;
    var params = {};
    for (var k = 0; k < parts.length; k++) {
      var eq = parts[k].indexOf('=');
      if (eq < 0) continue;
      var key = parts[k].slice(0, eq).trim().toUpperCase();
      params[key] = parts[k].slice(eq + 1).trim().replace(/^"|"$/g, '');
    }
    return { name: name, params: params, value: value };
  }

  function unescapeText(value) {
    return String(value || '').replace(/\\([\\,;nN])/g, function (all, ch) {
      if (ch === 'n' || ch === 'N') return '\n';
      return ch;
    });
  }

  function parseDateValue(value, params, fallback) {
    params = params || {};
    var raw = String(value || '').trim();
    var m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/i.exec(raw);
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    var h = m[4] ? Number(m[4]) : 0;
    var mi = m[5] ? Number(m[5]) : 0;
    var s = m[6] ? Number(m[6]) : 0;
    if (s === 60) s = 59;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
    var check = new Date(Date.UTC(y, mo - 1, d));
    if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
    var dateOnly = String(params.VALUE || '').toUpperCase() === 'DATE' || !m[4];
    var parts = { y: y, m: mo, d: d, h: h, mi: mi, s: s };
    if (dateOnly) {
      return { ms: Date.UTC(y, mo - 1, d), kind: 'date', dateOnly: true, parts: parts, tzid: null };
    }
    if (m[7]) {
      return { ms: Date.UTC(y, mo - 1, d, h, mi, s), kind: 'utc', dateOnly: false, parts: parts, tzid: 'UTC' };
    }
    var tz = normalizeTzid(params.TZID);
    if (!tz && fallback && fallback.tzid) tz = normalizeTzid(fallback.tzid);
    if (tz) {
      return { ms: zonedTimeToUtc(y, mo, d, h, mi, s, tz), kind: 'zoned', dateOnly: false, parts: parts, tzid: tz };
    }
    return { ms: new Date(y, mo - 1, d, h, mi, s).getTime(), kind: 'floating', dateOnly: false, parts: parts, tzid: null };
  }

  function parseDuration(value) {
    var m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(value || '').trim());
    if (!m) return null;
    var ms = (Number(m[2] || 0) * 7 + Number(m[3] || 0)) * DAY +
      (Number(m[4] || 0) * 3600 + Number(m[5] || 0) * 60 + Number(m[6] || 0)) * 1000;
    return m[1] === '-' ? -ms : ms;
  }

  function parseByday(value) {
    var out = [];
    String(value || '').split(',').forEach(function (token) {
      var m = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(token.trim());
      if (!m) return;
      out.push({ n: m[1] ? parseInt(m[1], 10) : 0, wd: WD[m[2].toUpperCase()] });
    });
    return out;
  }

  function parseIntList(value) {
    return String(value || '').split(',').map(function (part) {
      var n = parseInt(part.trim(), 10);
      return Number.isFinite(n) ? n : null;
    }).filter(function (n) { return n !== null; });
  }

  function parseRRule(value, start) {
    var rule = { freq: null, interval: 1, count: null, untilMs: null, byday: [], bymonthday: [], bymonth: [], bysetpos: [], wkst: 1 };
    String(value || '').split(';').forEach(function (part) {
      var eq = part.indexOf('=');
      if (eq < 0) return;
      var key = part.slice(0, eq).trim().toUpperCase();
      var val = part.slice(eq + 1).trim();
      if (key === 'FREQ') rule.freq = val.toUpperCase();
      else if (key === 'INTERVAL') rule.interval = Math.max(1, parseInt(val, 10) || 1);
      else if (key === 'COUNT') rule.count = Math.max(0, parseInt(val, 10) || 0);
      else if (key === 'UNTIL') {
        var until = parseDateValue(val, {}, { tzid: start.tzid, dateOnly: start.kind === 'date' });
        rule.untilMs = until ? until.ms : null;
      } else if (key === 'BYDAY') rule.byday = parseByday(val);
      else if (key === 'BYMONTHDAY') rule.bymonthday = parseIntList(val);
      else if (key === 'BYMONTH') rule.bymonth = parseIntList(val);
      else if (key === 'BYSETPOS') rule.bysetpos = parseIntList(val);
      else if (key === 'WKST') rule.wkst = WD[val.toUpperCase()];
    });
    if (['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].indexOf(rule.freq) < 0) rule.freq = null;
    if (typeof rule.wkst !== 'number') rule.wkst = 1;
    return rule;
  }

  function buildEvent(props, index) {
    var first = {}, all = {};
    props.forEach(function (prop) {
      if (!first[prop.name]) first[prop.name] = prop;
      (all[prop.name] = all[prop.name] || []).push(prop);
    });
    var startProp = first.DTSTART;
    if (!startProp) return null;
    var start = parseDateValue(startProp.value, startProp.params, null);
    if (!start) return null;
    var fallback = { tzid: start.tzid, dateOnly: start.kind === 'date' };
    var durationMs;
    var endProp = first.DTEND;
    var end = endProp ? parseDateValue(endProp.value, endProp.params, fallback) : null;
    if (end) durationMs = Math.max(0, end.ms - start.ms);
    else if (first.DURATION) {
      var parsedDuration = parseDuration(first.DURATION.value);
      durationMs = parsedDuration === null ? 0 : Math.max(0, parsedDuration);
    } else durationMs = start.kind === 'date' ? DAY : 0;

    var rrule = first.RRULE ? parseRRule(first.RRULE.value, start) : null;
    if (rrule && !rrule.freq) rrule = null;
    var exdates = [], rdates = [];
    (all.EXDATE || []).forEach(function (prop) {
      String(prop.value).split(',').forEach(function (part) {
        var d = parseDateValue(part, prop.params, fallback);
        if (d) exdates.push(d.ms);
      });
    });
    (all.RDATE || []).forEach(function (prop) {
      String(prop.value).split(',').forEach(function (part) {
        var d = parseDateValue(part, prop.params, fallback);
        if (d) rdates.push(d.ms);
      });
    });
    var recurrenceId = null;
    if (first['RECURRENCE-ID']) recurrenceId = parseDateValue(first['RECURRENCE-ID'].value, first['RECURRENCE-ID'].params, fallback);
    return {
      uid: first.UID ? unescapeText(first.UID.value).trim() : 'event-' + index,
      summary: first.SUMMARY ? unescapeText(first.SUMMARY.value) : '',
      description: first.DESCRIPTION ? unescapeText(first.DESCRIPTION.value) : '',
      location: first.LOCATION ? unescapeText(first.LOCATION.value) : '',
      status: first.STATUS ? first.STATUS.value.trim().toUpperCase() : 'CONFIRMED',
      start: start,
      durationMs: durationMs,
      rrule: rrule,
      exdates: exdates,
      rdates: rdates,
      recurrenceIdMs: recurrenceId ? recurrenceId.ms : null
    };
  }

  function parseICS(text) {
    if (typeof text !== 'string' || !/BEGIN:VCALENDAR/i.test(text)) {
      throw new Error('Файл не похож на календарь iCal (ICS).');
    }
    var lines = unfold(text).split('\n');
    var events = [];
    var current = null;
    var nested = 0;
    var calendarName = '';
    for (var i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      var prop = parseContentLine(lines[i]);
      if (!prop) continue;
      var upperValue = prop.value.trim().toUpperCase();
      if (!current) {
        if (prop.name === 'BEGIN' && upperValue === 'VEVENT') { current = []; nested = 0; continue; }
        if (prop.name === 'X-WR-CALNAME') calendarName = unescapeText(prop.value);
        continue;
      }
      if (prop.name === 'BEGIN') { nested++; continue; }
      if (prop.name === 'END') {
        if (nested > 0) { nested--; continue; }
        if (upperValue === 'VEVENT') {
          var event = buildEvent(current, events.length);
          if (event) events.push(event);
          current = null;
        }
        continue;
      }
      if (nested === 0) current.push(prop);
    }
    return { calendarName: calendarName, events: events };
  }

  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

  function matchesMonthday(d, dim, list) {
    for (var i = 0; i < list.length; i++) {
      var md = list[i];
      if (md > 0 && d === md) return true;
      if (md < 0 && d === dim + 1 + md) return true;
    }
    return false;
  }

  function monthdayDates(dim, list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var md = list[i];
      var d = md > 0 ? md : (md < 0 ? dim + 1 + md : 0);
      if (d >= 1 && d <= dim && out.indexOf(d) < 0) out.push(d);
    }
    return out.sort(function (a, b) { return a - b; });
  }

  function weekdayDates(y, m, byday) {
    var dim = daysInMonth(y, m);
    var out = [];
    for (var i = 0; i < byday.length; i++) {
      var entry = byday[i];
      var matches = [];
      for (var d = 1; d <= dim; d++) {
        if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === entry.wd) matches.push(d);
      }
      var pick = [];
      if (entry.n) {
        var idx = entry.n > 0 ? entry.n - 1 : matches.length + entry.n;
        if (matches[idx] !== undefined) pick.push(matches[idx]);
      } else pick = matches;
      for (var j = 0; j < pick.length; j++) if (out.indexOf(pick[j]) < 0) out.push(pick[j]);
    }
    return out.sort(function (a, b) { return a - b; });
  }

  function yearlyDates(y, byday, bymonthday, bymonth, st) {
    var keys = Object.create(null);
    function add(m, d) { if (m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m)) keys[m * 100 + d] = { m: m, d: d }; }
    var months = bymonth.length ? bymonth.filter(function (m) { return m >= 1 && m <= 12; }) : null;
    if (byday.length) {
      if (months) {
        months.forEach(function (m) { weekdayDates(y, m, byday).forEach(function (d) { add(m, d); }); });
      } else {
        byday.forEach(function (entry) {
          if (entry.n) {
            var all = [];
            for (var m = 1; m <= 12; m++) weekdayDates(y, m, [{ n: 0, wd: entry.wd }]).forEach(function (d) { all.push({ m: m, d: d }); });
            var idx = entry.n > 0 ? entry.n - 1 : all.length + entry.n;
            if (all[idx]) add(all[idx].m, all[idx].d);
          } else {
            for (var mm = 1; mm <= 12; mm++) weekdayDates(y, mm, [entry]).forEach(function (d) { add(mm, d); });
          }
        });
      }
      if (bymonthday.length) {
        Object.keys(keys).forEach(function (key) {
          var item = keys[key];
          if (!matchesMonthday(item.d, daysInMonth(y, item.m), bymonthday)) delete keys[key];
        });
      }
    } else {
      var mons = months || [st.m];
      var mds = bymonthday.length ? bymonthday : [st.d];
      mons.forEach(function (m) { monthdayDates(daysInMonth(y, m), mds).forEach(function (d) { add(m, d); }); });
    }
    return Object.keys(keys).map(function (key) { return keys[key]; });
  }

  function wallFromCivil(civilMs, start) {
    var date = new Date(civilMs);
    var y = date.getUTCFullYear(), mo = date.getUTCMonth() + 1, d = date.getUTCDate();
    var h = date.getUTCHours(), mi = date.getUTCMinutes(), s = date.getUTCSeconds();
    if (start.kind === 'zoned') return zonedTimeToUtc(y, mo, d, h, mi, s, start.tzid);
    if (start.kind === 'floating') return new Date(y, mo - 1, d, h, mi, s).getTime();
    return Date.UTC(y, mo - 1, d, h, mi, s);
  }

  function generateRecurrence(master, toMs, fromMs) {
    var rule = master.rrule;
    var windowStart = Number.isFinite(fromMs) ? fromMs - master.durationMs : -Infinity;
    var st = master.start.parts;
    var startCivil = Date.UTC(st.y, st.m - 1, st.d, st.h, st.mi, st.s);
    var timeMs = (st.h * 3600 + st.mi * 60 + st.s) * 1000;
    var startDate = Date.UTC(st.y, st.m - 1, st.d);
    var startWd = new Date(startDate).getUTCDay();
    var byday = rule.byday || [], bymonthday = rule.bymonthday || [], bymonth = rule.bymonth || [], bysetpos = rule.bysetpos || [];
    var interval = rule.interval || 1;
    var out = [], seen = Object.create(null);
    var count = 0, period = 0, iterations = 0;
    var MAX_ITER = 120000, MAX_OUT = 6000;
    while (iterations < MAX_ITER && out.length < MAX_OUT) {
      iterations++;
      var candidates = [];
      var periodStop = null;
      var y, m, dim, d, wd;
      if (rule.freq === 'DAILY') {
        var dayCivil = startDate + period * interval * DAY;
        periodStop = dayCivil;
        var day = new Date(dayCivil);
        y = day.getUTCFullYear(); m = day.getUTCMonth() + 1; d = day.getUTCDate(); wd = day.getUTCDay();
        dim = daysInMonth(y, m);
        if (bymonth.length && bymonth.indexOf(m) < 0) { /* filtered */ }
        else if (bymonthday.length && !matchesMonthday(d, dim, bymonthday)) { /* filtered */ }
        else if (byday.length && !byday.some(function (b) { return b.wd === wd; })) { /* filtered */ }
        else candidates.push(dayCivil + timeMs);
      } else if (rule.freq === 'WEEKLY') {
        var wkst = rule.wkst;
        var weekStart = startDate - ((startWd - wkst + 7) % 7) * DAY;
        var ws = weekStart + period * interval * 7 * DAY;
        periodStop = ws;
        var days = byday.length ? byday.map(function (b) { return b.wd; }) : [startWd];
        for (var di = 0; di < days.length; di++) {
          var offset = (days[di] - wkst + 7) % 7;
          var wdCivil = ws + offset * DAY;
          var dd = new Date(wdCivil);
          y = dd.getUTCFullYear(); m = dd.getUTCMonth() + 1; d = dd.getUTCDate();
          dim = daysInMonth(y, m);
          if (bymonth.length && bymonth.indexOf(m) < 0) continue;
          if (bymonthday.length && !matchesMonthday(d, dim, bymonthday)) continue;
          candidates.push(wdCivil + timeMs);
        }
      } else if (rule.freq === 'MONTHLY') {
        var total = st.y * 12 + (st.m - 1) + period * interval;
        y = Math.floor(total / 12); m = total % 12 + 1;
        periodStop = Date.UTC(y, m - 1, 1);
        if (!bymonth.length || bymonth.indexOf(m) >= 0) {
          dim = daysInMonth(y, m);
          var dates = null;
          if (byday.length) dates = weekdayDates(y, m, byday);
          if (bymonthday.length) {
            var mdDates = monthdayDates(dim, bymonthday);
            dates = dates ? dates.filter(function (dayNum) { return mdDates.indexOf(dayNum) >= 0; }) : mdDates;
          }
          if (!dates) dates = st.d <= dim ? [st.d] : [];
          dates.forEach(function (dayNum) { candidates.push(Date.UTC(y, m - 1, dayNum) + timeMs); });
        }
      } else if (rule.freq === 'YEARLY') {
        y = st.y + period * interval;
        periodStop = Date.UTC(y, 0, 1);
        yearlyDates(y, byday, bymonthday, bymonth, st).forEach(function (item) {
          candidates.push(Date.UTC(y, item.m - 1, item.d) + timeMs);
        });
      } else break;

      candidates.sort(function (a, b) { return a - b; });
      var unique = [];
      for (var ci = 0; ci < candidates.length; ci++) if (unique[unique.length - 1] !== candidates[ci]) unique.push(candidates[ci]);
      if (bysetpos.length) {
        var picked = [];
        bysetpos.forEach(function (pos) {
          var idx = pos > 0 ? pos - 1 : unique.length + pos;
          if (idx >= 0 && idx < unique.length && picked.indexOf(unique[idx]) < 0) picked.push(unique[idx]);
        });
        unique = picked.sort(function (a, b) { return a - b; });
      }
      var stop = false;
      for (var ui = 0; ui < unique.length; ui++) {
        var cand = unique[ui];
        if (cand < startCivil || seen[cand]) continue;
        seen[cand] = true;
        var actual = wallFromCivil(cand, master.start);
        if (rule.untilMs !== null && actual > rule.untilMs) { stop = true; break; }
        count++;
        if (rule.count !== null && count > rule.count) { stop = true; break; }
        if (actual >= toMs) { stop = true; break; }
        // Считаем COUNT по всей серии, но храним только попадающие в окно повторы:
        // иначе давно идущая ежедневная встреча исчерпает лимит ещё до нужной недели.
        if (actual >= windowStart) {
          out.push(actual);
          if (out.length >= MAX_OUT) { stop = true; break; }
        }
      }
      if (stop) break;
      if (periodStop !== null && wallFromCivil(periodStop, master.start) >= toMs) break;
      period++;
    }
    return out;
  }

  function occurrenceFrom(master, startMs) {
    return {
      id: master.uid + '@' + startMs,
      uid: master.uid,
      summary: master.summary,
      description: master.description,
      location: master.location,
      start: startMs,
      end: startMs + master.durationMs,
      allDay: master.start.kind === 'date'
    };
  }

  function inRange(start, end, fromMs, toMs) {
    if (start >= toMs) return false;
    if (end > start) return end > fromMs;
    return start >= fromMs;
  }

  function expandEvents(parsed, fromMs, toMs) {
    var list = Array.isArray(parsed) ? parsed : (parsed && parsed.events) || [];
    var groups = Object.create(null);
    list.forEach(function (event) { (groups[event.uid] = groups[event.uid] || []).push(event); });
    var out = [];
    Object.keys(groups).forEach(function (uid) {
      var group = groups[uid];
      var overrides = group.filter(function (e) { return e.recurrenceIdMs !== null; });
      var overrideMap = Object.create(null);
      overrides.forEach(function (o) { overrideMap[o.recurrenceIdMs] = o; });
      group.filter(function (e) { return e.recurrenceIdMs === null; }).forEach(function (master) {
        if (master.status === 'CANCELLED') return;
        var starts = [];
        if (master.rrule) starts = generateRecurrence(master, toMs, fromMs);
        else if (master.start.ms < toMs) starts = [master.start.ms];
        master.rdates.forEach(function (ms) { if (starts.indexOf(ms) < 0 && ms < toMs) starts.push(ms); });
        starts.sort(function (a, b) { return a - b; });
        starts.forEach(function (ms) {
          if (overrideMap[ms]) return;
          if (master.exdates.indexOf(ms) >= 0) return;
          var occ = occurrenceFrom(master, ms);
          if (inRange(occ.start, occ.end, fromMs, toMs)) out.push(occ);
        });
      });
      overrides.forEach(function (o) {
        if (o.status === 'CANCELLED') return;
        var occ = occurrenceFrom(o, o.start.ms);
        if (inRange(occ.start, occ.end, fromMs, toMs)) out.push(occ);
      });
    });
    out.sort(function (a, b) { return a.start - b.start || a.end - b.end || (a.summary < b.summary ? -1 : a.summary > b.summary ? 1 : 0); });
    return out;
  }

  function occurrencesFromICS(text, fromMs, toMs) {
    return expandEvents(parseICS(text), fromMs, toMs);
  }

  return {
    parseICS: parseICS,
    expandEvents: expandEvents,
    occurrencesFromICS: occurrencesFromICS,
    zonedTimeToUtc: zonedTimeToUtc,
    parseDuration: parseDuration,
    normalizeTzid: normalizeTzid
  };
});
