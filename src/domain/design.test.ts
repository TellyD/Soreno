import { expect, it } from "vitest";
import {
  designAgentSessionName,
  designBranchName,
  designClipboardFile,
  designBoardTitle,
  designInstructionsAccepted,
  designDraftText,
  designModelOptions,
  designLaunchPrompt,
  designPrompt,
  DesignPromptTooLargeError,
  designTransferFile,
  sortDesignBoards,
  type DesignBoard,
  type DesignFrame,
} from "./design";
import {
  DESIGN_HISTORY_FRAME_LIMIT,
  DESIGN_HISTORY_LIMIT,
  emptyDesignHistory,
  recordDesignAction,
  settleDesignHistory,
  takeDesignHistory,
  type DesignHistoryEntry,
} from "./designHistory";

const frame = (id: string, html = `<p>${id}</p>`): DesignFrame => ({
  boardId: "b",
  id,
  title: `Title ${id}`,
  html,
  x: 0,
  y: 0,
  width: 1280,
  height: 800,
  z: 1,
  updatedAt: "",
});
const frames = [frame("home"), frame("--help")];

it("offers each design CLI's models, keeping a saved one the CLI no longer lists", () => {
  const codex = [{ value: "gpt-5.5", label: "GPT-5.5" }];
  const claude = designModelOptions("/usr/bin/claude", codex, "opus");
  expect(claude?.filter(({ value }) => value === "opus")).toHaveLength(1);
  expect(claude?.some(({ value }) => value === "gpt-5.5")).toBe(false);
  expect(designModelOptions("codex", codex, "o3")).toEqual([
    { value: "gpt-5.5", label: "GPT-5.5" },
    { value: "o3", label: "o3" },
  ]);
  expect(designModelOptions("codex", codex, "gpt-5.5")).toHaveLength(1);
  expect(designModelOptions("pi", codex, null)).toBeNull();
});

it("leaves the frame list to the CLI and targets the whole board on one line", () => {
  const body = designPrompt(
    "  Ajoute un pied de page  ",
    [frame("home"), { ...frame("login"), x: -2000 }],
    { kind: "board" },
  );

  expect(body).toContain("Ajoute un pied de page");
  expect(body).toContain("the whole board");
  expect(body).not.toContain("\n");
  expect(body).not.toContain("<p>home</p>");
});

it("points a frame target at the CLI instead of sending its HTML", () => {
  const body = designPrompt("Plus sombre", frames, {
    kind: "frame",
    frameIds: ["--help"],
  });

  expect(body).toContain("Target: frame --help");
  expect(body).toContain("soreno design frame show -- --help");
  expect(body).not.toContain("<p>--help</p>");
});

it("lists every targeted frame that still exists", () => {
  const body = designPrompt("Plus sombre", frames, {
    kind: "frame",
    frameIds: ["home", "deleted", "--help"],
  });

  expect(body).toContain("Target: frames ");
  expect(body).toContain("soreno design frame show -- home");
  expect(body).toContain("soreno design frame show -- --help");
  expect(body).not.toContain("deleted");
});

it("sends an element's selector and outerHTML, its frame through the CLI", () => {
  const body = designPrompt("Bouton vert", frames, {
    kind: "element",
    frameId: "home",
    selector: "main > button",
    outerHTML: "<button>Go</button>",
  });

  expect(body).toContain("`main > button` in frame home");
  expect(body).toContain("soreno design frame show -- home");
  expect(body).toContain("<button>Go</button>");
  expect(body).not.toContain("<p>home</p>");
});

it("falls back to the board when the targeted frame is gone", () => {
  expect(
    designPrompt("x", frames, { kind: "frame", frameIds: ["deleted"] }),
  ).toContain("the whole board");
});

it("refuses a message over 64 KiB counted in UTF-8 bytes instead of truncating it", () => {
  // 22,000 three-byte characters stay under 64 Ki characters but exceed 64 KiB.
  const big = "€".repeat(22_000);

  expect(() => designPrompt(big, frames, { kind: "board" })).toThrow(
    DesignPromptTooLargeError,
  );
  expect(() =>
    designPrompt("€".repeat(21_000), frames, { kind: "board" }),
  ).not.toThrow();
});

it("puts each image's path at its marker, unmarked images after the text", () => {
  expect(
    designDraftText("Comme [Image #2] mais [Image #9] ", [
      "'/a.png'",
      "'/b.png'",
    ]),
  ).toBe("Comme '/b.png' mais [Image #9] '/a.png'");
  expect(designDraftText("", ["'/a.png'"])).toBe("'/a.png'");
});

it("names a pasted image after its type and leaves an unsupported one bare for the refusal", () => {
  const svg = designClipboardFile(
    new Blob(["<svg/>"], { type: "image/svg+xml" }),
  );
  expect([svg.name, svg.type, svg.size]).toEqual([
    "image.svg",
    "image/svg+xml",
    6,
  ]);
  expect(designClipboardFile(new Blob([], { type: "image/jpeg" })).name).toBe(
    "image.jpg",
  );
  const bmp = designClipboardFile(new Blob([], { type: "image/bmp" }));
  expect([bmp.name, bmp.type]).toEqual(["image", "image/bmp"]);
});

it("names a transferred file so the bridge and the asset import accept it", () => {
  const name = (name: string, type = "image/jpeg") =>
    designTransferFile(new File(["x"], name, { type })).name;
  expect(name("photo.jfif")).toBe("photo.jpg");
  expect(name("photo")).toBe("photo.jpg");
  expect(name("Photo.JPEG")).toBe("Photo.jpeg");
  expect(name("Capture d’écran 2.png", "image/png")).toBe(
    "Capture-d-ecran-2.png",
  );
  expect(name("Logo “final”.woff2", "")).toBe("Logo-final.woff2");
  expect(name("’.png", "image/png")).toBe("file.png");
  const kept = new File(["x"], "plan.svg", { type: "image/svg+xml" });
  expect(designTransferFile(kept)).toBe(kept);
  const renamed = designTransferFile(
    new File(["abc"], "été.webp", { type: "image/webp" }),
  );
  expect([renamed.name, renamed.type, renamed.size]).toEqual([
    "ete.webp",
    "image/webp",
    3,
  ]);
});

it("replays history in order, a new action clearing redo and a dropped entry leaving the rest", () => {
  const entry = (id: string): DesignHistoryEntry => ({
    kind: "delete",
    frames: [frame(id)],
  });
  let history = recordDesignAction(
    recordDesignAction(emptyDesignHistory, entry("a")),
    entry("b"),
  );

  const undone = takeDesignHistory(history, "undo")!;
  expect(undone.entry).toEqual(entry("b"));
  history = settleDesignHistory(undone.history, "undo", undone.entry);
  expect(history).toEqual({ undo: [entry("a")], redo: [entry("b")] });

  const redone = takeDesignHistory(history, "redo")!;
  history = settleDesignHistory(redone.history, "redo", redone.entry);
  expect(history).toEqual({ undo: [entry("a"), entry("b")], redo: [] });

  // A failed replay is never settled: the entry is gone, the others stay.
  history = takeDesignHistory(history, "undo")!.history;
  expect(history).toEqual({ undo: [entry("a")], redo: [] });

  history = settleDesignHistory(history, "undo", entry("x"));
  expect(recordDesignAction(history, entry("c")).redo).toEqual([]);
  expect(takeDesignHistory(emptyDesignHistory, "undo")).toBeNull();
});

it("keeps only the latest actions within the history limit", () => {
  let history = emptyDesignHistory;
  for (let index = 0; index <= DESIGN_HISTORY_LIMIT; index += 1)
    history = recordDesignAction(history, {
      kind: "delete",
      frames: [frame(String(index))],
    });

  expect(history.undo).toHaveLength(DESIGN_HISTORY_LIMIT);
  expect(history.undo[0]).toEqual({ kind: "delete", frames: [frame("1")] });
});

it("bounds the frame snapshots each stack keeps, always keeping the latest action", () => {
  const deletion = (count: number): DesignHistoryEntry => ({
    kind: "delete",
    frames: Array.from({ length: count }, (_, index) => frame(String(index))),
  });
  const move: DesignHistoryEntry = {
    kind: "update",
    changes: [{ before: frame("a"), after: { ...frame("a"), x: 10 } }],
  };
  const copy: DesignHistoryEntry = {
    kind: "duplicate",
    frames: [frame("copy")],
  };

  // A whole board's deletion stays undoable, and geometry changes hold no snapshot.
  let history = recordDesignAction(
    recordDesignAction(
      emptyDesignHistory,
      deletion(DESIGN_HISTORY_FRAME_LIMIT),
    ),
    move,
  );
  expect(history.undo).toEqual([deletion(DESIGN_HISTORY_FRAME_LIMIT), move]);

  history = recordDesignAction(history, copy);
  expect(history.undo).toEqual([move, copy]);

  // Alone above the limit, the latest action is kept all the same.
  history = recordDesignAction(
    history,
    deletion(DESIGN_HISTORY_FRAME_LIMIT + 1),
  );
  expect(history.undo).toEqual([deletion(DESIGN_HISTORY_FRAME_LIMIT + 1)]);

  // Replays fill the redo stack within the same bound.
  history = settleDesignHistory(
    settleDesignHistory(history, "undo", deletion(300)),
    "undo",
    deletion(300),
  );
  expect(history.redo).toEqual([deletion(300)]);

  // An HTML edit holds two documents per frame.
  const edit: DesignHistoryEntry = {
    kind: "html",
    changes: [{ id: "a", before: "<p>a</p>", after: "<p>b</p>" }],
  };
  history = recordDesignAction(
    recordDesignAction(emptyDesignHistory, deletion(498)),
    edit,
  );
  expect(history.undo).toEqual([deletion(498), edit]);
  history = recordDesignAction(history, copy);
  expect(history.undo).toEqual([edit, copy]);
});

it("points the launch prompt at the attached instructions and the CLI", () => {
  const prompt = designLaunchPrompt("Accueil");

  expect(prompt).toContain("Accueil");
  expect(prompt).toContain("instructions.md");
  expect(prompt).toContain("soreno design frame show -- <id>");
});

it("keeps double quotes out of the launch prompt, which PowerShell launchers reject", () => {
  const prompt = designLaunchPrompt('Le "grand" écran');

  expect(prompt).not.toContain('"');
  expect(prompt).toContain("Le 'grand' écran");
});

it("keeps apart the branches of boards whose names fold to the same slug", () => {
  const id = "0123456789abcdef0123456789abcdef";
  expect(designBranchName({ id, name: "Accueil !" })).toBe(
    `design-accueil-${id}`,
  );
  expect(designBranchName({ id: "b2", name: "Accueil" })).toBe(
    "design-accueil-b2",
  );
  // A name without Latin letters leaves the id alone.
  expect(designBranchName({ id, name: "ホーム" })).toBe(`design-${id}`);
  const long = designBranchName({ id, name: "très ".repeat(30) });
  expect(long).toMatch(new RegExp(`^design-(tres-)+tres-${id}$`));
  expect(long.length).toBeLessThanOrEqual(`design--${id}`.length + 40);
});

it("bounds the agent session name in UTF-8 bytes without cutting a character", () => {
  const name = designAgentSessionName("設計".repeat(100), "Claude Code");

  expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(256);
  expect(name.endsWith(" · Claude Code")).toBe(true);
  expect(name).not.toContain("\uFFFD");
  expect(designAgentSessionName("Accueil", "Codex")).toBe("Accueil · Codex");
});

it("names a board from its first prompt on one line, cut on a word", () => {
  expect(designBoardTitle("  Écran de\nconnexion [Image #1] sombre ")).toBe(
    "Écran de connexion sombre",
  );
  expect(designBoardTitle("[Image #1]")).toBe("");
  const long = designBoardTitle(`${"Tableau de bord ".repeat(5)}final`);
  expect(long).toBe(`${"Tableau de bord ".repeat(3)}Tableau de…`);
  const wide = designBoardTitle("😀".repeat(80));
  expect(Array.from(wide)).toHaveLength(60);
  expect(wide).not.toContain("\uFFFD");
});

it("accepts launch instructions only within the backend's 16 KiB, without NUL", () => {
  expect(designInstructionsAccepted(`  ${"a".repeat(16 * 1024)}  `)).toBe(true);
  // 6,000 three-byte characters stay under the field's length but exceed 16 KiB.
  expect(designInstructionsAccepted("設".repeat(6000))).toBe(false);
  expect(designInstructionsAccepted("ok\0")).toBe(false);
});

it("sorts boards newest first or by natural name, reversed on demand", () => {
  const board = (name: string, createdAt: string, updatedAt: string) =>
    ({
      id: name,
      name,
      projectId: null,
      sessionId: name,
      createdAt,
      updatedAt,
      effort: null,
      model: null,
      skills: [],
      autoNamed: false,
    }) satisfies DesignBoard;
  const boards = [
    board("Board 10", "2026-01-03T00:00:00Z", "2026-01-04T00:00:00Z"),
    board("board 2", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z"),
    board("Alpha", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"),
  ];
  const names = (field: "updated" | "created" | "name", reversed = false) =>
    sortDesignBoards(boards, { field, reversed }, "en").map(({ name }) => name);

  expect(names("updated")).toEqual(["board 2", "Board 10", "Alpha"]);
  expect(names("created")).toEqual(["Board 10", "Alpha", "board 2"]);
  expect(names("name")).toEqual(["Alpha", "board 2", "Board 10"]);
  expect(names("name", true)).toEqual(["Board 10", "board 2", "Alpha"]);
});
