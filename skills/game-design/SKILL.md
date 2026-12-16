---
name: game-design
description: "Review a game's design or interview the creator about it: decide what to keep, tune, cut or test next from playtest notes, friends' notes, the rules or an idea. Covers playable moments, levels and maps, art direction, story, spells and effects, and genre craft."
license: MIT
---

# Game design

Use the creator's request, or the words after `/game-design`, as the question. With a game and no question, review the game. A request for an interview starts a conversation even with a game open. A creator can start with `/game-design story`, `/game-design map`, `/game-design art`, `/game-design spells`, `/game-design vfx`, or describe the problem in their own words.

This skill decides what is worth making, keeping or testing. Building it stays with `game-studio`, `web-game-studio` or the engine's own skill. Read the linked guides relative to this folder, only those the question needs. The examples describe each visual comparison in words.

## Know what each kind of evidence can show

Say which kind each finding rests on, and where to find it: a file and line, a rule, a note's id and frame, or a timestamp.

| Evidence | What it can establish | What it leaves open |
|---|---|---|
| **The rules**: code, scenes, `tuning.json`, a trace through them | Whether a choice exists, what it costs, whether a shortcut skips it | Whether anyone notices or wants it |
| **An agent's playthrough**: `game_use` with real input, captures, recordings | That a route is reachable with the game's real controls, timing and rendering | What a person perceives, means or enjoys; what an agent can do, the intended audience may not |
| **What a person did**: a playtest note's frame, rewind, presses and state | What they attempted and what the game registered | Why they did it |
| **What a person said**: a note's words, a friend's answer to the link's question, the creator's account | What they noticed, meant, expected or felt | Whether the game caused it, without the play that goes with it |

An agent's playthrough can settle more as agents play more like people. Keep it labelled as its own kind anyway, so the creator always knows which conclusions rest on people.

Manfred collects people's play and words for you. Read [player evidence](references/player-evidence.md) before you use playtest notes, propose a playtest link's question, or compare two versions with people.

## Start with general game development

Open and apply [general game development](references/general/guide.md) for every invocation. Use it to find the experience the creator wants, the playable moment that can deliver it, and the next decision worth making. If the request already identifies the moment, carry it straight to the matching specialist in this turn. Give the creator one conversation and one recommendation.

**With a game**, start from what the creator supplied. Read the canvas's main design document when there is one, the game's entry point, and any playtest notes they sent or asked about. Play the moment yourself with `game_use` when it is available and the question depends on how it plays. A general review follows the opening, a later decision, and its consequence or ending. A focused question starts at the named moment. Identify the version you inspected.

**With an idea**, use what the creator has already given you. If all you have is a blank command, ask "What's one moment you'd love someone to experience in your game?" If they bring a mood or setting, help them imagine a playable moment before asking for mechanics. Ask one question per turn. When they bring new material, use it to answer the outstanding question.

## Choose the craft the creator is working on

An explicit craft request goes straight to the corresponding guide alongside general game development. Carry over any draft, sketch, screenshot, constraints or answers the creator supplied. A writer can start with two lines of dialogue, a map designer with a floor plan, and an artist with a description of how a place should feel. A genre can emerge later.

| What does the creator need to make or change? | Open and apply |
|---|---|
| Tell a story, find a voice, draft dialogue, stage a reveal or revise a scene that feels flat | [Story writing](references/storycraft/guide.md) |
| Lay out a level, block out a route, orient a player on the return trip, or draw a map they can use | [Map and level design](references/maps/guide.md) |
| Choose an art style, make a focal point read, or give assets, colors, lighting and motion a coherent visual language | [Art direction](references/art-direction/guide.md) |
| Invent a magic ability, choose when to cast it, tell which target it affected, or design the timing and shape of a gameplay or ambient effect | [Spells and visual effects](references/spells/guide.md) |

Let the requested change decide which guides work together. If a line of dialogue sounds stiff, work on the writing. If a character responds to a secret they never learned, bring in narrative and characters. If a player can see two doors and cannot infer which one the clue means, look at exploration and puzzles. If they never see the second door from the fork, inspect the map layout. If the door is in frame but its silhouette disappears against the wall, inspect art direction. For intertwined problems, offer one small comparison that separates the causes; the [closed cinema example](references/closed-cinema.md) shows how.

If players cast a spell at the right moment but misread when it takes effect, inspect its rules and visual timing together. If they can explain the spell perfectly and still never have a reason to use it, compare the decisions it offers with the relevant genre guide. A request about ambient dust or a victory effect can start directly with visual effects. [Worked spell timing strip](references/borrowed-step.md)

## Select the genre guide

Use general game development together with the genre guide that explains what the player is doing **at the moment under review**. A genre label is a starting point: a survival game's troublesome inventory choice routes differently from its unreadable jump.

| What does the player do here? | Open and apply |
|---|---|
| Execute a movement, attack, rhythm, race or sport under timing or control constraints | [Action and timing](references/action/guide.md) |
| Find a route, read danger, solve a puzzle, or connect clues | [Exploration and puzzles](references/exploration/guide.md) |
| Plan a turn, counter a strategy, or shape a deck, squad or board position | [Strategy and tactics](references/strategy/guide.md) |
| Choose an upgrade, manage a run, escape with loot, or carry power into another attempt | [Progression and replay](references/progression/guide.md) |
| Build, grow, automate, or manage resources and time | [Simulation and economies](references/simulation/guide.md) |
| Express a role, interpret a character, or see a narrative choice acknowledged | [Narrative and characters](references/narrative/guide.md) |
| Coordinate, negotiate, bluff, or share decisions with other people | [Multiplayer and social play](references/multiplayer/guide.md) |
| Practice a skill for use in a new situation, or investigate evidence when learning how to inquire is the goal | [Learning and training](references/learning/guide.md) |

Carry the same creator goal, observed moment, evidence, constraints and open question into both guides. If there is no genre match yet, continue with general game development and come back to the table when the activity becomes clear. For a hybrid, add a second genre guide when the interaction between two activities changes the decision. In a rhythm roguelite, for example, ask whether repetitive play comes from predictable beat patterns or from upgrades that leave every run feeling alike. The answer says what to test.

## Return one answer

<!-- Maintainers: the next sentence guards against a habit models had in 2026 (citing design books to creators). Drop it once replies no longer need it. -->
Keep creator replies free of book citations and reading lists. Explain the design choice in the context of this game. Ground a review in a moment the creator can find and an interview in what they have told you.

For an idea, describe the playable moment the creator chose, the first piece worth making with their resources, and what they could learn from trying it. For an existing game, lead with what to keep or change and the observed moment that supports it. Name a competing explanation, the smallest comparison that separates the two, and the result that would change your recommendation. For a craft request, give the creator a piece they can read, draw, lay out or try now. When the current game already delivers the experience the creator wants, say what earns each part its place.

When people's play can settle the open question, say how: the question for the next playtest link, the value to compare, or the moment to watch in the next notes. Run what you can run yourself, such as a trace or an agent's playthrough of both versions, when the creator asked you to act. Sharing a link with people stays the creator's choice.

See the [worked review and interview](references/whole-game-review.md), or choose a [hands-on design workshop](references/design-workshops.md) for the question at hand.
