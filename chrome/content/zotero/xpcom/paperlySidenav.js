/*
	***** BEGIN LICENSE BLOCK *****
	
	This file is part of Paperly, a fork of Zotero.
	
	Zotero is free software: you can redistribute it and/or modify
	it under the terms of the GNU Affero General Public License as published by
	the Free Software Foundation, either version 3 of the License, or
	(at your option) any later version.
	
	Zotero is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
	GNU Affero General Public License for more details.
	
	You should have received a copy of the GNU Affero General Public License
	along with Zotero.  If not, see <http://www.gnu.org/licenses/>.
	
	***** END LICENSE BLOCK *****
*/

// The sidenav -- the column of icons that scrolls the item pane and switches
// its sections -- is a child of the pane it drives: of <item-pane> in the
// library tab, of #zotero-context-pane in a reader tab. In both cases it sits
// at that pane's inner edge, which is where Paperly AI's panel begins.
//
// The panel is a sibling of #tabs-deck (the plugin's webAIColumn), so the row
// reads: paper | pane | sidenav | handle | AI panel. The handle is 5px wide
// and transparent, and pressed against a column of buttons with tooltips it is
// close to impossible to grab -- which is what this file is here to fix.
//
// Both sidenavs move out to that same row, past the AI panel, so the only
// thing between the pane and the panel is the handle.
//
// Only the position changes. Every link between a sidenav and the pane it
// drives is an object reference -- `itemDetails.sidenav`, `sidenav.container`
// (itemPaneContainerBase.mjs) -- assigned once and never re-derived from the
// tree, so the node can be moved with all of it intact. Exactly two things
// read the tree, and both are handled:
//
//   - ZoteroContextPane.update() re-appends the reader sidenav to
//     #zotero-context-pane whenever it finds it somewhere else, on every tab
//     select and every window resize. That call asks hostFor() instead.
//   - The library sidenav used to be hidden along with the whole tab deck when
//     a reader tab was selected. Out here nothing hides it, so apply() does.
//
// Stacked layout is left alone: there the sidenav is a horizontal bar under
// the pane rather than a column beside it, so it is not between anything, and
// Zotero moves it into #zotero-context-pane-inner itself.
//
// extensions.zotero.paperly.sidenavOutside turns this off and puts both
// sidenavs back where Zotero keeps them, without a restart.
Zotero.PaperlySidenav = new function () {
	const PREF = 'paperly.sidenavOutside';
	// On the root element, so the stylesheet can undo the width the panes
	// reserve for a sidenav that is no longer inside them.
	const OUTSIDE_ATTR = 'paperly-sidenav-outside';
	const LIBRARY_SIDENAV_ID = 'zotero-view-item-sidenav';
	const READER_SIDENAV_ID = 'zotero-context-pane-sidenav';
	const ITEM_PANE_ID = 'zotero-item-pane';
	const DECK_ID = 'tabs-deck';
	
	// Per window: a second main window must not clear the first one's observers.
	var _registrations = new WeakMap();
	
	/**
	 * @param {Window} win - A main window, after ZoteroContextPane.init()
	 */
	this.init = function (win) {
		if (_registrations.has(win)) {
			return;
		}
		
		var registration = {
			prefObservers: [
				Zotero.Prefs.registerObserver(PREF, () => this.apply(win)),
				// Both the View menu and the automatic switch in a narrow window
				// go through this pref (ZoteroPane.updateLayoutConstraints).
				Zotero.Prefs.registerObserver('layout', () => this.apply(win))
			],
			notifierID: Zotero.Notifier.registerObserver(
				{
					notify: (event, type) => {
						if (event == 'select' && type == 'tab' && !win.closed) {
							this.apply(win);
						}
					}
				},
				['tab'],
				'paperlySidenav'
			)
		};
		_registrations.set(win, registration);
		win.addEventListener('unload', () => this.destroy(win), { once: true });
		
		this.apply(win);
	};
	
	this.destroy = function (win) {
		var registration = _registrations.get(win);
		if (!registration) {
			return;
		}
		_registrations.delete(win);
		
		for (let symbol of registration.prefObservers) {
			try {
				Zotero.Prefs.unregisterObserver(symbol);
			}
			catch (e) {
				Zotero.logError(e);
			}
		}
		try {
			Zotero.Notifier.unregisterObserver(registration.notifierID);
		}
		catch (e) {
			Zotero.logError(e);
		}
	};
	
	/**
	 * @return {Boolean} Whether the sidenavs belong outside the panes right now
	 */
	this.enabled = function () {
		return !!Zotero.Prefs.get(PREF) && Zotero.Prefs.get('layout') != 'stacked';
	};
	
	/**
	 * Where a sidenav belongs right now. ZoteroContextPane.update() asks this
	 * before putting the reader sidenav back.
	 *
	 * @param {Element} sidenav
	 * @param {Element} defaultHost - Where Zotero would put it
	 * @return {Element}
	 */
	this.hostFor = function (sidenav, defaultHost) {
		if (!this.enabled()) {
			return defaultHost;
		}
		return _row(sidenav.ownerDocument) || defaultHost;
	};
	
	/**
	 * Put both sidenavs where they belong for the current pref, layout and tab.
	 * Safe to call at any time and as often as needed: it moves a node only
	 * when that node is somewhere else.
	 *
	 * @param {Window} win
	 */
	this.apply = function (win) {
		var doc = win.document;
		var row = _row(doc);
		if (!row) {
			return;
		}
		var enabled = this.enabled();
		doc.documentElement.toggleAttribute(OUTSIDE_ATTR, enabled);
		
		var library = doc.getElementById(LIBRARY_SIDENAV_ID);
		if (library) {
			_moveTo(library, enabled ? row : doc.getElementById(ITEM_PANE_ID));
			// Inside the deck this went away with the rest of the library tab.
			library.hidden = enabled && win.Zotero_Tabs
				&& win.Zotero_Tabs.selectedType != 'library';
		}
		
		// The reader sidenav is placed by ZoteroContextPane, which calls
		// hostFor(). Asking it to run is what moves that one, in both
		// directions, and keeps its stacked/standard classes right.
		try {
			win.ZoteroContextPane?.update();
		}
		catch (e) {
			Zotero.logError(e);
		}
		this.syncReaderSidenav(win);
	};
	
	/**
	 * Hide the reader sidenav exactly when the pane it drives is collapsed.
	 *
	 * Inside #zotero-context-pane this came free: a collapsed pane carries
	 * [collapsed], and Gecko's UA sheet makes that `visibility: collapse`,
	 * which took the sidenav down with it. That is what moves the toggle
	 * button into the reader's own toolbar. Out here nothing covers it, so
	 * this keeps that behaviour rather than leaving two toggles on screen.
	 *
	 * @param {Window} win
	 */
	this.syncReaderSidenav = function (win) {
		var sidenav = win.document.getElementById(READER_SIDENAV_ID);
		if (!sidenav) {
			return;
		}
		if (win.Zotero_Tabs && win.Zotero_Tabs.selectedType == 'library') {
			sidenav.hidden = true;
			return;
		}
		sidenav.hidden = this.enabled() ? !!win.ZoteroContextPane?.collapsed : false;
	};
	
	/**
	 * The row that holds the tab deck, the context pane and -- appended by the
	 * plugin -- the AI panel. Everything in it is laid out side by side.
	 */
	function _row(doc) {
		return doc.getElementById(DECK_ID)?.parentElement || null;
	}
	
	function _moveTo(sidenav, host) {
		if (!host || sidenav.parentElement == host) {
			return;
		}
		host.append(sidenav);
		// Zotero re-renders after every move of its own; the buttons are built
		// from the container's panes and go stale otherwise.
		sidenav.render?.();
	}
}();
