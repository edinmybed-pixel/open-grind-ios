//! Peach: the Sniffies screen and the light/dark switch for native iOS chrome.
//!
//! Sniffies runs in its own plain WKWebView, not a Tauri window, so the site has no bridge into the app.
//! Peach's userscript runs in an isolated script world, like it does under the Userscripts Safari extension.

use std::cell::{Cell, RefCell};
use std::fs;
use std::path::PathBuf;
use std::ptr::{null_mut, NonNull};

use block2::{DynBlock, RcBlock};
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
use objc2::{
	define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_foundation::{NSString, NSURL};
use objc2_ui_kit::{
	UIAction, UIColor, UIModalPresentationStyle, UIUserInterfaceStyle, UIView,
	UIViewController,
};
use serde_json::{Map, Value};
use tauri::{Manager, WebviewWindow};
use tokio::sync::oneshot;

use crate::presenting::{present_on_top, Presentation};
use crate::uikit::with_webview;

const TAG: &str = "peach-sniffies";
const HOME: &str = "https://sniffies.com/";
const STORE_FILE: &str = "peach-sniffies.json";
const TOKEN_KEY: &str = "peach_memory_token_v1";
const DATA_STORE_ID: &str = "7E4C1D52-91B3-4B0E-9C55-0F2A6E3D8B17";
const ZOOM_KEY: &str = "openpeach_zoom";
const COMMAND: &str = "openPeach:";
const ZOOM_MIN: f64 = 0.7;
const ZOOM_MAX: f64 = 1.2;
const INSETS_NEVER: isize = 2;
const SYSTEM_BUTTON: isize = 1;
const EXIT_SIZE: f64 = 44.0;
const EXIT_MARGIN: f64 = 8.0;
const AT_DOCUMENT_START: isize = 0;
const POLICY_CANCEL: isize = 0;
const POLICY_ALLOW: isize = 1;
const ALERT_STYLE: isize = 1;
const ACTION_DEFAULT: isize = 0;
const ACTION_CANCEL: isize = 1;

const BRIDGE: &str = r#"(function () {
  if (!/(^|\.)sniffies\.com$/i.test(location.hostname)) return;
  var store = Object.assign(Object.create(null), __STORE__);
  var get = function (key, fallback) { return key in store ? store[key] : fallback; };
  var set = function (key, value) {
    store[key] = value;
    try { window.webkit.messageHandlers.peachStore.postMessage(JSON.stringify([String(key), value === undefined ? null : value])); } catch (_) {}
  };
  globalThis.GM_getValue = get;
  globalThis.GM_setValue = set;
  globalThis.GM = {
    getValue: function (key, fallback) { return Promise.resolve(get(key, fallback)); },
    setValue: function (key, value) { set(key, value); return Promise.resolve(); }
  };
  globalThis.unsafeWindow = window;
  globalThis.__openPeach = true;
})();"#;

/// Sniffies asks this one flag whether it was opened from the Home Screen. Runs in the site's own world.
const WEB_APP: &str = r#"(function () {
  if (!/(^|\.)sniffies\.com$/i.test(location.hostname)) return;
  try { Object.defineProperty(Navigator.prototype, "standalone", { configurable: true, get: function () { return true; } }); } catch (_) {}
})();"#;

/// Peach's two buttons in Sniffies' bottom bar: back to the app, and page size.
const BAR: &str = include_str!("peach_sniffies_bar.js");

thread_local! {
	static SCREEN: RefCell<Option<Screen>> = const { RefCell::new(None) };
}

struct Screen {
	controller: Retained<UIViewController>,
	_delegate: Retained<PeachSniffies>,
}

struct Page {
	webview: RefCell<Option<Retained<UIView>>>,
	exit: RefCell<Option<Retained<UIView>>>,
	controller: Retained<AnyObject>,
	world: Retained<AnyObject>,
	site_world: Retained<AnyObject>,
	peach: Option<Retained<AnyObject>>,
	store: RefCell<Map<String, Value>>,
	store_file: PathBuf,
	stale_bridge: Cell<bool>,
}

define_class!(
	#[unsafe(super(NSObject))]
	#[thread_kind = MainThreadOnly]
	#[name = "OpenPeachSniffies"]
	#[ivars = Page]
	struct PeachSniffies;

	unsafe impl NSObjectProtocol for PeachSniffies {}

	impl PeachSniffies {
		#[unsafe(method(userContentController:didReceiveScriptMessage:))]
		fn received(&self, _controller: &AnyObject, message: &AnyObject) {
			self.remember(message);
		}

		#[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
		fn decide(
			&self,
			_webview: &AnyObject,
			action: &AnyObject,
			decision: &DynBlock<dyn Fn(isize)>,
		) {
			let url = action_url(action);
			let scheme = url
				.as_ref()
				.and_then(|url| url.scheme())
				.map(|scheme| scheme.to_string().to_lowercase());
			match scheme.as_deref() {
				Some("https" | "http" | "about" | "blob" | "data") => {
					self.refresh_bridge();
					decision.call((POLICY_ALLOW,));
				}
				_ => {
					decision.call((POLICY_CANCEL,));
					if let Some(url) = url {
						open_outside(&url);
					}
				}
			}
		}

		#[unsafe(method(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
		fn new_window(
			&self,
			webview: &AnyObject,
			_configuration: &AnyObject,
			action: &AnyObject,
			_features: &AnyObject,
		) -> *mut AnyObject {
			if let Some(url) = action_url(action) {
				if is_sniffies(&url) {
					load(webview, &url);
				} else {
					open_outside(&url);
				}
			}
			null_mut()
		}

		/// A page that has not drawn the bottom bar yet, or never will, still needs a way out.
		#[unsafe(method(webView:didStartProvisionalNavigation:))]
		fn started(&self, _webview: &AnyObject, _navigation: *mut AnyObject) {
			self.show_exit(true);
		}

		#[unsafe(method(webViewWebContentProcessDidTerminate:))]
		fn page_died(&self, webview: &AnyObject) {
			let _: *mut AnyObject = unsafe { msg_send![webview, reload] };
		}

		#[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
		fn alert(
			&self,
			_webview: &AnyObject,
			message: &NSString,
			_frame: &AnyObject,
			done: &DynBlock<dyn Fn()>,
		) {
			let done = done.copy();
			ask(message, false, move |_| done.call(()));
		}

		#[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
		fn confirm(
			&self,
			_webview: &AnyObject,
			message: &NSString,
			_frame: &AnyObject,
			answer: &DynBlock<dyn Fn(Bool)>,
		) {
			let answer = answer.copy();
			ask(message, true, move |yes| answer.call((Bool::new(yes),)));
		}
	}
);

impl PeachSniffies {
	fn new(mtm: MainThreadMarker, page: Page) -> Retained<Self> {
		let this = Self::alloc(mtm).set_ivars(page);
		unsafe { msg_send![super(this), init] }
	}

	fn remember(&self, message: &AnyObject) {
		let body: Option<Retained<AnyObject>> =
			unsafe { msg_send![message, body] };
		let Some(body) = body.and_then(|body| body.downcast::<NSString>().ok())
		else {
			return;
		};
		let Ok((key, value)) =
			serde_json::from_str::<(String, Value)>(&body.to_string())
		else {
			return;
		};
		if let Some(command) = key.strip_prefix(COMMAND) {
			self.obey(command, &value);
			return;
		}
		self.store(key, value);
	}

	fn obey(&self, command: &str, value: &Value) {
		match command {
			"home" => {
				crate::peach_alerts::seen();
				close();
			}
			"host" => {
				if let Some(host) = value.as_str() {
					crate::peach_alerts::signed_in(host);
				}
			}
			"buzz" => buzz(),
			"reload" => self.reload(),
			"bar" => self.show_exit(false),
			"zoom" => {
				if let Some(zoom) = value.as_f64() {
					let zoom = zoom.clamp(ZOOM_MIN, ZOOM_MAX);
					self.store(ZOOM_KEY.to_owned(), Value::from(zoom));
					self.zoom(zoom);
				}
			}
			_ => {}
		}
	}

	fn zoom(&self, zoom: f64) {
		if let Some(webview) = &*self.ivars().webview.borrow() {
			let _: () = unsafe { msg_send![&**webview, setPageZoom: zoom] };
		}
	}

	fn show_exit(&self, shown: bool) {
		if let Some(exit) = &*self.ivars().exit.borrow() {
			exit.setHidden(!shown);
		}
	}

	fn store(&self, key: String, value: Value) {
		let page = self.ivars();
		let mut store = page.store.borrow_mut();
		store.insert(key, value);
		save(&page.store_file, &store);
		page.stale_bridge.set(true);
	}

	/// The stored values are baked into the bridge script, so a reload needs a fresh one.
	fn refresh_bridge(&self) {
		if self.ivars().stale_bridge.replace(false) {
			self.install_scripts();
		}
	}

	fn install_scripts(&self) {
		let page = self.ivars();
		let store = Value::Object(page.store.borrow().clone()).to_string();
		let bridge =
			user_script(&BRIDGE.replace("__STORE__", &store), &page.world);
		let extras = [
			user_script(WEB_APP, &page.site_world),
			user_script(BAR, &page.world),
		];
		unsafe {
			let _: () = msg_send![&*page.controller, removeAllUserScripts];
			if let Some(bridge) = bridge {
				let _: () = msg_send![&*page.controller, addUserScript: &*bridge];
			}
			for extra in extras.iter().flatten() {
				let _: () = msg_send![&*page.controller, addUserScript: &**extra];
			}
			if let Some(peach) = &page.peach {
				let _: () = msg_send![&*page.controller, addUserScript: &**peach];
			}
		}
	}

	fn reload(&self) {
		if let Some(webview) = &*self.ivars().webview.borrow() {
			let _: *mut AnyObject = unsafe { msg_send![&**webview, reload] };
		}
	}
}

pub(crate) fn class(name: &std::ffi::CStr) -> Option<&'static AnyClass> {
	let found = AnyClass::get(name);
	if found.is_none() {
		tracing::warn!("[{TAG}] {name:?} is unavailable");
	}
	found
}

pub(crate) fn make(name: &std::ffi::CStr) -> Option<Retained<AnyObject>> {
	let class = class(name)?;
	unsafe { msg_send![class, new] }
}

fn user_script(source: &str, world: &AnyObject) -> Option<Retained<AnyObject>> {
	let class = class(c"WKUserScript")?;
	let source = NSString::from_str(source);
	unsafe {
		let script: Allocated<AnyObject> = msg_send![class, alloc];
		msg_send![
			script,
			initWithSource: &*source,
			injectionTime: AT_DOCUMENT_START,
			forMainFrameOnly: true,
			inContentWorld: world
		]
	}
}

fn action_url(action: &AnyObject) -> Option<Retained<NSURL>> {
	unsafe {
		let request: Option<Retained<AnyObject>> = msg_send![action, request];
		let request = request?;
		msg_send![&*request, URL]
	}
}

fn is_sniffies(url: &NSURL) -> bool {
	url.host().is_some_and(|host| {
		let host = host.to_string().to_lowercase();
		host == "sniffies.com" || host.ends_with(".sniffies.com")
	})
}

fn load(webview: &AnyObject, url: &NSURL) {
	let Some(class) = class(c"NSURLRequest") else {
		return;
	};
	unsafe {
		let request: Option<Retained<AnyObject>> =
			msg_send![class, requestWithURL: url];
		if let Some(request) = request {
			let _: *mut AnyObject = msg_send![webview, loadRequest: &*request];
		}
	}
}

fn open_outside(url: &NSURL) {
	let Some(class) = class(c"UIApplication") else {
		return;
	};
	let done: Option<&DynBlock<dyn Fn(Bool)>> = None;
	unsafe {
		let app: Option<Retained<AnyObject>> =
			msg_send![class, sharedApplication];
		let options = make(c"NSDictionary");
		if let (Some(app), Some(options)) = (app, options) {
			let _: () = msg_send![
				&*app,
				openURL: url,
				options: &*options,
				completionHandler: done
			];
		}
	}
}

fn ask(
	message: &NSString,
	cancellable: bool,
	answer: impl Fn(bool) + Clone + 'static,
) {
	let host = SCREEN.with(|screen| {
		screen
			.borrow()
			.as_ref()
			.map(|screen| screen.controller.clone())
	});
	let on_screen = host.as_ref().is_some_and(|host| {
		host.view().is_some_and(|view| view.window().is_some())
	});
	let (Some(host), true, Some(alerts), Some(actions)) = (
		host,
		on_screen,
		class(c"UIAlertController"),
		class(c"UIAlertAction"),
	) else {
		// WebKit raises if a dialog is never answered.
		answer(false);
		return;
	};
	unsafe {
		let title: Option<&NSString> = None;
		let alert: Retained<UIViewController> = msg_send![
			alerts,
			alertControllerWithTitle: title,
			message: message,
			preferredStyle: ALERT_STYLE
		];
		let add = |label: &str, style: isize, value: bool| {
			let answer = answer.clone();
			let handler =
				RcBlock::new(move |_: NonNull<AnyObject>| answer(value));
			let action: Retained<AnyObject> = msg_send![
				actions,
				actionWithTitle: &*NSString::from_str(label),
				style: style,
				handler: &*handler
			];
			let _: () = msg_send![&*alert, addAction: &*action];
		};
		if cancellable {
			add("Cancel", ACTION_CANCEL, false);
		}
		add("OK", ACTION_DEFAULT, true);
		present_on_top(Presentation {
			host,
			controller: alert,
			shown: move |outcome| {
				if outcome.is_err() {
					answer(false);
				}
			},
		});
	}
}

fn save(file: &PathBuf, store: &Map<String, Value>) {
	let written = serde_json::to_vec(store)
		.map_err(|error| error.to_string())
		.and_then(|bytes| {
			fs::write(file, bytes).map_err(|error| error.to_string())
		});
	if let Err(error) = written {
		tracing::warn!("[{TAG}] could not save Peach's settings: {error}");
	}
}

/// The cookies and logins of the Sniffies screen.
pub(crate) fn site_data() -> Option<Retained<AnyObject>> {
	own_data_store().or_else(|| {
		let stores = class(c"WKWebsiteDataStore")?;
		unsafe { msg_send![stores, defaultDataStore] }
	})
}

/// Main thread only: the screen lives there.
pub(crate) fn sniffies_was_open() -> bool {
	SCREEN.with(|screen| {
		screen.borrow().as_ref().is_some_and(|screen| {
			screen
				.controller
				.view()
				.is_some_and(|view| view.window().is_some())
		})
	})
}

/// New messages, while Ed is elsewhere in the app: Peach can have the reply written before he taps in.
/// Does nothing when the Sniffies screen hasn't been opened since the app started.
pub(crate) fn tell_peach(chats: &[(String, String)]) {
	if chats.is_empty() || sniffies_on_screen() {
		return;
	}
	let chats: Vec<Value> = chats
		.iter()
		.map(|(profile, words)| {
			serde_json::json!({ "profile_id": profile, "preview": words })
		})
		.collect();
	let script = format!(
		"document.dispatchEvent(new CustomEvent('peach:new-messages', {{ detail: {} }}));",
		serde_json::json!({ "chats": chats })
	);
	SCREEN.with(|screen| {
		let screen = screen.borrow();
		let Some(screen) = screen.as_ref() else { return };
		let page = screen._delegate.ivars();
		let webview = page.webview.borrow();
		let Some(webview) = webview.as_ref() else { return };
		let frame: Option<&AnyObject> = None;
		let done: Option<&block2::Block<dyn Fn(*mut AnyObject, *mut AnyObject)>> =
			None;
		unsafe {
			let _: () = msg_send![
				&**webview,
				evaluateJavaScript: &*NSString::from_str(&script),
				inFrame: frame,
				inContentWorld: &*page.world,
				completionHandler: done
			];
		}
	});
}

pub(crate) fn sniffies_on_screen() -> bool {
	sniffies_was_open() && app_is_active()
}

fn app_is_active() -> bool {
	let Some(class) = class(c"UIApplication") else {
		return false;
	};
	unsafe {
		let app: Option<Retained<AnyObject>> =
			msg_send![class, sharedApplication];
		app.is_some_and(|app| {
			let state: isize = msg_send![&*app, applicationState];
			state == 0
		})
	}
}

/// iPhone web pages can't vibrate; Peach's hold gestures ask for it anyway.
fn buzz() {
	if let Some(generator) = make(c"UIImpactFeedbackGenerator") {
		let _: () = unsafe { msg_send![&*generator, impactOccurred] };
	}
}

fn own_data_store() -> Option<Retained<AnyObject>> {
	let stores = class(c"WKWebsiteDataStore")?;
	let ids = class(c"NSUUID")?;
	unsafe {
		let selector = objc2::sel!(dataStoreForIdentifier:);
		let supported: bool = msg_send![stores, respondsToSelector: selector];
		if !supported {
			return None;
		}
		let id: Allocated<AnyObject> = msg_send![ids, alloc];
		let id: Option<Retained<AnyObject>> = msg_send![
			id,
			initWithUUIDString: &*NSString::from_str(DATA_STORE_ID)
		];
		let id = id?;
		msg_send![stores, dataStoreForIdentifier: &*id]
	}
}

pub(crate) fn close() {
	let controller = SCREEN.with(|screen| {
		screen.borrow().as_ref().map(|screen| screen.controller.clone())
	});
	if let Some(controller) = controller {
		controller.dismissViewControllerAnimated_completion(true, None);
	}
}

/// Pins one edge or size of `view`; `to` is the matching anchor of something else.
unsafe fn pin(anchor: &AnyObject, to: &AnyObject, gap: f64) {
	unsafe {
		let constraint: Retained<AnyObject> =
			msg_send![anchor, constraintEqualToAnchor: to, constant: gap];
		let _: () = msg_send![&*constraint, setActive: true];
	}
}

/// Like the Home Screen app: the page starts under the status bar and runs to the bottom edge.
fn lay_out(view: &UIView, webview: &UIView, exit: &UIView) {
	view.addSubview(webview);
	view.addSubview(exit);
	unsafe {
		let safe: Retained<AnyObject> = msg_send![view, safeAreaLayoutGuide];
		let safe_top: Retained<AnyObject> = msg_send![&*safe, topAnchor];
		let safe_left: Retained<AnyObject> = msg_send![&*safe, leadingAnchor];
		for child in [webview, exit] {
			let _: () = msg_send![
				child,
				setTranslatesAutoresizingMaskIntoConstraints: false
			];
		}
		let top: Retained<AnyObject> = msg_send![webview, topAnchor];
		pin(&top, &safe_top, 0.0);
		let bottom: Retained<AnyObject> = msg_send![webview, bottomAnchor];
		let edge: Retained<AnyObject> = msg_send![view, bottomAnchor];
		pin(&bottom, &edge, 0.0);
		let left: Retained<AnyObject> = msg_send![webview, leadingAnchor];
		let edge: Retained<AnyObject> = msg_send![view, leadingAnchor];
		pin(&left, &edge, 0.0);
		let right: Retained<AnyObject> = msg_send![webview, trailingAnchor];
		let edge: Retained<AnyObject> = msg_send![view, trailingAnchor];
		pin(&right, &edge, 0.0);

		let top: Retained<AnyObject> = msg_send![exit, topAnchor];
		pin(&top, &safe_top, EXIT_MARGIN);
		let left: Retained<AnyObject> = msg_send![exit, leadingAnchor];
		pin(&left, &safe_left, EXIT_MARGIN);
		let width: Retained<AnyObject> = msg_send![exit, widthAnchor];
		let height: Retained<AnyObject> = msg_send![exit, heightAnchor];
		for size in [width, height] {
			let constraint: Retained<AnyObject> =
				msg_send![&*size, constraintEqualToConstant: EXIT_SIZE];
			let _: () = msg_send![&*constraint, setActive: true];
		}
	}
}

fn exit_button(mtm: MainThreadMarker) -> Option<Retained<UIView>> {
	let buttons = class(c"UIButton")?;
	let images = class(c"UIImage")?;
	let handler = RcBlock::new(|_: NonNull<UIAction>| close());
	unsafe {
		let action =
			UIAction::actionWithHandler(RcBlock::as_ptr(&handler), mtm);
		let button: Retained<UIView> = msg_send![
			buttons,
			buttonWithType: SYSTEM_BUTTON,
			primaryAction: &*action
		];
		let image: Option<Retained<AnyObject>> = msg_send![
			images,
			systemImageNamed: &*NSString::from_str("chevron.left")
		];
		let _: () = msg_send![&*button, setImage: image.as_deref(), forState: 0usize];
		let _: () = msg_send![
			&*button,
			setAccessibilityLabel: &*NSString::from_str("Back to Peach")
		];
		button.setTintColor(Some(&UIColor::whiteColor()));
		button.setBackgroundColor(Some(&UIColor::colorWithWhite_alpha(
			0.15, 0.9,
		)));
		let layer: Retained<AnyObject> = msg_send![&*button, layer];
		let _: () = msg_send![&*layer, setCornerRadius: EXIT_SIZE / 2.0];
		Some(button)
	}
}

fn build(
	mtm: MainThreadMarker,
	script: Option<String>,
	token: Option<String>,
	store_file: PathBuf,
) -> Option<Screen> {
	let mut store = fs::read(&store_file)
		.ok()
		.and_then(|bytes| serde_json::from_slice(&bytes).ok())
		.unwrap_or_else(Map::new);
	if let Some(token) = token {
		store.insert(TOKEN_KEY.to_owned(), Value::String(token));
		save(&store_file, &store);
	}

	let configuration = make(c"WKWebViewConfiguration")?;
	let worlds = class(c"WKContentWorld")?;
	let world: Retained<AnyObject> = unsafe {
		msg_send![worlds, worldWithName: &*NSString::from_str("peach")]
	};
	let site_world: Retained<AnyObject> =
		unsafe { msg_send![worlds, pageWorld] };
	let controller: Retained<AnyObject> =
		unsafe { msg_send![&*configuration, userContentController] };
	let peach = script.and_then(|script| {
		user_script(
			&format!(
				"(function () {{ if (!globalThis.__openPeach) return;\n{script}\n}})();"
			),
			&world,
		)
	});

	let zoom = store.get(ZOOM_KEY).and_then(Value::as_f64);
	let delegate = PeachSniffies::new(
		mtm,
		Page {
			webview: RefCell::new(None),
			exit: RefCell::new(None),
			controller: controller.clone(),
			world: world.clone(),
			site_world,
			peach,
			store: RefCell::new(store),
			store_file,
			stale_bridge: Cell::new(false),
		},
	);
	delegate.install_scripts();

	let content = UIViewController::new(mtm);
	content.setOverrideUserInterfaceStyle(UIUserInterfaceStyle::Dark);
	content.setModalPresentationCapturesStatusBarAppearance(true);
	content.setModalPresentationStyle(UIModalPresentationStyle::OverFullScreen);
	let view = content.view()?;
	view.setBackgroundColor(Some(&UIColor::blackColor()));
	let webview: Retained<UIView> = unsafe {
		if let Some(data_store) = own_data_store() {
			let _: () = msg_send![
				&*configuration,
				setWebsiteDataStore: &*data_store
			];
		}
		let _: () =
			msg_send![&*configuration, setAllowsInlineMediaPlayback: true];
		let _: () = msg_send![
			&*controller,
			addScriptMessageHandler: &*delegate,
			contentWorld: &*world,
			name: &*NSString::from_str("peachStore")
		];
		let webviews = class(c"WKWebView")?;
		let webview: Allocated<UIView> = msg_send![webviews, alloc];
		msg_send![
			webview,
			initWithFrame: view.bounds(),
			configuration: &*configuration
		]
	};
	unsafe {
		let agent =
			NSString::from_str(&crate::api::oauth::user_agent::iphone_safari());
		let _: () = msg_send![&*webview, setCustomUserAgent: &*agent];
		let _: () = msg_send![&*webview, setNavigationDelegate: &*delegate];
		let _: () = msg_send![&*webview, setUIDelegate: &*delegate];
		let _: () =
			msg_send![&*webview, setAllowsBackForwardNavigationGestures: true];
	}
	unsafe {
		let scroller: Retained<AnyObject> = msg_send![&*webview, scrollView];
		let _: () = msg_send![
			&*scroller,
			setContentInsetAdjustmentBehavior: INSETS_NEVER
		];
	}
	let exit = exit_button(mtm)?;
	lay_out(&view, &webview, &exit);
	*delegate.ivars().webview.borrow_mut() = Some(webview.clone());
	*delegate.ivars().exit.borrow_mut() = Some(exit);
	if let Some(zoom) = zoom {
		delegate.zoom(zoom.clamp(ZOOM_MIN, ZOOM_MAX));
	}

	let home = NSURL::URLWithString(&NSString::from_str(HOME))?;
	load(&webview, &home);
	Some(Screen {
		controller: content,
		_delegate: delegate,
	})
}

async fn present(
	window: &WebviewWindow,
	screen: impl FnOnce(
			MainThreadMarker,
		) -> Result<Option<Retained<UIViewController>>, String>
		+ Send
		+ 'static,
) -> Result<bool, String> {
	let (answer, answered) = oneshot::channel();
	window
		.with_webview(move |webview| {
			let Some(mtm) = MainThreadMarker::new() else {
				return;
			};
			crate::peach_alerts::ask_permission();
			let host = unsafe {
				Retained::retain(
					webview.view_controller().cast::<UIViewController>(),
				)
			};
			let (host, controller) = match (host, screen(mtm)) {
				(_, Err(error)) => {
					let _ = answer.send(Err(error));
					return;
				}
				(None, _) => {
					let _ = answer.send(Err("the app window is gone".into()));
					return;
				}
				(_, Ok(None)) => {
					let _ = answer.send(Ok(false));
					return;
				}
				(Some(host), Ok(Some(controller))) => (host, controller),
			};
			if controller.presentingViewController().is_some() {
				let _ = answer.send(Ok(true));
				return;
			}
			present_on_top(Presentation {
				host,
				controller,
				shown: move |outcome| {
					let _ = answer
						.send(outcome.map(|()| true).map_err(str::to_owned));
				},
			});
		})
		.map_err(|error| error.to_string())?;
	answered
		.await
		.unwrap_or_else(|_| Err("Sniffies never reached the screen".into()))
}

/// Shows the Sniffies screen that is already loaded. False when there is none yet.
#[tauri::command]
pub async fn peach_sniffies_show(
	window: WebviewWindow,
) -> Result<bool, String> {
	present(&window, |_| {
		Ok(SCREEN.with(|screen| {
			screen
				.borrow()
				.as_ref()
				.map(|screen| screen.controller.clone())
		}))
	})
	.await
}

#[tauri::command]
pub async fn peach_sniffies_open(
	window: WebviewWindow,
	script: Option<String>,
	token: Option<String>,
) -> Result<bool, String> {
	let folder = window
		.app_handle()
		.path()
		.app_local_data_dir()
		.map_err(|error| error.to_string())?;
	let _ = fs::create_dir_all(&folder);
	present(&window, move |mtm| {
		let screen = build(mtm, script, token, folder.join(STORE_FILE))
			.ok_or("this iPhone can't open the Sniffies screen")?;
		let controller = screen.controller.clone();
		SCREEN.with(|current| *current.borrow_mut() = Some(screen));
		Ok(Some(controller))
	})
	.await
}

/// The app is locked to dark in Info.plist, which also forces a dark keyboard and status bar.
#[tauri::command]
pub fn peach_light_interface(window: WebviewWindow, light: bool) {
	with_webview(&window, TAG, move |_mtm, webview| {
		if let Some(window) = webview.window() {
			window.setOverrideUserInterfaceStyle(if light {
				UIUserInterfaceStyle::Light
			} else {
				UIUserInterfaceStyle::Dark
			});
		}
	});
}

/// Opens one man's chat on the Sniffies screen, for a tapped alert.
#[tauri::command]
pub fn peach_sniffies_chat(window: WebviewWindow, profile: String) {
	let valid = profile.len() == 24
		&& profile.chars().all(|c| c.is_ascii_hexdigit());
	if !valid {
		return;
	}
	with_webview(&window, TAG, move |_, _| {
		let page = SCREEN.with(|screen| {
			screen.borrow().as_ref().map(|screen| screen._delegate.clone())
		});
		let url = NSURL::URLWithString(&NSString::from_str(&format!(
			"{HOME}profile/{profile}/chat"
		)));
		if let (Some(page), Some(url)) = (page, url) {
			if let Some(webview) = &*page.ivars().webview.borrow() {
				load(webview, &url);
			}
		}
	});
}
