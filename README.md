# SquillPad

SquillPad is a browser-based spatial notebook for keeping Markdown notes, diagrams, and freehand
ink together on one canvas. A Node.js host keeps the project folder on local disk; browsers connect
to that host locally or over a trusted local network.

_Important note: SquillPad is a personal project. The code produced by this project is entirely by AI-assisted tools. Development may be intermittent, and support, bug fixes, releases, issue responses, and pull-request reviews are not guaranteed. Use at your own risk._

## Features

- Markdown source and rendered Markdown blocks on the same page as editable ink, highlighters,
  lines, arrows, rectangles, ellipses, and raster images.
- Host-local, human-readable project files with optional GitHub-backed snapshots.

- Markdown editing with GitHub-flavored Markdown, mathematics, syntax-highlighted code, search,
  and project-defined color styles for text, headings, links, code, math, and other elements.
- Pointer-based input for a mouse or cursor, touch, and stylus, with touch navigation and profile
  drawing palettes.
- Hold the end of a single Pen stroke for about 650 ms to straighten a line or turn a rough
  rectangle or ellipse into an editable shape. Keep holding to adjust its dimensions, then release
  to confirm. Ambiguous strokes stay as ink; arrows and highlighter strokes are not converted.
- Real-time, page-scoped collaboration over a local area network, with presence, offline editing,
  and reconnect synchronization.
- Sections and pages with reordering, duplication, copy/paste, image handling, undo/redo, laser
  pointer, fullscreen and picture-in-picture views, and Markdown/SVG/PNG export.

## Diagram drafts

Open **Diagrams → New diagram** to work on a local draft. Drag a module from the library,
or choose one and click the drawing surface. Enter places it at the center of the view.
For polygons and polylines, click each vertex and press Enter to finish.

Drag around objects or Shift-click to select several. Drag the square handle to stretch the
selection, hold Shift to scale its text too, or use the circular handle to rotate. The arrow
keys nudge a selection. Grid, edge and port snapping work independently. Hold Alt during
placement or movement to bypass them.

Use the inspector to align, distribute, group and style objects. Double-click a group to edit
its contents and press Escape to leave it. Select a matrix to change its grid or apply a mask.
Enter the group to edit individual cells. Moving cells out of the regular grid turns it into
a free layout.

Drag from a selected module’s blue port, or choose **Connect** and click the two endpoints.
Aim at a port or anywhere on an outline to attach. Click empty space or hold Alt for a
free endpoint. Drag either end to reconnect. Select a connector to edit its route, markers,
stroke and label in the inspector. Drag bends and curve handles on the drawing surface.
**Suggest route** previews an orthogonal path through existing bends. Choose **Accept route**
to apply it. Changing the route type directly resets the handles.

To branch, start or finish a connection on a highlighted path. Toggle **Junction dot** to
show or hide the join. To split a connector, drag a library module onto it or move an
existing module’s center over it. Look for two highlighted segments before dropping.
At a crossing, move along the intended path until only that path highlights. Alt keeps a
module separate, Escape cancels the preview, and Undo reverses the entire split or branch.

To reuse a composition, select its modules and choose **Save selection as module** at the
top of the library. Name the module and save it to the project. Connections internal to the selection
are included. Group the composition first if you want to define its external ports in the
inspector, using a position or a binding to an internal port. Saved modules appear under
**Custom modules** with previews and support the same click and drag placement as presets.
Use **Manage** to rename a module, replace it with the current selection, or delete it.
Other connected editors refresh automatically. Every placed instance has its own editable
shapes, labels, ports and connections.

Choose **Keep draft** when closing to resume in the same browser. Inserting drafts into
notebook pages is currently unavailable.

## Install

SquillPad is currently run from this repository; it does not include a separate desktop installer.

You need:

- Node.js 22.12 or newer. Node.js 24.20.0 is recommended.
- pnpm 11. The repository package manager is pnpm 11.25.0.
- Bash for the shell scripts on Linux, macOS, or WSL. Native Windows uses Command Prompt or
  PowerShell with the included `.cmd` scripts and does not require WSL.
- A recent Chromium browser. Firefox and Safari/WebKit should work, but are not thoroughly tested.

From the repository root, install the workspace dependencies:

```sh
pnpm install
```

If pnpm is not available, enable or install pnpm 11.25.0 through the Node.js toolchain before
continuing.

## Run the application

Open the local project chooser from the repository root:

```sh
./start-squillpad.sh
```

On native Windows, run `start-squillpad.cmd` from Command Prompt or `.\start-squillpad.cmd`
from PowerShell. The direct command `node scripts/project-manager.mjs` works in either shell.
See [native Windows verification status](CONTRIBUTING.md#native-windows-verification-status)
for the tested configurations and remaining checks.

The chooser opens only on this host. It lists projects recorded under `launchers/`, reports moved
or invalid project folders, and can create a project using the same name, directory, and port
settings as the command-line creation script. Opening a project replaces the chooser in the
current browser tab and hands the terminal to that project's launcher. If its saved port is
unavailable, the chooser selects an available port for that run.

In **Project directory**, enter an absolute path, a path relative to the repository, or a
home-relative path (`~/squillpad-notes` on Unix and `~\squillpad-notes` on native Windows).
The folder button opens the host's system directory picker and fills in the selected absolute
path. On Linux it uses Zenity or KDialog when available. On WSL it uses the Windows picker and
translates the result to a WSL path. Manual entry works on hosts without a desktop folder picker.

You can also create a project and its persistent launcher directly from the command line. The
command below creates a project named `Personal Notes` outside the checkout, uses port `4173`,
builds the workspace once, and writes shell and Windows command launchers alongside
`launchers/personal-notes.launcher.json`:

```sh
./scripts/create-new-project.sh \
  --name "Personal Notes" \
  --directory "$PWD/../squillpad-notes" \
  --port 4173
```

The shell and Windows creation scripts forward to `node scripts/create-new-project.mjs`, which
accepts the same options. In either Windows shell, for example:

```powershell
node scripts/create-new-project.mjs --name "Personal Notes" --directory "../squillpad-notes" --port 4173
```

Run the generated launcher to start the host and open its authorized URL in the default browser:

```sh
./launchers/personal-notes.sh
```

On Windows, run `launchers\personal-notes.cmd` in Command Prompt or
`.\launchers\personal-notes.cmd` in PowerShell. The direct command
`node scripts/launch-project.mjs personal-notes` also starts the registered project.

Keep the terminal open while the host is running; press `Ctrl+C` to stop it. If the browser cannot
be opened automatically, use the `SquillPad host:` URL printed by the launcher. The project folder
remains on disk after the host stops, so run the same launcher whenever you want to open it again.

The project directory must be empty or absent when creating a new project. If you move an existing
project, stop the host gracefully, copy the entire notebook to the new local directory, then
regenerate its launcher with `--launcher-only --replace-launcher` and the new directory;
the launcher metadata records an absolute project path. The chooser requires valid launcher
metadata. If it is missing or invalid, regenerate the launcher with the same options.

The following registration command works in both Windows shells and on Unix:

```sh
node scripts/create-new-project.mjs --launcher-only --replace-launcher --name "Personal Notes" --directory "../moved-notes" --port 4173
```

Use a private local filesystem with reliable atomic replacement and locking (local NTFS on
Windows, or a local Unix filesystem such as ext4). Network shares, removable filesystems and
cloud-synchronized folders have not been verified. Keep portable names across hosts, avoiding
Windows device names such as `CON` and `AUX`, case-only differences, and trailing periods or spaces.
Copy the whole stopped notebook to preserve local accounts and settings, and allow any interrupted
save to recover on the original host before copying it.

After code changes, rebuild before running a generated launcher; launchers use the compiled runtime
and do not rebuild it:

```sh
pnpm build
./launchers/personal-notes.sh
```

If workspace dependencies have changed, run `pnpm install` before building.

To rebuild and run against a separate test project in one step, use:

```sh
./scripts/start-browser.sh ../sp-test
```

This builds the workspace, starts the host, and opens its authorized URL. It creates a starter
project if the path does not exist; an existing directory must contain a SquillPad project. Edits
are saved to that project. Stop the host with `Ctrl+C` and rerun the command after further code
changes to rebuild and restart it.

In Windows shells, use `node scripts/start-host.mjs browser ../sp-test` to build, start, and
open the browser, or `node scripts/start-host.mjs lan ../sp-test` to build and start the host
with a printed URL. The corresponding `.cmd` wrappers are under `scripts/`.

If the host port is occupied or reserved, enter another port when prompted or press Enter to accept the
suggested available port. Set `SQUILLPAD_PORT` to choose a port before starting the script.

To run the development server against an existing project, set `SQUILLPAD_PROJECT` in the same
shell before running `pnpm dev`:

```sh
export SQUILLPAD_PROJECT="$PWD/../squillpad-notes"
pnpm dev
```

In PowerShell, set the environment variable with `$env:SQUILLPAD_PROJECT = (Join-Path (Get-Location) "../squillpad-notes")`
before `pnpm dev`. In Command Prompt, use `set "SQUILLPAD_PROJECT=%CD%\..\squillpad-notes"`.

## LAN collaboration

When a project is open, the host is LAN-capable and sharing is enabled by default. The host's
Sharing controls can disable sharing or change the current client limit. Open the printed client
URL, or use the QR code shown by the host, on another device on the same trusted network. The first
connection can create a profile; later connections use that profile to sign in.

Open the same page on both devices to exchange edits in real time. If the network drops, a browser
can continue editing locally and synchronize again when it reconnects. Disabling sharing keeps the
host usable locally and stops remote clients.

Live collaboration requires the current synchronization protocol (`squillpad.3`) on both the
host and browser. Update the host and reload browser tabs when switching versions. Incompatible
connections may appear as a disconnected host in the browser. Offline edits stored solely in
replicas from protocols 1 or 2 require a compatible release to synchronize before upgrading.
Current browser replicas retain their offline edits across reloads.

LAN hosting uses unencrypted HTTP, including password login. Do not expose the host port to the
public internet or an untrusted network. See [SECURITY.md](SECURITY.md).

On native Windows, set the trusted LAN's network profile to **Private** and allow inbound TCP
traffic for the host port on that profile in Windows Firewall. Limit the rule to your local
network. WSL 2 may also require Hyper-V firewall configuration or port forwarding under NAT.

## Optional GitHub snapshots

The host can synchronize a project with a dedicated GitHub repository from the Sync control. This
is separate from LAN collaboration and is not required for local editing. The host runs the Git
workflow, records canonical project snapshots, fetches the configured branch, and presents reviews
for remote updates or conflicts. The workflow includes snapshot history, read-only previews,
restores as new snapshots, and choices to combine, publish local content, or apply GitHub content.

Git must be available on the host, and Git author information plus an SSH key or agent must be
configured outside SquillPad. Enter the repository as an SSH remote in the form
`git@github.com:owner/repository.git`, or `git@github.company.com:owner/repository.git` for GitHub
Enterprise hosts; HTTPS remotes are not supported because SquillPad cannot
prompt for GitHub usernames or passwords. The host can edit and save the link later; local snapshot
history is preserved while the new repository is inspected. SquillPad does not collect or persist
GitHub tokens. The remote must be empty or contain a valid SquillPad project at its root. The local
recycle bin is excluded from Git snapshots. Snapshot synchronization is separate from live
collaboration.

On Windows, configure Git for Windows and ensure `git` and the selected SSH client or agent are
available to the same terminal that launches SquillPad. SquillPad disables Git's automatic line
ending conversion and enables long paths for its own Git commands to preserve notebook bytes.
For a manual notebook clone, use `git -c core.autocrlf=false clone <repository>`.

## Project format and architecture

The project folder uses versioned, deterministic text files rather than a database:

```text
<project>/
  notebook.json
  profiles/                         # optional non-secret profile settings
    <username>.json
  sections/<section-uuid>/
    section.json
    pages/<page-uuid>/
      page.json
      canvas.jsonl
      markdown/<object-uuid>.md
      assets/<sha256>.<png|jpg|gif|webp>
```

`canvas.jsonl` stores Markdown blocks, ink strokes, shapes (including tables), images, and Kanban
boards. Markdown blocks and board card notes use ordinary `markdown/<id>.md` files. Images use
page-local content-addressed files. The notebook, section, and page manifests use schema version 2.
The canvas writer sorts records by z and then ID, sorts JSON keys, and ends every line with LF.
An optional first line holds the ordered layer list. Shared templates use the same canvas format.

### Compact canvas records

- Unversioned lines have no `v` field. Images, shapes, boards, tags, and unpacked ink use these lines.
- A Markdown line with `"v":1` omits `source`. Readers derive `markdown/<id>.md` after checking that
  the ID is a valid lowercase UUID.
- An ink line with `"v":1` stores `points` as padded standard Base64. The payload starts with codec
  version byte 1 and an unsigned base-128 point count. Each point stores two ZigZag base-128
  deltas in coordinate thousandths, starting from the origin. The codec accepts 1 to 100,000 points
  with absolute coordinates up to 2⁵⁰ thousandths. Compact v1 ink defaults omitted
  `style.opacity` to `1` and `style.highlighter` to `false`. The writer uses this line only when
  the codec can preserve every point and the complete UTF-8 line is smaller than the unpacked line.

Older manifest versions and unversioned Markdown lines are unsupported, including in snapshots.
A notebook with these records requires a compatible SquillPad version. Browser clients receive
ordinary canvas records through the host, and live synchronization has its own version.

Kanban priority and effort use scores from 1 to 5. Older named priorities, numeric estimates
outside this scale, and retired checklist scores are unsupported. Markdown color styles require
light and dark colors for each current style key. Profile settings files and imports require the
current fields. Account preferences are stored in profile files, and signed-in browser caches
are scoped to the profile. Older preferences and layouts are not imported automatically.

Host-side runtime synchronization, locks, caches, and sessions live under `.squillpad-runtime/`.
Browser offline state is kept separately. Multi-file page saves and page moves stage their files
under `.squillpad-runtime/recovery/`. Keep pending recovery files so the current host can complete
the operation on reopening.

The React/Vite browser client is in `apps/web`; the Node.js host and its HTTP/WebSocket,
authentication, and repository integration are in `apps/server`. Shared schemas and serialization,
filesystem persistence, synchronization, and reusable canvas UI are split across `packages/`.

## Known limitations

- A Node.js host process must remain running to serve the browser client and own canonical project
  saves; there is no standalone browser-only or packaged desktop mode in this repository.
- LAN transport has no built-in TLS and is intended for trusted networks.
- Stylus pressure is not captured or persisted; strokes use fixed-width styles.

## Contributing

Bug reports and pull requests are welcome, with the maintenance expectations described above. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the small development and testing loop.

## License

The repository is licensed under the GNU General Public License v3. The full license text is in
[LICENSE](LICENSE), and the root `package.json` declares the SPDX identifier `GPL-3.0-only`.
