// Loaded by the widget as a classic <script> from the server.
// If this runs inside the widget's own context it should see window.plugins directly.
(function () {
  var plugins = typeof window.plugins !== "undefined" && window.plugins;
  var info = {
    loaded: true,
    sawPlugins: !!plugins,
    sawSensors: !!(plugins && plugins.Sensorsdataprovider),
    sawIcue: typeof window.iCUE !== "undefined",
    origin: location.origin
  };
  if (typeof window.__probeRemoteReady === "function") window.__probeRemoteReady(info);
})();
