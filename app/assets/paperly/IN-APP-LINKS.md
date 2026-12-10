# A paper with no file is read inside Paperly

A library item with no file attachment used to leave the app: opening it fell
through to the item's `url` field, then its DOI, then a linked-URL attachment,
and handed whatever it found to the system browser. Everything after that --
signing in to a site, clicking through to the PDF, saving the file somewhere --
happened where Paperly could not see it, and the item stayed empty.

Now that link opens in Paperly's own window, and a PDF loaded in that window is
attached to the item it was opened for.

| | |
| --- | --- |
| The code | `chrome/content/zotero/xpcom/paperlyInApp.js` (`Zotero.PaperlyInApp`) |
| The window | `Zotero.openInViewer()` → `chrome/content/zotero/standalone/basicViewer.xhtml` |
| The pref | `extensions.zotero.paperly.openLinksInApp`, default `true` |
| The way out | *Open Link in Browser* in the item context menu |
| Strings | `paperly-item-menu-open-in-browser`, `paperly-in-app-pdf-*` in `chrome/locale/en-US/zotero/zotero.ftl` |

## It is narrower than "every link in the app"

Only an **item's own link** is taken in-app. Two call sites in
`zoteroPane.js` changed:

- `viewItems()` -- the url/DOI/attachment-link fallback taken when a regular
  item has no file to open.
- `viewAttachment()` -- a linked-URL attachment (`LINK_MODE_LINKED_URL`). A PDF
  caught there is attached to the attachment's **parent** item; a top-level
  linked URL opens in-app with nothing to attach to.

`ZoteroPane.loadURI()` itself was left alone, so everything else that calls it
still opens the system browser: the support and forum URLs, joining a group,
the start page, *View Online* in the locate menu (which has its own
`ViewOptions.online`), and `chrome:`/`resource:`/`zotero:` URIs, which never
went to the browser in the first place. Only `http(s)` is taken in-app;
`file:`, `mailto:` and anything else falls through to `loadURI()` unchanged.

With the pref off, both call sites behave exactly as they did before.

## Catching the PDF

**Paperly's Gecko has pdf.js removed** -- `omni.ja` keeps only
`modules/pdfjs.sys.mjs`, there is no `resource://pdf.js/`. So a PDF URL in the
in-app window is never rendered as a page; it arrives as a download. That is
what makes this work at all: the file can be caught and attached, and the real
reader opens it afterwards.

While the window is open, `Zotero.PaperlyInApp.watchForPDF()` registers an
`application/pdf` handler with `Zotero.MIMETypeHandler` (with
`ignoreContentDisposition`, so a file the site means to force-download reaches
it too). Three things about *when* and *what* it claims were each found by
running it, not by reading it:

- **The handler goes up before anything is awaited.** The window's very first
  navigation can already be the PDF -- an item whose link *is* one,
  `openreview.net/pdf?id=...` or `arxiv.org/pdf/...` -- and basicViewer.js
  starts that navigation from the window's own load handler. Registering after
  the window loads misses exactly those items.
- **Until the window's `<browser>` is known, the handler claims the PDF that
  arrives.** There is nothing to compare a channel against yet, and the URL is
  no guide either: a PDF link redirects (`arxiv.org/pdf/2602.01869` answers
  from `.../2602.01869v3`). The only navigation the window has made is the one
  it was opened for. Once the `<browser>` is found, that is what decides, the
  way `Zotero.BrowserRequest._makePDFMIMETypeHandler()` does it, and a PDF
  loaded anywhere else in the app is untouched.
- **The window going away is not an `unload` listener.** Two unloads reach a
  listener on the window before it has shown anything, and neither means the
  window is closing: the initial `about:blank`'s, as basicViewer.xhtml replaces
  it -- and it is still `win.document` while it does, so comparing targets does
  not tell them apart -- and the page's own, because that `<browser>` is
  `remote="false"` and lets its content's events through. So an `unload` counts
  only once the `<browser>` has been found, and only for the chrome document
  that holds it. A window closed before that is caught by the wait for the
  `<browser>`, which gives up when the window is closed.

What it does with the file:

- saves it into a temporary storage directory and attaches it to the parent
  item with `Zotero.Attachments.createURLAttachmentFromTemporaryStorageDirectory()`,
  titled like a found full text (`attachment.fullText`, "Full Text PDF");
- **adds an attachment and nothing else**: no second regular item, no field of
  the item changed, no existing attachment touched, nothing deleted;
- skips the save when the item already has that PDF -- same URL (ignoring a
  `#fragment`) or same MD5 under another URL -- and says so;
- reports what happened in a progress window over the viewer, and logs
  failures through `Zotero.logError()`. A failure is reported rather than
  handed back to the browser as a download the user did not ask for.

A window that showed a page is left where it is: the user stays on the site,
and the PDF they clicked is in the item. A window that never got past
`about:blank` is closed, because the link was the file: leaving it open would
make a blank window the whole visible result of opening a paper.

### Why `mimeTypeHandler.js` changed

`Zotero.MIMETypeHandler` listened for `http-on-examine-response` only, so a
response served out of the HTTP cache never reached a handler at all. Measured
on 2026-12-10: the same PDF was attached on its first open and **downloaded to
the user's Downloads folder** on the second, for as long as the cache held it.
It now also observes `http-on-examine-cached-response` and
`http-on-examine-merged-response`. Which side of the cache a file arrives from
says nothing about whether the handler registered for its type wants it, and
the same hole was under `Zotero.BrowserRequest`'s own viewer download.

## The boundary (ADR-0010)

The user drives the window. Paperly keeps what the page hands it, and does no
more than that: no scripted solving of an anti-bot challenge, no reusing
cookies from the user's own browser, no stored site credentials. A site that
demands a login works because the user signs in themselves, in the window.

## Traps

**The in-app window is not a browser.** `basicViewer.xhtml` has File/Edit/View
menus, Save Page As, print, zoom and find, but no address bar, no tabs and no
back button beyond the page's own. It is enough to read a landing page and
click through to a file.

**A PDF that never reaches the handler lands in Downloads.** That is the
failure mode to watch for if any of this is changed: nothing errors, the item
simply stays empty and a file appears in the user's Downloads folder. Both bugs
above looked exactly like that.

**`Zotero.openInViewer()` reuses a window with the same URI.** Opening the same
item twice focuses the window that is already there; `watchForPDF()` notices
and repoints the existing watch at the item instead of registering a second
handler.

**The pref is read as "not false".** A profile whose prefs predate this ships
without the key and still gets the in-app window; only an explicit `false`
turns it off.
