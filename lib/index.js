// dsh-token-speed host half.
//
// The plugin is entirely client-side: the pill reads the live assistant stream
// straight from the browser session controller, so the host entry only exists
// for the loader. It exports no service and does nothing on startup.
export const name = 'dsh-token-speed'

export const inject = []

export function apply() {
  // no host-side work: see lib/client.js
}
