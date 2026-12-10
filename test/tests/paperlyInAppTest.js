"use strict";

describe("Zotero.PaperlyInApp", function () {
	var win, zp;
	var stubs = [];
	var viewers = [];
	var openInViewer, launchURL;
	
	// A stand-in for the window Zotero.openInViewer() hands back, in the state
	// it hands it back in: the window exists, but what is in it is the initial
	// about:blank -- which already reports readyState 'complete' and has no
	// <browser> anywhere. basicViewer.xhtml arrives later, with the load
	// event, and the <browser> with it (or, with load(), a tick after it).
	// A channel as Zotero.MIMETypeHandler hands it over: what matters is the
	// browser it belongs to, which is how a PDF is told from one loaded
	// anywhere else in the app
	function fakeChannel(topFrameElement) {
		return {
			notificationCallbacks: {
				getInterface: () => ({ topFrameElement })
			},
			loadGroup: null
		};
	}


	async function samplePDFBlob() {
		let path = OS.Path.join(getTestDataDirectory().path, 'test.pdf');
		let bytes = await IOUtils.read(path);
		return new Blob([bytes], { type: 'application/pdf' });
	}


	function fakeViewerWindow({ loaded = false } = {}) {
		let listeners = [];
		let browser = { tagName: 'browser', currentURI: { spec: 'about:blank' } };

		function blankDocument() {
			return {
				readyState: 'complete',
				location: 'about:blank',
				querySelector: () => null
			};
		}

		function viewerDocument(hasBrowser) {
			return {
				readyState: 'complete',
				location: 'chrome://zotero/content/standalone/basicViewer.xhtml',
				querySelector: sel => (hasBrowser && sel == 'browser' ? browser : null)
			};
		}

		return {
			closed: false,
			browser,
			// loaded: a window openInViewer() reused, which fires nothing
			document: loaded ? viewerDocument(true) : blankDocument(),
			addEventListener: (name, fn) => listeners.push([name, fn]),
			removeEventListener: (name, fn) => {
				let i = listeners.findIndex(([n, f]) => n == name && f == fn);
				if (i != -1) {
					listeners.splice(i, 1);
				}
			},
			// target matters: a non-remote <browser> lets the page's own load
			// and unload reach listeners on the window, and those are not the
			// window's
			fire: function (name, target) {
				for (let [listened, fn] of listeners.slice()) {
					if (listened == name) {
						fn({ target: target === undefined ? this.document : target });
					}
				}
			},
			// The viewer document, <browser> and all, is in place when the
			// window's load event fires
			load: function () {
				this.document = viewerDocument(true);
				this.fire('load');
			},
			// basicViewer.js builds the window in a load handler of its own, so
			// the <browser> can turn up only after ours has run
			loadWithoutBrowserYet: function () {
				this.document = viewerDocument(false);
				this.fire('load');
				setTimeout(() => {
					this.document = viewerDocument(true);
				});
			},
			close: function () {
				this.closed = true;
				this.fire('unload');
			},
			// The initial about:blank unloading as basicViewer.xhtml takes
			// its place: its target IS win.document at that moment
			replaceBlankDocument: function () {
				this.fire('unload');
				this.document = viewerDocument(true);
				this.fire('load');
			},
			// What a page inside the viewer fires as it navigates away
			navigateContent: function () {
				this.fire('unload', { aContentDocument: true });
				this.fire('load', { aContentDocument: true });
			}
		};
	}
	
	function stub(obj, method, returns) {
		let s = sinon.stub(obj, method);
		if (returns !== undefined) {
			s.returns(returns);
		}
		stubs.push(s);
		return s;
	}
	
	// Nothing here should reach a real window or the system browser
	function stubOpeners() {
		let viewer = fakeViewerWindow();
		viewers.push(viewer);
		openInViewer = stub(Zotero, 'openInViewer', viewer);
		launchURL = stub(Zotero, 'launchURL');
		return viewer;
	}
	
	before(async function () {
		win = await loadZoteroPane();
		zp = win.ZoteroPane;
	});
	
	after(function () {
		win.close();
	});
	
	beforeEach(async function () {
		// The global afterEach clears every pref, so set it for each test
		Zotero.Prefs.set('paperly.openLinksInApp', true);
		await selectLibrary(win);
	});
	
	afterEach(function () {
		// Closing the window is what takes its PDF handler back out, so no
		// later test runs with one left over
		while (viewers.length) {
			viewers.pop().close();
		}
		while (stubs.length) {
			stubs.pop().restore();
		}
	});
	
	
	describe("the pref", function () {
		it("should be on by default", function () {
			Zotero.Prefs.clear('paperly.openLinksInApp');
			assert.isTrue(Zotero.Prefs.get('paperly.openLinksInApp'));
			assert.isTrue(Zotero.PaperlyInApp.enabled());
		});
	});
	
	
	describe("#shouldOpenInApp()", function () {
		it("should take http and https links in-app", function () {
			assert.isTrue(Zotero.PaperlyInApp.shouldOpenInApp('https://example.com/paper'));
			assert.isTrue(Zotero.PaperlyInApp.shouldOpenInApp('http://example.com/paper'));
			assert.isTrue(Zotero.PaperlyInApp.shouldOpenInApp('HTTPS://example.com/paper'));
		});
		
		it("should leave other schemes to whatever handles them today", function () {
			for (let uri of [
				'zotero://select/library/items/ABCD2345',
				'chrome://zotero/content/debugViewer.html',
				'resource://zotero/something',
				'file:///tmp/paper.pdf',
				'mailto:someone@example.com',
				// eslint-disable-next-line no-script-url
				'javascript:alert(1)',
				'https://',
				'',
				undefined
			]) {
				assert.isFalse(Zotero.PaperlyInApp.shouldOpenInApp(uri), String(uri));
			}
		});
		
		it("should take nothing in-app with the pref off", function () {
			Zotero.Prefs.set('paperly.openLinksInApp', false);
			assert.isFalse(Zotero.PaperlyInApp.shouldOpenInApp('https://example.com/paper'));
		});
	});
	
	
	describe("#getItemURI()", function () {
		it("should use the url field", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			item.setField('url', 'https://example.com/paper');
			await item.saveTx();
			assert.equal(Zotero.PaperlyInApp.getItemURI(item), 'https://example.com/paper');
		});
		
		it("should fall back to the DOI", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			item.setField('DOI', '10.1234/abcd');
			await item.saveTx();
			assert.equal(
				Zotero.PaperlyInApp.getItemURI(item),
				'https://doi.org/' + encodeURIComponent('10.1234/abcd')
			);
		});
		
		it("should fall back to an attachment's link", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			await Zotero.Attachments.linkFromURL({
				url: 'https://example.com/landing-page',
				parentItemID: item.id
			});
			assert.equal(
				Zotero.PaperlyInApp.getItemURI(item),
				'https://example.com/landing-page'
			);
		});
		
		it("should use a linked-URL attachment's own URL", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let attachment = await Zotero.Attachments.linkFromURL({
				url: 'https://example.com/landing-page',
				parentItemID: item.id
			});
			assert.equal(
				Zotero.PaperlyInApp.getItemURI(attachment),
				'https://example.com/landing-page'
			);
		});
		
		it("should find nothing for an item with no link, or for a note", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			assert.isFalse(Zotero.PaperlyInApp.getItemURI(item));
			
			let note = await createDataObject('item', { itemType: 'note' });
			assert.isFalse(Zotero.PaperlyInApp.getItemURI(note));
		});
	});
	
	
	describe("ZoteroPane#viewItems()", function () {
		async function itemWithURL(url) {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			item.setField('url', url);
			await item.saveTx();
			return item;
		}
		
		it("should open an item's link in Paperly's own window", async function () {
			let item = await itemWithURL('https://example.com/paper');
			stubOpeners();
			
			await zp.viewItems([item]);
			
			assert.isTrue(openInViewer.calledOnce);
			assert.equal(openInViewer.firstCall.args[0], 'https://example.com/paper');
			assert.isFalse(launchURL.called);
		});
		
		it("should open an item with only a DOI in Paperly's own window", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			item.setField('DOI', '10.1234/abcd');
			await item.saveTx();
			stubOpeners();
			
			await zp.viewItems([item]);
			
			assert.isTrue(openInViewer.calledOnce);
			assert.equal(
				openInViewer.firstCall.args[0],
				'https://doi.org/' + encodeURIComponent('10.1234/abcd')
			);
			assert.isFalse(launchURL.called);
		});
		
		it("should open an item's link in the system browser with the pref off", async function () {
			let item = await itemWithURL('https://example.com/paper');
			Zotero.Prefs.set('paperly.openLinksInApp', false);
			stubOpeners();
			
			await zp.viewItems([item]);
			
			assert.isTrue(launchURL.calledOnce);
			assert.equal(launchURL.firstCall.args[0], 'https://example.com/paper');
			assert.isFalse(openInViewer.called);
		});
		
		it("should leave a link that is not http(s) to loadURI()", async function () {
			let item = await itemWithURL('file:///tmp/paper.pdf');
			stubOpeners();
			
			await zp.viewItems([item]);
			
			assert.isTrue(launchURL.calledOnce);
			assert.equal(launchURL.firstCall.args[0], 'file:///tmp/paper.pdf');
			assert.isFalse(openInViewer.called);
		});
	});
	
	
	describe("ZoteroPane#viewAttachment()", function () {
		async function linkedURLAttachment() {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			return Zotero.Attachments.linkFromURL({
				url: 'https://example.com/landing-page',
				parentItemID: item.id
			});
		}
		
		it("should open a linked-URL attachment in Paperly's own window", async function () {
			let attachment = await linkedURLAttachment();
			stubOpeners();
			
			await zp.viewAttachment(attachment.id);
			
			assert.isTrue(openInViewer.calledOnce);
			assert.equal(openInViewer.firstCall.args[0], 'https://example.com/landing-page');
			assert.isFalse(launchURL.called);
		});
		
		it("should open a linked-URL attachment in the system browser with the pref off", async function () {
			let attachment = await linkedURLAttachment();
			Zotero.Prefs.set('paperly.openLinksInApp', false);
			stubOpeners();
			
			await zp.viewAttachment(attachment.id);
			
			assert.isTrue(launchURL.calledOnce);
			assert.equal(launchURL.firstCall.args[0], 'https://example.com/landing-page');
			assert.isFalse(openInViewer.called);
		});
	});
	
	
	describe("#watchForPDF()", function () {
		// A window Zotero.openInViewer() has just created still holds its
		// initial about:blank. That document reports readyState 'complete' and
		// has no <browser>, so looking at readyState to decide whether to wait
		// reads "already loaded" off a document that is not the viewer yet, and
		// the handler is never registered -- measured in the app on
		// 2026-12-10, where every open logged "The viewer window has no
		// <browser>" and a PDF loaded in the window reached no item.
		it("should register the handler before the window has loaded", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			let removeHandlers = sinon.spy(Zotero.MIMETypeHandler, 'removeHandlers');
			stubs.push(addHandlers, removeHandlers);

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');
			// The window's first navigation can already be the PDF, and it starts
			// from the window's own load handler -- so a handler registered after
			// that event misses exactly the items whose link is a PDF
			assert.isTrue(addHandlers.calledOnce);

			viewer.load();
			await watching;

			assert.isTrue(addHandlers.calledOnce);
			let [type, handler, ignoreContentDisposition] = addHandlers.firstCall.args;
			assert.equal(type, 'application/pdf');
			assert.isTrue(ignoreContentDisposition);
			assert.isFalse(removeHandlers.called);

			viewer.close();

			assert.isTrue(removeHandlers.calledOnce);
			assert.deepEqual(
				removeHandlers.firstCall.args,
				['application/pdf', handler]
			);
		});

		// basicViewer.js builds the window from its own load handler, which can
		// run after ours, so the element can be missing at the moment load fires
		it("should find the <browser> that turns up after the load event", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			stubs.push(addHandlers);

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');
			viewer.loadWithoutBrowserYet();
			await watching;

			assert.isTrue(addHandlers.calledOnce);
			assert.equal(addHandlers.firstCall.args[0], 'application/pdf');
			viewer.close();
		});

		it("should stop watching a window closed before it loads", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			stubs.push(addHandlers);

			let removeHandlers = sinon.spy(Zotero.MIMETypeHandler, 'removeHandlers');
			stubs.push(removeHandlers);

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');
			// The wait has to end here, or it waits on a load that never comes
			viewer.close();
			await watching;

			assert.isTrue(addHandlers.calledOnce);
			assert.isTrue(removeHandlers.calledOnce);
		});

		it("should keep the PDF the window was opened for", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			stubs.push(addHandlers);
			let blob = await samplePDFBlob();

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper.pdf');
			let handler = addHandlers.firstCall.args[1];

			// Arrives from somewhere else than the link: a PDF link redirects,
			// so the URL cannot be what decides. Nothing else has navigated in
			// this window, which is what makes it this window's PDF.
			handler.onStartRequest('https://cdn.example.com/paper-v3.pdf', 'application/pdf',
				fakeChannel(null));
			assert.isTrue(await handler.onContent(blob, 'https://cdn.example.com/paper-v3.pdf'));

			let attachments = Zotero.Items.get(item.getAttachments());
			assert.lengthOf(attachments, 1);
			assert.equal(attachments[0].attachmentContentType, 'application/pdf');
			assert.equal(attachments[0].getField('url'), 'https://cdn.example.com/paper-v3.pdf');
			// Nothing left to show, so the window goes
			assert.isTrue(viewer.closed);

			await watching;
		});

		it("should leave a PDF loaded in another window alone", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			stubs.push(addHandlers);
			let blob = await samplePDFBlob();

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');
			let handler = addHandlers.firstCall.args[1];
			viewer.load();
			await watching;

			// Now that the window's <browser> is known, that is what decides
			handler.onStartRequest('https://elsewhere.example/other.pdf', 'application/pdf',
				fakeChannel({ tagName: 'browser' }));
			assert.isFalse(await handler.onContent(blob, 'https://elsewhere.example/other.pdf'));
			assert.lengthOf(item.getAttachments(), 0);

			// Showing the page the PDF was clicked from, so it stays open
			viewer.browser.currentURI.spec = 'https://example.com/paper';
			handler.onStartRequest('https://example.com/paper.pdf', 'application/pdf',
				fakeChannel(viewer.browser));
			assert.isTrue(await handler.onContent(blob, 'https://example.com/paper.pdf'));
			assert.lengthOf(item.getAttachments(), 1);
			assert.isFalse(viewer.closed);

			viewer.close();
		});

		it("should keep watching when the initial about:blank is replaced", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			let removeHandlers = sinon.spy(Zotero.MIMETypeHandler, 'removeHandlers');
			stubs.push(addHandlers, removeHandlers);

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');
			// The window's first document unloads as basicViewer.xhtml takes
			// its place, and it is still win.document while it does
			viewer.replaceBlankDocument();
			await watching;

			assert.isTrue(addHandlers.calledOnce);
			assert.isFalse(removeHandlers.called);

			viewer.close();
			assert.isTrue(removeHandlers.calledOnce);
		});

		it("should keep watching when the page inside the window navigates", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			let removeHandlers = sinon.spy(Zotero.MIMETypeHandler, 'removeHandlers');
			stubs.push(addHandlers, removeHandlers);

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');
			viewer.load();
			await watching;

			// basicViewer's <browser> is not remote, so the page's own unload
			// reaches the window -- and the navigation to the PDF is exactly
			// when the watch has to still be there
			viewer.navigateContent();
			assert.isFalse(removeHandlers.called);

			viewer.close();
			assert.isTrue(removeHandlers.calledOnce);
		});

		it("should close a window that never showed anything but the PDF", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let viewer = fakeViewerWindow();
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			stubs.push(addHandlers);
			let blob = await samplePDFBlob();

			let watching = Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper.pdf');
			let handler = addHandlers.firstCall.args[1];
			viewer.load();
			await watching;

			// The window is up and its <browser> is known, but nothing was
			// ever displayed in it: the link was the file
			handler.onStartRequest('https://example.com/paper.pdf', 'application/pdf',
				fakeChannel(viewer.browser));
			assert.isTrue(await handler.onContent(blob, 'https://example.com/paper.pdf'));

			assert.lengthOf(item.getAttachments(), 1);
			assert.isTrue(viewer.closed);
		});

		it("should not watch a reused window twice", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			// Zotero.openInViewer() hands back a window already open on the URI:
			// it is loaded, and it fires nothing
			let viewer = fakeViewerWindow({ loaded: true });
			let addHandlers = sinon.spy(Zotero.MIMETypeHandler, 'addHandlers');
			stubs.push(addHandlers);

			await Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');
			await Zotero.PaperlyInApp.watchForPDF(viewer, item, 'https://example.com/paper');

			assert.isTrue(addHandlers.calledOnce);
			viewer.close();
		});
	});
	
	
	describe("#findExistingPDF()", function () {
		it("should find a PDF already attached from the same URL", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let attachment = await importPDFAttachment(item);
			attachment.setField('url', 'https://example.com/paper.pdf');
			await attachment.saveTx();
			
			// The fragment a PDF URL picks up on the way is not another file
			let existing = await Zotero.PaperlyInApp.findExistingPDF(
				item, 'https://example.com/paper.pdf#page=2'
			);
			assert.equal(existing.id, attachment.id);
		});
		
		it("should find the same file saved from another URL", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let attachment = await importPDFAttachment(item);
			attachment.setField('url', 'https://example.com/paper.pdf');
			await attachment.saveTx();
			let hash = await attachment.attachmentHash;
			
			let existing = await Zotero.PaperlyInApp.findExistingPDF(
				item, 'https://mirror.example.org/same-paper.pdf', hash
			);
			assert.equal(existing.id, attachment.id);
		});
		
		it("should not match another PDF", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let attachment = await importPDFAttachment(item);
			attachment.setField('url', 'https://example.com/paper.pdf');
			await attachment.saveTx();
			
			assert.isFalse(await Zotero.PaperlyInApp.findExistingPDF(
				item, 'https://example.com/supplement.pdf', 'd41d8cd98f00b204e9800998ecf8427e'
			));
		});
		
		it("should not match an attachment that is not a PDF", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			let attachment = await importTextAttachment(item);
			attachment.setField('url', 'https://example.com/paper.pdf');
			await attachment.saveTx();
			
			assert.isFalse(await Zotero.PaperlyInApp.findExistingPDF(
				item, 'https://example.com/paper.pdf'
			));
		});
	});
	
	
	describe("#launchItemsExternally()", function () {
		it("should open each item's link in the system browser, with the pref on", async function () {
			let item = await createDataObject('item', { itemType: 'journalArticle' });
			item.setField('url', 'https://example.com/paper');
			await item.saveTx();
			let withoutLink = await createDataObject('item', { itemType: 'journalArticle' });
			stubOpeners();
			
			Zotero.PaperlyInApp.launchItemsExternally([item, withoutLink]);
			
			assert.isTrue(launchURL.calledOnce);
			assert.equal(launchURL.firstCall.args[0], 'https://example.com/paper');
			assert.isFalse(openInViewer.called);
		});
	});
});
