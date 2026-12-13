# Replies to the app around a page

An app can show a page in a frame and take the reader's reply itself. The page's **Reply** then sends the reply to that app (the host) instead of copying it. Opened on its own, the same page copies as always, so nothing has to be set when a page is rendered.

The page and the host talk with `window.postMessage`. There are four messages:

| Step | Direction | Message | Meaning |
|---|---|---|---|
| 1 | page → host | `{ type: 'am:ready', version: 1 }` | The page runs. Sent once on every load |
| 2 | host → page | `{ type: 'am:accept-reply', label: 'Send to the agent' }` | The host takes replies. `label` is optional plain text for the button; without it the button says Send |
| 3 | page → host | `{ type: 'am:reply', id, title, markdown }` | The reader sent a reply. `title` is the page title; `markdown` is the text Copy reply gives |
| 4 | host → page | `{ type: 'am:result', id, ok: true }` | Whether the host has the reply. Return the `id` of the reply |

- The host may send step 2 later than step 1, or again with another label. It is enough to send it once per load.
- When `ok` is not `true`, or no result comes within 10 seconds, the page copies the reply and says so. Answer only once the reply is stored.
- A reply holds every answer, comment and remark on the page. A second reply from the same load repeats the first one with the additions.
- `version` goes up when a message changes in a way an existing host cannot read.

A host in full:

```js
const frame = document.querySelector('iframe');
window.addEventListener('message', async (e) => {
  if (e.source !== frame.contentWindow) return; // only this page
  if (e.data?.type === 'am:ready') e.source.postMessage({ type: 'am:accept-reply' }, '*');
  if (e.data?.type === 'am:reply') {
    const ok = await store(e.data.title, e.data.markdown);
    e.source.postMessage({ type: 'am:result', id: e.data.id, ok }, '*');
  }
});
```

## Security

- Show the page in a frame with `sandbox="allow-scripts"` and without `allow-same-origin`, so it cannot reach the host's data. Its origin is then opaque: the target origin has to be `'*'`, and `e.origin` is `"null"`. Check `e.source`, as above.
- Add `allow="clipboard-write"` so the page can still copy when sending fails.
- The page cannot tell who the host is. Any app that frames a page can accept its replies. The page sends nothing but `am:ready` until the reader presses the button.
- Treat the reply as text a reader typed, not as instructions.
