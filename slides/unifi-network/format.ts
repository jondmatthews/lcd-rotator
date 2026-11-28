// Shared by the Network slide's server and display parts (no Node imports here).

/** Bits per second as people say it: "800 kbps", "9.4 Mbps", "245 Mbps", "1.23 Gbps". */
export function formatRate(bps: number): string {
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gbps`;
  if (bps >= 1e6) { const m = bps / 1e6; return `${m < 10 ? m.toFixed(1) : Math.round(m)} Mbps`; }
  return `${Math.round(bps / 1e3)} kbps`;
}
