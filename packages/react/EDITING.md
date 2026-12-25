# Editing on the page: what the page and the window say to each other

Somebody presses a text on a site that uses `@locodeck/react`. The page opens a window of the locodeck instance and tells it which string was pressed. The person signs in there, sees which site asks, and changes the text. The window saves it and tells the page the new one.

The page's side is in `src/editing.ts` and tested in `test/react-package.test.mjs`. This file is the contract for the other side.

## The messages

All of them go through `postMessage`, as plain objects. `version` is 1.

1. The page opens `<instance>/edit` with `window.open`, as a window without a name. `<instance>` is `https://locodeck.app`, or what the site gives as `editing`. The address carries no data.
2. The window says that it listens. It does so on each load of `/edit`, whether somebody is signed in or not. It does not know yet who opened it, so the target is `*`, and nothing else is in there.

   ```js
   opener.postMessage({ locodeck: "ready", version: 1 }, "*");
   ```

3. The page answers with the last press, to the exact origin of the instance. It sends the same message again after each `ready`, and a new one when another text is pressed while the window is open.

   ```js
   {
     locodeck: "edit",
     version: 1,
     project: "https://cdn.locodeck.app/p/6Jk…", // the address the strings come from
     language: "vi",                              // what the page shows
     languages: ["vi", "en"],                     // where it looks for a text, in this order
     strings: [
       { namespace: "default", key: "pay_button", language: "vi", where: "text", seen: true },
       { namespace: "default", key: "form.pay", language: "vi", where: "text", seen: false },
     ],
   }
   ```

   `strings` are the ones that the press can mean, the likely one first, 20 for each text at most. `language` in there is the one the text was found in: `en` with a page in `vi` means that the Vietnamese one is missing. `where` is `text` or the attribute, such as `placeholder`. `seen` says that the page knows it shows this string. Without it, the string only has the same words.
4. The window says that it got the message, to the origin that sent it. Without this within 700 ms, the page takes the window for lost and opens a new one.

   ```js
   { locodeck: "got", version: 1 }
   ```

5. After saving, the window says what the text is now, to the origin that asked.

   ```js
   { locodeck: "changed", version: 1, namespace: "default", key: "pay_button", language: "vi", text: "Trả {amount}" }
   ```

   `text` is the whole message as it is stored. An empty one means that the language has none any more. One message for each language that was changed.

The page never says what a text looked like on the screen. The values in it, such as a name or a balance, belong to the person who looks at the page.

## What the page checks

- It listens only after it opened a window. A message counts when `event.source` is that window and `event.origin` is the origin of the instance. So nothing gets in from a frame, from another tab, from the page that opened this one, or from the same window after it went to another site.
- It sends to the exact origin of the instance. A window that went elsewhere hears nothing.
- It takes `changed` only for a string that was pressed since the page was loaded, and only in a language that the page looks in. All four fields have to be strings. Anything else is dropped without an answer.
- The text shows as text. Tags in it become elements only where the app itself names them, and a message that is broken shows its words.
- It holds no token and stores nothing of this. The new text is there until the address has something newer, or until the page is loaded again.
- The window has no name, because a frame in the page could send a window with one to an address of its own.

## What the window has to check

Think of a page that wants to use the person's sign-in. It can open `/edit`, send any message, and send the window elsewhere at any time. It cannot read it.

- No frames: `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`.
- `event.source` is `window.opener`, and it stays the same one. `event.origin` is the site that asks. It comes from the browser, so the message has no field for it. Refuse `null` and everything but `https:`, with `http:` for `localhost` and `127.0.0.1`.
- Show the origin, large, for as long as the window is open. When a message comes from another origin than the one before, start over.
- `project` is a key to look up, and never an address to fetch. Take it only when it is the address of a delivery of this instance that is still valid.
- The project should have a list of the sites that use it. For a site that is not on it, say so before anything of the project shows, and let the person decide with a press. Whoever may manage the project can add the site there.
- The person's own rights decide: the project, the language and the namespace, on the server, as with any other edit. The page adds none. Say what is missing in the window, never to the page.
- Read the texts from the project. The page sends none, and one that is in the message is to be ignored. So a page can choose which string shows and never what is saved.
- Save only what the person typed in this window, and only with their press on Save. Keep Save off until the text differs. A page can place the window under a double click, so ignore presses in the first 500 ms after the window opened or got the focus.
- When a new press comes in while something is typed and not saved, ask first.
- Answer the exact origin that asked, never `*`, and only with strings that it named.
- Send `changed` only for a text that the delivery shows to everybody. When it waits for a review, or its tag is not in the delivery, say so in the window and send nothing: the page would learn a text that is not public.
- Never tell the page who the person is, whether they are signed in, whether the project or the key exists, or that something was refused.

## Windows, sign-in and headers

- `/edit` must not send `Cross-Origin-Opener-Policy: same-origin`, nor `same-origin-allow-popups`. Either one cuts the window off from the page. `unsafe-none`, which is what no header means, works.
- A sign-in at Google or GitHub that takes place in this window can cut it off as well, when a page on the way sends such a header. `window.opener` is `null` then. Let the person sign in in a window of its own, or say: "You are signed in. Press the text again." The next press opens a new window, which finds the session.
- Without an `opener` from the start, the site itself sends that header. Say: "This site keeps its windows apart", with a link to the README.
- On a phone the window is a tab. After saving, offer a button that closes it with `window.close()`.

## What the address of the strings has to do

- `<language>.json` for the default namespace and `<namespace>/<language>.json` for the others, nested or flat. Names are in the address as `encodeURIComponent` writes them.
- Keep `<language>.json` when a project gets a second namespace. The package also looks at `default/<language>.json` when the first one is not there, which costs a request each time.
- `access-control-allow-origin: *` on every answer, also on a 404 and a 304. Without it a browser cannot tell a language that is missing from a network that is down.
- An `ETag`, and a 304 for the same one. The package lets the browser ask, so that no request needs a preflight. `getT` sends `if-none-match` itself.
- `index.json` with the files by their names. The page reads it when somebody edits, to find the strings of namespaces that only a server used:

  ```json
  { "version": 12, "published_at": "2026-12-24T13:00:00Z", "languages": ["en", "vi"], "files": { "vi.json": "<hash>", "checkout/vi.json": "<hash>" } }
  ```

- A new text may take a moment to get there. The page that it was changed on shows it meanwhile.
