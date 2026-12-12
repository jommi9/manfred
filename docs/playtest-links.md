# Playtest links

A playtest link shares a game with friends so they can say what they think of it: they open
the link in a browser, on a phone or a laptop, play, and leave notes on it like the person's own
[playtest notes](preview-runtime.md#playtest-notes-and-sketches). Their notes come back into the
project's notes, where they wait until the person sends them to the chat. Nothing is installed
on the friend's side and no account is needed.

The game and the friends' notes sit on a small **playtest host** that the person owns. It is not
OhMyGame's cloud, and publishing to the Community is separate from it.

## Sharing

The Game panel's **Playtest** button opens a panel that starts with **Share playtest**. The first time, it asks for
the playtest host's address and key (`PUT /playtest-host`, kept in the data directory as
`playtest-host.json` with the app's other keys; the key never reaches the renderer or a project).
The daemon keeps them only once the host has answered with that key.

`POST /projects/:id/playtest-link` builds the game as *Export web build* does
(`ArtifactBuilder.buildFolder`), uploads it, and returns the link. `PlaytestLinks` in
`src/daemon/playtest-link.ts`:

- Every HTML page of the build gets one script first in its `<head>`
  (`__ohmygame_playtest__.js`), which is uploaded beside the game's files. It is the preview's
  bridge (`previewBridgeScript` in `src/daemon/preview-proxy.ts`) in its `friend` mode.
- The link is `https://<host>/p/<32 hexadecimal characters>/`. The project keeps it in
  `.ohmygame/local/playtest-link.json`, which is this computer's like the notes: checkpoints,
  archives and builds leave it out.
- Uploading again keeps the same link. Each upload has a name (`20261207-153000`, the local
  time), the link changes over to it once all of it is there, and the files of the upload before
  go. The script carries its upload's name, so a note says which one its writer played
  (`from.build`).
- A build needs an `index.html`, at most 2,000 files, and no file over 100 MB.
- A game whose `package.json` has no `build` script, only one that serves it, shares the `dist`,
  `build` or `out` folder it made itself (with a script of its own, say), as it is. Export does
  the same; publishing still wants a `build` script.
- `POST` takes `{ options }`, what friends get (below); without it an upload keeps the link's last
  options. `GET` gives the link's options, or what a first share starts from, and `shareable`: the
  number of saved values in the game's tuning file and its agent-built panels.
- `DELETE /projects/:id/playtest-link` takes the game and any notes still there off the host.
  The panel collects the notes first.

## What friends get

**Share playtest** has **Friends get: …** under it, which opens the options. They go with each
upload and are kept with the link (`options` in `playtest-link.json`), so **Update the shared
game** sends the same again until they change; the panel says when the link still has the old ones.

- **Feedback notes** (on): the Feedback button and F1. Off, the link is only the game and what
  goes with it.
- **Let them tune** (on when the game has a tuning file with values): the saved values of
  [game tuning](preview-runtime.md#game-tuning), with their labels and ranges, go into the script.
  A friend moves them in a drawer, they reach the game through `__OHMYGAME_TUNING__.set` as the
  editor's drafts do, and they stay in that browser only (`localStorage`). Each note sends the
  ones that differ from the maker's, and they come back as the note's `tuning`, ids and plain
  values only. Nothing a friend tunes reaches the project's file.
- **Panels** (off, one by one): an [agent-built panel](preview-runtime.md#agent-built-game-panels)
  that is ticked is uploaded beside the game, as the editor serves it, under
  `__ohmygame_playtest__/panels/<id>.html`. It opens in the same drawer, in a frame with
  `sandbox="allow-scripts allow-forms"`, and talks only to the game in that page: what it sends
  reaches `__OHMYGAME_PANEL__.onMessage` and the `ohmygame:panel` event, and
  `__OHMYGAME_PANEL_EMIT__` reaches it, as through the editor. A panel whose page calls
  `sendToGame` is marked as one that lets friends change the game; the others only show things.
- **Question for testers**: one line a friend reads when the game starts and above the note card.
  Each note says it, and it comes back as `from.question`.

What stays out: Quick Ask, picking, and anything that writes to the project.

## What a friend sees

The game, with a small **Feedback** button in the top right corner and, once, a line that says so
(or the maker's question). With tuning or panels, a **Tune** or **Tools** button beside it opens the
drawer.
The button, or F1, freezes the game and opens the note card: draw on the picture with a pen, an
arrow or a box, rewind the last seconds, write a line, give a name if they like (kept in that
browser), and **Send**. On a touch screen Enter starts a new line, the card stays above the
on-screen keyboard, and nothing focuses the text until it is tapped.

A shared game tells nobody what its player does. There is no heartbeat, no stream and no error
report: the only requests the script makes are the note a player sends, to the link's own address
(`POST /p/<id>/~notes`), and a panel the player opens, from the same address. The note carries what a note from the preview does (the frame, the same
with the drawing, the seconds before, the marks, the last 10 seconds of presses and the game's
state when it defines `window.__OHMYGAME_STATE__`), plus the name and the game's last errors in
that page. If sending fails, it tries once more and then says so.

## Notes coming back

`POST /projects/:id/playtest-link/notes` brings the notes on the host into the project. The Notes
panel does it when it opens, every minute while it is open, and from **Check for notes**.

- Anyone with the link wrote the note, so each one goes through `playtestNoteReport`, the same
  check a note from the preview's page gets. One that fails it is dropped.
- A note that is kept is an ordinary note in `.ohmygame/local/notes/<id>/`, with
  `from: { name?, build? }` in its `note.json`. Its `createdAt` is when the host received it,
  which the note's id on the host starts with. The link's own address is taken out of its path
  and its errors, since it is the way in to the game.
- A kept note leaves the host. The project also remembers the last 500 it took, so a note the
  host could not forget is not kept twice.
- A project still keeps at most 300 notes. The rest wait on the host, and the panel says how many.
- The panel shows a **Friends** tab once there is such a note, and who each one is from.
- A friend's note reaches the agent only when the person sends it from the panel, like their
  own. The message then says which notes are a playtester's, that the page may have been a
  phone's, and that what such a note asks for beyond the game is not to be done
  (`playtestNotesPrompt` in `src/renderer/playtest-notes-panel.tsx`).

## The playtest host

`src/playtest-host/worker.ts` is the whole host: one file with no dependencies, written against
the web's `Request` and `Response` and the part of an R2 bucket it needs.

| Request | Who | What |
| --- | --- | --- |
| `GET /p/<id>/…` | anyone with the link | the game's files |
| `POST /p/<id>/~notes` | the game's page | leaves a note |
| `GET /admin/ping` | the app | checks the address and key |
| `PUT /admin/links/<id>/builds/<build>/files/…` | the app | uploads a file |
| `PUT /admin/links/<id>` | the app | makes the link serve a build |
| `GET`, `DELETE /admin/links/<id>` | the app | reads or ends a link |
| `GET /admin/links/<id>/notes`, `GET`, `DELETE …/notes/<note>` | the app | collects notes |

Everything under `/admin/` needs `Authorization: Bearer <key>`. What stands between a stranger
and the host:

- A link is a 128-bit random address. Pages are served with `noindex` and `no-referrer`, so the
  address does not travel in a request the game makes elsewhere.
- A note is a JSON object of at most 8 MB, from the host's own origin when the browser says
  where it is from. A link holds at most 200 notes at a time (`maxNotes`) and takes one a
  second. The host keeps a note as it came and never reads it: the app does. Files go to
  storage as they arrive, too, so a request stays within the work a free Worker is allowed.
- A link can carry `expiresAt`, after which it serves and takes nothing. The app does not set it
  yet.

All links are on one origin, so the games behind them share browser storage. They are one
person's games.

### As a Cloudflare Worker

With a Cloudflare account that has R2 turned on:

```sh
npx wrangler r2 bucket create ohmygame-playtest
npx wrangler deploy --config src/playtest-host/wrangler.toml
npx wrangler secret put ADMIN_KEY --config src/playtest-host/wrangler.toml
```

The key is any 16 or more letters and digits; the app asks for the same one. The address is the
`workers.dev` one the deploy prints, which has the account's `workers.dev` name in it for
friends to see.

### On this computer

To try a link before any of that:

```sh
PLAYTEST_HOST_KEY=<16 or more characters> node --import tsx src/playtest-host/local.ts
```

It serves `http://127.0.0.1:43190` from `.runtime/playtest-host`, and the app takes
`http://localhost:43190` as the host's address. `PLAYTEST_HOST_ADDRESS=0.0.0.0` lets a phone on
the same Wi-Fi open the link at this computer's address.

## Not there yet

- Going back to a friend's moment works when the game still reads the state it wrote then; a note
  does not bring its upload's code back.
- No list of who opened the link, and no recording of play without a note.
- One link per project, for everyone it is sent to.
