// Loaded by the widget via dynamic import() from the server.
export function probe() {
  const plugins = typeof window.plugins !== "undefined" && window.plugins;
  return {
    loaded: true,
    sawPlugins: !!plugins,
    sawSensors: !!(plugins && plugins.Sensorsdataprovider),
    origin: location.origin,
  };
}
