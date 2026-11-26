/* Rotator Probe - throwaway spike. Runs every open question against the real device,
   draws results on the LCD, and POSTs them to the probe server. */
(function () {
  "use strict";

  var DEFAULT_SERVER = "http://192.168.1.50:8787";
  var VIDEO_FORMATS = [
    { key: "h264", file: "h264.mp4", mime: 'video/mp4; codecs="avc1.640028"' },
    { key: "hevc", file: "hevc.mp4", mime: 'video/mp4; codecs="hvc1.1.6.L93.B0"' },
    { key: "vp9", file: "vp9.webm", mime: 'video/webm; codecs="vp9"' },
    { key: "vp8", file: "vp8.webm", mime: 'video/webm; codecs="vp8"' },
    { key: "av1-webm", file: "av1.webm", mime: 'video/webm; codecs="av01.0.08M.08"' },
    { key: "av1-mp4", file: "av1.mp4", mime: 'video/mp4; codecs="av01.0.08M.08"' }
  ];

  var instance = Math.random().toString(36).slice(2, 8);
  var results = { instance: instance, startedAt: new Date().toISOString(), checks: {}, errors: [] };
  var started = false;

  window.addEventListener("error", function (e) {
    results.errors.push(String(e.message) + " @ " + (e.filename || "") + ":" + (e.lineno || ""));
  });
  window.addEventListener("unhandledrejection", function (e) {
    results.errors.push("unhandledrejection: " + String(e.reason));
  });

  // ---------- rendering ----------
  var order = [];
  function set(key, ok, value) {
    if (order.indexOf(key) === -1) order.push(key);
    results.checks[key] = { ok: ok, value: value };
    render();
  }
  function render() {
    var el = document.getElementById("checks");
    var html = "";
    for (var i = 0; i < order.length; i++) {
      var k = order[i];
      var c = results.checks[k];
      var cls = c.ok === null ? "wait" : c.ok ? "pass" : "fail";
      var mark = c.ok === null ? "..." : c.ok ? "OK " : "NO ";
      html += '<div class="row ' + cls + '"><span class="k">' + esc(k) + '</span><span class="v">' +
        mark + esc(typeof c.value === "string" ? c.value : JSON.stringify(c.value)) + "</span></div>";
    }
    el.innerHTML = html;
  }
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function status(s) { document.getElementById("status").textContent = s; }

  function serverBase() {
    var s = (typeof window.serverUrl === "string" && window.serverUrl) ? window.serverUrl : DEFAULT_SERVER;
    return s.replace(/\/+$/, "");
  }

  function withTimeout(promise, ms, label) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error((label || "timeout") + " after " + ms + "ms")); }, ms);
      promise.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }

  function report(final) {
    results.final = !!final;
    results.reportedAt = new Date().toISOString();
    // text/plain avoids a CORS preflight.
    return fetch(serverBase() + "/report", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(results)
    }).then(function (r) {
      set("report POST", r.ok, "HTTP " + r.status + (final ? " (final)" : ""));
    }).catch(function (e) {
      set("report POST", false, String(e));
    });
  }

  // ---------- environment ----------
  function envChecks() {
    var dims = window.innerWidth + "x" + window.innerHeight + " @" + window.devicePixelRatio +
      "x  screen " + screen.width + "x" + screen.height;
    document.getElementById("dims").textContent = dims;
    results.env = {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      screen: [screen.width, screen.height],
      href: location.href,
      origin: location.origin,
      userAgent: navigator.userAgent,
      isPreview: typeof iCUE !== "undefined" ? iCUE.isPreview : "no iCUE global",
      fpsLimit: typeof iCUE !== "undefined" ? iCUE.fpsLimit : null,
      language: typeof iCUE !== "undefined" ? iCUE.iCUELanguage : null,
      deviceId: typeof device !== "undefined" ? device.deviceId : null,
      serverUrlProperty: typeof window.serverUrl !== "undefined" ? window.serverUrl : "(undefined)",
      visibility: document.visibilityState
    };
    set("viewport", true, dims);
    set("origin", true, location.origin + "  " + location.protocol);
    set("isPreview", true, String(results.env.isPreview) + "  fpsLimit " + results.env.fpsLimit);
    set("deviceId", true, String(results.env.deviceId));

    try {
      localStorage.setItem("probe", "1");
      set("localStorage", localStorage.getItem("probe") === "1", "read/write");
    } catch (e) { set("localStorage", false, String(e)); }

    // Real animation frame rate
    var frames = 0, t0 = performance.now();
    function tick() {
      frames++;
      if (performance.now() - t0 < 3000) requestAnimationFrame(tick);
      else set("rAF fps", true, (frames / ((performance.now() - t0) / 1000)).toFixed(1));
    }
    requestAnimationFrame(tick);
  }

  // ---------- network ----------
  function fetchCheck(key, url) {
    set(key, null, url);
    return withTimeout(fetch(url, { cache: "no-store" }), 6000, "fetch")
      .then(function (r) { return r.text().then(function (t) { set(key, r.ok, "HTTP " + r.status + " " + t.slice(0, 60)); }); })
      .catch(function (e) { set(key, false, String(e)); });
  }

  function hostnameUrl() {
    return serverBase().replace(/\/\/[^:/]+/, "//my-server.internal");
  }

  function wsCheck() {
    var url = serverBase().replace(/^http/, "ws") + "/ws";
    set("WebSocket", null, url);
    return new Promise(function (resolve) {
      var done = false;
      function finish(ok, v) { if (!done) { done = true; set("WebSocket", ok, v); resolve(); } }
      try {
        var ws = new WebSocket(url);
        ws.onmessage = function (m) {
          ws.send("pong-from-widget");
          finish(true, "msg: " + String(m.data).slice(0, 50));
          setTimeout(function () { ws.close(); }, 500);
        };
        ws.onerror = function () { finish(false, "error event"); };
        ws.onclose = function (e) { finish(false, "closed code " + e.code); };
        setTimeout(function () { finish(false, "no message in 6s"); }, 6000);
      } catch (e) { finish(false, String(e)); }
    });
  }

  function sseCheck() {
    var url = serverBase() + "/sse";
    set("EventSource", null, url);
    return new Promise(function (resolve) {
      var done = false;
      function finish(ok, v) { if (!done) { done = true; set("EventSource", ok, v); resolve(); } }
      try {
        var es = new EventSource(url);
        es.onmessage = function (m) { finish(true, "msg: " + String(m.data).slice(0, 50)); es.close(); };
        es.onerror = function () { finish(false, "error event"); es.close(); };
        setTimeout(function () { finish(false, "no message in 6s"); es.close(); }, 6000);
      } catch (e) { finish(false, String(e)); }
    });
  }

  // ---------- remote code loading ----------
  function remoteScriptCheck() {
    var url = serverBase() + "/remote.js?i=" + instance;
    set("remote <script>", null, url);
    return new Promise(function (resolve) {
      var done = false;
      function finish(ok, v) { if (!done) { done = true; set("remote <script>", ok, v); resolve(); } }
      window.__probeRemoteReady = function (info) {
        results.remoteScript = info;
        finish(true, "ran; plugins=" + info.sawPlugins + " sensors=" + info.sawSensors);
      };
      var s = document.createElement("script");
      s.src = url;
      s.onerror = function () { finish(false, "script onerror (blocked or unreachable)"); };
      document.body.appendChild(s);
      setTimeout(function () { finish(false, "did not run in 6s"); }, 6000);
    });
  }

  function remoteModuleCheck() {
    var url = serverBase() + "/remote.mjs?i=" + instance;
    set("remote import()", null, url);
    try {
      return withTimeout(import(url), 6000, "import")
        .then(function (mod) {
          var info = mod.probe();
          results.remoteModule = info;
          set("remote import()", true, "ran; plugins=" + info.sawPlugins);
        })
        .catch(function (e) { set("remote import()", false, String(e)); });
    } catch (e) {
      set("remote import()", false, String(e));
      return Promise.resolve();
    }
  }

  function iframeCheck(sensorSample) {
    var url = serverBase() + "/frame.html?i=" + instance;
    set("iframe", null, url);
    return new Promise(function (resolve) {
      var done = false;
      function finish(ok, v) { if (!done) { done = true; set("iframe", ok, v); resolve(); } }
      var frame = document.createElement("iframe");
      window.addEventListener("message", function (e) {
        var d = e.data || {};
        if (d.type === "frame-hello") {
          results.iframeHello = d;
          frame.contentWindow.postMessage({ type: "sensor-relay", sample: sensorSample() }, "*");
        } else if (d.type === "frame-echo") {
          results.iframeEcho = d;
          finish(true, "loaded + postMessage round trip (" + e.origin + ")");
        }
      });
      frame.onload = function () {
        setTimeout(function () { finish(false, "onload fired but no postMessage in 4s"); }, 4000);
      };
      frame.src = url;
      document.getElementById("frameBox").appendChild(frame);
      setTimeout(function () { finish(false, "nothing in 8s"); }, 8000);
    });
  }

  // ---------- video ----------
  function videoChecks() {
    var box = document.getElementById("videos");
    results.video = {};
    return Promise.all(VIDEO_FORMATS.map(function (f) {
      var key = "video " + f.key;
      var v = document.createElement("video");
      var can = v.canPlayType(f.mime) || "no";
      set(key, null, "canPlayType=" + can);
      var wrap = document.createElement("div");
      wrap.className = "vbox";
      wrap.innerHTML = '<div class="cap">' + f.key + "</div>";
      v.muted = true;
      v.loop = true;
      v.autoplay = true;
      v.playsInline = true;
      v.setAttribute("muted", "");
      v.src = serverBase() + "/videos/" + f.file;
      wrap.appendChild(v);
      box.appendChild(wrap);
      return new Promise(function (resolve) {
        var done = false;
        function finish(ok, v2) {
          if (done) return;
          done = true;
          results.video[f.key] = { canPlayType: can, ok: ok, detail: v2 };
          set(key, ok, "canPlayType=" + can + "  " + v2);
          resolve();
        }
        v.addEventListener("playing", function () {
          // Confirm frames actually advance.
          var t = v.currentTime;
          setTimeout(function () {
            finish(v.currentTime > t, "playing, " + v.videoWidth + "x" + v.videoHeight + " t=" + v.currentTime.toFixed(1));
          }, 1500);
        });
        v.addEventListener("error", function () {
          finish(false, "error code " + (v.error ? v.error.code + " " + (v.error.message || "") : "?"));
        });
        var p = v.play();
        if (p && p.catch) p.catch(function (e) { finish(false, "play() rejected: " + e.name); });
        setTimeout(function () { finish(false, "not playing after 10s, readyState=" + v.readyState); }, 10000);
      });
    }));
  }

  // ---------- sensors ----------
  var sensorApi = null;
  var latestSensors = {};

  function makeSensorApi(plugin) {
    var pending = {};
    var seq = 0;
    var useNumericIds = false;
    plugin.asyncResponse.connect(function (id, value) {
      var cb = pending[String(id)];
      if (cb) { delete pending[String(id)]; cb(value); }
    });
    function call(method, args, ms) {
      seq++;
      var id = useNumericIds ? seq : "p" + seq;
      return withTimeout(new Promise(function (resolve) {
        pending[String(id)] = resolve;
        plugin[method].apply(plugin, [id].concat(args || []));
      }), ms || 4000, method);
    }
    return {
      call: call,
      setNumeric: function () { useNumericIds = true; },
      plugin: plugin
    };
  }

  function parseList(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === "string") { try { var p = JSON.parse(v); if (Array.isArray(p)) return p; } catch (e) { /* fall through */ } return v.split(","); }
    return [];
  }

  function sensorChecks() {
    set("sensor plugin", null, "waiting");
    return new Promise(function (resolve) {
      function ready() {
        var plugin = window.plugins && window.plugins.Sensorsdataprovider;
        if (!plugin) { set("sensor plugin", false, "window.plugins.Sensorsdataprovider missing"); resolve(); return; }
        set("sensor plugin", true, "initialized");
        sensorApi = makeSensorApi(plugin);
        var changes = 0;
        plugin.sensorValueChanged.connect(function (id, value) {
          changes++;
          latestSensors[id] = value;
        });
        sensorApi.call("getAllSensorIds")
          .catch(function () { sensorApi.setNumeric(); return sensorApi.call("getAllSensorIds"); })
          .then(function (raw) {
            var ids = parseList(raw);
            set("sensor ids", ids.length > 0, ids.length + " sensors");
            return Promise.all(ids.map(function (id) {
              function g(m) { return sensorApi.call(m, [id]).catch(function (e) { return "ERR " + e.message; }); }
              return Promise.all([g("getSensorName"), g("getSensorDeviceName"), g("getSensorType"),
                g("getSensorKind"), g("getSensorValue"), g("getSensorUnits")])
                .then(function (r) {
                  return { id: id, name: r[0], device: r[1], type: r[2], kind: r[3], value: r[4], units: r[5] };
                });
            }));
          })
          .then(function (list) {
            results.sensors = list;
            var coolant = list.filter(function (s) { return /coolant|liquid|water/i.test(String(s.name) + " " + String(s.kind)); });
            var pump = list.filter(function (s) { return /pump/i.test(String(s.type) + " " + String(s.kind) + " " + String(s.name)); });
            set("coolant sensor", coolant.length > 0, coolant.map(function (s) { return s.name + "=" + s.value + s.units; }).join("; ") || "none matched");
            set("pump sensor", pump.length > 0, pump.map(function (s) { return s.name + "=" + s.value + s.units; }).join("; ") || "none matched");
            var el = document.getElementById("sensors");
            el.innerHTML = list.map(function (s) {
              return "<div>" + esc(s.device + " / " + s.name + " [" + s.type + "/" + s.kind + "] " + s.value + " " + s.units) + "</div>";
            }).join("");
            setTimeout(function () {
              results.sensorChangesIn10s = changes;
              set("sensor updates", changes > 0, changes + " change events in 10s");
              resolve();
            }, 10000);
          })
          .catch(function (e) { set("sensor ids", false, String(e)); resolve(); });
      }
      if (typeof pluginSensorsdataprovider_initialized !== "undefined" && pluginSensorsdataprovider_initialized) ready();
      else {
        window.pluginSensorsdataproviderEvents = { onInitialized: ready };
        setTimeout(function () {
          if (!sensorApi) { set("sensor plugin", false, "onInitialized never fired in 10s"); resolve(); }
        }, 10000);
      }
    });
  }

  function sensorSample() {
    var keys = Object.keys(latestSensors).slice(0, 5);
    var out = {};
    keys.forEach(function (k) { out[k] = latestSensors[k]; });
    return out;
  }

  // ---------- run ----------
  function run(reason) {
    if (started) return;
    started = true;
    results.startReason = reason;
    status("running (" + reason + ")");
    envChecks();
    var sensorsDone = sensorChecks();
    fetchCheck("fetch by IP", serverBase() + "/ping")
      .then(function () { return report(false); })
      .then(function () { return fetchCheck("fetch by hostname", hostnameUrl() + "/ping"); })
      .then(function () { return fetchCheck("fetch open-meteo", "https://api.open-meteo.com/v1/forecast?latitude=40.7&longitude=-74&current=temperature_2m"); })
      .then(wsCheck)
      .then(sseCheck)
      .then(remoteScriptCheck)
      .then(remoteModuleCheck)
      .then(function () { return iframeCheck(sensorSample); })
      .then(videoChecks)
      .then(function () { return sensorsDone; })
      .then(function () {
        status("done " + new Date().toLocaleTimeString());
        return report(true);
      });
  }

  window.icueEvents = {
    onICUEInitialized: function () { run("onICUEInitialized"); },
    onDataUpdated: function () { results.dataUpdatedCount = (results.dataUpdatedCount || 0) + 1; }
  };
  if (typeof iCUE_initialized !== "undefined" && iCUE_initialized) run("iCUE_initialized");
  // Fallback so the probe still runs (e.g. in a desktop browser) if iCUE never signals.
  setTimeout(function () { run("fallback timer"); }, 3000);
})();
