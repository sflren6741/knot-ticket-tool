# knot

A ticket planner with Board, Schedule, Today, and Momentum. Use a local folder or Google Drive with the same editor.

## Open Knot on the web

[Open Knot](https://knot-persistent.sflren6741-knot.workers.dev/) and choose a local folder or Google Drive. Local folders require browser permission for the selected folder. Google Drive uses your Google sign-in and retains workspace sync, revision recovery, drafts, and SHUKI approvals. Existing Drive users can choose Google Drive to resume their saved session.

## Download for offline use

1. [Download Knot.html](https://github.com/sflren6741/knot-ticket-tool/releases/download/knot-markdown-viewer-20261230/Knot.html).
2. Open the file in desktop Microsoft Edge or Chrome and choose a local folder. No Google sign-in is required.
3. For an empty folder, confirm creation with the sample tickets. Existing Knot folders load their saved tickets.

No server, build step or installation is needed to run the application. The initial tickets and images are fictional samples.

The download and hosted app use [`hosted/site/index.html`](hosted/site/index.html) as their canonical source. The Worker and PWA assets are also in [`hosted/`](hosted/). [GitHub Pages](https://sflren6741.github.io/knot-ticket-tool/) links to both ways to open Knot.

## Features

- Expand a card body to read Markdown with a table of contents, scrollable tables and code, alerts, and read-only checklists. View or copy the original text offline.

- Arrange tasks as parent/child trees with curved hierarchy links and vertical workflow arrows.
- Auto-arrange keeps each parent and its descendants together, stacks parallel cards vertically, and wraps long stacks into columns.
- Drag a card and its descendants together; select multiple cards with Shift-drag; group cards and edit selected fields in bulk.
- Drop one card onto another to choose a child, successor or parallel relationship. Cyclic relationships are rejected.
- Fold branches without deleting their descendants.
- Focus on ready tasks, deadlines within seven days or overdue tasks while keeping other cards visible and dimmed.
- Add memo cards with inline content and nonblocking reference links, or mark tasks as not doing.
- Switch the Gantt chart between daily dates, Monday-based weeks and calendar months.
- Undo an entire bulk edit or relationship change in one step. Reparenting also updates the project for the moved subtree.
- Attach files and show uncropped image previews with a capped height.

The operation guide in the app lists shortcuts and detailed behavior.

## Workspace files

```text
your-workspace/
  workspace.json       # Projects, ticket attributes, links, groups and positions
  tickets/<id>.md      # Ticket content
  attachments/         # Attached files
```

The selected folder is the primary store. Browser storage can retain a draft scoped to the workspace. Local data only leaves the folder if you explicitly export and copy it to another workspace.

An in-progress save retains its changed files in `.knot-pending-save.json` until Knot verifies the workspace. Reopen the folder to finish an interrupted save. Knot stops if the filesystem contains an unexpected change or the recovery file is damaged. Keep a complete folder copy in that case. Use one editing context per local folder, especially across browsers or older Knot versions.

Removing a card or attachment unregisters it from the JSON index; existing files remain on disk for recovery. Back up the complete workspace folder. Undo history lasts for the current page session and resets on reload.

## Scope and limits

- Folder access targets desktop Chrome and Edge. Browser filesystem permissions are required for the selected folder.
- Drive and SHUKI require the hosted app. Use the in-app export and import preview for an explicit one-time copy between stores. A copy creates new card and project IDs and keeps the destination workspace ID.
- Attachments added through the app are limited to 3 MB per file. Workspace reads are limited to 16 MB per file and 128 MB total.
- Keep personal workspace data outside the source repository. The included ignore rules exclude the app's standard workspace paths, browser artifacts and local development notes.

## Issues

Use the repository's Issues tab for bug reports and feature requests. For bugs, include the browser, expected behavior, actual behavior and reproduction steps. Share a minimal fictional example instead of a personal workspace or credentials.

## License

Licensed under the [MIT License](LICENSE).
