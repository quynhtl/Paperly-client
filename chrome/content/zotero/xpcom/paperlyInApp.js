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

// A paper with no file used to leave Paperly: opening an item that had only a
// URL or a DOI handed the link to the system browser, and whatever the user
// did there -- signing in, clicking through to the PDF -- happened somewhere
// Paperly could not see. This opens those links in Paperly's own window
// instead (Zotero.openInViewer, standalone/basicViewer.xhtml), and watches
// that window for a PDF.
//
// Paperly's Gecko has pdf.js removed, so a PDF URL in that window is never
// rendered as a page: it arrives as a download. That is the opening. While the
// window is open on an item's page, an application/pdf handler is registered
// with Zotero.MIMETypeHandler, scoped to that window's own browser by the
// channel's topFrameElement -- the pattern Zotero.BrowserRequest already uses
// for a captcha-cleared download. A PDF loaded there is saved and attached to
// the item the window was opened for, and the user stays on the site.
//
// That is what makes a site demanding a login work, and it is as far as this
// goes: the user signs in themselves, in the window, and Paperly keeps what
// the page hands it. Nothing here solves a challenge, reuses a cookie from the
// user's own browser, or stores a credential (ADR-0010).
//
// Only an item's own link is taken in-app -- the url/DOI fallback in
// ZoteroPane.viewItems() and a linked-URL attachment in viewAttachment().
// Every other caller of ZoteroPane.loadURI() (the support URL, joining a
// group, the start page, "View Online" in the locate menu) still opens the
// system browser. The pref extensions.zotero.paperly.openLinksInApp, on by
// default, switches the in-app window off, and "Open Link in Browser" in the
// item context menu reaches the system browser with the pref on.

Zotero.PaperlyInApp = new function () {
	const PREF_ENABLED = 'paperly.openLinksInApp';
	const PDF_CONTENT_TYPE = 'application/pdf';
	// How long to keep looking for the <browser> after the viewer window loads
	const BROWSER_WAIT_TRIES = 50;
	const BROWSER_WAIT_DELAY = 10;
	
	// Viewer window -> what is being watched in it. One entry per window, so a
	// window the viewer reuses for the same URI is not watched twice.
	var _watched = new Map();
	
	
	/**
	 * Whether item links open in Paperly's own window rather than the system
	 * browser
	 *
	 * @return {Boolean}
	 */
	this.enabled = function () {
		return Zotero.Prefs.get(PREF_ENABLED) !== false;
	};
	
	
	/**
	 * Whether a URI is one Paperly's own window can show. Only http(s): a
	 * file:, mailto:, chrome: or zotero: URI belongs to whoever handles it
	 * today.
	 *
	 * @param {String} uri
	 * @return {Boolean}
	 */
	this.canOpenInApp = function (uri) {
		return typeof uri == 'string' && /^https?:\/\/\S/i.test(uri.trim());
	};
	
	
	/**
	 * @param {String} uri
	 * @return {Boolean}
	 */
	this.shouldOpenInApp = function (uri) {
		return this.enabled() && this.canOpenInApp(uri);
	};
	
	
	/**
	 * The link an item is read through, the same way ZoteroPane.viewItems()
	 * finds it: the url field, then the DOI, then the first attachment with a
	 * URL. For a linked-URL attachment, its own URL.
	 *
	 * @param {Zotero.Item} item
	 * @return {String|false}
	 */
	this.getItemURI = function (item) {
		if (!item) {
			return false;
		}
		
		if (item.isAttachment()
				&& item.attachmentLinkMode == Zotero.Attachments.LINK_MODE_LINKED_URL) {
			return item.getField('url') || false;
		}
		
		if (!item.isRegularItem()) {
			return false;
		}
		
		let uri = item.getField('url');
		if (uri) {
			return uri;
		}
		
		let doi = Zotero.Utilities.cleanDOI(item.getField('DOI'));
		if (doi) {
			return "https://doi.org/" + encodeURIComponent(doi);
		}
		
		for (let attachment of Zotero.Items.get(item.getAttachments())) {
			let attachmentURI = attachment.getField('url');
			if (attachmentURI) {
				return attachmentURI;
			}
		}
		
		return false;
	};
	
	
	/**
	 * Whether to offer "Open Link in Browser" for an item: only when its link
	 * would otherwise be taken in-app
	 *
	 * @param {Zotero.Item} item
	 * @return {Boolean}
	 */
	this.canOpenItemInExternalBrowser = function (item) {
		return this.shouldOpenInApp(this.getItemURI(item));
	};
	
	
	/**
	 * Open an item's link in Paperly's own window, and watch that window for a
	 * PDF to attach to the item.
	 *
	 * @param {String} uri
	 * @param {Zotero.Item} [item] - The item the PDF would be attached to.
	 *     Only a regular item can take one.
	 * @return {Boolean} - False if the caller should open the link as it
	 *     always has, through ZoteroPane.loadURI()
	 */
	this.openItemURI = function (uri, item) {
		if (!this.shouldOpenInApp(uri)) {
			return false;
		}
		
		let win;
		try {
			win = Zotero.openInViewer(uri);
		}
		catch (e) {
			Zotero.logError(e);
			return false;
		}
		
		if (item && item.isRegularItem()) {
			this.watchForPDF(win, item, uri)
				.catch(e => Zotero.logError(e));
		}
		return true;
	};
	
	
	/**
	 * Open items' links in the system browser, the way they opened before this
	 * pref existed
	 *
	 * @param {Zotero.Item[]} items
	 */
	this.launchItemsExternally = function (items) {
		for (let item of items) {
			let uri = this.getItemURI(item);
			if (!uri) {
				continue;
			}
			try {
				Zotero.launchURL(uri);
			}
			catch (e) {
				Zotero.logError(e);
			}
		}
	};
	
	
	/**
	 * While a viewer window is open on an item's page, keep any PDF loaded in
	 * that window's own browser, and attach it to the item.
	 *
	 * @param {Window} win - A zotero:basicViewer window
	 * @param {Zotero.Item} item
	 * @param {String} uri
	 */
	this.watchForPDF = async function (win, item, uri) {
		let existing = _watched.get(win);
		if (existing) {
			// Zotero.openInViewer() reuses a window already showing this URI
			existing.itemID = item.id;
			return;
		}
		
		let entry = {
			itemID: item.id,
			uri,
			browser: null,
			handler: null,
			stopped: false
		};
		_watched.set(win, entry);
		
		let stop = () => {
			if (entry.stopped) {
				return;
			}
			entry.stopped = true;
			if (entry.handler) {
				Zotero.MIMETypeHandler.removeHandlers(PDF_CONTENT_TYPE, entry.handler);
				entry.handler = null;
			}
			_watched.delete(win);
			Zotero.debug(`PaperlyInApp: Stopped watching the window opened for ${uri}`);
		};
		// Two unloads reach a listener on this window before it has shown
		// anything, and neither means the window is going away: the initial
		// about:blank's, as basicViewer.xhtml replaces it -- and at that moment
		// it is still win.document, so comparing targets does not tell them
		// apart -- and the page's own, because basicViewer's <browser> is
		// remote="false" and lets its content's events through to the window.
		// Both land at exactly the moment the watch has to survive. Measured on
		// 2026-12-10: the handler went up, the window navigated to the PDF, the
		// watch stopped, and the file went to the user's Downloads folder
		// instead of onto the item.
		//
		// So an unload counts only once the viewer's own <browser> has been
		// found, and only for the chrome document that holds it. Before that,
		// a window that goes away is caught by the wait below, which gives up
		// when the window is closed.
		let onUnload = (event) => {
			if (entry.browser && event.target === win.document) {
				stop();
			}
		};
		win.addEventListener('unload', onUnload);
		
		// Registered here, before anything is awaited, because the window's
		// very first navigation can already be the PDF: an item whose link is
		// one -- openreview.net/pdf?id=..., arxiv.org/pdf/... -- hands the
		// viewer a PDF straight away, and Paperly's Gecko has no pdf.js to
		// render it, so that response is a download. Waiting for the window to
		// load before registering is too late for exactly those items.
		// Measured on 2026-12-10: the file landed in the user's Downloads
		// folder and the window sat on about:blank.
		//
		// basicViewer.js starts that navigation from the window's own load
		// handler, which runs after this function's synchronous part, so this
		// is early enough.
		//
		// As in Zotero.BrowserRequest: ignore Content-Disposition, so a PDF the
		// site means to be downloaded reaches the handler too.
		entry.handler = _makePDFHandler(entry);
		Zotero.MIMETypeHandler.addHandlers(PDF_CONTENT_TYPE, entry.handler, true);
		Zotero.debug(`PaperlyInApp: Watching for a PDF for item ${item.libraryKey} at ${uri}`);
		
		try {
			let browser = await _awaitViewerBrowser(win);
			if (entry.stopped || win.closed) {
				stop();
				return;
			}
			if (!browser) {
				// Without one there is nothing to tell this window's PDFs from
				// the rest of the app's, and the entry would claim all of them.
				// Stop instead: a missed capture costs a download, claiming
				// another window's file would put the wrong paper on the item.
				Zotero.debug("PaperlyInApp: The viewer window has no <browser>; stopping");
				stop();
				return;
			}
			entry.browser = browser;
		}
		catch (e) {
			stop();
			throw e;
		}
	};
	
	
	/**
	 * The <browser> of a viewer window, once the viewer document is really in
	 * it. Null if the window went away first, or never got one.
	 *
	 * Zotero.openInViewer() returns as soon as the window exists, and what is
	 * in it then is the window's initial about:blank -- which already reports
	 * readyState 'complete'. So readyState says nothing about whether
	 * basicViewer.xhtml has arrived; the load event is the signal, which is
	 * how Zotero.BrowserRequest waits for the same window. A window
	 * openInViewer() handed back because it was already open fires nothing,
	 * and is told apart by having a <browser> in it already.
	 *
	 * The element can also arrive a tick after load: openInViewer()'s own
	 * onLoad defers for that reason, since basicViewer.js builds the window --
	 * replacing the <browser> if it has a userContextId to set -- in a load
	 * handler of its own, registered while the document was being parsed and
	 * so after any listener added before the window existed.
	 *
	 * @param {Window} win
	 * @return {Promise<Element|null>}
	 */
	async function _awaitViewerBrowser(win) {
		let browser = win.document.querySelector('browser');
		if (browser) {
			return browser;
		}
		
		// The chrome document's own load, not a content document's: a
		// non-remote <browser> lets the page's events through to the window,
		// and the page is not what is being waited for. 'unload' resolves it
		// too -- a window closed before it loads must leave nothing waiting on
		// a load event that will never come -- and that one is not filtered,
		// because an unload of any kind means it is worth looking again rather
		// than waiting on.
		await new Promise((resolve) => {
			let done = (event) => {
				if (event && event.type == 'load' && event.target !== win.document) {
					return;
				}
				win.removeEventListener('load', done);
				win.removeEventListener('unload', done);
				resolve();
			};
			win.addEventListener('load', done);
			win.addEventListener('unload', done);
		});
		
		for (let i = 0; i < BROWSER_WAIT_TRIES; i++) {
			if (win.closed) {
				return null;
			}
			browser = win.document.querySelector('browser');
			if (browser) {
				return browser;
			}
			await Zotero.Promise.delay(BROWSER_WAIT_DELAY);
		}
		return null;
	}


	/**
	 * The PDF this window's browser loaded, saved and attached to the item the
	 * window was opened for.
	 *
	 * A PDF loaded anywhere else is left alone, so the handler can be
	 * registered for as long as the window is open: it is told apart by the
	 * channel's topFrameElement, the way
	 * Zotero.BrowserRequest._makePDFMIMETypeHandler() does it.
	 */
	function _makePDFHandler(entry) {
		let isOurPDF = false;
		let beforeTheWindowLoaded = false;
		return {
			onStartRequest: function (name, contentType, channel) {
				let channelBrowser = _getTopFrameElement(channel);
				if (entry.browser) {
					isOurPDF = !!channelBrowser && channelBrowser === entry.browser;
					beforeTheWindowLoaded = false;
				}
				else {
					// The window is still opening, so its <browser> is not in
					// the document yet and there is nothing to compare the
					// channel against. The only navigation this window has made
					// is the one it was opened for, so a PDF arriving now is
					// that one. Comparing URLs instead would not do: a link is
					// often not where the file comes from --
					// arxiv.org/pdf/2602.01869 answers from .../2602.01869v3 --
					// and a redirect is the normal case, not the exception.
					isOurPDF = true;
					beforeTheWindowLoaded = true;
				}
				Zotero.debug(`PaperlyInApp: A PDF at ${name} ${isOurPDF ? 'is' : 'is not'} ours`);
			},
			onContent: async function (blob, name) {
				if (!isOurPDF || entry.stopped) {
					return false;
				}
				// The link was the PDF itself, so this window was only ever on
				// its way to a file Paperly now holds: it has nothing to show
				// and no page to go back to. Leaving it open would leave a
				// blank window on screen as the whole visible result of
				// opening a paper. A window that did show a page is left
				// alone: the user is reading it, and the PDF came from
				// something they clicked there.
				//
				// Both halves are needed. The request can arrive before the
				// window's <browser> has been found, and it can arrive after
				// -- measured both ways on 2026-12-10 -- and in the second
				// case the only thing that says nothing was ever displayed is
				// the browser still sitting on about:blank.
				if (beforeTheWindowLoaded || _showedNothing(entry)) {
					// Closed before the save, so that what _report() says lands
					// over the library window rather than over a window about
					// to disappear
					_closeWindow(entry);
				}
				try {
					await _keepPDF(entry, blob, name);
				}
				catch (e) {
					Zotero.logError(e);
					_report(entry, Zotero.ftl.formatValueSync('paperly-in-app-pdf-failed'),
						{ error: true, text: name });
				}
				// Ours either way: a failure is reported, not handed to the
				// download the user did not ask for
				return true;
			}
		};
	}
	
	
	function _getTopFrameElement(channel) {
		for (let callbacks of [channel.notificationCallbacks, channel.loadGroup?.notificationCallbacks]) {
			try {
				let topFrameElement = callbacks.getInterface(Ci.nsILoadContext).topFrameElement;
				if (topFrameElement) {
					return topFrameElement;
				}
			}
			catch {
				// No load context on this one; try the next
			}
		}
		return null;
	}
	
	
	/**
	 * @param {Object} entry
	 * @param {Blob} blob
	 * @param {String} url - Where the PDF was loaded from
	 * @return {Zotero.Item|false} - The new attachment, or false if the item
	 *     already had this PDF
	 */
	async function _keepPDF(entry, blob, url) {
		let item = Zotero.Items.get(entry.itemID);
		if (!item || !item.isRegularItem() || item.deleted) {
			throw new Error(`PaperlyInApp: Item ${entry.itemID} can no longer take an attachment`);
		}
		if (!Zotero.Libraries.get(item.libraryID).filesEditable) {
			throw new Error(`PaperlyInApp: Files are not editable in library ${item.libraryID}`);
		}
		
		let tmpDir = (await Zotero.Attachments.createTemporaryStorageDirectory()).path;
		try {
			let tmpFile = PathUtils.join(tmpDir, 'file.tmp');
			await Zotero.File.putContentsAsync(tmpFile, blob);
			
			let existing = await Zotero.PaperlyInApp.findExistingPDF(
				item, url, await Zotero.Utilities.Internal.md5Async(tmpFile)
			);
			if (existing) {
				Zotero.debug(`PaperlyInApp: Item ${item.libraryKey} already has this PDF `
					+ `as ${existing.libraryKey}`);
				await IOUtils.remove(tmpDir, { recursive: true, ignoreAbsent: true });
				_report(entry, Zotero.ftl.formatValueSync('paperly-in-app-pdf-already-attached'),
					{ attachment: existing });
				return false;
			}
			
			// The title "Find Available PDF" gives a full text it found, so a
			// PDF kept this way reads the same in the item pane
			let title = Zotero.getString('attachment.fullText');
			let fileBaseName = Zotero.Attachments.getFileBaseNameFromItem(
				item, { attachmentTitle: title }
			);
			let filename = await Zotero.File.rename(tmpFile, fileBaseName + '.pdf');
			// Adds an attachment to the item and nothing else: no second
			// regular item, no field of the item's own touched
			let attachment = await Zotero.Attachments.createURLAttachmentFromTemporaryStorageDirectory({
				directory: tmpDir,
				filename,
				title,
				url,
				contentType: PDF_CONTENT_TYPE,
				parentItemID: item.id
			});
			Zotero.debug(`PaperlyInApp: Attached the PDF at ${url} to item ${item.libraryKey}`);
			_report(entry, Zotero.ftl.formatValueSync('paperly-in-app-pdf-attached'), { attachment });
			return attachment;
		}
		catch (e) {
			// Gone already if the attachment was created from it
			await IOUtils.remove(tmpDir, { recursive: true, ignoreAbsent: true });
			throw e;
		}
	}
	
	
	/**
	 * The item's own PDF that this one would be a second copy of: same URL, or
	 * same bytes under another URL
	 *
	 * @param {Zotero.Item} item
	 * @param {String} url
	 * @param {String|false} [hash] - MD5 of the PDF about to be saved
	 * @return {Promise<Zotero.Item|false>}
	 */
	this.findExistingPDF = async function (item, url, hash) {
		for (let attachment of Zotero.Items.get(item.getAttachments())) {
			if (attachment.attachmentContentType != PDF_CONTENT_TYPE) {
				continue;
			}
			if (_sameURL(attachment.getField('url'), url)) {
				return attachment;
			}
			if (hash && (await attachment.attachmentHash) === hash) {
				return attachment;
			}
		}
		return false;
	};
	
	
	/**
	 * Whether two URLs name the same file, ignoring the fragment a viewer adds
	 * and a trailing slash
	 */
	function _sameURL(a, b) {
		if (!a || !b) {
			return false;
		}
		let normalize = url => url.trim().replace(/#.*$/, '').replace(/\/$/, '');
		return normalize(a) === normalize(b);
	}
	
	
	/**
	 * Say what happened to the PDF, over the window the user is looking at
	 *
	 * @param {Object} entry
	 * @param {String} message
	 * @param {Object} [options]
	 * @param {Zotero.Item} [options.attachment] - The attachment the line names
	 * @param {String} [options.text] - What the line says instead
	 * @param {Boolean} [options.error]
	 */
	/** Whether the viewer never got past the blank page it opened on */
	function _showedNothing(entry) {
		try {
			return !entry.browser
				|| !entry.browser.currentURI
				|| entry.browser.currentURI.spec == 'about:blank';
		}
		catch (e) {
			Zotero.logError(e);
			return false;
		}
	}


	/** The viewer window an entry is watching, while it is still open */
	function _windowFor(entry) {
		for (let [viewerWin, watched] of _watched) {
			if (watched === entry && !viewerWin.closed) {
				return viewerWin;
			}
		}
		return null;
	}


	/**
	 * Close the viewer window, which takes the watch down with it through the
	 * window's own unload
	 */
	function _closeWindow(entry) {
		let win = _windowFor(entry);
		if (!win) {
			return;
		}
		try {
			win.close();
		}
		catch (e) {
			Zotero.logError(e);
		}
	}


	function _report(entry, message, { attachment, text, error } = {}) {
		try {
			let win = _windowFor(entry);
			let progressWin = new Zotero.ProgressWindow(win ? { window: win } : {});
			progressWin.changeHeadline(message);
			let itemProgress = new progressWin.ItemProgress(
				'attachmentPDF',
				attachment ? attachment.getDisplayTitle() : (text || entry.uri)
			);
			progressWin.show();
			if (error) {
				itemProgress.setError();
			}
			else {
				itemProgress.setProgress(100);
			}
			progressWin.startCloseTimer(5000);
		}
		catch (e) {
			Zotero.logError(e);
		}
	}
}();
