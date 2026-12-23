//! Peach: "new message" alerts for Sniffies.
//!
//! A sideloaded copy has no push permission, so nothing can wake it the moment a message lands. Instead the
//! app asks Sniffies what changed since last time, with the login of the Sniffies screen, and posts a local
//! notification: every few minutes while the app is open, and whenever iOS grants a background refresh.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyObject, Bool};
use objc2::MainThreadMarker;
use objc2_foundation::{NSString, NSURL};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::peach_native::{
	class, make, site_data, sniffies_on_screen, sniffies_was_open, tell_peach,
};
use crate::uikit::on_main_thread;

const TAG: &str = "peach-alerts";
const FILE: &str = "peach-alerts.json";
const PREFIX: &str = "peach-sniffies-";
const EVENT: &str = "peach-open-sniffies";
const DEFAULT_HOST: &str = "uswapi2.sniffies.com";
const EVERY: Duration = Duration::from_secs(3 * 60);
const BACKGROUND_EVERY_SECONDS: i64 = 15 * 60;
const TIMEOUT_SECONDS: f64 = 20.0;
const MOST_ALERTS: usize = 3;
const MOST_REMEMBERED: usize = 300;
const PREVIEW_LENGTH: usize = 140;
const WORDS_LENGTH: usize = 500;
const PHOTOS: &str = "https://profile.sniffiesassets.com";
const PHOTO_TIMEOUT_SECONDS: f64 = 8.0;
const PHOTO_MOST_BYTES: usize = 8 * 1024 * 1024;
const PHOTO_QUALITY: f64 = 0.8;
const UTF8: usize = 4;
const ALERT_SOUND_BADGE: usize = 0b111;

static APP: OnceLock<AppHandle> = OnceLock::new();
static STATE: Mutex<Option<State>> = Mutex::new(None);
static CHECKING: AtomicBool = AtomicBool::new(false);
/// A tapped alert waiting for the app to open the Sniffies screen: the profile to show, or empty.
static WANTED: Mutex<Option<String>> = Mutex::new(None);

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct State {
	/// The Sniffies server this login lives on. Empty until the Sniffies screen has been signed in once.
	host: String,
	/// Sniffies' clock at the last look, in milliseconds.
	since: i64,
	/// Conversation id to the time of the message already announced.
	announced: HashMap<String, String>,
}

struct Alert {
	conversation: String,
	at: String,
	profile: Option<String>,
	title: String,
	text: String,
	/// His words alone, for Peach to answer. Empty for a pic or a location.
	words: String,
	photo: Option<String>,
	picture: Option<PathBuf>,
}

fn now_ms() -> i64 {
	SystemTime::now()
		.duration_since(UNIX_EPOCH)
		.map_or(0, |time| i64::try_from(time.as_millis()).unwrap_or(0))
}

fn file() -> Option<PathBuf> {
	let folder = APP.get()?.path().app_local_data_dir().ok()?;
	let _ = fs::create_dir_all(&folder);
	Some(folder.join(FILE))
}

fn read() -> State {
	let mut state = STATE.lock().unwrap_or_else(|error| error.into_inner());
	state
		.get_or_insert_with(|| {
			file()
				.and_then(|file| fs::read(file).ok())
				.and_then(|bytes| serde_json::from_slice(&bytes).ok())
				.unwrap_or_default()
		})
		.clone()
}

fn change(edit: impl FnOnce(&mut State)) {
	let mut next = read();
	edit(&mut next);
	if let (Some(file), Ok(bytes)) = (file(), serde_json::to_vec(&next)) {
		if let Err(error) = fs::write(file, bytes) {
			tracing::warn!("[{TAG}] could not save: {error}");
		}
	}
	*STATE.lock().unwrap_or_else(|error| error.into_inner()) = Some(next);
}

fn is_api_host(host: &str) -> bool {
	host.ends_with(".sniffies.com")
		&& host.contains("api")
		&& host
			.chars()
			.all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// Peach reports which Sniffies server is answering.
pub fn signed_in(host: &str) {
	if is_api_host(host) && read().host != host {
		change(|state| {
			host.clone_into(&mut state.host);
			state.since = now_ms();
		});
	}
}

/// Everything up to now has been on his screen.
pub fn seen() {
	change(|state| state.since = now_ms());
}

pub fn ask_permission() {
	static ASKED: AtomicBool = AtomicBool::new(false);
	if ASKED.swap(true, Ordering::SeqCst) {
		return;
	}
	let done = RcBlock::new(|_: Bool, _: *mut AnyObject| {});
	if let Some(center) = center() {
		unsafe {
			let _: () = msg_send![
				&*center,
				requestAuthorizationWithOptions: ALERT_SOUND_BADGE,
				completionHandler: &*done
			];
		}
	}
}

fn center() -> Option<Retained<AnyObject>> {
	let centers = class(c"UNUserNotificationCenter")?;
	unsafe { msg_send![centers, currentNotificationCenter] }
}

pub fn install(app: &AppHandle) {
	if APP.set(app.clone()).is_err() {
		return;
	}
	tauri::async_runtime::spawn(async {
		loop {
			tokio::time::sleep(EVERY).await;
			check().await;
		}
	});
}

/// Upstream asks for one background refresh at a time, so an earlier one of ours has to share its request.
pub fn earliest(due_seconds: i64) -> i64 {
	if read().host.is_empty() {
		return due_seconds;
	}
	due_seconds.min(now_ms() / 1000 + BACKGROUND_EVERY_SECONDS)
}

pub async fn refreshed() {
	check().await;
	if !read().host.is_empty() {
		crate::api::push::ios::ask_for_refresh(
			now_ms() / 1000 + BACKGROUND_EVERY_SECONDS,
		);
	}
}

/// The app is leaving the screen: ask iOS to wake it later.
pub fn left(_mtm: MainThreadMarker) {
	if sniffies_was_open() {
		seen();
	}
	if !read().host.is_empty() {
		crate::api::push::ios::ask_for_refresh(
			now_ms() / 1000 + BACKGROUND_EVERY_SECONDS,
		);
	}
}

async fn check() {
	let state = read();
	if state.host.is_empty() || CHECKING.swap(true, Ordering::SeqCst) {
		return;
	}
	look(state).await;
	CHECKING.store(false, Ordering::SeqCst);
}

async fn look(state: State) {
	let Some(app) = APP.get() else { return };
	if state.since == 0 {
		seen();
		return;
	}
	let Some(answer) = ask_sniffies(app, &state).await else {
		return;
	};
	let Ok(answer) = serde_json::from_str::<Value>(&answer) else {
		return;
	};
	let next = answer
		.get("serverTimestamp")
		.and_then(|at| at.as_i64().or_else(|| at.as_str()?.parse().ok()))
		.filter(|at| *at > 0)
		.unwrap_or_else(now_ms);
	let mut alerts = fresh(&answer, &state.announced);
	change(|state| {
		state.since = next;
		if state.announced.len() > MOST_REMEMBERED {
			state.announced.clear();
		}
		for alert in &alerts {
			state
				.announced
				.insert(alert.conversation.clone(), alert.at.clone());
		}
	});
	if alerts.is_empty() {
		return;
	}
	let chats: Vec<(String, String)> = alerts
		.iter()
		.filter(|alert| !alert.words.is_empty())
		.filter_map(|alert| Some((alert.profile.clone()?, alert.words.clone())))
		.collect();
	on_main_thread(app, TAG, move |_| tell_peach(&chats));
	if alerts.len() <= MOST_ALERTS {
		for alert in &mut alerts {
			let (Some(profile), Some(photo)) = (&alert.profile, &alert.photo)
			else {
				continue;
			};
			alert.picture = picture(app, profile, photo).await;
		}
	}
	on_main_thread(app, TAG, move |_| announce(&alerts));
}

fn text(value: Option<&Value>) -> Option<&str> {
	value.and_then(Value::as_str).filter(|text| !text.is_empty())
}

fn fresh(answer: &Value, announced: &HashMap<String, String>) -> Vec<Alert> {
	let conversations = answer
		.pointer("/conversationData/conversations")
		.or_else(|| answer.pointer("/data/conversationData/conversations"))
		.and_then(Value::as_array);
	conversations
		.into_iter()
		.flatten()
		.filter_map(|conversation| {
			let unread = conversation.get("unreadCount")?.as_i64()?;
			let flagged = conversation
				.get("systemFlagged")
				.and_then(Value::as_bool)
				.unwrap_or(false);
			if unread <= 0 || flagged {
				return None;
			}
			let id = text(conversation.get("_id"))?;
			let last = conversation.get("lastSentMessage")?;
			let at = text(last.get("createdAt"))?;
			if announced.get(id).is_some_and(|known| known == at) {
				return None;
			}
			let author = last.get("author");
			let profile = text(author)
				.or_else(|| text(author.and_then(|author| author.get("_id"))))
				.filter(|id| {
					id.len() == 24 && id.chars().all(|c| c.is_ascii_hexdigit())
				});
			let words = text(last.get("body")).map(str::trim).unwrap_or("");
			let him = profile.and_then(|id| person(answer, id));
			Some(Alert {
				conversation: id.to_owned(),
				at: at.to_owned(),
				profile: profile.map(str::to_owned),
				title: title(him),
				text: preview(last, words),
				words: words.chars().take(WORDS_LENGTH).collect(),
				photo: him.and_then(photo),
				picture: None,
			})
		})
		.collect()
}

/// The sender, from whichever list of people came with the answer.
fn person<'a>(answer: &'a Value, id: &str) -> Option<&'a Value> {
	[
		"/partialVisitorData",
		"/conversationData/partialUsers",
		"/partialUsers",
		"/users",
		"/data/partialVisitorData",
		"/data/conversationData/partialUsers",
		"/data/partialUsers",
		"/data/users",
	]
	.iter()
	.filter_map(|place| answer.pointer(place))
	.find_map(|people| match people {
		Value::Array(people) => people
			.iter()
			.find(|person| text(person.get("_id")) == Some(id)),
		Value::Object(people) => people.get(id),
		_ => None,
	})
}

/// "34 · Bottom", from what his profile shows.
fn title(him: Option<&Value>) -> String {
	let extended =
		him.and_then(|him| him.pointer("/data/profile/extended"));
	let age = extended
		.and_then(|extended| extended.pointer("/stats/age"))
		.and_then(|age| {
			age.as_u64().or_else(|| age.as_str()?.trim().parse().ok())
		})
		.filter(|age| (18..100).contains(age));
	let position = text(
		extended
			.and_then(|extended| extended.pointer("/sexuality/attitude")),
	);
	let known: Vec<String> = [
		age.map(|age| age.to_string()),
		position.map(str::to_owned),
	]
	.into_iter()
	.flatten()
	.collect();
	if known.is_empty() {
		"New message".to_owned()
	} else {
		known.join(" \u{b7} ")
	}
}

/// His main picture, only when Sniffies rates it fine to show: this ends up on a lock screen.
fn photo(him: &Value) -> Option<String> {
	let photos = him.pointer("/data/profile/images")?.as_array()?;
	let main = photos
		.iter()
		.find(|photo| {
			photo.get("isPrimary").and_then(Value::as_bool) == Some(true)
		})
		.or_else(|| photos.first())?;
	if text(main.get("classification")) != Some("SFW") {
		return None;
	}
	let path = text(main.get("path"))?;
	path.chars()
		.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
		.then(|| path.to_owned())
}

fn preview(last: &Value, words: &str) -> String {
	if !words.is_empty() {
		return words.chars().take(PREVIEW_LENGTH).collect();
	}
	let kind = text(last.pointer("/embed/type")).unwrap_or("");
	if kind.contains("SPOT") {
		return "\u{1f4cd} Sent you his location".to_owned();
	}
	let pics = last
		.get("files")
		.and_then(Value::as_array)
		.map_or(0, Vec::len);
	if pics > 1 {
		return format!("\u{1f4f7} Sent you {pics} pics");
	}
	if pics == 1 || last.get("file").is_some_and(|file| !file.is_null()) {
		return "\u{1f4f7} Sent you a pic".to_owned();
	}
	"Sent you something".to_owned()
}

fn announce(alerts: &[Alert]) {
	if sniffies_on_screen() {
		return;
	}
	if alerts.len() > MOST_ALERTS {
		let lines: Vec<&str> = alerts
			.iter()
			.take(MOST_ALERTS)
			.map(|alert| alert.text.as_str())
			.collect();
		post(
			"many",
			&format!("{} guys messaged you", alerts.len()),
			&lines.join("\n"),
			None,
		);
		return;
	}
	for alert in alerts {
		post(
			alert.profile.as_deref().unwrap_or("one"),
			&alert.title,
			&alert.text,
			alert.picture.as_deref(),
		);
	}
}

/// iOS moves the file into its own storage, so a picture is used once.
fn attachment(picture: &Path) -> Option<Retained<AnyObject>> {
	let attachments = class(c"UNNotificationAttachment")?;
	let arrays = class(c"NSArray")?;
	let url = NSURL::fileURLWithPath(&NSString::from_str(picture.to_str()?));
	let options: Option<&AnyObject> = None;
	let error: *mut *mut AnyObject = std::ptr::null_mut();
	unsafe {
		let made: Option<Retained<AnyObject>> = msg_send![
			attachments,
			attachmentWithIdentifier: &*NSString::from_str("photo"),
			URL: &*url,
			options: options,
			error: error
		];
		let made = made?;
		msg_send![arrays, arrayWithObject: &*made]
	}
}

fn post(id: &str, title: &str, body: &str, picture: Option<&Path>) {
	let (Some(center), Some(content), Some(sounds), Some(requests)) = (
		center(),
		make(c"UNMutableNotificationContent"),
		class(c"UNNotificationSound"),
		class(c"UNNotificationRequest"),
	) else {
		return;
	};
	let trigger: Option<&AnyObject> = None;
	let done = RcBlock::new(|_: *mut AnyObject| {});
	unsafe {
		let sound: Option<Retained<AnyObject>> =
			msg_send![sounds, defaultSound];
		let _: () =
			msg_send![&*content, setTitle: &*NSString::from_str(title)];
		let _: () = msg_send![&*content, setBody: &*NSString::from_str(body)];
		let _: () = msg_send![
			&*content,
			setThreadIdentifier: &*NSString::from_str("sniffies")
		];
		let _: () = msg_send![&*content, setSound: sound.as_deref()];
		if let Some(picture) = picture.and_then(attachment) {
			let _: () = msg_send![&*content, setAttachments: &*picture];
		}
		let request: Retained<AnyObject> = msg_send![
			requests,
			requestWithIdentifier: &*NSString::from_str(&format!("{PREFIX}{id}")),
			content: &*content,
			trigger: trigger
		];
		let _: () = msg_send![
			&*center,
			addNotificationRequest: &*request,
			withCompletionHandler: &*done
		];
	}
}

/// Whether a notification is one of these, so the app shows it even while open.
pub fn is_ours(id: &str) -> bool {
	id.starts_with(PREFIX)
}

/// True when the tapped notification was one of these.
pub fn tapped(id: &str) -> bool {
	let Some(profile) = id.strip_prefix(PREFIX) else {
		return false;
	};
	let profile = if profile.len() == 24 { profile } else { "" };
	*WANTED.lock().unwrap_or_else(|error| error.into_inner()) =
		Some(profile.to_owned());
	if let Some(app) = APP.get() {
		let _ = app.emit(EVENT, ());
	}
	true
}

/// The chat a tapped alert asked for, once.
#[tauri::command]
pub fn peach_sniffies_wanted() -> Option<String> {
	WANTED
		.lock()
		.unwrap_or_else(|error| error.into_inner())
		.take()
}

async fn ask_sniffies(app: &AppHandle, state: &State) -> Option<String> {
	let host = if state.host.is_empty() {
		DEFAULT_HOST.to_owned()
	} else {
		state.host.clone()
	};
	let (sender, receiver) = oneshot::channel();
	let cookie_host = host.clone();
	on_main_thread(app, TAG, move |_| read_cookies(&cookie_host, sender));
	let cookies = receiver.await.ok().filter(|cookies| !cookies.is_empty())?;

	let (sender, receiver) = oneshot::channel();
	let url = format!(
		"https://{host}/api/v2/refresh/chat-data?timeThreshold={}",
		state.since
	);
	on_main_thread(app, TAG, move |_| fetch(&url, &cookies, sender));
	receiver.await.ok().flatten()
}

type Once<T> = std::cell::Cell<Option<oneshot::Sender<T>>>;

/// Sniffies' own cookies for one server, as that server would be sent them. They go nowhere else.
fn read_cookies(host: &str, sender: oneshot::Sender<String>) {
	let Some(data) = site_data() else { return };
	let host = host.to_owned();
	let answer: Once<String> = std::cell::Cell::new(Some(sender));
	let kept = data.clone();
	let read = RcBlock::new(move |cookies: NonNull<AnyObject>| {
		let _alive = &kept;
		let Some(sender) = answer.take() else { return };
		let cookies = unsafe { cookies.as_ref() };
		let count: usize = unsafe { msg_send![cookies, count] };
		let mut pairs = Vec::new();
		for index in 0..count {
			unsafe {
				let cookie: Retained<AnyObject> =
					msg_send![cookies, objectAtIndex: index];
				let domain: Retained<NSString> = msg_send![&*cookie, domain];
				let domain = domain.to_string().to_lowercase();
				let domain = domain.trim_start_matches('.');
				if host != domain && !host.ends_with(&format!(".{domain}")) {
					continue;
				}
				let name: Retained<NSString> = msg_send![&*cookie, name];
				let value: Retained<NSString> = msg_send![&*cookie, value];
				pairs.push(format!("{name}={value}"));
			}
		}
		let _ = sender.send(pairs.join("; "));
	});
	unsafe {
		let jar: Retained<AnyObject> = msg_send![&*data, httpCookieStore];
		let _: () = msg_send![&*jar, getAllCookies: &*read];
	}
}

/// His photo as a file iOS can show, or nothing. No cookies: these are public addresses.
async fn picture(
	app: &AppHandle,
	profile: &str,
	photo: &str,
) -> Option<PathBuf> {
	let (sender, receiver) = oneshot::channel();
	let url = format!("{PHOTOS}/{profile}/{photo}");
	on_main_thread(app, TAG, move |_| fetch_photo(&url, sender));
	let bytes = receiver.await.ok().flatten()?;
	let file = std::env::temp_dir().join(format!("peach-{profile}.jpg"));
	fs::write(&file, bytes).ok()?;
	Some(file)
}

#[link(name = "UIKit", kind = "framework")]
unsafe extern "C" {
	/// Autoreleased `NSData`, or null.
	fn UIImageJPEGRepresentation(
		image: *mut AnyObject,
		quality: f64,
	) -> *mut AnyObject;
}

fn fetch_photo(url: &str, sender: oneshot::Sender<Option<Vec<u8>>>) {
	let (Some(url), Some(requests), Some(settings), Some(sessions)) = (
		NSURL::URLWithString(&NSString::from_str(url)),
		class(c"NSMutableURLRequest"),
		class(c"NSURLSessionConfiguration"),
		class(c"NSURLSession"),
	) else {
		return;
	};
	let answer: Once<Option<Vec<u8>>> = std::cell::Cell::new(Some(sender));
	let done = RcBlock::new(
		move |data: *mut AnyObject,
		      response: *mut AnyObject,
		      _: *mut AnyObject| {
			let Some(sender) = answer.take() else { return };
			let _ = sender.send(unsafe { jpeg(data, response) });
		},
	);
	unsafe {
		let request: Retained<AnyObject> =
			msg_send![requests, requestWithURL: &*url];
		let _: () =
			msg_send![&*request, setTimeoutInterval: PHOTO_TIMEOUT_SECONDS];
		let settings: Retained<AnyObject> =
			msg_send![settings, ephemeralSessionConfiguration];
		let session: Retained<AnyObject> =
			msg_send![sessions, sessionWithConfiguration: &*settings];
		let task: Retained<AnyObject> = msg_send![
			&*session,
			dataTaskWithRequest: &*request,
			completionHandler: &*done
		];
		let _: () = msg_send![&*task, resume];
		let _: () = msg_send![&*session, finishTasksAndInvalidate];
	}
}

/// Sniffies serves WebP, which notifications don't take.
unsafe fn jpeg(
	data: *mut AnyObject,
	response: *mut AnyObject,
) -> Option<Vec<u8>> {
	unsafe {
		let data = data.as_ref()?;
		let response = response.as_ref()?;
		let status: isize = msg_send![response, statusCode];
		let length: usize = msg_send![data, length];
		if status != 200 || length == 0 || length > PHOTO_MOST_BYTES {
			return None;
		}
		let images = class(c"UIImage")?;
		let image: Option<Retained<AnyObject>> =
			msg_send![images, imageWithData: data];
		let image = image?;
		let jpeg = UIImageJPEGRepresentation(
			Retained::as_ptr(&image).cast_mut(),
			PHOTO_QUALITY,
		)
		.as_ref()?;
		let length: usize = msg_send![jpeg, length];
		let mut bytes = vec![0_u8; length];
		let into: *mut std::ffi::c_void = bytes.as_mut_ptr().cast();
		let _: () = msg_send![jpeg, getBytes: into, length: length];
		Some(bytes)
	}
}

fn fetch(url: &str, cookies: &str, sender: oneshot::Sender<Option<String>>) {
	let (Some(url), Some(requests), Some(settings), Some(sessions)) = (
		NSURL::URLWithString(&NSString::from_str(url)),
		class(c"NSMutableURLRequest"),
		class(c"NSURLSessionConfiguration"),
		class(c"NSURLSession"),
	) else {
		return;
	};
	let answer: Once<Option<String>> = std::cell::Cell::new(Some(sender));
	let done = RcBlock::new(
		move |data: *mut AnyObject,
		      response: *mut AnyObject,
		      _: *mut AnyObject| {
			let Some(sender) = answer.take() else { return };
			let _ = sender.send(unsafe { body(data, response) });
		},
	);
	let agent = crate::api::oauth::user_agent::iphone_safari();
	unsafe {
		let request: Retained<AnyObject> =
			msg_send![requests, requestWithURL: &*url];
		let _: () =
			msg_send![&*request, setHTTPShouldHandleCookies: false];
		let _: () =
			msg_send![&*request, setTimeoutInterval: TIMEOUT_SECONDS];
		for (name, value) in [
			("Cookie", cookies),
			("User-Agent", &agent),
			("Accept", "application/json, text/plain, */*"),
			("Origin", "https://sniffies.com"),
			("Referer", "https://sniffies.com/"),
		] {
			let _: () = msg_send![
				&*request,
				setValue: &*NSString::from_str(value),
				forHTTPHeaderField: &*NSString::from_str(name)
			];
		}
		let settings: Retained<AnyObject> =
			msg_send![settings, ephemeralSessionConfiguration];
		let session: Retained<AnyObject> =
			msg_send![sessions, sessionWithConfiguration: &*settings];
		let task: Retained<AnyObject> = msg_send![
			&*session,
			dataTaskWithRequest: &*request,
			completionHandler: &*done
		];
		let _: () = msg_send![&*task, resume];
		let _: () = msg_send![&*session, finishTasksAndInvalidate];
	}
}

unsafe fn body(
	data: *mut AnyObject,
	response: *mut AnyObject,
) -> Option<String> {
	unsafe {
		let data = data.as_ref()?;
		let response = response.as_ref()?;
		let status: isize = msg_send![response, statusCode];
		if status != 200 {
			tracing::warn!("[{TAG}] Sniffies answered {status}");
			return None;
		}
		let strings = class(c"NSString")?;
		let string: Allocated<NSString> = msg_send![strings, alloc];
		let string: Option<Retained<NSString>> =
			msg_send![string, initWithData: data, encoding: UTF8];
		string.map(|string| string.to_string())
	}
}
