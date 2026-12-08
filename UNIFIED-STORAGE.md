# Knot unified storage candidate

The candidate uses `hosted/site/index.html` for both the hosted app and the desktop download. The file opens directly in supported browsers. Its companion Worker and PWA assets belong to the hosted build. This worktree is isolated from the published release and GitHub Pages.

## Review the candidate

- Open `hosted/site/index.html` in desktop Edge or Chrome and select an empty test folder or a copy of an existing Knot folder. Creating a workspace in an empty folder includes the current cards shown in the confirmation. The initial cards are fictional examples.
- The folder is the source of truth. Its v3 `workspace.json` keeps the workspace ID and points to Markdown and binary attachments. Local writes use atomic replacement per file and write the manifest last. Browser recovery copies and remembered folder permission depend on the browser profile and file location.
- Hosted first launch offers a folder and Google Drive. Local mode starts without requesting a Google session. Choosing Drive opens the same app in its own tab and resumes an existing sign-in when available. A SHUKI handoff opens the Drive path. The downloadable file links to hosted Knot for Drive and SHUKI.
- The active workspace belongs to its selected adapter. Hosted tabs retain their mode on reload. Explicit selection sets the default for a fresh tab. A user upgrading from the published Drive-only build may need to select Google Drive once when the new chooser appears. The manifest, icons, start URL, and Worker match the published release.

## Shared core and storage boundaries

Board, Schedule, Today, Momentum, card mutations, completion records, aggregation, clipboard tools, attachment viewers and import planning use the same code. Local storage reuses the existing native folder adapter and format. Drive retains its existing revision reader, writer, merge, drafts, and SHUKI approval path. The adapter supplies bytes to the common attachment UI. Drive can load attachments lazily and the folder adapter reads them when opening the workspace. Dashboard navigation requires neither adapter to fetch additional data.

Opening a workspace does not migrate it. To copy between stores, export the source JSON, open a disposable destination, select the file in the destination’s import menu, review the counts and confirm. Drive uses the existing portable history export. The destination copies the resolved board with attachments, relationship mapping and recorded completions. It creates new card and project IDs and retains the destination workspace ID. Day-level completion metrics still use the original completion facts. A Drive history with several unresolved heads or unconfirmed edits must be resolved before it can be copied. The source revision history, credentials, and pending approvals stay with the source. Re-importing the same unchanged export is rejected. A new export after source changes is treated as a separate copy.

## Browser and file-system limits

- Physical offline folder access was exercised on Windows with desktop Edge. Chrome passed the offline shell and isolated filesystem fixture. The folder picker requires a supported browser, a user gesture, and permission for the chosen folder. Restricted folders and browser policies can prevent access. Firefox, Safari and mobile folder behavior are outside the verified set. [Chrome File System Access documentation](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access)
- Local changes are not synchronized between devices. Where Web Locks are available, same-origin local folder writes are serialized. File hashes reject intervening changes and a retained draft can be exported. Use one editing context per folder when switching browsers, origins, or external editors. The local v3 format spans several files, so a write failure can leave a partial set of updated files. Keep a folder backup before moving or importing data. Large attachments can exceed browser recovery-copy storage even when the physical folder has room.
- The rollout cost is one worktree and one editor artifact, plus two adapter test paths. Local permission and conflict tests remain separate from OAuth, Drive revision, and SHUKI approval tests. No new runtime package, service, or storage format is required for this candidate.

## Verification and release gate

Run `verify-unified.py` with the SHUKI Python environment and Playwright. The default run uses Edge and covers the offline file shell, native filesystem API calls against an isolated browser fixture, hosted local creation, explicit Drive selection, and the HTML privacy scan. `--chrome` runs the same tests in Chrome. `--native` reuses the legacy Windows picker harness with a disposable physical folder and a fresh Edge profile.

The existing dashboard browser suite and SHUKI approval suite were run in a routed Google Drive emulator. They covered existing revision formats, dashboard views, offline edits, conflict handling, attachment readback, retry deduplication, and approvals queued in the previously published build. The Worker auth and merge unit suites passed 50 tests. The privacy scan checked the downloadable HTML for common credential formats, bearer values, email addresses, local paths, and private origins.

After review, use a signed-in disposable Drive workspace to verify both the normal PWA and a SHUKI approval end to end. Confirm an installed PWA reopens on the existing URL and that current workspaces and drafts remain available, including on physical Android. Check the distinct downloaded HTML and hosted entry points with the intended browser set before replacing public download links. Keep the previous hosted bundle and the Dashboard release’s feature-off version available for rollback.
