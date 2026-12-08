# Manfred

Personal fork of [OhMyGame](https://github.com/WhiteTowerAI/ohmygame) (`jommi9/ohmygame`), combining OhMyGame's AI game-making studio with the rapid-iteration playtesting workflow from **PlayLoop Harness** (`~/projects/experiments/playloop-harness`).

The app is branded **Manfred** and its built-in agent is **Aineko** (via [src/shared/brand.ts](../src/shared/brand.ts)).

## Original inspiration

Manfred grew out of building playable web games fast and hitting the same wall over and over: when an agent changes a game, the slowest part of the loop is no longer writing the code—it is getting back to the exact moment that felt wrong, explaining *what* felt wrong in space and time, and verifying the fix without losing your place.

The first take was a standalone harness (**PlayLoop Harness v0.2**, Nov 2026) that wrapped web and Godot games with:

- `F1` freeze, rewind, and telestrator sketching over live WebGL/Canvas frames
- `F2` fast in-game quick ask backed by warm CLI subscription sessions
- `F5` state-preserving build hot-swaps across isolated git worktrees
- Zero-hardcoding parameter analysis and bespoke tuning decks

OhMyGame already had the rest of the studio around it—project management, live preview proxy with element pick, Tune panel (`tuning.json`), game recording, agent playtests (`game_use`), and multi-agent runtimes. Rather than rebuilding a whole studio inside PlayLoop or constraining PlayLoop to a plugin, the decision (28 Nov 2026) was to fork OhMyGame and meld PlayLoop's unique playtesting loop directly into it.

## Core design principle

> Make it useful today, while assuming LLMs keep getting **better** and **faster**.

Two trends shape every design choice (captured 29 Nov 2026):

1. **Models get better** — deeper reasoning, more parallel work, better grasp of prompts and context, fewer bugs, stronger graphics work, and the ability to build custom engines, config boards, animation checkers, and project-specific tools on demand.
2. **Models get faster** — near-instant answers to quick questions, game-testing queries, small tweaks, jotted ideas, and tuning experiments.

### What that implies for Manfred

- **Capture rich evidence, not brittle scaffolding.** Give models the frozen frame, the player's sketch, normalized coordinates, a 4-second leadup contact sheet, the last 10 seconds of input, errors, tuning drafts, and live game state—rather than hand-coding narrow prompt rituals that compensate for today's model weaknesses.
- **Keep two speed lanes.** A *fast lane* that never blocks play (hit `F1`, sketch, jot a line, hit Enter, keep playing; or fire a quick in-game ask) and a *deep lane* (queued notes, parallel agent fixes, self-verified builds).
- **Shrink the human replay loop.** As code generation speeds up, getting back to the exact moment in the game becomes the real bottleneck. Rewinding to the moment a bug happened, replaying from a note's saved state, and preserving state across code reloads matter more every month.
- **Let agents build tools.** Prefer letting agents spin up project-specific panels (config boards, animation checkers, inspectors) over hand-building one-off UI for every game.
- **Bring Your Own Subscription (BYOS) means subscription, not API.** Where a user already pays for Claude or Codex, Manfred should route through the vendor's own CLI agent so work draws from plan limits rather than surprise API or extra-usage billing.
- **Keep upstream merges small.** Display branding passes through `src/shared/brand.ts`; internal `.ohmygame/` layout, `__OHMYGAME_*` hooks, and upstream service names (OhMyGame Cloud, account, community, plugin market) stay intact so upstream changes remain easy to pull in.

## What is built

| Area | Status | Notes |
| --- | --- | --- |
| Preview freeze & sketch | Shipped (`f0789859`) | Freeze `requestAnimationFrame`, draw pen/arrow/box, send annotated frame to chat |
| `F1` playtest notes queue | Shipped (`804347f4`) | Non-blocking in-game note card saving frame, sketch, marks, 10 s input log, errors, tuning drafts, and `__OHMYGAME_STATE__` to `.ohmygame/local/notes/<id>/` |
| Rewind & leadup contact sheet | Shipped (`078494de`) | 4 s ring buffer (8 fps, 720 px) with slider/arrow rewind and 8-frame `leadup.jpg` |
| Play from note & keep-place reload | Shipped (`bb02ba85`) | `window.__OHMYGAME_RESTORE__(state)`, **Play from here** on notes, state kept across code reloads and `F5` (`Shift+F5` starts fresh) |
| Manfred & Aineko branding | Shipped (`cf073e7a`) | Fork display rename via `src/shared/brand.ts` |
| Personal Explore catalog | Shipped (`337be32a`) | `OHMYGAME_EXAMPLES_DIR` points Home's Explore at own games (Yeehaw Dragons, Dunewake, Pave the Planet) |
| Shareable playtest links | Shipped (`43fa1f00`, merged `8423bf34`) | Self-hosted Cloudflare Worker + R2 (`src/playtest-host`); friends play on phone/laptop and leave `F1`-style notes that sync back under the **Friends** tab |
| BYOS subscription agents | In progress (`feat/subscription-agents`) | Steer subscription sign-in to vendor CLI agents (Claude Code, Codex, etc.) instead of API/extra-usage paths |

## Plan (next candidates)

- **Finish BYOS subscription onboarding** — make subscription-backed CLI runtimes (Claude Code, Codex, Google/AGY policies) the clear default path with honest sign-in UX.
- **Fast in-game Quick Ask (`F2`)** — port PlayLoop's low-latency in-game question/idea lane so you can query mechanics, inspect values, or jot a quick tweak without leaving play.
- **Agent-built game panels** — let Aineko / coding agents spin up per-game config boards, animation checkers, and debug views inside the workspace.
- **Verify playtest links UI end to end** — visually verify the Friends tab in the running app and iterate on multi-tester feedback triage.
- **Keep devlog & `jommi.fi/experiments/manfred/` in sync** — record shipped milestones in [DEVLOG.md](DEVLOG.md) and publish version notes to the lab.

## Reference docs

- [DEVLOG.md](DEVLOG.md) — chronological log of what changed, why, and what went sideways
- [preview-runtime.md](preview-runtime.md) — preview bridge, playtest notes, rewind, and state restore
- [playtest-links.md](playtest-links.md) — self-hosted friend playtest links and note collection
- [README.md](README.md) — upstream module map
