// A page inside another app's frame can hand its reply to that app (the host) instead of the clipboard. The contract is four messages
// over window.postMessage, documented in docs/host-reply.md:
//   page → host  { type: 'am:ready', version }             the page runs; sent once per load
//   host → page  { type: 'am:accept-reply', label? }       the host takes replies; label is the button text, shown as plain text
//   page → host  { type: 'am:reply', id, title, markdown } the reader sent the reply
//   host → page  { type: 'am:result', id, ok }             whether the host has it
// The page does not know who the host is or what it does with a reply. Without an accept-reply message, Reply copies as always.
// This runs in the reply script's scope (src/runtime/compose.js). onAccept runs each time the host accepts; send resolves to true
// only when the host confirms the reply.
const HOST_VERSION = 1;
// A host that does not answer in this time counts as a failure, and the page copies the reply instead.
const HOST_WAIT_MS = 10000;

function connectHost(onAccept) {
  const host = { accepts: false, label: '', send: async () => false };
  if (window.parent === window) return host;
  // A sandboxed page has an opaque origin and cannot know the host's origin, so messages name no target origin ('*') and the page
  // checks the sending window instead.
  const post = (message) => window.parent.postMessage(message, '*');
  const waiting = new Map();
  let lastId = 0;
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    if (e.data?.type === 'am:accept-reply') {
      host.accepts = true;
      host.label = typeof e.data.label === 'string' ? e.data.label.trim() : '';
      onAccept();
    } else if (e.data?.type === 'am:result') {
      waiting.get(e.data.id)?.(e.data.ok === true);
    }
  });
  host.send = ({ title, markdown }) => new Promise((resolve) => {
    const id = ++lastId;
    const settle = (ok) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(ok);
    };
    const timer = setTimeout(settle, HOST_WAIT_MS, false);
    waiting.set(id, settle);
    post({ type: 'am:reply', id, title, markdown });
  });
  post({ type: 'am:ready', version: HOST_VERSION });
  return host;
}
