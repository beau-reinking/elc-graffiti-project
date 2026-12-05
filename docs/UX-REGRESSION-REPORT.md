# ThisTake UX regression testing

## Outcome

Tested the local working tree on `thistake-audio-archives`, based on `a8b74ad`. The commit alone does not contain these uncommitted changes. Production was not deployed.

- **213 automated tests pass**, including five new tests for concurrent draft edits, ownership, cancelled microphone discovery, and cancellation timing. OurScene TypeScript checking also passes.
- **24 browser user journeys pass**, with no unhandled browser errors observed during the final run.
- **Seven direct keyboard checks pass** through Computer Use, outside the scripted journey driver.
- The original visible recording suite still passes three consecutive recording/preview/save/playback cycles and its permission, device, cancellation and picker checks.
- Preview build passes. A separate normal standalone build contains neither the UX documents/drivers nor fault-injection strings. Whitespace checks pass.

Browser: Chromium 157 on macOS. Generated audio and demo accounts only. Browser runs use the isolated `127.0.0.1:4200` origin; existing preview drafts and recordings on port 4198 are separate. Synthetic fixtures and their demo summary records were removed after the run.

## Failures found and fixed

The valid initial browser baseline had **10 passing and 12 failing journeys**. Those failures represent overlapping underlying defects, not twelve independent bugs. Three initial low-level regression tests also failed before repairs.

| Problem | Corrected behavior |
|---|---|
| Concurrent read/modify/write draft updates lost another field | Each patch reads and writes in one IndexedDB transaction. Mixed rapid edits preserve both name and selection; ownership cannot be changed through patch fields. |
| Typed names disappeared after closing/reloading the editor | Names and valid trim selections save privately while editing. The practice-list draft name updates too. |
| Archived edits could prematurely alter backup metadata | Archived editor changes remain local editor-draft fields until Save. Committing a renamed archive increases its revision without re-encoding unchanged audio. |
| Validation left focus on Save and red errors after a successful retry | Name validation focuses the name input; later edits clear stale errors. The disabled Share control explains what is missing. |
| An invalid optional clip prevented saving a private session | Private Save bypasses optional clip-field native validation while still explicitly validating the name. Sharing continues to enforce interval and playback requirements. |
| Closing Save progress reopened a late failure dialog | Async save UI changes are restricted to the initiating dialog. The original audio remains recoverable. |
| A delayed microphone response overwrote a newer device choice | Responses are ordered by request revision; obsolete lists are ignored. |
| Cancelled Audio setup reopened after device enumeration finished | The initiating view and account are checked before presenting the result. |
| Double folder-backup clicks opened two pickers | Picker entry is guarded and the clicked control is disabled until completion or cancellation. |
| An empty ZIP selection was treated as a failed restore | Empty selection returns without beginning restore; the file input resets so the same package can be retried. |
| Closing a dialog could drop keyboard focus onto the page body | Focus falls back to the active navigation control. Select controls participate in modal focus handling. |
| Cancellation could occur before its listener was installed, or microphone discovery could begin after cancellation | Cancellation is checked before microphone discovery and registered before clip work starts. Late failures remain handled. |

## Browser journey matrix

The driver acts on the real standalone app in an iframe, using actual forms, native validation, local file storage, real audio decoding/encoding and playable outputs. Only the deliberately slow/failing browser APIs are replaced for the named scenarios.

| # | Scenario | Result |
|---:|---|---|
| 1 | One prepare control, accessible field labels, disabled Share reason and cursor | Pass |
| 2 | Blank/whitespace name rejected; focus returns to name | Pass |
| 3 | Draft name retained in list and editor after close/reopen | Pass |
| 4 | Name and trim selection retained across full refresh | Pass |
| 5 | Twelve rapid interleaved name/start/end edits | Pass |
| 6 | Invalid interval corrected; stale error disappears | Pass |
| 7 | Exact 60 seconds accepted; zero, negative, overlong and outside-source ranges rejected | Pass |
| 8 | Interval changed while WAV read is delayed; stale clip suppressed | Pass |
| 9 | Editor dismissed during delayed preparation; no late reopening or audio loss | Pass |
| 10 | Repeated Cancel followed by immediate successful preparation retry | Pass |
| 11 | Playback consent invalidated by edits and restored by playing the new clip | Pass |
| 12 | Private Save with an invalid optional sharing interval | Pass |
| 13 | Double Save yields one archive and one points summary | Pass |
| 14 | Failed local archive write retains WAV and supports retry | Pass |
| 15 | Closing progress during a delayed encoder download cancels without reopening a dialog | Pass |
| 16 | Older microphone-list response cannot replace a newer selection | Pass |
| 17 | Closing Audio setup during device discovery prevents late reopening | Pass |
| 18 | Late permission denial cannot pollute a newly opened backup dialog | Pass |
| 19 | Double folder-backup click creates one picker; dismissal restores controls | Pass |
| 20 | Empty ZIP file selection is a normal cancellation | Pass |
| 21 | Archived title remains a draft until Save; backup revision changes without changing audio checksum | Pass |
| 22 | Multilingual/emoji/literal-markup name stays text and survives recovery | Pass |
| 23 | Escape dismisses editor and restores usable focus | Pass |
| 24 | At 360px width, the editor does not overflow horizontally and its fields remain available | Pass |

The earlier test-driver navigation race was fixed before collecting the valid baseline: it now waits for the newly requested document and practice room, rather than acting on the document being replaced.

### Direct keyboard playtest

Computer Use sent actual key presses and typed input to the visible app frame:

1. Shift+Tab from Close wraps to Save privately.
2. Tab from Save privately wraps to Close when Share is disabled.
3. Tab from Prepare reaches Share audience.
4. Saving a whitespace name displays the error and focuses the name input.
5. Escape closes the editor and restores focus to My Practice.
6. A typed emoji name survives reopening the draft.
7. Enter saves the private session even when optional clip fields are invalid.

The manual fixture was then cleaned up.

## Repeating the tests

From the repository root:

```sh
npm test
GT_ARCHIVE_QA=1 npm run build:thistake
npm run preview:ux
```

If port 4200 already serves the test page, use the running server rather than starting another one. Open `http://127.0.0.1:4200/ux-qa.html` and click **Run UX edge-case journeys**. The dashboard refuses automated or manual fixtures on the normal preview port. Run one browser suite at a time on this test origin.

**Open manual keyboard test** creates a generated local fixture for keyboard inspection. **Clean up manual test** removes only fixture IDs created by that dashboard. Automated runs clean their own fixtures. No microphone permission or real Graffiti identity is required.

The existing browser recording regression dashboard is available at `http://127.0.0.1:4200/archive-qa.html`.

## Limits

These results establish behavior in the tested Chromium browser, not Firefox, Windows, native file-picker permissions, physical Bluetooth reconnection, or screen-reader announcements. Device/picker faults are emulated and accurately labeled above. No personal recording or live Graffiti record was created, shared or deleted. Existing compatibility changes from the other task were preserved.

## Automatic recording-folder saving and completed-backup indicator

The recording folder is now a one-time setup, with automatic writes after successful local saves and catch-up when the app opens or receives focus. Background checks only query permission. Reconnecting is an explicit click; turning the feature off retains all external copies. A missing or inaccessible folder leaves the browser archive intact and shows a retry/reconnect status. Firefox retains ZIP exports. Copies require the app to be open.

The reported endless backup animation was a UI completion defect: success text was set without hiding the indeterminate progress indicator. Backup job completion now hides both the bar and Cancel on success, failure, and cancellation, using the original dialog references. Counts and byte totals refresh after automatic copies. Folder-specific revision markers keep ZIP exports from incorrectly suppressing a folder copy. Audio is checksum-verified; the manifest is committed before revision markers. Metadata edits do not rewrite unchanged audio and archive deletions do not remove earlier external copies.

Added eleven automated cases for automatic copying, queued work, permission denial, retry, account disposal, audits, manifest failure, incremental writes, retention, and all three backup UI completion paths. The full suite now has 224 passing tests plus OurScene TypeScript checking. Browser tests use a real OPFS destination and real compression; only the directory picker and permission responses are substituted. A dedicated OS-folder picker permission/revocation test remains a manual check.

Final Computer Use run: **25 browser journeys passed, zero failed**, including automatic folder setup/copy, no background permission prompt, revoked-access recovery, metadata catch-up, opt-out retention, settled progress, and picker cancellation. Synthetic fixtures were cleaned up. Port 4198 serves the rebuilt local preview. Production remains unchanged.
