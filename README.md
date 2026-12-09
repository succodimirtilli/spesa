CallSync

Keep the call log of two Android phones in sync.

CallSync pairs two Android phones and keeps their call history aligned. Calls made, received, or missed on one phone show up in the call log of the other, so both devices share the same complete history. It is useful if you carry a work phone and a personal phone, switch between two devices, or share a line with someone who needs to see every call.

Features
Two-way sync. Incoming, outgoing, missed and rejected calls are copied in both directions.
Native call log. Synced calls are written into Android's own call log, so they appear in the stock Phone app and in any dialer, not only inside CallSync.
Simple pairing. Pair the two phones once by scanning a QR code or typing a 6-digit code.
No duplicates. Every call has a unique fingerprint (number, timestamp, duration, type), so a call is never copied twice, even after reinstalling the app or syncing again.
Works offline. Calls made without a connection are queued on the phone and sent as soon as the network is back.
Battery-friendly. Sync runs when a call ends and in periodic background jobs through Android WorkManager. No service runs all the time.
Origin label. Each synced entry can be tagged with the device it came from (for example "from Work phone"), so you always know where a call really happened.
Selective sync. You can exclude numbers, contacts, or call types (for example, do not sync missed calls).
History import. When you first pair, you can choose to import the last 7, 30 or 90 days of calls.
Unpair at any time. Unpairing stops the sync. Calls that were already copied can be kept or removed.
How it works
┌──────────────┐        encrypted         ┌──────────────┐
│   Phone A    │ ───── call events ─────► │              │
│  (CallSync)  │ ◄─────────────────────── │  Sync relay  │
└──────────────┘                          │   (cloud)    │
┌──────────────┐                          │              │
│   Phone B    │ ───── call events ─────► │              │
│  (CallSync)  │ ◄─────────────────────── │              │
└──────────────┘                          └──────────────┘
When a call ends, CallSync reads the new entry from CallLog.Calls.
The entry becomes a small call event (number, date, duration, type, origin device). The event is encrypted on the phone and added to a local queue.
The queue is sent to the sync relay. The relay stores only encrypted events and cannot read their content.
The paired phone downloads the new events, decrypts them, checks their fingerprints against what it already has, and writes the new ones into its own call log.
Pairing and encryption
Pairing creates a shared secret between the two phones, exchanged through the QR code or the 6-digit code. The secret never leaves the two devices.
Call events are encrypted end to end with AES-256-GCM, using a key derived from the shared secret.
The relay sees only a random pair identifier and encrypted data. It never sees phone numbers or contact names.
Conflict handling

The Android call log only ever gets new entries added, so real conflicts are rare. CallSync:

ignores events whose fingerprint already exists on the device;
tolerates small clock differences between the two phones (±2 seconds) when comparing calls;
never deletes a local entry unless you explicitly choose "remove synced calls" when unpairing.
Requirements
Two Android phones running Android 8.0 (API 26) or later
An internet connection (Wi-Fi or mobile data) on both phones, at least from time to time
These permissions on both phones:
READ_CALL_LOG and WRITE_CALL_LOG, to read and write the call log
READ_PHONE_STATE, to know when a call ends
READ_CONTACTS (optional), to show names and filter contacts
POST_NOTIFICATIONS (Android 13+, optional), for sync notifications

iOS is not supported. iPhones do not let third-party apps read or write the call history.

Installation

CallSync is distributed as an APK.

Download CallSync-x.y.z.apk from the Releases page.
On each phone, allow installs from this source and install the APK.
Open CallSync and grant the call log permissions.
On Phone A, tap Pair new phone: a QR code and a 6-digit code appear.
On Phone B, tap Join and scan the QR code, or type the code.
Choose how much past history to import. Done.

Why not on Google Play? Google Play limits call log permissions to apps set as the default dialer. CallSync is therefore distributed outside the store.

Usage
Screen	What you can do
Home	See the sync status, the last sync time and the calls waiting to be sent
History	Browse the combined call log, filter it by device and see where each call came from
Filters	Exclude numbers, contacts or call types from sync
Settings	Rename the devices, change the background sync interval, import history, unpair

To force a sync, tap the status at the top of the Home screen.

Project structure
callsync/
├── app/                      # Android app (Kotlin)
│   ├── calllog/              # Reading and writing CallLog.Calls
│   ├── sync/                 # Local queue, WorkManager jobs, relay client
│   ├── crypto/               # Pairing, key derivation, AES-GCM
│   ├── data/                 # Room database (queue, fingerprints, settings)
│   └── ui/                   # Jetpack Compose screens
├── relay/                    # Sync relay (stores encrypted events only)
└── docs/                     # Architecture notes and diagrams

Tech stack: Kotlin · Jetpack Compose · Room · WorkManager · AES-256-GCM (Android Keystore) · HTTPS relay

Privacy
Call data is encrypted on the phone before it is sent.
The relay keeps encrypted events only until both phones have received them, then deletes them (at most after 30 days).
There are no ads, no analytics and no third-party trackers.
Unpairing deletes the pair's data from the relay.
Known limitations
Some manufacturers (Xiaomi, Huawei, Samsung with aggressive battery saving) may delay background sync. Exclude CallSync from battery optimization for best results.
Dual-SIM phones: the SIM slot is synced as a label, but the receiving phone records the call under its own default account.
VoIP calls (WhatsApp, Teams and similar) are not part of the Android call log, so they are not synced.
License

MIT. See LICENSE.
