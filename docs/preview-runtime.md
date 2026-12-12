# Preview configuration and lifecycle

Web Game and newly created General Game projects have browser preview enabled,
except projects that select a plugin external preview.
New General projects open on Canvas; prompt-based creation also keeps chat open.
Existing General projects keep their saved switch, and older projects without a
switch remain disabled. The **Preview** tab of **Project settings**, in the
project menu, controls Web preview, Play and Web playtesting. Canvas's separate
**Default models** button controls generation models. Neither setting selects
or installs a game engine.

## Startup configuration

Run settings are saved per project and copied when duplicating it. Startup
configuration and Playtest defaults are visible immediately, with aligned pairs
of fields. Infrequent port/argument and background cleanup controls are collapsed;
only fields relevant to the selected startup mode are shown. Configuration
inspection runs while the dialog is open and Web preview is enabled. Inactive
mode drafts do not block inspection or saving. Disabling Web preview preserves
the saved configuration and ignores disabled drafts.
**Startup directory** stays inside the workspace, including after resolving
symlinks. Preview modes are:

| Mode | Behavior |
| --- | --- |
| Auto | Run the configured package script when available; otherwise serve `index.html`. |
| Package script | Run the configured script, `dev` by default. |
| Static files | Serve the selected folder's `index.html` without installing dependencies. |
| Custom command | Run a local server command in the selected directory, without a Node dependency install. |

Static directory index pages redirect to a trailing-slash URL while preserving
the query string, so relative scripts and other assets resolve from that directory.
Directories without an index return 404; missing extensionless application routes
can still fall back to the root `index.html` when the request accepts HTML.
Static file media types are matched without regard to extension case, so module
scripts, stylesheets and WebAssembly also load with names such as `main.JS`,
`style.CsS` and `game.WASM`. This does not change filesystem path matching.
Static files support byte ranges on GET for media seeking. HEAD ignores Range
and returns the complete file's headers without a response body.

Custom commands can use `{host}` and `{port}`. The process also receives `HOST`,
`PORT` and `BROWSER=none`. Its server must listen on that port. Advanced settings
allow a fixed upstream port and a JSON array of package-script arguments, with
the same placeholders. Leaving arguments empty selects framework defaults;
`[]` explicitly disables them. Vite, Next, Astro, Nuxt and webpack receive their
own supported flags; unknown scripts receive the environment variables only.

Package-manager selection uses the explicit setting, `package.json.packageManager`,
lockfile, then npm. A pnpm workspace manifest also selects pnpm when there is
no lockfile. Settings display the detected manager and its source, and
check availability without running project code or installing dependencies.
Missing Bun/pnpm/Yarn remains an actionable configuration error rather than
silently changing managers. The packaged app includes Node/npm; other managers
must be available to the application. On macOS the packaged app also searches
the login shell's `PATH` after the bundled runtime and inherited `PATH`. Before
installation changes `node_modules`, the selected executable is checked against
the environment passed to the child.

Dependencies install at the owning workspace/lockfile root. Dependency manifests,
workspace definitions and lockfiles form a fingerprint; dependency or manager
changes reinstall, while changes only to scripts preserve installed modules.
Workspace dependency checks support hoisted packages. Discovery follows declared
package patterns and exclusions, with cancellation checks during inspection.
Package-manager selection and its displayed source come from the same resolution.
Known native launchers such as Electron, Tauri and Godot are not treated as Web
servers; configure a separate browser script or command for their Web output.
Failed or cancelled installs leave a pending marker for a clean retry.
**Reinstall dependencies and restart** forces that retry. Installation has a
two-minute limit; the server has
30 seconds to respond after launch. A timeout reports the URL OhMyGame probed
alongside recent server output so you can compare the listening address. The log panel shows phases, elapsed startup
time, directory, command, manager and the last 8 KiB of process output.

## Automatic policy and idle collection

**Automatic preview** defaults to on. Opening a project creates an editor lease
and starts a runnable preview. Files are observed while a project has users;
when output becomes runnable, automatic preview starts. Agent completion uses
the same policy and requires an observed file change. Checkpoint snapshots leave
running previews and unfinished launches alone, so a conversation without file
edits does not restart the game. Source edits use HMR or static file refresh;
for a server without hot reload, use **Restart preview service** after changing
its code. A failed startup does not repeatedly retry without a change. Before a
workspace has any project files (hidden entries, `node_modules`, `dist`, `build`
and the files Design keeps in `canvas/` do not count), an automatic check that finds nothing runnable stays
waiting without an error, so a new project shows the empty preview. Once files
exist, the waiting state keeps the reason, such as a
missing dev script; Start and Play always report it. Generated dependencies, hidden/build folders and common
runtime log/PID/temp files do not trigger retries.

**Stop preview** cancels installation/startup or stops the running service.
On Windows the daemon asks the process tree to exit. If Windows refuses the
entire request, the daemon immediately retries with forced termination. A tree
that accepts any part of the request still gets time to shut down.
That manual pause survives reopening the project during the current application
session; file changes and agent completion respect it. **Start preview** or Play
resumes it. Service recovery also pauses automatic startup until the user resumes.
Disabling automatic preview affects future starts, not an already running game.

A project from elsewhere doesn't start by itself until the person first runs it,
since starting installs its dependencies, with their install scripts, and runs
its own `dev` script. That is a folder that already had files when it was
opened as a project (`origin: "opened"`) or an imported archive
(`origin: "imported"`). Pressing Play, Start or Retry, sending a message that
the agent takes, or an agent's playtest records `engagedAt`, even when the
start then fails; from then on automatic preview works as it does for a
project made in OhMyGame, and a message also starts it if it can. A background preview request
(`background=1`) is refused with `PROJECT_NOT_STARTED` until then. Both fields are in
the computer's `project.json` and never in the folder, so they don't follow the
project anywhere, and **Duplicate** copies them. An `origin` a newer version
wrote counts as `opened` and is kept as it is. Until then the preview says the
project came from elsewhere (`projectEngaged`, `src/shared/project-runtime.ts`).
Projects from before the fields count as made here.
Inspection and launch are one cancellable operation: stopping, disabling automatic
startup or losing the last lease cancels an unfinished automatic launch. An explicit
Start/Play request takes over that launch under manual policy. Reopening during idle
cleanup waits for the old server to close before starting again.
If the replacement fails configuration inspection, the closed preview remains
stopped and its old URL is cleared.

The Game panel’s **More** menu and Project settings offer **Mobile landscape** for horizontal
phone games. Preview fits a 667:375 landscape frame within the editor panel;
Play requests a 667 × 375 window. Set the preset in Project settings to save the default
for future visits and project copies; the toolbar menu changes the current preview.
Plugins can add more sizes to both menus
([preview devices](plugins.md#in-the-app)).

![Mobile landscape selected in the Game panel’s More menu](assets/mobile-landscape-preview.png)

Saving viewport, default route, automatic policy or idle policy does not restart
the server. Changing effective launch settings restarts a currently active server.

The editor renews its lease every 20 seconds. Preview, Play, AI test and external
browser documents have separate leases, renewed by the browser bridge. Closing
a page or leaving a project releases its lease. Abandoned leases expire after
75 seconds, so a disappeared window cannot retain a server indefinitely.

**Stop unused preview after** defaults to one minute with no users. It can be
set to 1–60 minutes or **Keep running**. A live Play or test window keeps its
server running even after leaving the editor. Idle collection runs every ten
seconds; manually starting an unused server is subject to the same timeout.
At most one unused preview keeps running: leaving a project stops the preview of
the project left before it, so switching back to the last project stays instant
without servers piling up. Previews set to **Keep running** don't count toward
that limit, and neither does a preview an agent's playtest is opening: it holds
a short lease until the playtest page connects and keeps its own. Restarting a Web Game preview takes about a second, and the game page
reloads when you return either way.
Deleting a project immediately closes its watcher, proxy, refresh streams and
child processes.

## Pages, diagnostics and saved games

The project owns one loopback proxy. Its port is saved in `preview-origin.json`
outside the workspace, preserving the browser origin across normal restarts and
application relaunches. If another process occupies that port, an available port
is used and saved; browser storage at the previous origin cannot migrate
automatically. Duplicated projects receive a separate origin.

The Game panel shows a page picker when the preview has a route to choose.
In a narrow panel the picker shrinks to its chevron. **More** contains device
sizes, page reload, opening in a browser, restarting the preview service and
preview logs. Element picking and **AI playtest** also move there when space
is tight.
The project's top bar keeps **Play** in the same place across views. For Web
previews it opens the game window directly, or focuses it with **Return to game**.
External previews instead reveal the Game panel. In Fit mode, Play requests
1280 × 720 independently of the preview panel's size or visibility. Device presets
keep their requested dimensions. Desktop windows scale down proportionally when
needed to fit within 85% of the editor display's work area (or the cursor's display
when no editor preview is attached). Window sizes are not remembered across closes.
Internal navigation updates the address without reloading the game. The desktop editor owns one human game
WebContentsView per project. Play moves that view into a separate native window;
closing Play returns it to Preview. Both directions preserve the same document,
current route, in-memory state, localStorage and IndexedDB. Refresh explicitly
recreates the game document at its current route. A minimal host page, with no
editor preload or daemon credentials, keeps the editor's top-level site so existing
Preview saves remain available. Older standalone Play saves stay in their separate
storage context and are not merged. Browser builds continue to use an iframe and
separate popup, which reload the game on switching.

The view is drawn above the editor's whole page, so no editor or plugin UI can
appear over the game, and it can only be hidden whole. When a menu, dialog or
alert would cover it, a JPEG still of the game stands in and the view hides,
which mutes it and stops its animation frames (its timers keep running,
throttled). The still is taken as the person presses a control that may
open one; switching or closing a tab takes none, because it hides or keeps the
game (`src/renderer/desktop-game-preview.tsx`). Capture encodes on Electron's
main process, which stalls every window while it runs. Anything meant to be
drawn over the game belongs in the host page, as preview filters are.

Static file changes reload
active pages through a local event
stream, while development servers retain their own HMR protocol. Changes that
can't affect the game don't reload or rebuild it: hidden folders, `node_modules`,
`dist`, `build`, logs and temporary files, and the files Design keeps in the
workspace's root `canvas/` folder, which it saves when it opens: its index,
asset and job lists and instructions, and the board, layout, document, table
and schema files directly inside `boards`, `editor`, `documents`, `tables` and
`schemas`. Other files under `canvas/`, such as a game's own scripts, still
reload it (`isPreviewSourceChange` in `src/daemon/preview.ts`).

HTTP readiness and content diagnostics are separate: a responding server can
still have compilation or runtime errors. The proxy forwards HTTP and HMR;
failed module responses and browser exceptions or rejected promises update
daemon-owned diagnostics through project events without stopping the server.

Desktop Preview and human Play share a client/document identity; the diagnostic
source follows the view's current window without reloading it. AI tests and external
pages have their own identities and storage contexts. The editor shows the active
human game's diagnostic. Errors from other windows remain available in the log
panel. Reports must match the proxy origin and current document. Successful module
responses, navigation, HMR success and close clear only that client's errors,
including when a broken module was removed. Late reports and module responses
from superseded documents are ignored. Diagnostic and document maps are bounded,
and each active document has at most one refresh stream. Automatic project-cover
capture pauses while an error is visible.

The proxy removes internal tracking parameters before forwarding requests.
Same-origin Origin/Referer and upstream redirects follow the proxy address;
foreign origins and external redirects retain their original semantics.
Uncaught JavaScript exceptions, rejected promises and compilation failures can
be copied or inserted into the Agent composer using **Ask Agent to fix**. This
preserves the draft and does not send a message. Source links open the relevant
workspace file when its path can be identified.

Browser diagnostics, static refresh and external-page leases depend on an external
classic script injected before project scripts into uncompressed HTML up to 2 MiB.
It preserves CSP, including an existing nonce, and uses its own function scope to
avoid project-global collisions. Larger or compressed pages retain their original
representation; restrictive CSP can block the bridge. Editor leases, service logs
and recovery controls remain available. This proxy is intended for local HTTP
development, not a full production reverse proxy.

Preview state is delivered through one `preview.updated` event containing the
complete runtime state. Browser reports use a typed message envelope for activity,
navigation, lifecycle and diagnostics; obsolete standalone diagnostic messages
are not accepted.

### Picking an element

The Game panel's pick button turns the page's next click into context for the
next message instead of game input. `PUT /projects/:id/preview/picking`
(`{ client, active }`) reaches that page's bridge over its refresh stream, which
works for the desktop view and the browser iframe alike. While picking, the
bridge outlines the element under the pointer in an overlay of its own, and
swallows pointer, mouse and touch input. A click reports the element as a
`pick` message: its tag, a shortened accessible name or text, a CSS path of at
most five steps, its box in page pixels, and the page. Escape, here or in the
editor, cancels. The daemon validates and bounds the report and publishes
`preview.picked`, and the chat adds it as a `preview-element` context chip. A
game drawn into one canvas only offers the `<canvas>` element.

### Playtest notes and sketches

The person can stop the game at any moment and leave a note on it: a few words
and marks drawn on the frozen frame, which say where something is in a game
drawn into one canvas better than a pick can. F1 in the game, or in the editor
while the Game panel shows it, leaves a note for later: Enter saves it and the
game goes on. The Game panel's sketch button does the same for the message
being written: Enter attaches the note to it. Notes wait in the Game panel's
Notes panel until the person sends them to the chat, marks them done or
deletes them.

`PUT /projects/:id/preview/sketching` (`{ client, state }`) reaches the page's
bridge over its refresh stream like picking. `drawing` freezes the game for a
note the editor wants in its message, `note` for one that only goes to the
notes, `finish` keeps what is written and drawn, and `off` puts the editor's
note away and lets the game go on.

- The bridge wraps `requestAnimationFrame` when the page loads. To freeze, it
  copies the page's canvases right after the game's own callback in that frame,
  while a WebGL canvas still holds what it drew, and then holds back the frames
  the game asks for. They run together, once, when the note ends. A game that
  runs on timers rather than animation frames keeps running, and its WebGL
  canvases may copy blank. Sound and the game's clock carry on.
- While a note is open, the page takes pointer, touch, wheel and key input for
  the note and passes none to the game, and pointer lock is released. A card at
  the bottom, in a shadow root of its own, holds the text. 1 draws with a pen,
  2 an arrow and 3 a box, and Z or Backspace undoes, while nothing is written
  yet or from the card's buttons; Enter keeps the note, Shift+Enter starts a new
  line and Escape puts it away.
- The bridge also keeps the last 4 seconds of the game: 8 frames a second, at
  most 720 pixels on the long side, copied right after the game's own frame
  into canvases it reuses, with the game's state twice a second when it
  defines `window.__OHMYGAME_STATE__`. It doesn't record while a note is open,
  while the page is hidden, or in an agent's playtest page. In a note, the
  Rewind slider, or ← and → while nothing is written, steps back through those
  frames; the note is then about the frame it shows, and its marks, state and
  `frameTime` (seconds before the freeze) are from then. Each note also gets
  `leadup.jpg`: up to 8 frames from the 3 seconds before its moment, in one
  labelled picture, which a model reads more easily than a clip.
- The bridge keeps the last 10 seconds of key and pointer presses, at most
  400, and when a note opens it reads `window.__OHMYGAME_STATE__()` if the game
  defines it: a small JSON value, at most 32 KB, of what matters, such as the
  level and the player's position.
- Keeping a note posts it to the bridge's `sketch=1` endpoint: the frame as a
  JPEG of at most 1600 pixels on the long side, the same with the drawing when
  there is one, the text, the marks in fractions of the page (a box's middle
  and an arrow's head also name the page element under them when it isn't a
  canvas), the presses and the state. The daemon checks the pictures are JPEG
  or PNG of at most 4 MB and 4096 pixels a side and bounds the rest, adds the
  game's errors and changed tuning values at that moment, and writes the note
  to `.ohmygame/local/notes/<id>/` as `note.json`, `frame.jpg`,
  `sketch.jpg` and `leadup.jpg` (see `PlaytestNote` in `src/shared/contracts.ts`). An agent
  reads them there and sets `status` to `done` when it has dealt with one.
  Notes are this computer's: checkpoints, archives and builds leave them out.
  A project keeps at most 300, and a page can't write one more often than
  every 0.75 seconds. An agent's playtest page leaves none.
- The daemon publishes `preview.noted` with the note's id. For the note the
  editor asked for, the editor takes it once with
  `POST /projects/:id/notes/:noteId/chat`, since events are replayed, and puts
  its words, its file's path and its picture in the message being written. A
  note from F1 reaches a message only when the person sends it from the Notes
  panel. An empty or cancelled note the editor asked for publishes the event
  without an id.
- `GET /projects/:id/notes` lists them, newest first;
  `PATCH /projects/:id/notes/:noteId` (`{ status?, text? }`) and `DELETE` change
  them; `GET /projects/:id/notes/:noteId/images/:name` serves their pictures.
- HTML drawn over the game, such as a menu, isn't in the copy; the person's
  drawing is. Input the gamepad map presses for the person isn't in the presses.
- Friends leave notes too, through a [playtest link](playtest-links.md): the
  game as it builds, on a host the person owns, with this note card in it.
  Their notes arrive in the same folder with `from` set and show under the
  Notes panel's Friends tab.

#### Going back to a moment

A game that defines `window.__OHMYGAME_RESTORE__ = (state) => ...` beside
`__OHMYGAME_STATE__` can be put back in a state it reported; the function may
return a promise. Neither is required, and the Notes panel offers to ask the
agent to add both when no note has a state.

- **From a note.** `POST /projects/:id/notes/:noteId/play` (`{ client }`) sends
  the note's state to that page over its refresh stream (never to an agent's
  playtest page), and the bridge passes it to the hook. In an open note that
  is rewound, *Play from here* keeps the note if it says anything and plays on
  from the state nearest the frame it shows.
- **Across reloads.** Before a reload for new code (the proxy's reload
  revision, or Vite's `vite:beforeFullReload`) and on F5 in the game, the bridge
  keeps the state in the page's `sessionStorage`. After the page loads again it
  waits up to 15 seconds for the hook and restores it, if it was kept less
  than a minute ago on the same path. Shift+F5 in the game and the editor's
  refresh start the game over. Hot updates that don't reload the page keep the
  game as it is anyway.
- The page says whether going back worked, failed or isn't possible yet.

### Fast in-game Quick Ask (`F2`)

Pressing **F2** in the running game (or in the editor while the Game panel shows
it, or clicking the Game panel's **Quick Ask** button) freezes the game without
leaving play and opens a floating Quick Ask card in the preview bridge's shadow
root.

- Each question posts to the bridge's `ask=1` endpoint with the question, short
  follow-up history in the card, the frozen frame, the last 10 seconds of input,
  and `window.__OHMYGAME_STATE__()` when defined.
- The daemon answers through `TextModels` (`src/daemon/quick-ask.ts`) using the
  project's default model (Pi model or sealed coding-agent turn), grounded in
  live tuning drafts, recent preview diagnostics, and a compact keyword-matched
  slice of workspace source files.
- Inside the card, **Save as note** stores the Q&A and frozen frame straight
  into `.ohmygame/local/notes/` so it can be sent to the full coding agent
  later; **Escape** or **F2** closes the card and resumes play.
- Quick Ask is unavailable on AI playtest pages (`403`) and disabled in friend
  playtest links.

### Agent-built game panels

Coding agents can build game-specific live tools—config boards, animation
checkers, hitbox viewers, or state inspectors—without writing a full plugin, by
putting a folder under `.ohmygame/panels/<id>/` (`panel.json` + `index.html`,
plus optional local CSS/JS files).

- `GET /projects/:id/panels` lists valid panels, `GET /projects/:id/panels/:panelId/html`
  serves the entry HTML with local CSS/JS inlined and `window.manfredPanel`
  injected, and `DELETE /projects/:id/panels/:panelId` removes one.
- The Game panel's **Panels** button opens a side drawer hosting the selected
  panel in a sandboxed `srcDoc` iframe (`sandbox="allow-scripts allow-forms"`),
  so daemon credentials never enter the panel.
- Bidirectional messaging: the panel calls `window.manfredPanel.sendToGame(payload)`
  (relayed through `POST /projects/:id/preview/panel-message` over SSE to
  `window.__OHMYGAME_PANEL__?.onMessage(panelId, payload)` and the
  `ohmygame:panel` event), and the game pushes telemetry back via
  `window.__OHMYGAME_PANEL_EMIT__(panelId, payload)` (published as
  `preview.panelMessage` and delivered to `window.manfredPanel.onGameMessage`).
- AI playtest pages never send or receive panel messages. A friend's playtest
  link carries only the panels chosen when it was shared, and they talk to the
  game in that page alone; see [playtest links](playtest-links.md#what-friends-get).

## Native plugin preview

A plugin project type with `preview: "native"`, such as
[TapTap Maker](plugins.md#taptap-maker), runs its game outside the app. These
projects acquire no Web leases, create no Web player, and keep Web preview off;
the plugin's own panel controls its preview. A type that declares `gameUse`
lets `game_use` use its game through the plugin; see
[plugin game runtimes](runtime.md#plugin-game-runtimes).

## Recording a game

The desktop app records a running game to a video in the Library, where the
trimmer can cut it down. **Record the game** in the game toolbar's more menu
starts it while the game runs; the recording's time then shows beside Play in
the top bar and stops it. {Cmd or Ctrl}+Shift+R starts and stops it with the
game in focus. In the Play
window, which has no toolbar, the title shows a dot while it records.

A person's recording stops itself after 5 minutes. An agent records a playtest
session with `game_use`'s `recordStart` and `recordStop`, for at most 60
seconds. Closing the game or its session ends a recording and keeps what it has.

A hidden window aims Electron's display capture at the game's own frame, which
needs no system permission. The recording holds the page's HTML as well as its
canvas and the game's sound. It carries on while the game moves between Preview
and Play and while the game is hidden or muted, and the game stays audible.
Video follows the game's rendered pixels and its shape, up to 1280 on the long
side, at 30 frames a second and 4 Mbps, so 5 minutes come to about 150 MB. A small
Preview on a standard-density screen therefore records small, and a larger Play
window records larger. It is H.264 and AAC in MP4, or VP9 and Opus in WebM on a
machine without an H.264 encoder.

A file holds one picture size, so frames keep the size of the first one, and a
game that changes shape is letterboxed inside it. `bun run test:game-recording`
records a real page in Electron and reads the file back; CI runs it on macOS and
Windows because it depends on each platform's encoders.

## Game tuning

The Tune panel, from the game toolbar's more menu, changes a game's values while it runs. It
appears for projects with a web preview, except those a plugin builds, such as
Godot games, until that path has been tried on a real export.

A project keeps the values in `public/tuning.json` or, without that file,
`tuning.json`. It is plain data the game also ships with; the
[Game Tuning skill](https://github.com/WhiteTowerAI/ohmygame-plugins/blob/main/plugins/web-game-studio/skills/game-tuning/SKILL.md)
gives the format and how a game connects. The game defines
`window.__OHMYGAME_TUNING__ = { set(id, value) {} }`.

- The file is the only lasting copy. The panel writes a value to it only when
  the person saves, as one change they can undo; saving waits for a running
  agent like any plugin change.
- Moved values stay in the daemon as a draft, clamped to the file's range. A
  game that restarts gets them back, and they are gone when the app quits.
- Values reach the page over its refresh stream, as ids and values only, on
  every connection. The bridge calls `set` for what differs, also when the game
  defines the setter late or replaces it. A page only ever reports that it
  listens.
- AI test pages get nothing over the stream, so a test plays what is saved.
- A change to the file, from anyone, doesn't reload the page or rebuild the
  game: the new values go to the running game. A broken file keeps the last good
  values and drafts until it is fixed. A file that was `import`ed still reloads
  through the dev server, which is why games `fetch` it.
- The bridge can't run where a page's security policy blocks it or in HTML the
  proxy doesn't inject. The panel then says the game isn't connected.
