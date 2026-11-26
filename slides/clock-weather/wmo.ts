// WMO weather interpretation codes used by Open-Meteo -> a short label and a glyph.
const TABLE: [number[], string, string][] = [
  [[0], 'Clear', '☀'],
  [[1], 'Mostly clear', '🌤'],
  [[2], 'Partly cloudy', '⛅'],
  [[3], 'Overcast', '☁'],
  [[45, 48], 'Fog', '🌫'],
  [[51, 53, 55, 56, 57], 'Drizzle', '🌦'],
  [[61, 63, 65, 66, 67], 'Rain', '🌧'],
  [[71, 73, 75, 77], 'Snow', '🌨'],
  [[80, 81, 82], 'Showers', '🌦'],
  [[85, 86], 'Snow showers', '🌨'],
  [[95, 96, 99], 'Thunderstorm', '⛈'],
];

export function describeWmo(code: number): { label: string; glyph: string } {
  const row = TABLE.find(([codes]) => codes.includes(code));
  return row ? { label: row[1], glyph: row[2] } : { label: 'Unknown', glyph: '·' };
}
