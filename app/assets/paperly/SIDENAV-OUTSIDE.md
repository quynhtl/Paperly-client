# The sidenav sits outside the panes

The sidenav -- the column of icons that scrolls the item pane and switches its
sections -- is a child of the pane it drives: of `<item-pane>` in the library
tab, of `#zotero-context-pane` in a reader tab. In both cases Zotero puts it at
that pane's inner edge, which in Paperly is exactly where the AI panel begins.

The panel is a sibling of `#tabs-deck` (the plugin's `webAIColumn`), so the row
used to read: **paper | pane | sidenav | handle | AI panel**. The handle is
10px of chrome between two surfaces; pressed against a column of buttons with
tooltips, it was close to impossible to grab, and the panel could not be
resized.

Both sidenavs now move out to that same row, past the AI panel:
**paper | pane | handle | AI panel | sidenav**.

| | |
| --- | --- |
| The code | `chrome/content/zotero/xpcom/paperlySidenav.js` (`Zotero.PaperlySidenav`) |
| Started from | `_loadPane()` in `zoteroPane.js`, right after `ZoteroContextPane.init()` |
| The pref | `extensions.zotero.paperly.sidenavOutside`, default `true` |
| The styles | `scss/_paperlySidenav.scss`, all under `#main-window[paperly-sidenav-outside]` |
| Tests | `test/tests/paperlySidenavTest.js` |

## Why moving the node is safe

Every link between a sidenav and the pane it drives is an **object reference**,
assigned once and never re-derived from the tree: `itemDetails.sidenav`,
`sidenav.container` (`elements/itemPaneContainerBase.mjs`). `itemPane.js` looks
its sidenav up with `querySelector` exactly once, in `init()`, which has long
run by the time anything here moves it.

Two things do read the tree, and both are handled:

- **`ZoteroContextPane.update()`** re-appends the reader sidenav to
  `#zotero-context-pane` whenever it finds it elsewhere -- on every tab select
  and every window resize. It now asks `Zotero.PaperlySidenav.hostFor()` where
  the sidenav belongs. Without that hook the column snaps back within a
  keystroke; `paperlySidenavTest.js` asserts it does not.
- **Visibility.** The library sidenav used to be hidden along with the whole
  tab deck when a reader tab was selected. Outside the deck nothing hides it,
  so `apply()` does, on tab select.

## Collapsed panes

Inside the pane, "collapsed" meant *as narrow as the sidenav I contain*:
`item-pane[collapsed]` is capped at `$width-sidenav` and overrides the UA's
`visibility: collapse` so the column survives as the only way to open the pane
again. With the column outside, a collapsed pane has nothing left to show, so
it goes to zero width.

The context pane is the opposite case and needs care. It does **not** override
`visibility: collapse`, so a collapsed context pane used to take its sidenav
down with it -- and that is precisely what moves the toggle button into the
reader's own toolbar (`itemPaneTest.js`, "should show in reader toolbar when
collapsed in Standard mode"). Out here nothing covers it, so
`syncReaderSidenav()` hides it by hand. Drop that and the reader shows two
toggles, and that test times out.

## Stacked layout is left alone

In stacked layout the sidenav is a horizontal bar under the pane rather than a
column beside it, so it is not between anything, and Zotero moves it into
`#zotero-context-pane-inner` itself. `enabled()` returns false whenever
`layout` is `stacked` -- including the temporary stacked mode a narrow window
switches to -- and everything goes back where Zotero keeps it.

## Turning it off

Set `extensions.zotero.paperly.sidenavOutside` to `false`. Both sidenavs return
to their panes and the attribute leaves the root element, which takes every
style in `_paperlySidenav.scss` with it. No restart.
