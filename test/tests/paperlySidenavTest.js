"use strict";

describe("Paperly sidenav", function () {
	var win, doc, row, librarySidenav, readerSidenav, itemPane;

	before(async function () {
		win = await loadZoteroPane();
		doc = win.document;
		row = doc.getElementById('tabs-deck').parentElement;
		librarySidenav = doc.getElementById('zotero-view-item-sidenav');
		readerSidenav = doc.getElementById('zotero-context-pane-sidenav');
		itemPane = doc.getElementById('zotero-item-pane');
	});

	after(function () {
		win.Zotero_Tabs.closeAll();
		win.close();
	});

	// The global afterEach clears every pref, so each test sets its own.
	beforeEach(function () {
		Zotero.Prefs.set('layout', 'standard');
		Zotero.Prefs.set('paperly.sidenavOutside', true);
		Zotero.PaperlySidenav.apply(win);
	});

	it("should move the library sidenav out of the item pane", function () {
		assert.equal(librarySidenav.parentElement, row);
		assert.isTrue(doc.documentElement.hasAttribute('paperly-sidenav-outside'));
	});

	it("should keep the sidenav wired to the pane it drives", function () {
		// Every link between the two is an object reference assigned once
		// (itemPaneContainerBase.mjs), never re-derived from the tree. That is
		// the assumption the whole move rests on, so it is asserted directly.
		assert.equal(win.ZoteroPane.itemPane._sidenav, librarySidenav);
		assert.equal(librarySidenav.container, doc.getElementById('zotero-item-details'));
		assert.equal(doc.getElementById('zotero-item-details').sidenav, librarySidenav);
	});

	it("should put the sidenav back when the pref is turned off", function () {
		Zotero.Prefs.set('paperly.sidenavOutside', false);

		assert.equal(librarySidenav.parentElement, itemPane);
		assert.isFalse(doc.documentElement.hasAttribute('paperly-sidenav-outside'));
		assert.isFalse(librarySidenav.hidden);
	});

	it("should leave stacked layout to Zotero", function () {
		// Stacked turns the sidenav into a horizontal bar under the pane,
		// where it is not between anything.
		Zotero.Prefs.set('layout', 'stacked');
		assert.equal(librarySidenav.parentElement, itemPane);
		assert.isFalse(doc.documentElement.hasAttribute('paperly-sidenav-outside'));

		Zotero.Prefs.set('layout', 'standard');
		assert.equal(librarySidenav.parentElement, row);
	});

	it("should not reserve pane width for a sidenav that left", function () {
		let reserved = win.getComputedStyle(itemPane).minWidth;
		Zotero.Prefs.set('paperly.sidenavOutside', false);
		let reservedInside = win.getComputedStyle(itemPane).minWidth;

		// 37px of sidenav, which the pane no longer holds.
		assert.equal(parseFloat(reservedInside) - parseFloat(reserved), 37);
	});

	describe("with a reader tab open", function () {
		var attachment;

		before(async function () {
			attachment = await importFileAttachment('test.pdf');
		});

		afterEach(function () {
			win.Zotero_Tabs.closeAll();
		});

		it("should move the reader sidenav out and hide the library one", async function () {
			let reader = await Zotero.Reader.open(attachment.itemID);
			await reader._initPromise;
			await Zotero.Promise.delay(100);

			assert.equal(readerSidenav.parentElement, row);
			assert.isTrue(librarySidenav.hidden);

			win.Zotero_Tabs.select('zotero-pane');
			await Zotero.Promise.delay(100);

			assert.isFalse(librarySidenav.hidden);
		});

		it("should hide the reader sidenav along with the pane it drives", async function () {
			let reader = await Zotero.Reader.open(attachment.itemID);
			await reader._initPromise;
			await Zotero.Promise.delay(100);

			// Inside the pane a collapsed [collapsed] ancestor hid it, which is
			// what puts the toggle in the reader's own toolbar. Out here that
			// has to be done by hand, or the reader shows two toggles.
			win.ZoteroContextPane.collapsed = false;
			assert.isFalse(readerSidenav.hidden);

			win.ZoteroContextPane.collapsed = true;
			assert.isTrue(readerSidenav.hidden);
		});

		it("should survive ZoteroContextPane.update(), which re-places it", async function () {
			let reader = await Zotero.Reader.open(attachment.itemID);
			await reader._initPromise;
			await Zotero.Promise.delay(100);

			// update() runs on every tab select and every window resize, and
			// re-appends the sidenav wherever it thinks it belongs. Before
			// hostFor() it would have pulled it straight back in.
			win.ZoteroContextPane.update();
			assert.equal(readerSidenav.parentElement, row);

			Zotero.Prefs.set('paperly.sidenavOutside', false);
			assert.equal(readerSidenav.parentElement, doc.getElementById('zotero-context-pane'));
		});
	});
});
