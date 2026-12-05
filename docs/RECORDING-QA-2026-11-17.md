# ThisTake recording repair — local acceptance evidence

Date: November 17, 2026 (America/New_York). Local working tree on `thistake-audio-archives`, based on `a8b74ad`; these repairs are not committed or deployed. Existing production is unchanged. Tests below cover the working files, not the older commit by itself.

## Changes

- Explicit preparing, awaiting-permission, recording, finishing, stopped and failed states. The recording state begins only when PCM arrives. Timer updates use captured samples every second rather than five-second disk checkpoints.
- Web Audio is resumed in the original Record click, before asynchronous storage/permission work. Startup stages have watchdogs; the permission prompt remains cancellable without pretending JavaScript can dismiss the browser prompt.
- Finish is idempotent, works during startup, and has an eight-second disk-flush watchdog. Physical microphone tracks stop immediately. Late permissions are stopped; terminal callbacks cannot resume capture or reopen a dismissed editor.
- Worker recovery reports only confirmed checkpoints. Zero-sample drafts are removed. Database-open failures are bounded and retryable.
- Explicit microphone choice and a Bluetooth playback explanation; the app does not silently select another microphone.
- Fixed native form validation rejecting fractional default clip end times. Time fields accept arbitrary fractional seconds while interval validation still enforces recording boundaries and the 60-second limit.
- Fixed a backup defect found by the integration suite: corrupted ZIP audio was being reported as a missing package. Each supplied audio entry is now checked against its own package manifest before duplicate skipping/restoration.
- Optional test dependencies on the recorder and archive service allow controlled timing/storage/encoder faults without changing Graffiti record schemas. Fault injection exists only in the opt-in QA entry, not the normal standalone bundle.

## Automated checks

Full `npm test`: **194 tests passed**, plus OurScene's `tsc --noEmit`.

| Suite | Tests |
|---|---:|
| Launcher workspace JavaScript | 22 |
| Yudo | 12 |
| ThisTake/Sylt | 63 |
| OurScene | 86 |
| Release/static-host checks | 11 |

The audio-focused suites contain **40 tests**: 25 recorder/worklet lifecycle tests, 6 save/retry tests, 7 WAV/backup/points contracts, and 2 database recovery tests. Watchdog failure tests use shortened configurable deadlines; production Finish remains eight seconds.

Coverage includes permission denial/unavailability/ignored prompts/late grants; cancellation during storage, permission, writer and worklet startup; suspended contexts; actual sample rates; partial buffers; silence and mono conversion; exact one-hour sample limit; delayed/missing stop acknowledgements; missing incoming audio; storage backpressure/exhaustion; track disconnection; resource release; explicit device selection; retries after failures; WAV retention after compression cancellation or failed commits; pending sync; sharing failure; account isolation; and duplicate points prevention.

Standalone preview build passed. Normal standalone Vite build passed separately in a temporary output directory; its output contains neither the QA document nor the fault/test-control strings. No production deployment was performed. Build retains the existing large-chunk advisory.

## Computer-use evidence

Machine: Apple M3, 16 GiB RAM, macOS 26.5.2. Desktop Chrome 157 and Firefox 159. The controlled in-app browser also identifies as Chromium 157; its results are listed separately rather than substituted for Firefox.

| Environment | Observed result |
|---|---|
| Native Chrome, physical microphone | 21.496-second capture; timer advances; Finish opens editor and removes microphone indicator; selected WAV clip plays; private compression succeeds; compressed archive plays. This first pass exposed the fractional-time form bug, subsequently fixed. No share was performed. |
| Native Chrome, generated MediaStream through the real visible app | Three consecutive Record → timer → Finish → preview → private Save → archive playback flows pass. Default fractional fields pass browser form validation; preview is required and invalidated by selection changes. Finish-to-save times: 0.39 s, 0.33 s, 0.36 s for roughly two-second synthetic sessions with local assets. |
| Native Chrome, visible UI recovery | Ignored permission, cancellation, late-granted track cleanup, denial/retry, dialog dismissal and suppression of late editor reopening pass. Synthetic sessions are cleaned up by the harness. |
| Native Chrome, local fault controls | All eight fault scenarios pass: blocked storage, denied mic, ignored permission, worker failure, worklet failure, no buffers, missing stop acknowledgement, storage exhaustion. |
| Controlled Chromium | Three visible UI repetitions and all eight strict fault-path checks pass. These use real workers, AudioWorklets, OPFS, compressed encoder assets and playable output, with generated input rather than a physical mic. After the final immediate-microphone-release change, three further visible-flow repetitions passed at 0.40 s, 0.35 s and 0.38 s finish-to-save. |
| Native Firefox, including a fresh normal window | **Blocked**: Firefox returns a local-storage SecurityError while entering the recording setup. No three-run recorder pass is claimed. Do not assume private browsing is the cause; the current profile/storage policy has not been diagnosed. |
| Bluetooth/PiP comparison | **Unverified**. No subjective sound-quality comparison or OS audio-route change was performed. |

The full controlled-browser archive integration completed with:

- Actual AudioWorklet PCM capture and final-buffer flush.
- Accelerated one-hour OPFS write: 1.97 s. This is generated input, not a one-hour real-time microphone session.
- Exact 60-second WAV clip: 0.50 ms; interruption recovery truncates to committed samples.
- Full-hour compress/validate/archive plus selected-clip preparation and summary sync: 13.40 s.
- One-minute clip from compressed archive: 0.23 s including encoder load.
- Selected-clip-only sharing, retry deduplication and full-session points.
- Incremental ZIP metadata updates without re-exporting unchanged audio; export confirmation.
- Folder backup checksum verification and unchanged-file skipping using an OPFS-backed test folder (not a real external folder permission prompt).
- Corrupt ZIP rejected while the original is still present; successful multi-package restore; duplicate prevention; terminal removal markers prevent resurrection.

These are local synthetic benchmarks, not promises for musical recordings or slower machines. Real-account hosted access checks, Windows, an uninterrupted real-time one-hour recording, and real external-folder permissions remain unverified in this repair run.

## Repeat the preview checks

Open `http://127.0.0.1:4198/?demo=1` directly in a normal Chrome window. The test dashboard is `http://127.0.0.1:4198/archive-qa.html`.

The dashboard offers:

1. **Run visible recording workflow checks** — three generated recordings through actual app controls, preview/save/playback, cancellation and denial; no physical microphone or real Graffiti upload.
2. **Run recorder failure checks** — local-only fault injection. Storage support is checked first so a blocked browser cannot falsely pass unrelated fault cases.
3. **Run archive integration checks** — synthetic one-hour capture/write, real encoding, clips, backups and restore.

Run one group at a time. After a rebuild, reload the dashboard before running a group so it uses matching asset versions. Generated rows are removed at the end of the visible-flow test; pre-existing sessions are preserved.

For developers, build with `GT_ARCHIVE_QA=1 npm run build:thistake`, then serve `dist-jive` using `createStaticServer('dist-jive', {allowSelfFrames:true})` from `scripts/preview.mjs` on loopback port 4198. The frame allowance applies only to this explicit local-server option; normal server defaults and hosted security headers are unchanged. Production builds must omit `GT_ARCHIVE_QA=1`.

## Cleanup and limitations

The physical microphone test created only **Recorder QA Chrome 1** in the local demo. It was not shared or uploaded. After explicit user confirmation, its local audio was deleted through My Practice. Verified that the archive shows 0.0 MiB, zero recordings awaiting backup, and no test recording. The non-audio demo summary may remain; no shared clip was created. All generated visible-flow sessions were cleaned up.

Apple documents reduced Bluetooth playback quality when the headset microphone is in use: https://support.apple.com/en-us/102217 . That makes headset mode switching a plausible explanation, not a confirmed diagnosis of this user's PiP issue. Test the explicitly selected built-in microphone while keeping Bluetooth output selected before claiming a fix for that symptom.

## November 18 follow-up — Chrome worker loading

Reproduced the user's generic worker-start error in an existing preview tab. Reload then returned `ERR_CONNECTION_REFUSED`: the previous local HTTP server was no longer running. The cached application could still display dialogs, but could not fetch its recording worker. An old loaded app script also differed from the current build, but a missing asset was not established as the immediate cause.

Restarted the preview independently of the chat command session. Confirmed HTTP 200, then opened a fresh browser tab and verified Log practice → Audio completes the storage-worker handshake and opens the microphone setup screen, without requesting microphone access or creating a recording.

Replaced the misleading browser-switch advice for worker bootstrap errors with a connection/reload message and the diagnostic code `AUDIO_WORKER_LOAD`. Localhost messages explicitly mention starting the preview server. Actual storage-denial responses remain distinct. Preview HTML now revalidates rather than reusing a cached document.

Added `npm run preview:thistake` (port 4198) and `npm run preview:archive-qa` (same port with same-origin local QA frames). Run from the repository root and leave the process running while testing; the preview is local software, not a hosted website. Current detached preview log: `/private/tmp/thistake-local-preview.log`.

Added five worker-handshake/error tests and one HTTP worker-serving/stopped-server regression. Full suite: **200 tests passed**, plus OurScene TypeScript checking. Standalone preview rebuild passed. No production deployment or browser-storage deletion.

## November 18 follow-up — clip progress, picker cancellation, microphone discovery

Implemented locally; production is unchanged.

- Clip preparation now has a visible stage, elapsed seconds, determinate progress when supplied by the decoder, an indeterminate indicator otherwise, Cancel, and a two-minute overall deadline. Selection changes and dialog dismissal cancel preparation; late results cannot replace a newer selection. Save waits for preparation to finish or be cancelled.
- Removed the preparation method's automatic `audio.play()` wait. A prepared clip displays an explicit Play instruction and sharing becomes available only after the player's `playing` event. The disabled Share button no longer uses a busy cursor and its reason is available through an accessible status description.
- Both backup and restore folder pickers treat browser `AbortError` as cancellation. No folder handle or backup checkpoint is saved when the picker closes. Other errors still surface. Cancelling an active backup job reports a normal cancelled state.
- Recording setup has Enable microphone choices and Refresh microphones. Permission discovery uses a temporary stream which is always stopped, including late grants after dismissal. Device-change events refresh inputs, preserve an available selected input, and report when a selected input disconnects. Hardware inputs still depend on what the browser/OS exposes; a physical Bluetooth reconnection was not performed in this follow-up.

Added eight automated interaction tests. Full suite: **208 passing tests** and OurScene TypeScript checking. Preview build and whitespace checks pass.

Computer-use checks through the actual app frame with generated audio passed: default-only device list before simulated permission, input discovery after permission, simulated Bluetooth input connection, selected-input preservation and disconnection handling; deliberately delayed WAV reads with visible elapsed progress and cancellation/retry; explicit playback rather than autoplay; three consecutive preview/save/playback cycles; permission cancellation/denial; dialog dismissal; and cancelled folder backup and restore pickers without an error or disabled controls. Generated sessions were cleaned up and existing sessions were preserved. No personal recording was made or shared.
