# Manfred: Devlog

A running record of how Manfred was built: the decisions, what shipped, what broke, and where it stands. Backfilled from PlayLoop Harness through 8 December 2026; newest entries go at the bottom.

See [MANFRED.md](MANFRED.md) for the overarching design thesis and roadmap.

---

## 1. PlayLoop Harness v0.2 (25–28 Nov 2026)

Started as a standalone local game-testing harness at `~/projects/experiments/playloop-harness` (committed `ec96c71`).

- Built a fullscreen instrumented viewport, Studio web UI (`/__studio`), pop-out Helper Tools deck (`/__tools`), and a native macOS wrapper (`PlayLoop.app`).
- Core workflow: `F1` freeze/rewind/sketch telestrator over WebGL/Canvas frames, `F2` low-latency quick ask over warm CLI subscription sessions, `F5` state-preserving build hot-swaps across `git worktree` agent runs, dynamic parameter scanning + live WebSocket tuning, and a local stdio MCP server.
- Proved the playtesting loop on real prototypes (`yeehaw-dragons`, `dillon-and-rusty`, `my-winter-sauna`), but maintaining a full studio shell around the harness was duplicating a lot of work.

## 2. Decision: meld PlayLoop into a personal fork of OhMyGame (28–29 Nov 2026)

Looked at OhMyGame (`WhiteTowerAI/ohmygame`, Apache-2.0, Electron + Bun + Fastify daemon + React renderer). It already had element picking, a Tune panel (`tuning.json`), game recording, `game_use` agent playtests, and coding-agent integrations.

- Considered writing a plugin vs forking; chose a fork (`jommi9/ohmygame`, cloned locally to `~/projects/experiments/ohmygame`) so PlayLoop's preview bridge and notes loop could live directly inside the preview runtime.
- Set the guiding design principle for the fork: build something useful today that also holds up as models get **better** (deeper, parallel, building custom tools/panels) and **faster** (instant in-game answers, quick tweaks)—favoring rich evidence capture and shrinking the human replay loop over brittle scaffolding.
- Kept dev data isolated in `.data/` and used copied test projects (`~/projects/experiments/ohmygame-test-projects/`) so dev builds never migrate `~/Games`.

## 3. Sketch on the game, `F1` playtest notes, and 4-second rewind (29 Nov 2026)

Built the first three layers of the PlayLoop workflow on branch `feat/playtest-sketch`:

- **Sketch (`f0789859`)**: added a **Sketch** button next to Pick in the Game panel. The preview bridge wraps `requestAnimationFrame` to freeze the live frame cleanly (capturing after the game's draw callback so WebGL buffers are readable), lets the player draw pen/arrow/box annotations, validates the image in the daemon (magic bytes, size/dimension caps), and attaches it to the chat draft via a one-time fetch id.
- **Playtest notes queue (`804347f4`)**: pressing `F1` freezes the game and opens a lightweight note card; hitting Enter saves the note and resumes play immediately instead of pulling you into chat. Each note lands in `.ohmygame/local/notes/<id>/` with `frame.jpg`, `sketch.jpg`, normalized marks, the last 10 s of input, console errors, tuning drafts, and `window.__OHMYGAME_STATE__()` when defined. Added a **Playtest notes** panel to review and send notes to the agent.
- **Rewind & leadup (`078494de`)**: added a 4-second ring buffer (8 fps, 720 px, reused canvases, state sampled twice a second) with a Rewind slider and arrow-key stepping inside the note card, plus an 8-frame labelled `leadup.jpg` contact sheet saved with every note.
- **Quirk noted**: headless/background browser panes throttle `requestAnimationFrame` to ~1 fps, which makes the ring buffer look thin during automated browser checks even though real play runs at full rate.

## 4. Play from a note's moment & keep place across reloads (6 Dec 2026)

- **State restore (`bb02ba85`)**: added optional `window.__OHMYGAME_RESTORE__(state)` support beside `__OHMYGAME_STATE__`.
- Notes with captured state gained **Play from here** (routed over SSE to the player's preview page, never to an agent's playtest page), and a rewound note card can resume straight from the rewound frame.
- Code reloads (proxy revision reload, Vite `beforeFullReload`, and `F5`) stash current state in `sessionStorage` and restore it once the updated game defines its hook; `Shift+F5` and editor refresh start clean.
- Added both hooks to the test copy of `yeehaw-dragons-v2`.
- Decided explicitly to keep this as a personal fork (`jommi9/ohmygame`) rather than shaping it into upstream PRs, and kept OhMyGame's existing daemon/client split rather than rebuilding a separate remote server right now.

## 5. Multi-machine setup, Manfred & Aineko rebrand, and personal Explore (7 Dec 2026)

- Cloned the fork onto `jommimain` (`~/projects/apps/ohmygame`), upgraded Bun there to 1.4.5 to satisfy lockfile patching, and settled on keeping both MacBook Air and `jommimain` copies synced via GitHub.
- **Rebrand (`cf073e7a`)**: named the app **Manfred** and its built-in agent **Aineko**. Implemented cleanly as a display-layer pass in `src/shared/brand.ts` so upstream strings, `.ohmygame/` project folders, `__OHMYGAME_*` hooks, and upstream service names stay untouched for low-friction merges.
- **Explore catalog (`bb491d81`, reverted and refined in `337be32a`)**: initially hid Explore from Home, then brought it back backed by `OHMYGAME_EXAMPLES_DIR` (configured in local `.env.local` to `~/projects/experiments/ohmygame-explore/`) populated with Joakim's own games: **Yeehaw Dragons**, **Dunewake**, and **Pave the Planet**.

## 6. Shareable playtest links (7–8 Dec 2026)

Brainstormed three ways to get feedback from friends (shareable playtest link, live invite, AI notes from recordings) and built the playtest link first in an isolated worktree (`feat/playtest-link`, commit `43fa1f00`, merged into `feat/playtest-sketch` at `8423bf34`).

- Added a self-hosted playtest host (`src/playtest-host`: one Cloudflare Worker + R2 bucket, plus a local runner for testing).
- **Share for feedback** exports the web build, injects the preview bridge in `friend` mode (`__ohmygame_playtest__.js` — zero telemetry or heartbeats; only posts notes when a player hits Send), and publishes a link that works on phones and laptops with no install or account.
- Friends get the same **Feedback** / `F1` card (draw, rewind, note, optional name, touch-friendly keyboard behavior). Notes sync back into `.ohmygame/local/notes/<id>/` with author and build metadata under a **Friends** tab in the Notes panel, and are explicitly marked as someone else's words when sent to the agent.
- Verified end-to-end against both a local host and a deployed Cloudflare Worker, with unit/integration tests, lint, and typecheck passing. Visual polish check of the new Notes panel section in the running desktop app still pending.

## 7. BYOS subscription agents & desktop low-memory mode (7–8 Dec 2026, merged `9a0f94fc`)

Built on `feat/subscription-agents` and merged cleanly into `feat/playtest-sketch`:

- **BYOS via vendor CLIs**: after Anthropic's third-party OAuth flow billed extra usage instead of plan limits, reworked provider/model auth, runtime routing, error presentation, and settings UI so subscription options steer to official CLI agents (Claude Code, Codex, Antigravity).
- **Antigravity limit-resume default**: set Antigravity's "Continue after a usage limit resets" switch to default **off** in `src/daemon/agent-runtimes/settings.ts` (matching Google's usage policy), while keeping Claude Code, Codex, and OpenCode defaulting **on** and preserving explicit user toggles.
- **Desktop low-memory mode**: added an opt-in aggressive low-memory launch profile (`src/shared/low-memory.ts`, `src/desktop/low-memory-mode.ts`, `--low-memory` / `OHMYGAME_LOW_MEMORY=1` / Settings toggle) trimming daemon Node flags, telemetry, browser views, and web-game player footprint.
- Verified with 278 passing tests across `desktop-low-memory`, `browser-views`, `web-game-player`, `preview-lifecycle`, `agent-runtime-*`, `model-auth`, `app`, and `i18n-ui`, plus clean lint and typecheck.

## 8. Documentation, `jommi.fi` lab backfill, and Manfred repo rename (8 Dec 2026)

- Wrote [MANFRED.md](MANFRED.md) and backfilled this devlog in an isolated docs worktree (`docs/manfred-design-devlog`) to avoid colliding with active work on `feat/subscription-agents`.
- Added Manfred to `jommi.fi` under `/experiments/manfred/` with backfilled version milestones and linked Claude Code session IDs.
- Renamed the GitHub repository from `jommi9/ohmygame` to `jommi9/manfred` and set desktop packaging (`electron-builder.yml` `productName`) and page `<title>` to **Manfred**.

## 9. Fast in-game Quick Ask (`F2`) & Agent-built game panels (8 Dec 2026)

Built both next roadmap milestones in an isolated worktree (`manfred-dev`, leaving active collaborator edits on `feat/subscription-agents` untouched):

- **Fast in-game Quick Ask (`87c31ccd`, branch `feat/quick-ask`)**: pressing **F2** in the game or editor (or clicking the Game toolbar's Quick Ask button) freezes the frame and opens a floating shadow-DOM card (`src/daemon/quick-ask.ts` + `POST ...&ask=1`). Answers run through `TextModels` grounded in live `__OHMYGAME_STATE__`, tuning drafts, diagnostics, compact keyword-matched workspace source snippets, and the current frame, with 1-click **Save as note** and **Copy answer**. Blocked on AI playtest pages and disabled in friend links.
- **Agent-built game panels (`feat/agent-panels`)**: added `.ohmygame/panels/<id>/` (`panel.json` + `index.html` with local CSS/JS inlining and symlink protection in `src/daemon/agent-panels.ts`), hosted beside the game in a sandboxed `srcDoc` **Panels** drawer (`src/renderer/agent-panels-drawer.tsx`) with starter prompts for config boards, animation checkers, and state inspectors. Added bidirectional Panel ↔ Game messaging (`window.manfredPanel.sendToGame` / `onGameMessage` ↔ `window.__OHMYGAME_PANEL__` / `window.__OHMYGAME_PANEL_EMIT__`) and taught Aineko the contract in `src/daemon/agent-prompts.ts`.
- **Visual verification**: booted an isolated build on port 43191/43192, verified the Notes panel's **Share for feedback** / Friends section, Quick Ask button, and Panels drawer visually via headless Chrome, fixed header icon alignment in `.agent-panels-title`, and captured a Home cover image for `jommi.fi/experiments/manfred/`.

## 10. Game design skill from Summer Engine (14 Dec 2026, branch `feat/game-design-skill`)

Read Summer Engine's seven built-in skills against Manfred's own and found one real gap: nothing in Manfred helped decide *what* to make, keep or cut. Summer's `game-design` skill does that well. It separates what the rules allow, what a player did and what a player said. It ends every recommendation with the comparison that would reverse it, and teaches with worked examples rather than checklists.

- Ported it (MIT, credited in its `LICENSE.md`) as an app-owned Skill in `skills/game-design/`, repointing the lines that named Summer's tools and keeping its "no book citations" guard once, marked as a model-habit workaround to drop later, instead of in all 14 files.
- Added a fourth kind of evidence, an agent's own playthrough, labelled apart so the creator always knows which conclusions rest on people. That leaves room for agents' play to count for more as models improve.
- Wrote `references/player-evidence.md`. It turns Summer's paper trials into what Manfred can actually run: reading an F1 or friend's note as a reconstructed decision (cue, attempt, what the game registered, what the rules allowed, feedback), writing the playtest link's question as the observation that would change the recommendation, and comparing versions through saved tuning values and uploads.
- `ensureAppSkills` copies `skills/` into the agent's Skills at startup beside plugin-creator, so it reaches Aineko and the coding agents without touching the signed-release plugin pipeline. The prompt routes design work and playtest notes to it.

## 11. Debug and editor skills from Summer Engine (16 Dec 2026, branch `feat/game-design-skill`)

Carried on from Summer's skills. Manfred's own QA skills are signed upstream releases, so the ideas went into two more app-owned Skills beside `game-design`:

- **`debug-game`** takes Summer's order (evidence first, a repro you can trigger on demand, one hypothesis, the smallest fix) and its rules for what counts as proof. A check from before your last edit doesn't count. Look at one untouched neighbour. Write tests that would survive a rewrite. Keep a build, a snapshot, real input and the person's confirmation apart. It is rebuilt on what Manfred can replay: the note's frames, presses and state; the preview's errors; `game_use` and the game's bridge; and **Play from here** when the agent's tools can't reach the moment. It also lists the causes that recur in browser games here, such as root-relative asset paths, input gated by a menu, and frame-rate-bound timers.
- **`using-manfred`** is Summer's "where is it" skill for this editor: the shortest path and first action for notes, sharing, tuning, recording, Quick Ask, panels, Play, publishing and instructions, by the English labels the locale actually has. It never claims a click.
