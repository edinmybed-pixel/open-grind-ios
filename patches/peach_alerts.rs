//! Peach: "new message" alerts for Sniffies.
//!
//! A sideloaded copy has no push permission, so nothing can wake it the moment a message lands. Instead the
//! app asks Sniffies what changed since last time, with the login of the Sniffies screen, and posts a local
//! notification: every minute while the app is open, and whenever iOS grants a background refresh.
//!
//! The Peach Alerts web app covers the rest. It can get real push, so it hands its push address over with a
//! `peachapp://push` link, this file gives that address to Sniffies, and a tapped alert comes back as
//! `peachapp://sniffies?profile=…`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyObject, Bool};
use objc2::MainThreadMarker;
use objc2_foundation::{NSString, NSURL};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::peach_native::{
	class, close, make, site_data, sniffies_on_screen, sniffies_was_open,
	tell_peach,
};
use crate::uikit::on_main_thread;

const TAG: &str = "peach-alerts";
const FILE: &str = "peach-alerts.json";
const PREFIX: &str = "peach-sniffies-";
const EVENT: &str = "peach-open-sniffies";
const DEFAULT_HOST: &str = "uswapi2.sniffies.com";
const EVERY_MS: i64 = 60 * 1000;
const TICK: Duration = Duration::from_secs(5);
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
const LINK_PUSH: &str = "peachapp://push?s=";
const LINK_CHAT: &str = "peachapp://sniffies";
const LINK_PAIR: &str = "peachapp://pair?k=";
const PAIR_EVENT: &str = "peach-pair";
const NEW_EVENT: &str = "peach-sniffies-new";
const LONGEST_CURSOR: usize = 512;
/// Peach Alerts only runs from the iPhone Home Screen, so its address is always one of Apple's.
const APPLE_PUSH: &str = "https://web.push.apple.com/";
const LONGEST_SIGNUP: usize = 4096;
const SIGN_UP_AGAIN_MS: i64 = 60 * 60 * 1000;
/// After a tap on a real push alert, these local ones would only repeat it.
const PUSH_TRUSTED_MS: i64 = 7 * 24 * 60 * 60 * 1000;

static APP: OnceLock<AppHandle> = OnceLock::new();
static STATE: Mutex<Option<State>> = Mutex::new(None);
static CHECKING: AtomicBool = AtomicBool::new(false);
/// When the one background refresh iOS holds for us is due, in seconds. Zero when none is waiting.
static DUE: AtomicI64 = AtomicI64::new(0);
/// A tapped alert waiting for the app to open the Sniffies screen: the profile to show, or empty.
static WANTED: Mutex<Option<String>> = Mutex::new(None);
/// The key from a tapped pair link, until the app picks it up.
static PAIR_KEY: Mutex<Option<String>> = Mutex::new(None);
/// A push address waiting for his yes. Any app can open a link, so it is never used without asking.
static OFFERED: Mutex<Option<Value>> = Mutex::new(None);

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct State {
	/// The Sniffies server this login lives on. Empty until the Sniffies screen has been signed in once.
	host: String,
	/// Sniffies' clock at the last look, in milliseconds.
	since: i64,
	/// Conversation id to the time of the message already announced.
	announced: HashMap<String, String>,
	/// The push address of Peach Alerts, once he said yes to it.
	push: Option<Value>,
	/// When Sniffies last accepted that address.
	push_signed_up: i64,
	/// When he last tapped an alert that came through it.
	push_tapped: i64,
	/// Decoy contacts are on: an alert says a message came and nothing else.
	plain: bool,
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
			// A new login doesn't have the push address yet.
			state.push_signed_up = 0;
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
		// The clock on the wall, not a one-minute sleep: iOS freezes a sleep while the app is closed, so
		// coming back used to wait out the rest of that minute first.
		let mut checked = 0;
		loop {
			tokio::time::sleep(TICK).await;
			if (0..EVERY_MS).contains(&(now_ms() - checked)) {
				continue;
			}
			checked = now_ms();
			check().await;
			sign_up_again().await;
		}
	});
}

/// iOS keeps one background refresh, and a new request replaces the last. Keep the soonest one, or our 15
/// minutes would push back the minute Open Grind asks for to sign up for Grindr's alerts again.
pub fn earliest(due_seconds: i64) -> i64 {
	let mut due = due_seconds;
	let waiting = DUE.load(Ordering::SeqCst);
	if waiting > 0 {
		due = due.min(waiting);
	}
	if !read().host.is_empty() {
		due = due.min(now_ms() / 1000 + BACKGROUND_EVERY_SECONDS);
	}
	DUE.store(due, Ordering::SeqCst);
	due
}

/// iOS just used up the refresh it was holding.
pub fn refresh_began() {
	DUE.store(0, Ordering::SeqCst);
}

pub async fn refreshed() {
	check().await;
	sign_up_again().await;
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
	let _ = app.emit(NEW_EVENT, ());
	let chats: Vec<(String, String)> = alerts
		.iter()
		.filter(|alert| !alert.words.is_empty())
		.filter_map(|alert| Some((alert.profile.clone()?, alert.words.clone())))
		.collect();
	on_main_thread(app, TAG, move |_| tell_peach(&chats));
	if now_ms() - state.push_tapped <= PUSH_TRUSTED_MS {
		return;
	}
	// Read again: he may have switched it while Sniffies was answering.
	if read().plain {
		for alert in &mut alerts {
			"New message".clone_into(&mut alert.title);
			alert.text.clear();
		}
	} else if alerts.len() <= MOST_ALERTS {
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
				.filter(|id| is_profile(id));
			let words = text(last.get("body")).map(str::trim).unwrap_or("");
			let him = profile.and_then(|id| person(answer, id));
			Some(Alert {
				conversation: id.to_owned(),
				at: at.to_owned(),
				profile: profile.map(str::to_owned),
				title: title(him),
				text: match late(at, now_ms()) {
					Some(ago) => format!("{ago} \u{b7} {}", preview(last, words)),
					None => preview(last, words),
				},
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

/// "12 min ago", once a message is old enough that the alert would look like it just came in.
fn late(at: &str, now: i64) -> Option<String> {
	let minutes = (now - sent_ms(at)?) / 60_000;
	match minutes {
		i64::MIN..=1 => None,
		2..=59 => Some(format!("{minutes} min ago")),
		60..=1439 => Some(format!("{} h ago", minutes / 60)),
		_ => Some(format!("{} d ago", minutes / 1440)),
	}
}

/// Sniffies writes times as 2026-12-26T22:47:28.123Z. Anything else is left alone.
fn sent_ms(at: &str) -> Option<i64> {
	if !at.ends_with('Z') || at.get(10..11)? != "T" {
		return None;
	}
	let number = |from: usize, to: usize| at.get(from..to)?.parse::<i64>().ok();
	let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
	let (hour, minute, second) =
		(number(11, 13)?, number(14, 16)?, number(17, 19)?);
	// Days since 1970, counting years from March so a leap day comes last.
	let year = if month <= 2 { year - 1 } else { year };
	let era = year.div_euclid(400);
	let of_era = year.rem_euclid(400);
	let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
	let days = era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100
		+ of_year
		- 719_468;
	Some((((days * 24 + hour) * 60 + minute) * 60 + second) * 1000)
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
			&if lines.iter().all(|line| line.is_empty()) {
				format!("{} new messages", alerts.len())
			} else {
				format!("{} guys messaged you", alerts.len())
			},
			lines.join("\n").trim(),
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
	want(profile);
	true
}

fn want(profile: &str) {
	let profile = if is_profile(profile) { profile } else { "" };
	*WANTED.lock().unwrap_or_else(|error| error.into_inner()) =
		Some(profile.to_owned());
	tell_app();
}

fn tell_app() {
	if let Some(app) = APP.get() {
		let _ = app.emit(EVENT, ());
	}
}

fn is_profile(id: &str) -> bool {
	id.len() == 24 && id.chars().all(|c| c.is_ascii_hexdigit())
}

/// The key from a tapped pair link, once.
#[tauri::command]
pub fn peach_pair_key() -> Option<String> {
	PAIR_KEY.lock().unwrap_or_else(|error| error.into_inner()).take()
}

/// True when the link is one of Peach's own.
pub fn opened(url: &str) -> bool {
	if let Some(key) = url.strip_prefix(LINK_PAIR) {
		*PAIR_KEY.lock().unwrap_or_else(|error| error.into_inner()) =
			Some(key.to_owned());
		if let Some(app) = APP.get() {
			on_main_thread(app, TAG, |_| close());
			let _ = app.emit(PAIR_EVENT, ());
		}
		return true;
	}
	if let Some(packed) = url.strip_prefix(LINK_PUSH) {
		if let Some(address) = push_address(packed) {
			*OFFERED.lock().unwrap_or_else(|error| error.into_inner()) =
				Some(address);
			// The question shows in the app itself, which the Sniffies screen would cover.
			if let Some(app) = APP.get() {
				on_main_thread(app, TAG, |_| close());
			}
			tell_app();
		}
		return true;
	}
	let Some(rest) = url.strip_prefix(LINK_CHAT) else {
		return false;
	};
	let profile = rest
		.trim_start_matches('/')
		.strip_prefix("?profile=")
		.unwrap_or("");
	if is_profile(profile) {
		change(|state| state.push_tapped = now_ms());
	}
	want(profile);
	true
}

/// Only the fields Sniffies' own site sends, and only an address at Apple.
fn push_address(packed: &str) -> Option<Value> {
	if packed.len() > LONGEST_SIGNUP {
		return None;
	}
	let bytes = URL_SAFE_NO_PAD.decode(packed).ok()?;
	let sent: Value = serde_json::from_slice(&bytes).ok()?;
	let endpoint = text(sent.get("endpoint"))?;
	if !endpoint.starts_with(APPLE_PUSH) {
		return None;
	}
	let p256dh = text(sent.pointer("/keys/p256dh"))?;
	let auth = text(sent.pointer("/keys/auth"))?;
	Some(json!({
		"endpoint": endpoint,
		"expirationTime": null,
		"keys": { "p256dh": p256dh, "auth": auth }
	}))
}

/// Whether Peach Alerts is waiting for a yes.
#[tauri::command]
pub fn peach_push_offered() -> bool {
	OFFERED
		.lock()
		.unwrap_or_else(|error| error.into_inner())
		.is_some()
}

#[tauri::command]
pub fn peach_push_declined() {
	*OFFERED.lock().unwrap_or_else(|error| error.into_inner()) = None;
}

/// He said yes: give the address to Sniffies, with the login of the Sniffies screen.
#[tauri::command]
pub async fn peach_push_accept(app: AppHandle) -> Result<(), String> {
	let offered = OFFERED
		.lock()
		.unwrap_or_else(|error| error.into_inner())
		.clone();
	let address = offered.ok_or("Tap Connect in Peach Alerts again")?;
	sign_up(&app, &address).await?;
	change(|state| {
		state.push = Some(address);
		state.push_signed_up = now_ms();
	});
	peach_push_declined();
	Ok(())
}

async fn sign_up(app: &AppHandle, address: &Value) -> Result<(), String> {
	let host = read().host;
	if host.is_empty() {
		return Err("Log in on the Sniffies tab first, then try again".into());
	}
	send(
		app,
		&host,
		"POST",
		"/api/notifications/subscribe",
		address,
	)
	.await?;
	// The switch in Sniffies' own notification settings. Off means it sends nothing to any address.
	send(
		app,
		&host,
		"PUT",
		"/api/visitor/current/options",
		&json!({ "allowWebPush": true }),
	)
	.await
}

/// Sniffies drops addresses, on a logout for one, so repeat the signup every hour.
async fn sign_up_again() {
	let state = read();
	let (Some(app), Some(address)) = (APP.get(), &state.push) else {
		return;
	};
	if state.host.is_empty()
		|| now_ms() - state.push_signed_up < SIGN_UP_AGAIN_MS
	{
		return;
	}
	let done = send(
		app,
		&state.host,
		"POST",
		"/api/notifications/subscribe",
		address,
	)
	.await;
	match done {
		Ok(()) => change(|state| state.push_signed_up = now_ms()),
		Err(error) => tracing::warn!("[{TAG}] push signup: {error}"),
	}
}

async fn send(
	app: &AppHandle,
	host: &str,
	method: &'static str,
	path: &str,
	body: &Value,
) -> Result<(), String> {
	let cookies = cookies_for(app, host)
		.await
		.ok_or("Log in on the Sniffies tab first, then try again")?;
	let (sender, receiver) = oneshot::channel();
	let url = format!("https://{host}{path}");
	let body = body.to_string();
	on_main_thread(app, TAG, move |_| {
		fetch(&url, &cookies, Some((method, &body)), sender);
	});
	match receiver.await {
		Ok(Ok(_)) => Ok(()),
		Ok(Err(0)) | Err(_) => Err("Couldn't reach Sniffies".into()),
		Ok(Err(401 | 403)) => {
			Err("Sniffies wants you to log in again on the Sniffies tab".into())
		}
		Ok(Err(status)) => {
			Err(format!("Sniffies said no to the signup ({status})"))
		}
	}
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
	let cookies = cookies_for(app, &host).await?;

	let (sender, receiver) = oneshot::channel();
	let url = format!(
		"https://{host}/api/v2/refresh/chat-data?timeThreshold={}",
		state.since
	);
	on_main_thread(app, TAG, move |_| fetch(&url, &cookies, None, sender));
	receiver.await.ok()?.ok()
}

/// Something from Sniffies for the app's own inbox. "login" when the Sniffies tab isn't signed in.
async fn get(app: &AppHandle, path: &str) -> Result<String, String> {
	let host = read().host;
	if host.is_empty() {
		return Err("login".into());
	}
	let cookies = cookies_for(app, &host).await.ok_or("login")?;
	let (sender, receiver) = oneshot::channel();
	let url = format!("https://{host}{path}");
	on_main_thread(app, TAG, move |_| fetch(&url, &cookies, None, sender));
	match receiver.await {
		Ok(Ok(answer)) => Ok(answer),
		Ok(Err(401 | 403)) => Err("login".into()),
		Ok(Err(status)) => Err(format!("Sniffies answered {status}")),
		Err(_) => Err("Couldn't reach Sniffies".into()),
	}
}

/// Every Sniffies chat, the same list its own site loads first.
#[tauri::command]
pub async fn peach_sniffies_inbox(app: AppHandle) -> Result<String, String> {
	get(&app, "/api/v2/post-authentication/chat-data").await
}

/// One man's profile, for an inbox row Sniffies' chat list sent without his details.
#[tauri::command]
pub async fn peach_sniffies_profile(
	app: AppHandle,
	profile: String,
) -> Result<String, String> {
	if !is_profile(&profile) {
		return Err("Not a Sniffies profile".into());
	}
	if read().host.is_empty() {
		return Err("login".into());
	}
	// Peach's own capture (2026-11-04): only this host answers /api/user/full, the others say 403.
	let cookies = cookies_for(&app, DEFAULT_HOST).await.ok_or("login")?;
	let (sender, receiver) = oneshot::channel();
	let url = format!("https://{DEFAULT_HOST}/api/user/full");
	let body = json!({ "userId": profile }).to_string();
	on_main_thread(&app, TAG, move |_| {
		fetch(&url, &cookies, Some(("POST", &body)), sender);
	});
	match receiver.await {
		Ok(Ok(answer)) => Ok(answer),
		Ok(Err(401 | 403)) => Err("login".into()),
		Ok(Err(status)) => Err(format!("Sniffies answered {status}")),
		Err(_) => Err("Couldn't reach Sniffies".into()),
	}
}

/// One page of the pics one man sent.
#[tauri::command]
pub async fn peach_sniffies_shared(
	app: AppHandle,
	profile: String,
	cursor: Option<String>,
) -> Result<String, String> {
	if !is_profile(&profile) {
		return Err("Not a Sniffies profile".into());
	}
	let mut path = format!("/api/v2/inbox/shared-media?userIdTo={profile}");
	if let Some(cursor) = cursor {
		if cursor.len() > LONGEST_CURSOR {
			return Err("Not a Sniffies page".into());
		}
		path.push_str("&cursor=");
		for byte in cursor.bytes() {
			if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
				path.push(char::from(byte));
			} else {
				path.push_str(&format!("%{byte:02X}"));
			}
		}
	}
	get(&app, &path).await
}

#[tauri::command]
pub fn peach_plain_alerts(on: bool) {
	if read().plain != on {
		change(|state| state.plain = on);
	}
}

async fn cookies_for(app: &AppHandle, host: &str) -> Option<String> {
	let (sender, receiver) = oneshot::channel();
	let host = host.to_owned();
	on_main_thread(app, TAG, move |_| read_cookies(&host, sender));
	receiver.await.ok().filter(|cookies| !cookies.is_empty())
}

/// What Sniffies answered, or its error status. 0 when it never answered.
type Answer = Result<String, isize>;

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

fn fetch(
	url: &str,
	cookies: &str,
	change: Option<(&str, &str)>,
	sender: oneshot::Sender<Answer>,
) {
	let (Some(url), Some(requests), Some(settings), Some(sessions)) = (
		NSURL::URLWithString(&NSString::from_str(url)),
		class(c"NSMutableURLRequest"),
		class(c"NSURLSessionConfiguration"),
		class(c"NSURLSession"),
	) else {
		return;
	};
	let answer: Once<Answer> = std::cell::Cell::new(Some(sender));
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
		if let Some((method, body)) = change {
			let _: () = msg_send![
				&*request,
				setHTTPMethod: &*NSString::from_str(method)
			];
			let _: () = msg_send![
				&*request,
				setValue: &*NSString::from_str("application/json"),
				forHTTPHeaderField: &*NSString::from_str("Content-Type")
			];
			let bytes: Option<Retained<AnyObject>> = msg_send![
				&*NSString::from_str(body),
				dataUsingEncoding: UTF8
			];
			let _: () = msg_send![&*request, setHTTPBody: bytes.as_deref()];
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

unsafe fn body(data: *mut AnyObject, response: *mut AnyObject) -> Answer {
	unsafe {
		let response = response.as_ref().ok_or(0isize)?;
		let status: isize = msg_send![response, statusCode];
		if !(200..300).contains(&status) {
			tracing::warn!("[{TAG}] Sniffies answered {status}");
			return Err(status);
		}
		let (Some(data), Some(strings)) = (data.as_ref(), class(c"NSString"))
		else {
			return Ok(String::new());
		};
		let string: Allocated<NSString> = msg_send![strings, alloc];
		let string: Option<Retained<NSString>> =
			msg_send![string, initWithData: data, encoding: UTF8];
		Ok(string.map(|string| string.to_string()).unwrap_or_default())
	}
}
