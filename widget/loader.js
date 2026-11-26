/* LCD Rotator loader. Installed once in iCUE; everything else comes from the server.
 *
 * Boot order:
 *   1. live:       fetch /display/manifest.json + the bundle text, run it inline, cache it
 *   1b. script-src: if inline didn't boot, load the bundle with <script src>
 *   2. cached:     server unreachable -> run the last bundle cached in localStorage
 *   3. fallback:   nothing cached -> built-in clock, retry the server every `retry` ms
 *
 * Never use data: or blob: URLs here; iCUE blocks them.
 */
(function () {
  'use strict';

  var LOADER_VERSION = '2';
  var BUNDLE_KEY = 'rotator.bundle';
  var DEFAULT_SERVER = '__SERVER_URL__';
  var FETCH_TIMEOUT_MS = 5000;
  var START_FALLBACK_MS = 3000;

  var query = new URLSearchParams(location.search);
  var retryMs = Number(query.get('retry')) || 30000;
  var readyWaitMs = Number(query.get('readyWait')) || 10000;
  var started = false;
  var retryTimer = null;
  var clockTimer = null;
  var initialServerUrl = null;

  function serverUrl() {
    var fromProperty = typeof window.serverUrl === 'string' && window.serverUrl ? window.serverUrl : null;
    return (fromProperty || query.get('server') || DEFAULT_SERVER).replace(/\/+$/, '');
  }

  function fetchWithTimeout(url) {
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, FETCH_TIMEOUT_MS);
    return fetch(url, { cache: 'no-store', signal: ctrl.signal }).then(function (r) {
      clearTimeout(t);
      if (!r.ok) throw new Error(url + ' -> HTTP ' + r.status);
      return r;
    }, function (e) { clearTimeout(t); throw e; });
  }

  function setBoot(path, version) {
    window.__rotatorBoot = { path: path, serverUrl: serverUrl(), loaderVersion: LOADER_VERSION, version: version };
  }

  function runInline(code) {
    window.__rotatorBooted = false;
    window.__rotatorReady = false;
    var s = document.createElement('script');
    s.textContent = code;
    document.body.appendChild(s);
    return window.__rotatorBooted === true;
  }

  function runSrc(url) {
    return new Promise(function (resolve) {
      window.__rotatorBooted = false;
      var s = document.createElement('script');
      var t = setTimeout(function () { resolve(window.__rotatorBooted === true); }, FETCH_TIMEOUT_MS);
      s.onload = function () { clearTimeout(t); resolve(window.__rotatorBooted === true); };
      s.onerror = function () { clearTimeout(t); resolve(false); };
      s.src = url;
      document.body.appendChild(s);
    });
  }

  function tryLive() {
    var base = serverUrl();
    var manifest;
    return fetchWithTimeout(base + '/display/manifest.json')
      .then(function (r) { return r.json(); })
      .then(function (m) { manifest = m; return fetchWithTimeout(base + m.url); })
      .then(function (r) { return r.text(); })
      .then(function (code) {
        setBoot('live', manifest.version);
        if (runInline(code)) {
          cacheWhenReady(manifest.version, code);
          return true;
        }
        setBoot('script-src', manifest.version);
        return runSrc(base + manifest.url);
      });
  }

  // Only a bundle that actually rendered becomes last-known-good; one that boots and then throws
  // must not overwrite the copy we'd fall back to.
  function cacheWhenReady(version, code) {
    var waited = 0;
    var poll = setInterval(function () {
      waited += 100;
      if (window.__rotatorReady === true) {
        clearInterval(poll);
        try { localStorage.setItem(BUNDLE_KEY, JSON.stringify({ version: version, code: code })); } catch (e) { /* quota */ }
      } else if (waited >= readyWaitMs) {
        clearInterval(poll);
      }
    }, 100);
  }

  function tryCached() {
    var cached = null;
    try { cached = JSON.parse(localStorage.getItem(BUNDLE_KEY) || 'null'); } catch (e) { cached = null; }
    if (!cached || typeof cached.code !== 'string') return false;
    setBoot('cached', cached.version);
    return runInline(cached.code);
  }

  function renderFallbackClock() {
    var d = new Date();
    var h = d.getHours() % 12 || 12;
    var m = String(d.getMinutes()).padStart(2, '0');
    document.querySelector('#fallback .fb-time').textContent = h + ':' + m;
    document.querySelector('#fallback .fb-date').textContent =
      d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  }

  function showFallback() {
    document.getElementById('fallback').hidden = false;
    renderFallbackClock();
    if (!clockTimer) clockTimer = setInterval(renderFallbackClock, 1000);
  }

  function hideFallback() {
    document.getElementById('fallback').hidden = true;
    clearInterval(clockTimer);
    clockTimer = null;
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () {
      tryLive().then(function (ok) {
        if (ok) hideFallback(); else scheduleRetry();
      }, scheduleRetry);
    }, retryMs);
  }

  function boot() {
    if (started) return;
    started = true;
    initialServerUrl = serverUrl();
    tryLive().then(null, function () { return false; }).then(function (ok) {
      if (ok) return;
      if (tryCached()) return;
      showFallback();
      scheduleRetry();
    });
  }

  window.icueEvents = {
    onICUEInitialized: boot,
    onDataUpdated: function () {
      // The only property is the server URL: if it changes, start over against the new server.
      if (started && serverUrl() !== initialServerUrl) location.reload();
    }
  };
  if (typeof iCUE_initialized !== 'undefined' && iCUE_initialized) boot();
  setTimeout(boot, START_FALLBACK_MS);   // onICUEInitialized did not fire on the real device
})();
