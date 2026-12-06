import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PlaytestNoteError, PlaytestNotes, playtestNoteReport, type PlaytestNoteReport } from "../src/daemon/playtest-notes.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function project() {
  const workspacePath = await mkdtemp(path.join(tmpdir(), "playtest-notes-"));
  folders.push(workspacePath);
  return { id: "project", workspacePath };
}

function report(fields: Record<string, unknown> = {}): PlaytestNoteReport {
  const value = playtestNoteReport({
    frame: { image: PNG, width: 1, height: 1 },
    note: { text: "Jump feels floaty", shapes: [{ kind: "box", points: [[0.1, 0.1], [0.4, 0.5]] }], inputs: [{ t: -1, type: "keydown", code: "Space" }], viewport: { width: 800, height: 600 }, pageTime: 3, ...fields },
  }, "/level");
  if (!value) throw new Error("No report");
  return value;
}

describe("playtest notes", () => {
  it("keeps each note in a folder of its own that an agent can read and mark done", async () => {
    const notes = new PlaytestNotes();
    const target = await project();
    const saved = await notes.save(target, report(), { diagnostics: [{ kind: "runtime", message: "boom" }], tuning: { "player.jump": 300 }, fromPage: true, now: new Date(2026, 10, 29, 15, 4, 5) });
    expect(saved.id).toMatch(/^20261129-150405-[a-z0-9]{4}$/);
    const folder = path.join(target.workspacePath, ".ohmygame/local/notes", saved.id);
    expect((await readdir(folder)).sort()).toEqual(["frame.png", "note.json"]);
    const file = JSON.parse(await readFile(path.join(folder, "note.json"), "utf8"));
    expect(file).toMatchObject({ status: "open", text: "Jump feels floaty", path: "/level", diagnostics: [{ message: "boom" }], tuning: { "player.jump": 300 }, images: { frame: "frame.png" } });
    expect((await notes.image(target, saved.id, "frame.png"))?.data.subarray(1, 4).toString()).toBe("PNG");
    expect(await notes.image(target, saved.id, "../note.json")).toBeUndefined();

    // An agent marks it done in the file; a status it doesn't know reads as open.
    await writeFile(path.join(folder, "note.json"), JSON.stringify({ ...file, status: "done" }));
    expect((await notes.list(target))[0].status).toBe("done");
    await writeFile(path.join(folder, "note.json"), JSON.stringify({ ...file, status: "fixed?" }));
    expect((await notes.list(target))[0].status).toBe("open");
    expect(await notes.update(target, saved.id, { status: "done", text: "  Jump is floaty  " })).toMatchObject({ status: "done", text: "Jump is floaty" });

    // A broken file or a folder that isn't a note is left out.
    await mkdir(path.join(target.workspacePath, ".ohmygame/local/notes/20260101-000000-zzzz"));
    await mkdir(path.join(target.workspacePath, ".ohmygame/local/notes/other"));
    expect((await notes.list(target)).map((note) => note.id)).toEqual([saved.id]);
    expect(await notes.remove(target, saved.id)).toBe(true);
    expect(await notes.remove(target, "../../settings")).toBe(false);
    expect(await notes.list(target)).toEqual([]);
  });

  it("keeps a page from writing notes faster than a person and hands the editor's note over once", async () => {
    const notes = new PlaytestNotes();
    const target = await project();
    const now = new Date(2026, 10, 29, 12, 0, 0);
    await notes.save(target, report(), { fromPage: true, now });
    await expect(notes.save(target, report(), { fromPage: true, now: new Date(now.getTime() + 100) })).rejects.toBeInstanceOf(PlaytestNoteError);
    const asked = await notes.save(target, report(), { fromPage: false, now: new Date(now.getTime() + 200) });
    notes.markForChat(target.id, asked.id);
    expect(notes.takeForChat(target.id, asked.id)).toBe(true);
    expect(notes.takeForChat(target.id, asked.id)).toBe(false);
  });

  it("reads nothing through a link out of the project", async () => {
    const notes = new PlaytestNotes();
    const target = await project();
    const elsewhere = await mkdtemp(path.join(tmpdir(), "playtest-notes-elsewhere-"));
    folders.push(elsewhere);
    await mkdir(path.join(target.workspacePath, ".ohmygame/local"), { recursive: true });
    await symlink(elsewhere, path.join(target.workspacePath, ".ohmygame/local/notes"));
    await expect(notes.list(target)).rejects.toBeInstanceOf(PlaytestNoteError);
    await expect(notes.save(target, report(), { fromPage: true })).rejects.toBeInstanceOf(PlaytestNoteError);
  });

  it("keeps the moment a note was rewound to and what led up to it", async () => {
    const notes = new PlaytestNotes();
    const target = await project();
    const rewound = playtestNoteReport({
      frame: { image: PNG, width: 1, height: 1 },
      leadup: { image: PNG, width: 1, height: 1 },
      note: { text: "Here", shapes: [], inputs: [], viewport: { width: 1, height: 1 }, pageTime: 9, frameTime: -1.23456 },
    }, "/")!;
    expect(rewound.frameTime).toBe(-1.235);
    const saved = await notes.save(target, rewound, { fromPage: false });
    expect(saved).toMatchObject({ frameTime: -1.235, images: { frame: "frame.png", leadup: "leadup.png" } });
    expect(await notes.get(target, saved.id)).toMatchObject({ id: saved.id, text: "Here" });
    expect(await notes.get(target, "../x")).toBeUndefined();
    expect((await notes.image(target, saved.id, "leadup.png"))?.data.subarray(1, 4).toString()).toBe("PNG");
    const note = (frameTime: unknown) => ({ frame: { image: PNG, width: 1, height: 1 }, note: { text: "x", shapes: [], inputs: [], viewport: { width: 1, height: 1 }, pageTime: 0, frameTime } });
    expect(playtestNoteReport(note(1), "/")).toBeUndefined();
    expect(playtestNoteReport(note(-31), "/")).toBeUndefined();
    expect(playtestNoteReport(note("soon"), "/")).toBeUndefined();
    expect(playtestNoteReport(note(0), "/")).not.toHaveProperty("frameTime");
    expect(playtestNoteReport({ ...note(-1), leadup: { image: "data:image/gif;base64,R0lG", width: 1, height: 1 } }, "/")).toBeUndefined();
  });

  it("bounds what a page sends", () => {
    expect(playtestNoteReport({ frame: { image: PNG, width: 1, height: 1 }, note: { text: " ", shapes: [], inputs: [], viewport: { width: 1, height: 1 }, pageTime: 0 } }, "/")).toBeNull();
    const big = playtestNoteReport({ frame: { image: PNG, width: 1, height: 1 }, note: { text: "x", shapes: [], inputs: [], viewport: { width: 1, height: 1 }, pageTime: 0, state: { blob: "x".repeat(40_000) } } }, "/");
    expect(big && "state" in big).toBe(false);
    expect(report({ shapes: [{ kind: "pen", points: [[0, 0], [0.5, 0.5], [2, 2]], target: { tag: "button", selector: "#go", box: { x: 1.4, y: 2, width: 3, height: 4 }, text: " Go  now " } }] }).shapes)
      .toEqual([{ kind: "pen", points: [[0, 0], [0.5, 0.5], [1, 1]], target: { tag: "button", selector: "#go", box: { x: 1, y: 2, width: 3, height: 4 }, text: "Go now" } }]);
  });
});
