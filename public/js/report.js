// ============================================================================
// NAKORN TRANG MAHOS — Client error reporting (v5.7.0, Phase 2.7 item 29)
// A plain (non-module) script loaded before app.js, so it also catches errors that stop the app
// from starting (e.g. an old browser that cannot load the modules).
//
// What is sent: error message + short stack, app version, room role, room code, browser/device
// summary. What is NOT sent: names, tokens, board contents, IP addresses (the server never logs IPs).
// Limits: at most MAX_PER_PAGE reports per page load, the same error only once, reports made while
// offline wait in localStorage (max 5) and are sent on the next "online" event / next app start.
// Reports go to POST /api/report, which writes them to Cloudflare Workers Logs (no third-party service).
// ============================================================================
(function () {
  'use strict';
  var ENDPOINT = '/api/report';
  var MAX_PER_PAGE = 8;
  var QUEUE_KEY = 'ntmto_report_queue';
  var MAX_QUEUE = 5;
  var BOOT_TIMEOUT_MS = 20000; // generous: first load on slow school Wi-Fi can take a while
  var sent = 0;
  var seen = {};
  var ctxFn = null;
  var version = 'unknown';
  var booted = false;

  function cut(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  // Strip anything that looks like a token or query string from URLs inside messages/stacks
  function scrub(s) {
    return String(s || '')
      .replace(/([?&](token|t|key)=)[^&\s)]+/gi, '$1…')
      .replace(/https?:\/\/[^/\s)]+/g, '');
  }

  function device() {
    var d = {};
    try {
      d.ua = cut(navigator.userAgent, 220);
      d.lang = cut(navigator.language, 12);
      d.screen = (window.screen ? screen.width + 'x' + screen.height : '') + '@' + (window.devicePixelRatio || 1);
      d.viewport = window.innerWidth + 'x' + window.innerHeight;
      d.standalone = !!((window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone);
      d.online = navigator.onLine !== false;
      var c = navigator.connection;
      if (c && c.effectiveType) d.net = cut(c.effectiveType, 8);
      if (navigator.deviceMemory) d.mem = navigator.deviceMemory;
    } catch (_) {}
    return d;
  }

  function context() {
    var c = {};
    try { if (ctxFn) c = ctxFn() || {}; } catch (_) {}
    return c;
  }

  function readQueue() {
    try { var q = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); return Array.isArray(q) ? q : []; } catch (_) { return []; }
  }
  function writeQueue(q) {
    try {
      if (q.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-MAX_QUEUE)));
      else localStorage.removeItem(QUEUE_KEY);
    } catch (_) {}
  }

  function post(payload) {
    var body = JSON.stringify(payload);
    if (body.length > 6000) body = JSON.stringify({ kind: payload.kind, v: payload.v, msg: cut(payload.msg, 300), truncated: true });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }))) return true;
    } catch (_) {}
    try {
      fetch(ENDPOINT, { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(function () {});
      return true;
    } catch (_) {}
    return false;
  }

  function flushQueue() {
    if (navigator.onLine === false) return;
    var q = readQueue();
    if (!q.length) return;
    writeQueue([]);
    for (var i = 0; i < q.length; i++) { q[i].queued = true; post(q[i]); }
  }

  // kind: 'error' | 'rejection' | 'boot_fail' | 'ws' | 'sw' | custom short word ('feedback' = person's note)
  function report(kind, msg, extra) {
    try {
      kind = cut(kind, 20);
      msg = scrub(cut(msg, 400));
      var sig = kind + '|' + msg;
      if (seen[sig] || sent >= MAX_PER_PAGE) return false;
      seen[sig] = 1;
      sent++;
      var c = context();
      var payload = {
        kind: kind,
        msg: msg,
        v: c.version || version,
        role: c.role || '',
        room: c.room || '',
        mode: c.mode || '',
        screen: c.screen || '',
        page: cut(location.pathname, 40),
        t: Date.now(),
        dev: device()
      };
      if (extra) {
        if (extra.stack) payload.stack = scrub(cut(extra.stack, 1500));
        if (extra.src) payload.src = scrub(cut(extra.src, 120));
        if (extra.line) payload.line = Number(extra.line) || 0;
        if (extra.col) payload.col = Number(extra.col) || 0;
        if (extra.data) payload.data = extra.data;
      }
      if (navigator.onLine === false) {
        var q = readQueue(); q.push(payload); writeQueue(q);
        return true;
      }
      return post(payload);
    } catch (_) { return false; }
  }

  window.addEventListener('error', function (e) {
    // Resource load errors (img/script 404) have no message; only report script errors
    if (!e || (!e.message && !e.error)) return;
    var err = e.error || {};
    // "Script error." = cross-origin script without details (e.g. a browser extension): skip
    if (e.message === 'Script error.' && !e.filename) return;
    report('error', e.message || err.message || 'unknown', { stack: err.stack, src: e.filename, line: e.lineno, col: e.colno });
  });

  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    var m = r && r.message ? r.message : String(r);
    report('rejection', m, { stack: r && r.stack });
  });

  window.addEventListener('online', flushQueue);

  // If app.js never says it started (old browser, broken module, network cut mid-load), report that.
  setTimeout(function () {
    if (!booted) report('boot_fail', 'app did not start within ' + (BOOT_TIMEOUT_MS / 1000) + 's', { data: { modules: 'noModule' in document.createElement('script'), loaded: document.readyState } });
  }, BOOT_TIMEOUT_MS);

  // v5.8.1 (item 31): "แจ้งปัญหา" in the ⋮ menu. Typed by a person, so it has its own small budget
  // and is never dropped as a duplicate of an earlier error. Offline notes wait in the same queue.
  var feedbackSent = 0;
  var MAX_FEEDBACK_PER_PAGE = 5;
  function feedback(topic, text, data) {
    try {
      text = cut(String(text || '').trim(), 400);
      topic = cut(topic, 24);
      if (!text && !topic) return false;
      if (feedbackSent >= MAX_FEEDBACK_PER_PAGE) return false;
      feedbackSent++;
      var c = context();
      var payload = {
        kind: 'feedback',
        msg: text || topic,
        topic: topic,
        v: c.version || version,
        role: c.role || '',
        room: c.room || '',
        mode: c.mode || '',
        screen: c.screen || '',
        page: cut(location.pathname, 40),
        t: Date.now(),
        dev: device()
      };
      if (data) payload.data = data;
      if (navigator.onLine === false) {
        var q = readQueue(); q.push(payload); writeQueue(q);
        return 'queued';
      }
      return post(payload);
    } catch (_) { return false; }
  }

  window.NTReport = {
    report: report,
    feedback: feedback,
    // app.js calls this once it has started; fn returns { version, role, room, mode, screen }
    ready: function (fn, appVersion) {
      booted = true;
      ctxFn = typeof fn === 'function' ? fn : null;
      if (appVersion) version = String(appVersion);
      setTimeout(flushQueue, 3000);
    }
  };
})();
