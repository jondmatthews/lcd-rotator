// Who the server answers. There is no login (the LCD can't type a password), so this keeps websites open in a
// browser on the home network from reaching it. It doesn't keep out other people on that network.
import net from 'node:net';

const LOCAL_SUFFIXES = ['.local', '.internal', '.home.arpa'];
const NAME_RE = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;

/**
 * Is this request's Host header one of ours? A website can point its own name at a home address and so become
 * "same origin" with this server (DNS rebinding). It can't do that with an address, or with a name public DNS
 * doesn't have: a single word, or one under .local, .internal or .home.arpa. `extra` lists other names to answer.
 */
export function hostAllowed(host: string | undefined, extra: readonly string[]): boolean {
  if (!host) return false;
  const v6 = /^\[([^\]]+)\](:\d+)?$/.exec(host);
  if (v6) return net.isIPv6(v6[1]!);
  const name = host.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (net.isIPv4(name)) return true;
  if (!NAME_RE.test(name)) return false;
  return !name.includes('.') || LOCAL_SUFFIXES.some((s) => name.endsWith(s)) || extra.includes(name);
}

/**
 * May a page with this Origin read from the server? The widget (iCUE's browser sends "file://"), the control page
 * (same origin) and non-browser tools (no Origin). Not "null": any website can send that from a sandboxed iframe.
 * `allowNull` is for a WebSocket with a ticket (iCUE's browser sends "null" there), and for the smoke test, whose
 * desktop Chrome sends it for file:// pages.
 */
export function originAllowed(origin: string | undefined, host: string, allowNull: boolean): boolean {
  return origin === undefined || origin === 'file://' || origin === `http://${host}` || origin === `https://${host}`
    || (allowNull && origin === 'null');
}
