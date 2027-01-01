// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as api from "../../data/agentConversationApi";
import { attachAgentFile } from "../../data/agentSessionsApi";
import {
  loadLinkedImage,
  loadLinkedMedia,
  searchProjectFiles,
} from "../../data/projectFilesApi";
import type { AgentConversationRecord } from "../../domain/agentConversation";
import { agentConversationPrompt } from "../../domain/agentConversationAttachments";
import { readChatCommandCatalog } from "../../domain/agentConversationCommands";
import { deferred } from "../../testing/deferred";
import { setInputValue } from "../ui/testInput";
import { stubModalSelector } from "../ui/testTopLayer";
import { MarkdownContent } from "../MarkdownContent";
import { AgentConversation } from "./AgentConversation";
import { modelSelectOptions } from "./AgentConversationComposer";
import { linkedImageLinks } from "./AgentConversationTranscript";
import { agentStringsForLocale } from "./agentStrings";

vi.mock("../../i18n", () => ({ useI18n: () => ({ locale: "fr-FR" }) }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: "dark" }),
}));
vi.mock("../../data/agentConversationApi", () => ({
  subscribeAgentConversation: vi.fn(),
  sendAgentConversationCommand: vi.fn(),
  ompModels: vi.fn(),
  ompModelPresets: vi.fn(),
  setAgentConversationLaunchModel: vi.fn(),
}));
// The searchable Select's popup never opens under jsdom: a native select stands in, opened by a press.
vi.mock("../ui/Select", () => ({
  Select: (props: {
    "aria-label"?: string;
    disabled?: boolean;
    value: string;
    valueLabel?: ReactNode;
    options: readonly { value: string; label: string }[];
    onValueChange: (value: string) => void;
    onOpenChange?: (open: boolean) => void;
    search?: { footer?: ReactNode };
  }) => (
    <>
      <select
        aria-label={props["aria-label"]}
        disabled={props.disabled}
        value={props.value}
        onChange={(event) => props.onValueChange(event.target.value)}
        onMouseDown={() => props.onOpenChange?.(true)}
        onKeyDown={() => props.onOpenChange?.(true)}
      >
        <option value="">
          {typeof props.valueLabel === "string" ? props.valueLabel : null}
        </option>
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {props.search?.footer}
    </>
  ),
}));
vi.mock("../../data/projectFilesApi", () => ({
  loadLinkedImage: vi.fn(),
  loadLinkedMedia: vi.fn(),
  searchProjectFiles: vi.fn(),
}));
vi.mock("../../data/agentSessionsApi", () => ({ attachAgentFile: vi.fn() }));
vi.mock("../../settings", () => ({
  useAppSettings: () => ({
    settings: {
      materialFileIconsEnabled: false,
      hiddenChatCommands: ["skill:release-notes"],
    },
  }),
}));

const s = agentStringsForLocale("fr-FR").conversation;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(api.ompModelPresets).mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

type Props = ComponentProps<typeof AgentConversation>;
type Emit = (record: AgentConversationRecord) => void;
const baseProps: Props = {
  sessionId: "s1",
  projectId: "p1",
  name: "Chat",
  peerName: (title) => `${title} (Soreno)`,
  state: "running",
  resumable: false,
  starting: false,
  visible: true,
  runRevision: 1,
  focusRequest: null,
  onStart: () => {},
  onRestart: () => {},
};

/** Mounts one conversation; startup requests stay unanswered until a test responds. */
async function openConversation(props: Partial<Props> = {}) {
  let emit: Emit = () => {};
  vi.mocked(api.subscribeAgentConversation).mockImplementation(
    async (_sessionId, onRecord) => {
      emit = onRecord;
      return () => {};
    },
  );
  vi.mocked(api.sendAgentConversationCommand).mockResolvedValue(undefined);
  const sent = () =>
    vi.mocked(api.sendAgentConversationCommand).mock.calls.map(([, r]) => r);
  const render = (next: Partial<Props> = {}) =>
    act(async () =>
      root.render(<AgentConversation {...baseProps} {...props} {...next} />),
    );
  await render();
  return {
    emit: (record: AgentConversationRecord) => emit(record),
    sent,
    render,
  };
}

async function openDialogConversation() {
  const conversation = await openConversation({ focusRequest: 1 });
  const render = (visible: boolean) =>
    conversation.render({ visible, focusRequest: visible ? 1 : null });
  return { ...conversation, render };
}

/** Answers exactly the given requests successfully. */
function respond(
  emit: Emit,
  records: AgentConversationRecord[],
  data: (type: unknown) => unknown = () => ({}),
) {
  for (const { id, type } of records)
    emit({
      type: "response",
      id,
      command: type,
      success: true,
      data: data(type),
    });
}

const keydown = (
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
    );
  });

/** Installs files in the picker without resolving their reads or uploads. */
const choose = async (files: File[]) => {
  const picker =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, "files", { value: files, configurable: true });
  await act(async () => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

it("keeps a startup draft and lets it send before model, command and stats replies", async () => {
  const { emit, sent, render } = await openConversation({
    state: "idle",
    focusRequest: 1,
  });
  const composer = container.querySelector("textarea")!;
  expect(document.activeElement).not.toBe(composer);
  // The focus asked while idle lands once the run starts.
  await render({ starting: true });
  const send = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${s.send}"]`,
  )!;
  const status = () => container.querySelector('[role="status"]')?.textContent;
  expect(document.activeElement).toBe(composer);
  await act(async () => setInputValue(composer, "bonjour"));
  // Files wait for OMP; the text of a mixed paste still goes in natively.
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: {
      files: [new File(["abc"], "notes.txt", { type: "text/plain" })],
      types: ["Files", "text/plain"],
    },
  });
  await act(async () => composer.dispatchEvent(paste));
  expect(paste.defaultPrevented).toBe(false);
  expect(container.querySelector(`[aria-label="${s.attachments}"]`)).toBeNull();
  await render({ state: "running", starting: false });
  expect(status()).toBe(s.starting);
  expect(container.textContent).not.toContain(s.emptyTitle);

  // A plugin notice arrives before OMP answers: still starting.
  await act(async () =>
    emit({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      message: "Ponytail loaded",
    }),
  );
  const answer = (command: string, data: unknown = {}) =>
    act(async () =>
      respond(
        emit,
        sent().filter(({ type }) => type === command),
        () => data,
      ),
    );
  const sentTypes = () => sent().map(({ type }) => type);
  const model = { provider: "p", id: "m" };
  await answer("get_state", { model });
  await keydown(composer, "Enter");
  expect(send.disabled).toBe(true);
  expect(sentTypes()).not.toContain("prompt");
  expect(composer.value).toBe("bonjour");
  // Side requests wait for both replies the view needs.
  expect(sentTypes()).not.toContain("get_available_commands");
  expect(sentTypes()).not.toContain("get_session_stats");

  // An OMP older than 18.5 leaves `get_btw_history` unanswered.
  await answer("get_messages");
  expect(status()).toBeUndefined();
  expect(container.textContent).toContain(s.emptyTitle);
  expect(send.disabled).toBe(false);
  expect(composer.value).toBe("bonjour");
  await keydown(composer, "Enter");
  expect(sent().pop()).toMatchObject({ type: "prompt", message: "bonjour" });
  // Untouched, the picker never asks OMP for its models: the prompt is not queued behind them.
  expect(sentTypes()).not.toContain("get_available_models");

  await answer("get_available_commands", {
    commands: [{ name: "compact", source: "builtin" }],
  });
  await answer("get_session_stats", { contextUsage: { percent: 42 } });
  expect(readChatCommandCatalog().map(({ name }) => name)).toContain("compact");
  expect(container.textContent).toContain(s.context(42));

  // A new run: its picker, opened before any prompt, lists and switches the models.
  await render({ state: "running", starting: false, runRevision: 2 });
  await answer("get_state", { model });
  await answer("get_messages");
  const picker = () =>
    container.querySelector<HTMLSelectElement>(`[aria-label="${s.model}"]`)!;
  const prompts = sentTypes().filter((type) => type === "prompt").length;
  expect(picker().disabled).toBe(false);
  expect(picker().textContent).not.toContain("other");
  await act(async () => {
    picker().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    picker().dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await keydown(picker(), "ArrowDown");
  expect(
    sentTypes().filter((type) => type === "get_available_models"),
  ).toHaveLength(1);
  await answer("get_available_models", {
    models: [model, { provider: "p", id: "other" }],
  });
  expect(picker().textContent).toContain("other");
  await act(async () => {
    picker().value = "p/other";
    picker().dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(sent().pop()).toMatchObject({
    type: "set_model",
    provider: "p",
    modelId: "other",
  });
  expect(sentTypes().filter((type) => type === "prompt")).toHaveLength(prompts);
});

it("pages a history OMP refuses whole, waiting for it to be idle and restarting when it changes", async () => {
  const { emit, sent } = await openConversation();
  const requests = (command: string) =>
    sent().filter(({ type }) => type === command);
  const last = (command: string) => requests(command).pop();
  const emitAnswer = (command: string, reply: AgentConversationRecord) =>
    emit({ type: "response", id: last(command)?.id, command, ...reply });
  const answer = (command: string, reply: AgentConversationRecord) =>
    act(async () => emitAnswer(command, reply));
  const page = (text: string, nextCursor?: string) => ({
    success: true,
    data: { messages: [{ role: "user", content: text }], nextCursor },
  });
  const tooLarge = {
    success: false,
    error: "RPC response exceeded the transport limit",
  };

  await answer("get_state", { success: true, data: { isCompacting: true } });
  await answer("get_messages", tooLarge);
  await answer("get_messages_page", { success: false, code: "session_busy" });
  expect(container.textContent).toContain(s.historyDeferred);
  expect(container.textContent).not.toContain(tooLarge.error);

  // `/compact` ends with its output only: OMP's state tells when to ask again.
  await act(async () => emit({ type: "command_output", text: "Annulé" }));
  expect(requests("get_messages")).toHaveLength(1);
  await answer("get_state", { success: true, data: { isCompacting: false } });
  expect(requests("get_messages")).toHaveLength(2);
  await answer("get_messages", tooLarge);
  await answer("get_messages_page", page("périmé", "c1"));
  expect(last("get_messages_page")).toMatchObject({ cursor: "c1" });
  await answer("get_messages_page", { success: false, code: "stale_cursor" });
  expect(last("get_messages_page")).not.toHaveProperty("cursor");
  await answer("get_messages_page", page("premier", "c2"));
  // A live message delivered along with the last page comes after the history.
  await act(async () => {
    emitAnswer("get_messages_page", page("second"));
    emit({
      type: "message_start",
      message: { role: "user", content: "en direct" },
    });
  });
  expect(container.textContent).toMatch(/premier.*second.*en direct/);
  expect(container.textContent).not.toContain("périmé");
  expect(container.textContent).not.toContain(s.historyDeferred);

  // Loaded: the next turn's end asks for it no more.
  await act(async () => emit({ type: "session_settled" }));
  await answer("get_state", { success: true, data: { isStreaming: false } });
  expect(requests("get_messages")).toHaveLength(2);
});

it("sends other files by path, showing each until done and dropping a cancelled one", async () => {
  const upload = deferred<string>();
  vi.mocked(attachAgentFile).mockReturnValueOnce(upload.promise);
  const { emit, sent } = await openConversation();
  await act(async () => respond(emit, sent()));
  const composer = container.querySelector("textarea")!;
  const video = new File([new Uint8Array(300 * 1024)], "screen.mov", {
    type: "video/quicktime",
  });
  const binary = new File([new Uint8Array(300 * 1024)], "notes.bin");
  await choose([video, binary]);
  const status = (name: string) =>
    container.querySelector(`[aria-label="${s.attachmentSending(name)}"]`);
  expect(status("screen.mov")).not.toBeNull();
  expect(status("notes.bin")).not.toBeNull();

  // Both cancelled mid-transfer: nothing is attached, so the message can go at once.
  for (const name of ["screen.mov", "notes.bin"])
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          `[aria-label="${s.cancelAttachment(name)}"]`,
        )!
        .click(),
    );
  expect(status("notes.bin")).toBeNull();
  await act(async () => setInputValue(composer, "bonjour"));
  await keydown(composer, "Enter");
  expect(sent().some(({ type }) => type === "prompt")).toBe(true);

  // The cancelled path never reaches the draft, and the other file never goes.
  await act(async () => upload.resolve("'/tmp/a/screen.mov'"));
  expect(attachAgentFile).toHaveBeenCalledTimes(1);
  expect(composer.value).toBe("");
  expect(
    container.querySelectorAll(`[aria-label="${s.attachments}"] li`),
  ).toHaveLength(0);

  vi.mocked(attachAgentFile).mockResolvedValueOnce("'/tmp/a/report.pdf'");
  await choose([new File([new Uint8Array(300 * 1024)], "report.pdf")]);
  expect(composer.value).toBe("'/tmp/a/report.pdf' ");

  // Paths read on separate turns, focus elsewhere: both land at the caret, in order.
  await act(async () => setInputValue(composer, "avant après"));
  composer.setSelectionRange(6, 6);
  composer.blur();
  const first = deferred<string>();
  const second = deferred<string>();
  vi.mocked(attachAgentFile)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  await choose([
    new File([new Uint8Array(300 * 1024)], "a.pdf"),
    new File([new Uint8Array(300 * 1024)], "b.pdf"),
  ]);
  await act(async () => first.resolve("'/tmp/a/a.pdf'"));
  await act(async () => second.resolve("'/tmp/a/b.pdf'"));
  expect(composer.value).toBe("avant '/tmp/a/a.pdf' '/tmp/a/b.pdf' après");

  // /goal takes no attachment: refused, nothing is lost.
  await act(async () => setInputValue(composer, "/goal "));
  const text = new File(["abc"], "notes.txt", { type: "text/plain" });
  // jsdom's File has no arrayBuffer().
  text.arrayBuffer = async () => new TextEncoder().encode("abc").buffer;
  await choose([text]);
  const sends = sent().length;
  await keydown(composer, "Enter");
  expect(api.sendAgentConversationCommand).toHaveBeenCalledTimes(sends);
  expect(container.textContent).toContain(s.commandAttachments("/goal"));
  expect(composer.value).toBe("/goal ");
  expect(
    container.querySelectorAll(`[aria-label="${s.attachments}"] li`),
  ).toHaveLength(1);
});

it("completes @ mentions and / commands instead of sending", async () => {
  const files = {
    entries: [
      {
        name: "AgentForms.tsx",
        path: "src/Agent Forms.tsx",
        kind: "file" as const,
        editable: true,
      },
    ],
    truncated: false,
    recentCount: 0,
  };
  const refresh = deferred<typeof files>();
  vi.mocked(searchProjectFiles).mockImplementation(async (_p, _q, isRefresh) =>
    isRefresh ? refresh.promise : files,
  );
  const { emit, sent, render } = await openConversation();
  await act(async () => respond(emit, sent()));
  const composer = container.querySelector("textarea")!;
  const type = (value: string, caret: number) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(composer, value);
      composer.setSelectionRange(caret, caret);
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    });
  vi.useFakeTimers();
  await type("voir @agfo", 10);
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(searchProjectFiles).toHaveBeenCalledTimes(1);
  expect(searchProjectFiles).toHaveBeenLastCalledWith("p1", "", true);
  await act(async () => refresh.resolve(files));
  expect(searchProjectFiles).toHaveBeenLastCalledWith("p1", "agfo", false, []);

  const sends = sent().length;
  await keydown(composer, "Enter");
  expect(composer.value).toBe('voir @"src/Agent Forms.tsx" ');
  expect(composer.selectionStart).toBe(composer.value.length);
  expect(api.sendAgentConversationCommand).toHaveBeenCalledTimes(sends);
  expect(container.querySelector('[role="listbox"]')).toBeNull();

  // A completion before a pasted delimiter must not reopen on the caret it sets.
  files.entries[0].path = "src/AgentForms.tsx";
  await act(async () => composer.blur());
  await type("(@agfo)", 6);
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(container.querySelector('[role="listbox"]')).not.toBeNull();
  // Focus just before Enter so React first reports the selection during keydown.
  composer.focus();
  await keydown(composer, "Enter");
  expect(composer.value).toBe("(@src/AgentForms.tsx)");
  expect(composer.selectionStart).toBe(20);
  await act(async () => {
    document.dispatchEvent(new Event("selectionchange"));
    composer.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Enter", bubbles: true }),
    );
  });
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(container.querySelector('[role="listbox"]')).toBeNull();
  await keydown(composer, "Enter");
  expect(api.sendAgentConversationCommand).toHaveBeenCalledTimes(sends + 1);

  // Retyping the completed text is new input: the mention opens again.
  await type("(@src/AgentForms.tsx)", 20);
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(container.querySelector('[role="listbox"]')).not.toBeNull();

  // Completing a path already written in full still moves the caret past it.
  await act(async () => {
    composer.setSelectionRange(10, 10);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await act(async () => vi.advanceTimersByTimeAsync(100));
  await keydown(composer, "Enter");
  expect(composer.value).toBe("(@src/AgentForms.tsx)");
  expect(composer.selectionStart).toBe(20);
  await act(async () => composer.blur());

  // A late selection event after Escape must not reopen the pending mention.
  composer.focus();
  await type("@agf", 4);
  await act(async () => {
    composer.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    document.dispatchEvent(new Event("selectionchange"));
  });
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(container.querySelector('[role="listbox"]')).toBeNull();
  for (const caret of [3, 4]) {
    await act(async () => {
      composer.setSelectionRange(caret, caret);
      document.dispatchEvent(new Event("selectionchange"));
    });
  }
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(container.querySelector('[role="listbox"]')).not.toBeNull();

  // `/` in prose lists OMP's skills, except those hidden in settings; choosing one writes its token.
  // A hidden chat leaves the settings' catalog to the one on screen until it is shown again.
  await render({ visible: false });
  localStorage.clear();
  await act(async () =>
    emit({
      type: "available_commands_update",
      commands: [
        { name: "compact", source: "builtin" },
        { name: "skill:release-notes", source: "skill" },
        { name: "skill:soreno-release", source: "skill" },
      ],
    }),
  );
  expect(readChatCommandCatalog()).toEqual([]);
  await render({ visible: true });
  // Settings still list the hidden skill, so it can be shown again.
  expect(readChatCommandCatalog().map(({ name }) => name)).toContain(
    "skill:release-notes",
  );
  await type("Lance /rel", 10);
  expect(
    container.querySelector('[role="listbox"]')?.getAttribute("aria-label"),
  ).toBe(s.commands);
  await keydown(composer, "Enter");
  expect(composer.value).toBe("Lance /skill:soreno-release ");
  expect(container.querySelector('[role="listbox"]')).toBeNull();
});

it("completes @ mentions of a group overview from its members, under their folder", async () => {
  const mainRs = async (projectId: string) => ({
    entries: [
      {
        name: "main.rs",
        path: `${projectId}/main.rs`,
        kind: "file" as const,
        editable: true,
      },
    ],
    truncated: false,
    recentCount: 0,
  });
  vi.mocked(searchProjectFiles).mockImplementation(mainRs);
  const { emit, sent } = await openConversation({
    projectId: "group-g1",
    mentionRoots: [
      { projectId: "p1", folder: "api" },
      { projectId: "p2", folder: "web" },
    ],
  });
  await act(async () => respond(emit, sent()));
  const composer = container.querySelector("textarea")!;
  const type = (value: string) =>
    act(async () => setInputValue(composer, value));
  const options = () =>
    [...container.querySelectorAll('[role="option"]')].map((option) =>
      option.getAttribute("title"),
    );
  vi.useFakeTimers();
  await type("@main");
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(options()).toEqual(["api/p1/main.rs", "web/p2/main.rs"]);

  // `@folder/…` narrows the search to that member.
  vi.mocked(searchProjectFiles).mockClear();
  await type("@web/mai");
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(searchProjectFiles).not.toHaveBeenCalledWith(
    "p1",
    expect.anything(),
    false,
    expect.anything(),
  );
  expect(searchProjectFiles).toHaveBeenLastCalledWith("p2", "mai", false, []);
  await keydown(composer, "Enter");
  expect(composer.value).toBe("@web/p2/main.rs ");

  // A member whose search fails does not hide the other members' results.
  vi.mocked(searchProjectFiles).mockImplementation(async (projectId) => {
    if (projectId === "p1") throw new Error("missing folder");
    return mainRs(projectId);
  });
  await type("@mai");
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(options()).toEqual(["web/p2/main.rs"]);
});

it("keeps the goal in the chat after its live reminder disappears", async () => {
  const { emit } = await openConversation();
  const goal = {
    objective: "Fais un schéma\nPuis vérifie-le",
    status: "active",
  };
  await act(async () =>
    emit({ type: "response", command: "goal", success: true, data: { goal } }),
  );
  const toggle = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.includes(goal.objective),
  )!;
  expect(toggle.textContent).toContain(s.goalStatuses.active);
  const reminder = () =>
    container.querySelector(`[role="region"][aria-label="${s.goal}"]`);
  await act(async () => toggle.click());
  expect(reminder()?.textContent).toBe(goal.objective);
  await act(async () =>
    emit({ type: "goal_updated", goal: { ...goal, status: "paused" } }),
  );
  expect(toggle.textContent).toContain(s.goalStatuses.paused);
  expect(reminder()?.textContent).toBe(goal.objective);
  await act(async () => toggle.click());
  expect(reminder()).toBeNull();
  await act(async () =>
    emit({ type: "goal_updated", goal: { ...goal, status: "dropped" } }),
  );
  expect(toggle.isConnected).toBe(false);
  expect(container.textContent).toContain(goal.objective);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(`button[aria-label="${s.copy}"]`)!
      .click(),
  );
  expect(writeText).toHaveBeenCalledExactlyOnceWith(goal.objective);
});

it("keeps typing out of the composer when OMP withdraws a secret before or after loading", async () => {
  const { emit, sent } = await openDialogConversation();
  const composer = container.querySelector("textarea")!;
  const withdrawSecret = async (id: string) => {
    await act(async () =>
      emit({
        type: "extension_ui_request",
        id,
        method: "input",
        title: "Token",
        secret: true,
      }),
    );
    const secret = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    )!;
    await act(async () => {
      secret.focus();
      setInputValue(secret, "prefix");
    });
    expect(document.activeElement).toBe(secret);
    await act(async () =>
      emit({ type: "extension_ui_request", method: "cancel", targetId: id }),
    );
    expect(secret.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(composer);
  };

  await withdrawSecret("before");
  await act(async () => respond(emit, sent()));
  expect(document.activeElement).not.toBe(composer);

  await act(async () => composer.focus());
  await withdrawSecret("after");
});

it("focuses approvals without arming them, preserving text and file drafts", async () => {
  const { emit, sent, render } = await openDialogConversation();
  const requestApproval = (id: string) =>
    act(async () =>
      emit({
        type: "extension_ui_request",
        id,
        method: "select",
        title: "Allow tool: bash\nCommand: npm test",
        options: ["Approve", "Deny"],
      }),
    );
  const press = (key: string) =>
    keydown(document.activeElement!, key, { cancelable: true });

  const reopen = async () => {
    // jsdom, unlike a browser, allows focus inside a hidden conversation.
    await act(async () => (document.activeElement as HTMLElement).blur());
    await render(true);
  };

  await requestApproval("replayed");
  const replayed = document.activeElement as HTMLElement;
  expect(replayed.getAttribute("role")).toBe("group");
  // The user returns to the empty draft before the history: loading it keeps that focus.
  const draft = container.querySelector("textarea")!;
  await act(async () => draft.focus());
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state" ? { isStreaming: true } : {},
    ),
  );
  expect(document.activeElement).toBe(draft);
  await act(async () => replayed.focus());
  await press("Escape");
  expect(sent()).toContainEqual({
    type: "extension_ui_response",
    id: "replayed",
    value: "Deny",
  });
  await requestApproval("no-goal");
  const approval = document.activeElement as HTMLElement;
  expect(approval.getAttribute("role")).toBe("group");
  // A goal appearing keeps the user on the empty draft they returned to.
  await act(async () => draft.focus());
  await act(async () => {
    emit({
      type: "goal_updated",
      goal: { objective: "Vérifie le projet", status: "active" },
    });
  });
  expect(document.activeElement).toBe(draft);
  await act(async () => approval.focus());
  await press("Escape");
  expect(sent()).toContainEqual({
    type: "extension_ui_response",
    id: "no-goal",
    value: "Deny",
  });
  await render(false);
  await requestApproval("hidden");
  await reopen();
  await press("Escape");
  expect(sent()).toContainEqual({
    type: "extension_ui_response",
    id: "hidden",
    value: "Deny",
  });

  const composer = container.querySelector("textarea")!;
  await act(async () => setInputValue(composer, "x"));
  await requestApproval("draft");
  await act(async () => setInputValue(composer, ""));
  expect(document.activeElement).toBe(composer);
  await act(async () => setInputValue(composer, "a"));
  await press("Enter");
  expect(sent()).toContainEqual(
    expect.objectContaining({
      type: "prompt",
      message: "a",
      streamingBehavior: "steer",
    }),
  );
  await press("Escape");
  expect(sent()).toContainEqual({
    type: "extension_ui_response",
    id: "draft",
    value: "Deny",
  });

  await requestApproval("first");
  await requestApproval("next");
  expect(document.activeElement?.getAttribute("role")).toBe("group");
  await act(async () =>
    emit({
      type: "extension_ui_request",
      method: "cancel",
      targetId: "first",
    }),
  );
  expect(document.activeElement?.getAttribute("role")).toBe("group");
  await press("Escape");
  expect(sent()).toContainEqual({
    type: "extension_ui_response",
    id: "next",
    value: "Deny",
  });
  expect(document.activeElement).toBe(composer);

  await act(async () => setInputValue(composer, "b"));
  await requestApproval("withdrawn");
  await press("Enter");
  expect(document.activeElement).not.toBe(composer);
  await act(async () =>
    emit({
      type: "extension_ui_request",
      method: "cancel",
      targetId: "withdrawn",
    }),
  );
  expect(document.activeElement).toBe(composer);

  const read = deferred<ArrayBuffer>();
  const file = new File(["abc"], "notes.txt", { type: "text/plain" });
  file.arrayBuffer = () => read.promise;
  await choose([file]);
  await requestApproval("file");
  expect(document.activeElement).toBe(composer);
  await press("Escape");
  await act(async () => read.resolve(new TextEncoder().encode("abc").buffer));
  await render(false);
  await reopen();
  expect(document.activeElement).toBe(composer);
  await press("Escape");
  await press("Enter");
  const prompt = sent().pop()!;
  expect(prompt).toMatchObject({
    type: "prompt",
    message: agentConversationPrompt("", [
      { name: "notes.txt", content: "abc" },
    ]),
  });
  expect(document.activeElement?.getAttribute("role")).toBe("group");
  await act(async () =>
    emit({
      type: "response",
      id: prompt.id,
      command: "prompt",
      success: false,
      error: "refused",
    }),
  );
  expect(document.activeElement).toBe(composer);
  expect(
    container.querySelector(`[aria-label="${s.attachments}"] li`)?.textContent,
  ).toContain("notes.txt");
  expect(sent().some(({ type }) => type === "abort_and_restore_queue")).toBe(
    false,
  );
});

it("shows linked local images and keeps only the label of other local links", async () => {
  vi.mocked(loadLinkedImage).mockResolvedValue("data:image/png;base64,AA==");
  await act(async () =>
    root.render(
      <MarkdownContent
        className=""
        content={
          "[🎮 Lancer](../Copie/Jeu.exe) · [code](src/App.tsx:12) · [web](https://example.com/a.png)\n\n![Vue](../Copie/Aper%C3%A7u.png) ![Abs](C:/shots/a.png) ![Par](<images/demo(1).png>)\n\n[mail](mailto:1@b.io) [page](app/(chat)/page.tsx) ![Vue](images/demo(1).png)"
        }
        localLinks={linkedImageLinks("p1")}
      />,
    ),
  );
  expect(container.textContent).toBe(
    "🎮 Lancer · code · web  [mail](mailto:1@b.io) [page](app/(chat)/page.tsx) ![Vue](images/demo(1).png)",
  );
  expect(container.querySelector("a")?.href).toBe("https://example.com/a.png");
  expect(container.querySelector("span")?.title).toBe("../Copie/Jeu.exe");
  expect(container.querySelectorAll("img")).toHaveLength(3);
  expect(vi.mocked(loadLinkedImage).mock.calls).toEqual([
    ["p1", "../Copie/Aperçu.png"],
    ["p1", "C:/shots/a.png"],
    ["p1", "images/demo(1).png"],
  ]);
});

function stubObjectURL() {
  const createObjectURL = vi.fn((_: Blob) => "blob:media");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    },
  );
  return { createObjectURL, revokeObjectURL };
}

it("refuses files dropped on the media viewer, then takes them once it is closed", async () => {
  stubObjectURL();
  const { emit, sent } = await openConversation();
  await act(async () => {
    respond(emit, sent());
    emit({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "[Boss](out/boss.webm)" }],
      },
    });
  });
  const composer = container.querySelector("textarea")!;
  await act(async () => setInputValue(composer, "bonjour "));
  const link = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${s.playMedia("Boss")}"]`,
  )!;
  const drag = async (target: Element, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        files: [new File([new Uint8Array(300 * 1024)], "report.pdf")],
        types: ["Files"],
        dropEffect: "none",
      },
    });
    await act(async () => target.dispatchEvent(event));
    // Unprevented, the webview would open the file.
    expect(event.defaultPrevented).toBe(true);
  };
  const highlight = () =>
    container.querySelector(".agent-conversation-file-drop");
  const expectRefused = async (selector: string) => {
    const target = document.querySelector(selector)!;
    for (const type of ["dragenter", "dragover"]) {
      await drag(target, type);
      expect(highlight()).toBeNull();
    }
    await drag(target, "drop");
    expect(attachAgentFile).not.toHaveBeenCalled();
    expect(composer.value).toBe("bonjour ");
  };

  const media = deferred<ArrayBuffer>();
  vi.mocked(loadLinkedMedia).mockReturnValueOnce(media.promise);
  await act(async () => link.click());
  await expectRefused(".app-dialog-overlay");
  await expectRefused('[role="dialog"] header span');
  await expectRefused('[role="dialog"] [aria-busy="true"]');
  await act(async () => media.resolve(new ArrayBuffer(1)));
  await expectRefused('[role="dialog"] video');
  await act(async () =>
    document.querySelector("video")!.dispatchEvent(new Event("error")),
  );
  await expectRefused('[role="dialog"] [role="alert"]');
  await keydown(document, "Escape");
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  vi.mocked(attachAgentFile).mockResolvedValueOnce("'/tmp/a/report.pdf'");
  await drag(link, "dragenter");
  expect(highlight()).not.toBeNull();
  await drag(link, "drop");
  expect(highlight()).toBeNull();
  expect(attachAgentFile).toHaveBeenCalledTimes(1);
  expect(composer.value).toBe("bonjour '/tmp/a/report.pdf' ");
});

it("loads a linked video or sound on click, frees it, and explains a failure", async () => {
  const { createObjectURL, revokeObjectURL } = stubObjectURL();
  const content =
    "- Combat : ![Intro](out/intro.mp4) et [Boss](out/boss.webm)\n- [Saut](/tmp/jump.WAV)";
  await act(async () =>
    root.render(
      <MarkdownContent
        className=""
        content={content}
        localLinks={linkedImageLinks("p1")}
      />,
    ),
  );
  const play = (name: string) =>
    container.querySelector<HTMLButtonElement>(
      `button[aria-label="${s.playMedia(name)}"]`,
    );
  expect(loadLinkedMedia).not.toHaveBeenCalled();

  const dialog = () => document.querySelector('[role="dialog"]');
  const closeButton = () => dialog()!.querySelector("header button");
  /** Whether the dialog moved the focus itself instead of leaving Tab to the browser. */
  const trapsTab = async (shiftKey = false) => {
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => document.activeElement!.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const close = () =>
    act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    );
  const first = deferred<ArrayBuffer>();
  const video = deferred<ArrayBuffer>();
  vi.mocked(loadLinkedMedia)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(video.promise);
  await act(async () => play("Intro")!.click());
  await act(async () => play("Intro")!.click());
  expect(vi.mocked(loadLinkedMedia).mock.calls).toEqual([
    ["p1", "out/intro.mp4"],
  ]);
  await close();
  expect(document.activeElement).toBe(play("Intro"));
  await act(async () => play("Intro")!.click());
  await act(async () => first.resolve(new ArrayBuffer(1)));
  expect(createObjectURL).not.toHaveBeenCalled();
  await act(async () => video.resolve(new ArrayBuffer(1)));
  expect(createObjectURL.mock.calls[0][0].type).toBe("video/mp4");
  expect(dialog()?.querySelector("video")?.src).toBe("blob:media");
  expect(container.querySelector("li")?.textContent).toBe(
    "Combat : Intro et Boss",
  );

  // The browser tabs through the native controls, both ways, and the focus stays in the viewer.
  const player = dialog()!.querySelector("video")!;
  const end = dialog()!.lastElementChild as HTMLElement;
  expect(document.activeElement).toBe(closeButton());
  expect(await trapsTab(true)).toBe(false);
  expect(document.activeElement).toBe(end);
  await act(async () => player.focus());
  expect(await trapsTab()).toBe(false);
  expect(document.activeElement).toBe(player);
  await act(async () => end.focus());
  expect(document.activeElement).toBe(closeButton());

  // A missing codec only shows once the player reads the file.
  await act(async () => player.focus());
  await act(async () => player.dispatchEvent(new Event("error")));
  expect(document.activeElement).toBe(closeButton());
  expect(dialog()?.querySelector("video")).toBeNull();
  expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
    s.mediaUnplayable,
  );
  await close();

  vi.mocked(loadLinkedMedia).mockResolvedValueOnce(new ArrayBuffer(1));
  await act(async () => play("Saut")!.click());
  expect(dialog()?.querySelector("audio")?.src).toBe("blob:media");
  await close();
  expect(dialog()).toBeNull();
  expect(revokeObjectURL).toHaveBeenCalledTimes(2);

  vi.mocked(loadLinkedMedia).mockRejectedValueOnce({
    code: "mediaTooLarge",
    message: "raw",
  });
  await act(async () => play("Boss")!.click());
  expect(dialog()?.textContent).toContain(
    agentStringsForLocale("fr-FR").operationFileMediaTooLarge,
  );

  // A file loaded but not yet shown is freed when the message goes away.
  const unshown = deferred<ArrayBuffer>();
  vi.mocked(loadLinkedMedia).mockReturnValueOnce(unshown.promise);
  const retry = [...dialog()!.querySelectorAll("button")].find(
    (button) => button.textContent === agentStringsForLocale("fr-FR").retry,
  );
  await act(async () => retry!.focus());
  await act(async () => retry!.click());
  expect(document.activeElement).toBe(closeButton());
  await act(async () => {
    unshown.resolve(new ArrayBuffer(1));
    await unshown.promise;
    root.render(null);
  });
  expect(createObjectURL).toHaveBeenCalledTimes(3);
  expect(revokeObjectURL).toHaveBeenCalledTimes(3);
});

it("shows the plan and its file without arming execution, then refreshes the mode after the decision", async () => {
  const { emit, sent } = await openDialogConversation();
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state" ? { planModeEnabled: true } : {},
    ),
  );
  expect(container.textContent).toContain(s.planMode);
  const title = 'Approve plan "demo" and start implementation?';
  const path = "/work/plan.md";
  const requestPlan = () =>
    act(async () =>
      emit({
        type: "extension_ui_request",
        method: "select",
        id: "plan",
        approval: true,
        planFilePath: path,
        title: `${title}\n\n# Demo\nCheck the result.`,
        options: ["Approve and execute", "Refine plan"],
      }),
    );
  await requestPlan();
  // OMP can withdraw the plan while it is read from the keyboard.
  const detail = container.querySelector<HTMLElement>(
    ".agent-conversation-dialog-detail",
  )!;
  await act(async () => detail.focus());
  expect(document.activeElement).toBe(detail);
  await act(async () =>
    emit({ type: "extension_ui_request", method: "cancel", targetId: "plan" }),
  );
  expect(document.activeElement).toBe(container.querySelector("textarea"));
  expect(sent().some(({ id }) => id === "plan")).toBe(false);

  await requestPlan();
  const approval = document.activeElement as HTMLElement;
  expect(approval.getAttribute("role")).toBe("group");
  expect(
    document.getElementById(approval.getAttribute("aria-labelledby")!)
      ?.textContent,
  ).toBe(title);
  expect(approval.textContent).toContain(path);
  expect(approval.textContent).toContain("Check the result.");
  await keydown(approval, "Escape");
  expect(sent().pop()).toMatchObject({
    type: "extension_ui_response",
    id: "plan",
    cancelled: true,
  });
  await act(async () => emit({ type: "turn_end" }));
  expect(sent().pop()).toMatchObject({ type: "get_state" });
});

it("follows Fast and advisors changed without events, then drops the modes when OMP exits", async () => {
  const { emit, sent } = await openConversation();
  const advisor = { name: "a", model: { provider: "p", id: "m" } };
  const modes = (status: string, fastModeActive: boolean) =>
    act(async () =>
      respond(
        emit,
        sent().filter(({ type }) => type === "get_state"),
        (type) =>
          type === "get_state"
            ? {
                planModeEnabled: true,
                computerActive: true,
                fastModeActive,
                advisorEnabled: true,
                advisors: [{ ...advisor, status }],
              }
            : {},
      ),
    );
  await modes("running", true);
  expect(container.textContent).toContain("Fast");
  expect(container.textContent).toContain(s.advisors(1));

  // The provider can drop Fast during the run without any event.
  vi.mocked(api.sendAgentConversationCommand).mockClear();
  await act(async () => emit({ type: "session_settled" }));
  await modes("running", false);
  expect(container.textContent).not.toContain("Fast");

  // An advisor can run out of quota once the session has settled.
  vi.mocked(api.sendAgentConversationCommand).mockClear();
  await act(async () => emit({ type: "advisor_yielded" }));
  await modes("quota_exhausted", false);
  expect(container.textContent).toContain(s.advisors(0));

  await act(async () => emit({ type: "soreno_exited", exitCode: 0 }));
  expect(container.querySelector("textarea")).not.toBeNull();
  expect(container.textContent).not.toContain(s.planMode);
  expect(container.textContent).not.toContain(s.computerActive);
  expect(container.textContent).not.toContain(s.advisors(0));
});

it("offers Auto beside the only level of a model that always thinks", async () => {
  const { emit, sent } = await openConversation();
  const levels = (levels: string[], thinkingLevels: string[]) =>
    act(async () =>
      respond(
        emit,
        [{ type: "get_state" }, { type: "get_available_thinking_levels" }],
        (type) =>
          type === "get_state"
            ? {
                model: { provider: "p", id: "m" },
                thinkingLevel: "high",
                thinkingLevels,
              }
            : { levels },
      ),
    );
  const offered = () => [
    ...container.querySelectorAll<HTMLButtonElement>(
      `[role="group"][aria-label="${s.thinking}"] button`,
    ),
  ];
  const { off, auto, high } = s.thinkingLevels;
  const names = () => offered().map(({ textContent }) => textContent);
  await levels(["off", "high"], ["off", "auto", "high"]);
  expect(names()).toEqual([off, auto, high]);
  await levels(["high"], ["auto", "high"]);
  expect(names()).toEqual([auto, high]);
  expect(offered()[1].getAttribute("aria-pressed")).toBe("true");
  await act(async () => respond(emit, sent()));
  await levels(["high"], ["auto", "high"]);
  await act(async () => offered()[0].click());
  expect(sent().pop()).toMatchObject({
    type: "set_thinking_level",
    level: "auto",
  });
});

it("asks a side question during a turn, streams it apart, stops it and follows it up", async () => {
  const { emit, sent } = await openConversation();
  await act(async () => {
    respond(emit, sent());
    emit({ type: "agent_start" });
  });
  const composer = container.querySelector("textarea")!;
  await act(async () => setInputValue(composer, "/btw Pourquoi ?"));
  await keydown(composer, "Enter");
  expect(sent().pop()).toMatchObject({ type: "btw", question: "Pourquoi ?" });
  const record = {
    id: "b1",
    question: "Pourquoi ?",
    answer: "",
    status: "running",
    createdAt: 1,
  };
  await act(async () => {
    emit({ type: "btw_record", record });
    emit({ type: "btw_delta", recordId: "b1", delta: "Parce que." });
  });
  const panel = container.querySelector(
    `[role="region"][aria-label="${s.btw}"]`,
  )!;
  expect(panel.textContent).toContain("Parce que.");
  expect(
    container.querySelector(".agent-conversation-history")!.textContent,
  ).not.toContain("Parce que.");

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(`[aria-label="${s.btwStop}"]`)!
      .click(),
  );
  expect(sent().pop()).toMatchObject({ type: "btw_cancel", recordId: "b1" });
  await act(async () =>
    emit({
      type: "btw_record",
      record: { ...record, answer: "Parce que.", status: "cancelled" },
    }),
  );
  const followUp = container.querySelector<HTMLInputElement>(
    `input[aria-label="${s.btwFollowUp}"]`,
  )!;
  await act(async () => setInputValue(followUp, "Et ensuite ?"));
  await act(async () => followUp.form!.requestSubmit());
  expect(sent().pop()).toMatchObject({
    type: "btw",
    question: "Et ensuite ?",
    recordId: "b1",
  });

  const beforeDraft = sent().length;
  await act(async () => {
    setInputValue(composer, "Brouillon");
    emit({
      type: "btw_record",
      inject: "Vérifie le résultat.",
      record: {
        ...record,
        status: "cancelled",
        followUps: [
          {
            question: "Et ensuite ?",
            answer: "<inject>Vérifie le résultat.</inject>",
            status: "complete",
          },
        ],
      },
    });
  });
  expect(panel.textContent).toContain("Vérifie le résultat.");
  expect(panel.textContent).not.toContain("<inject>");
  expect(composer.value).toBe("Brouillon");
  await act(async () =>
    [...panel.querySelectorAll("button")]
      .find((item) => item.textContent === s.btwDraft)!
      .click(),
  );
  expect(composer.value).toBe("Brouillon\n\nVérifie le résultat.");
  // Enter held on the button repeats into the composer once it takes focus.
  await keydown(composer, "Enter", { repeat: true });
  expect(composer.value).toBe("Brouillon\n\nVérifie le résultat.");
  expect(sent()).toHaveLength(beforeDraft);
  await act(async () => setInputValue(composer, ""));

  // A new conversation brings back its own side questions, listed from the panel.
  vi.stubGlobal("PointerEvent", MouseEvent);
  stubModalSelector();
  await act(async () => emit({ type: "session_settled" }));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(`[aria-label="${s.moreActions}"]`)!
      .click(),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === s.newConversation)!
      .click(),
  );
  const switched = sent().pop()!;
  expect(switched).toMatchObject({ type: "new_session" });
  const before = sent().length;
  await act(async () =>
    emit({
      type: "response",
      id: switched.id,
      command: "new_session",
      success: true,
      data: { cancelled: false },
    }),
  );
  const reload = sent().slice(before);
  expect(reload.map(({ type }) => type)).toContain("get_btw_history");
  await act(async () =>
    respond(emit, reload, (type) =>
      type === "get_btw_history"
        ? { records: [{ ...record, id: "b0", question: "Avant ?" }] }
        : {},
    ),
  );
  await act(async () => setInputValue(composer, "/btw Encore ?"));
  await keydown(composer, "Enter");
  await act(async () =>
    emit({
      type: "btw_record",
      record: { ...record, id: "b2", question: "Encore ?", createdAt: 2 },
    }),
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(`[aria-label="${s.btwOpenHistory}"]`)!
      .click(),
  );
  const topics = [
    ...container.querySelectorAll(".agent-conversation-btw-topics button"),
  ].map((topic) => topic.querySelector("span")!.textContent);
  expect(topics).toEqual(expect.arrayContaining(["Avant ?", "Encore ?"]));
  expect(topics).not.toContain("Pourquoi ?");
});

it("answers permission requests and ask questions in the dock", async () => {
  const { emit, sent } = await openConversation();
  const title = "Publish the report?";
  await act(async () =>
    emit({
      type: "extension_ui_request",
      id: "ui-permission",
      method: "select",
      approval: true,
      title,
      options: ["Publish once", "Deny"],
      initialIndex: 1,
    }),
  );
  expect(container.textContent).toContain(s.permissionRequest(title));
  const deny = document.activeElement as HTMLElement;
  expect(deny.textContent).toBe("Deny");
  // Replayed before get_state: its goal keeps the user on the empty draft they returned to.
  const draft = container.querySelector("textarea")!;
  await act(async () => draft.focus());
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state"
        ? { goal: { goal: { objective: "Publie", status: "active" } } }
        : {},
    ),
  );
  expect(document.activeElement).toBe(draft);
  await act(async () => deny.click());
  expect(sent().pop()).toEqual({
    type: "extension_ui_response",
    id: "ui-permission",
    value: "Deny",
  });

  // In a round, picking an option only selects it; a cleared question leaves blank without losing the others.
  const question = {
    id: "db",
    question: "Base de données ?",
    options: [
      {
        label: "SQLite",
        description: "Fichier **portable**, voir [la doc](https://sqlite.org)",
      },
      { label: "Postgres" },
    ],
    recommended: 0,
  };
  const sync = {
    id: "sync",
    question: "Sync ?",
    options: [{ label: "Non" }, { label: "Oui" }],
    recommended: 1,
  };
  await act(async () =>
    emit({
      type: "extension_ui_request",
      id: "ui-round",
      method: "ask",
      questions: [question, sync],
    }),
  );
  const dock = container.querySelector(".agent-conversation-dock")!;
  const sqlite = [...dock.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("SQLite"),
  )!;
  expect(sqlite.textContent).toContain("Fichier portable, voir la doc");
  expect(sqlite.querySelector("a")).toBeNull();
  const before = sent().length;
  await act(async () =>
    [...dock.querySelectorAll("button")]
      .find((button) => button.textContent?.startsWith("Oui"))!
      .click(),
  );
  expect(sent()).toHaveLength(before);
  await act(async () =>
    [...dock.querySelectorAll("button")]
      .find((button) => button.textContent === s.askSubmit)!
      .click(),
  );
  expect(sent().pop()).toEqual({
    type: "extension_ui_response",
    id: "ui-round",
    answers: [
      { id: "db", selectedOptions: ["SQLite"] },
      { id: "sync", selectedOptions: [] },
    ],
  });

  // OMP 18.20.0 walks an `ask` form field by field, re-sending a checkbox list after each toggle.
  const fruits = {
    type: "extension_ui_request",
    method: "select",
    options: ["Apple", "Pear", "Other (type your own)", "✔ Done selecting"],
    selectionMarker: "checkbox",
    markableCount: 3,
  };
  await act(async () =>
    emit({
      ...fruits,
      id: "ui-field",
      title: "Le contexte.\n\n(1 selected) Fruits",
      initialIndex: 0,
      checkedIndices: [0],
    }),
  );
  const field = container.querySelector(".agent-conversation-dock")!;
  expect(field.textContent).toContain("Le contexte.");
  const boxes = [...field.querySelectorAll('[role="checkbox"]')];
  expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual([
    "true",
    "false",
    "false",
  ]);
  vi.stubGlobal("PointerEvent", MouseEvent);
  await act(async () => (boxes[1] as HTMLElement).click());
  expect(sent().pop()).toEqual({
    type: "extension_ui_response",
    id: "ui-field",
    value: "Pear",
  });
  // Base UI ignores Enter on a checkbox; the re-sent list takes it like a click.
  await act(async () =>
    emit({
      ...fruits,
      id: "ui-field-2",
      title: "(2 selected) Fruits",
      initialIndex: 1,
      checkedIndices: [0, 1],
    }),
  );
  await keydown(
    container.querySelectorAll(
      '.agent-conversation-dock [role="checkbox"]',
    )[0]!,
    "Enter",
    { cancelable: true },
  );
  expect(sent().pop()).toEqual({
    type: "extension_ui_response",
    id: "ui-field-2",
    value: "Apple",
  });

  // OMP 19.2.0 takes the whole form even when an answer breaks its rules: errors warn, never block.
  await act(async () =>
    emit({
      type: "extension_ui_request",
      id: "ui-form",
      method: "form",
      html: `<form><fieldset><legend>Couleur</legend>
        <label><input type="radio" name="color" value="red" checked> Rouge</label>
        <label><input type="radio" name="color" value="blue"> Bleu</label>
        </fieldset><label>Note <input name="note" required pattern="[0-9]+"></label>
        <booldeck><card name="c1"><p>Supprimer ?</p></card><card name="c2"><p>Garder ?</p></card></booldeck></form>`,
    }),
  );
  const form = container.querySelector(".agent-conversation-dock")!;
  const button = (text: string) =>
    [...form.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === text,
    )!;
  const note = form.querySelector<HTMLInputElement>('input[type="text"]')!;
  // A second click keeps an ordinary radio but skips an answered deck card.
  await act(async () => button("Bleu").click());
  await act(async () => button("Bleu").click());
  expect(button("Bleu").getAttribute("aria-pressed")).toBe("true");
  const card = (question: string, text: string) =>
    [
      ...form.querySelectorAll(
        `[role="group"][aria-label="${question}"] button`,
      ),
    ].find((candidate) => candidate.textContent === text) as HTMLButtonElement;
  await act(async () => card("Supprimer ?", s.dialogConfirm).click());
  await act(async () => card("Supprimer ?", s.dialogConfirm).click());
  await act(async () => card("Garder ?", s.dialogDecline).click());
  await act(async () => setInputValue(note, "salut"));
  expect(note.getAttribute("aria-invalid")).toBe("true");
  expect(form.textContent).toContain(s.formError({ kind: "pattern" }));
  await act(async () => button(s.askSubmit).click());
  expect(sent().pop()).toEqual({
    type: "extension_ui_response",
    id: "ui-form",
    data: { color: "blue", note: "salut", c2: false },
  });
});

it("recalls sent messages with ↑ and ↓ from the edge lines, then the draft", async () => {
  const { emit, sent } = await openConversation();
  const steer = agentConversationPrompt("Exemple /skill:review", [
    { name: "notes.txt", content: "Corrige le build" },
  ]);
  await act(async () => {
    respond(emit, sent());
    for (const content of ["Un", "Deux"])
      emit({ type: "message_start", message: { role: "user", content } });
    // OMP 19.8.2: a steer drafted by `/btw` is shown but was not typed here.
    emit({
      type: "message_start",
      message: {
        role: "custom",
        customType: "btw-inject",
        content: steer,
        display: true,
        attribution: "user",
      },
    });
    emit({
      type: "irc_message",
      message: {
        role: "custom",
        customType: "irc:incoming",
        content: "<irc>…</irc>",
        display: true,
        attribution: "agent",
        details: { id: "irc-1", from: "294801", message: "Le build est vert." },
      },
    });
    emit({
      type: "irc_message",
      message: {
        role: "custom",
        customType: "irc:incoming",
        content: "<irc>…</irc>",
        display: true,
        attribution: "agent",
        details: {
          id: "irc-2",
          from: "294802",
          fromLabel: "Relecture",
          message: "Rien à signaler.",
        },
      },
    });
  });
  const shown = container.querySelector(
    ".agent-conversation-history",
  )!.textContent;
  expect(shown).toContain(steer);
  expect(shown).toContain(s.btwSteer);
  expect(shown).toContain(s.peerMessage("294801"));
  expect(shown).toContain(s.peerMessage("Relecture (Soreno)"));
  expect(shown).toContain("Le build est vert.");
  const composer = container.querySelector("textarea")!;
  const press = (key: string) => keydown(composer, key, { cancelable: true });
  await act(async () => setInputValue(composer, "brouillon\nfin"));

  composer.setSelectionRange(12, 12);
  await press("ArrowUp");
  expect(composer.value).toBe("brouillon\nfin");

  composer.setSelectionRange(3, 3);
  await press("ArrowUp");
  expect(composer.value).toBe("Deux");
  await press("ArrowUp");
  expect(composer.value).toBe("Un");
  await press("ArrowDown");
  expect(composer.value).toBe("Deux");
  await press("ArrowDown");
  expect(composer.value).toBe("brouillon\nfin");
});

it("stays at the bottom when content grows before a late scroll event, not after scrolling up", async () => {
  const { emit } = await openConversation();
  const history = container.querySelector<HTMLElement>(
    ".agent-conversation-history",
  )!;
  let scrollHeight = 1000;
  let scrollTop = 0;
  Object.defineProperties(history, {
    clientHeight: { configurable: true, value: 100 },
    scrollHeight: { configurable: true, get: () => scrollHeight },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.min(value, scrollHeight - 100);
      },
    },
  });
  const scroll = (top: number) =>
    act(async () => {
      scrollTop = top;
      history.dispatchEvent(new Event("scroll"));
    });
  await scroll(900);
  // An image decoded after the programmatic scroll, before its event fired.
  scrollHeight = 1200;
  await scroll(900);
  await act(async () =>
    emit({ type: "message_start", message: { role: "user", content: "Un" } }),
  );
  expect(scrollTop).toBe(1100);

  await scroll(600);
  scrollHeight = 1400;
  await act(async () =>
    emit({ type: "message_start", message: { role: "user", content: "Deux" } }),
  );
  expect(scrollTop).toBe(600);
});

it("cancels a queued message and brings the others back into the composer on stop", async () => {
  const { emit, sent } = await openConversation();
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state"
        ? {
            isStreaming: true,
            model: { provider: "p", id: "m", input: ["text", "image"] },
          }
        : {},
    ),
  );
  const withFile = agentConversationPrompt(
    "Relis",
    Array.from({ length: 9 }, (_, n) => ({
      name: `notes${n}.txt`,
      content: "abc",
    })),
  );
  await act(async () =>
    emit({
      type: "queue_update",
      steering: ["déjà transmis", withFile],
      followUp: ["plus tard"],
      liveSteered: 1,
    }),
  );
  const queue = container.querySelector(`[aria-label="${s.queued}"]`)!;
  const removals = queue.querySelectorAll("button");
  // OMP can no longer take back the message already steered into the reply.
  expect(removals).toHaveLength(2);
  await act(async () => removals[1].click());
  expect(sent()).toContainEqual({
    type: "remove_queued_message",
    message: "plus tard",
    queue: "followUp",
  });

  const composer = container.querySelector("textarea")!;
  await keydown(composer, "Escape");
  const abort = sent().find(({ type }) => type === "abort_and_restore_queue")!;
  await act(async () =>
    emit({
      type: "response",
      id: abort.id,
      command: abort.type,
      success: true,
      data: {
        steering: [{ text: withFile }],
        followUp: [
          {
            text: "[Image]",
            images: Array.from({ length: 9 }, () => ({
              type: "image",
              data: "AAAA",
              mimeType: "image/png",
            })),
          },
        ],
        imagesDropped: true,
      },
    }),
  );
  expect(composer.value).toBe("Relis");
  // Beyond the 16 a composer accepts: they are out of OMP's queue already.
  expect(
    container.querySelectorAll(`[aria-label="${s.attachments}"] li`),
  ).toHaveLength(18);
  expect(container.textContent).toContain(s.restoreIncomplete);
  expect(sent().some(({ type }) => type === "abort")).toBe(false);
});

it("falls back to a plain abort when OMP cannot restore its queue", async () => {
  const { emit, sent } = await openConversation();
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state" ? { isStreaming: true } : {},
    ),
  );
  await keydown(container.querySelector("textarea")!, "Escape");
  const abort = sent().find(({ type }) => type === "abort_and_restore_queue")!;
  const error = "Unknown command: abort_and_restore_queue";
  await act(async () =>
    emit({
      // OMP before 18.5 answers an unknown command without its id.
      type: "response",
      command: abort.type,
      success: false,
      error,
    }),
  );
  expect(sent().some(({ type }) => type === "abort")).toBe(true);
  expect(container.textContent).not.toContain(error);
});

it("stops the background jobs once only they keep OMP busy", async () => {
  const { emit, sent } = await openConversation();
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state"
        ? { isSettled: false, isStreaming: false, hasPendingAsyncWork: true }
        : {},
    ),
  );
  expect(container.textContent).toContain(s.background);
  const composer = container.querySelector("textarea")!;
  const read = deferred<ArrayBuffer>();
  const file = new File(["data"], "report.txt");
  file.arrayBuffer = () => read.promise;
  await choose([file]);
  await keydown(composer, "Escape");
  expect(sent().some(({ type }) => type === "prompt")).toBe(false);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `button[aria-label="${s.stopBackground}"]`,
      )!
      .click(),
  );
  await act(async () => read.resolve(new TextEncoder().encode("data").buffer));
  expect(sent()).toContainEqual(
    expect.objectContaining({ type: "prompt", message: "/jobs kill all" }),
  );
  expect(
    sent().some(
      ({ type }) => type === "abort" || type === "abort_and_restore_queue",
    ),
  ).toBe(false);
});

it("hides tools and reasoning but not images in every open conversation and remembers it", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  stubModalSelector();
  const emits = new Map<string, (record: AgentConversationRecord) => void>();
  vi.mocked(api.subscribeAgentConversation).mockImplementation(
    async (sessionId, onRecord) => {
      emits.set(sessionId, onRecord);
      return () => {};
    },
  );
  vi.mocked(api.sendAgentConversationCommand).mockResolvedValue(undefined);
  const conversation = (sessionId: string) => (
    <AgentConversation {...baseProps} sessionId={sessionId} name={sessionId} />
  );
  await act(async () =>
    root.render(
      <>
        {conversation("s1")}
        {conversation("s2")}
      </>,
    ),
  );
  await act(async () => {
    for (const [sessionId, record] of [
      ...vi.mocked(api.sendAgentConversationCommand).mock.calls,
    ])
      emits.get(sessionId)!({
        type: "response",
        id: record.id,
        command: record.type,
        success: true,
        data: {},
      });
    for (const emit of emits.values())
      emit({
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Je réfléchis" },
            {
              type: "toolCall",
              id: "call-1",
              name: "bash",
              arguments: { command: "npm test" },
            },
            {
              type: "toolCall",
              id: "call-skill",
              name: "read",
              arguments: { path: "skill://ponytail-review" },
            },
            { type: "text", text: "Tests verts." },
          ],
        },
      });
    for (const emit of emits.values()) {
      for (const toolCallId of ["call-1", "call-skill"])
        emit({
          type: "message_end",
          message: {
            role: "toolResult",
            toolCallId,
            content: [{ type: "image", data: "aGk=", mimeType: "image/png" }],
          },
        });
      emit({
        type: "message_start",
        message: {
          role: "custom",
          customType: "launch-completion",
          content: [
            {
              type: "text",
              text: "Supervised process dev failed with exit code 1.",
            },
            { type: "image", data: "aGk=", mimeType: "image/png" },
          ],
          details: { daemons: [{ key: "dev", state: "failed", exitCode: 1 }] },
          display: true,
          attribution: "agent",
        },
      });
    }
  });
  const panes = [...container.querySelectorAll("section")];
  expect(panes).toHaveLength(2);
  const image = 'img[src="data:image/png;base64,aGk="]';
  for (const pane of panes) {
    expect(pane.textContent).toContain("npm test");
    expect(pane.textContent).toContain(s.reasoning);
    expect(pane.textContent).toContain(s.backgroundStatus("failed", 1));
    expect(pane.querySelectorAll(image)).toHaveLength(3);
  }

  const toggle = panes[0].querySelector<HTMLButtonElement>(
    `[aria-label="${s.hideTools}"]`,
  )!;
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  await act(async () => toggle.click());

  for (const pane of panes) {
    expect(pane.textContent).not.toContain("npm test");
    expect(pane.textContent).not.toContain(s.reasoning);
    expect(pane.textContent).not.toContain(s.backgroundTask);
    expect(pane.querySelectorAll(image)).toHaveLength(3);
    expect(pane.textContent).toContain("Tests verts.");
    expect(pane.textContent).toContain("skill://ponytail-review");
  }
  expect(localStorage.getItem("soreno.agents.hide-tools.v1")).toBe("true");

  // A hidden running tool must not hide that OMP is still working.
  await act(async () => {
    const emit = emits.get("s1")!;
    emit({ type: "agent_start" });
    emit({
      type: "message_start",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-2",
            name: "bash",
            arguments: { command: "npm run build" },
          },
        ],
      },
    });
    emit({ type: "tool_execution_start", toolCallId: "call-2" });
  });
  expect(panes[0].textContent).not.toContain("npm run build");
  expect(panes[0].querySelector('[role="status"]')?.textContent).toContain(
    s.working,
  );

  // Text already streamed must not hide that a hidden tool call is being prepared.
  await act(async () => {
    const emit = emits.get("s2")!;
    const update = (event: Record<string, unknown>) =>
      emit({
        type: "message_update",
        message: { role: "assistant" },
        assistantMessageEvent: event,
      } as AgentConversationRecord);
    emit({ type: "agent_start" });
    emit({
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    update({ type: "text_start", contentIndex: 0 });
    update({ type: "text_delta", contentIndex: 0, delta: "Je lance." });
    update({ type: "toolcall_start", contentIndex: 1 });
  });
  expect(panes[1].textContent).toContain("Je lance.");
  expect(panes[1].querySelector('[role="status"]')?.textContent).toContain(
    s.working,
  );

  await act(async () => toggle.click());
  expect(panes[1].textContent).toContain("npm test");
  expect(localStorage.getItem("soreno.agents.hide-tools.v1")).toBe("false");
});

it("keeps an open image preview when an earlier hidden tool returns its image", async () => {
  localStorage.setItem("soreno.agents.hide-tools.v1", "true");
  const { emit, sent } = await openConversation();
  const returnImage = (toolCallId: string, data: string) =>
    act(async () =>
      emit({
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId,
          content: [{ type: "image", data, mimeType: "image/png" }],
        },
      }),
    );
  await act(async () => {
    respond(emit, sent());
    emit({
      type: "message_end",
      message: {
        role: "assistant",
        content: ["call-a", "call-b"].map((id) => ({
          type: "toolCall",
          id,
          name: "bash",
          arguments: { command: id },
        })),
      },
    });
  });
  await returnImage("call-b", "Qg==");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `[aria-label="${s.previewAttachment(s.image(1))}"]`,
      )!
      .click(),
  );
  await returnImage("call-a", "QQ==");

  expect(container.textContent).not.toContain("call-a");
  expect(
    [...container.querySelectorAll(".agent-conversation-images img")].map(
      (img) => img.getAttribute("src"),
    ),
  ).toEqual(["data:image/png;base64,QQ==", "data:image/png;base64,Qg=="]);
  expect(
    document.querySelector('[role="dialog"] img')?.getAttribute("src"),
  ).toBe("data:image/png;base64,Qg==");
});

it("reports a dropped SSH connection as such, not as an OMP crash", async () => {
  const { emit, render } = await openConversation({
    state: "exited",
    resumable: true,
    remote: true,
  });
  const stderr = "client_loop: send disconnect: Connection reset";
  await act(async () => emit({ type: "soreno_exited", exitCode: 255, stderr }));
  expect(container.textContent).toContain(s.connectionLost);
  expect(container.textContent).not.toContain(stderr);

  // A local OMP exiting 255 did crash.
  await render({ remote: false });
  expect(container.textContent).toContain(s.crashed(255));
  expect(container.textContent).toContain(stderr);
});

it("offers another model when OMP can no longer resume with the conversation's", async () => {
  vi.mocked(api.ompModels).mockResolvedValue([
    { provider: "moonshot", id: "kimi-k3", name: "Kimi K3" },
    { provider: "anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  ]);
  vi.mocked(api.setAgentConversationLaunchModel).mockResolvedValue(undefined);
  const onStart = vi.fn();
  const { emit } = await openConversation({
    state: "exited",
    resumable: true,
    onStart,
  });
  const message = "Could not restore model moonshot/kimi-k2";
  await act(async () =>
    emit({
      type: "soreno_exited",
      exitCode: 1,
      stderr: `SessionModelRestoreError: ${message}\n    at gx (cli.js:34631:19)`,
      modelRestore: message,
    }),
  );
  expect(api.ompModels).toHaveBeenCalledWith("p1");
  expect(container.textContent).toContain(s.modelUnavailable);
  expect(container.textContent).toContain(message);
  expect(container.textContent).not.toContain("SessionModelRestoreError");

  const picker = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${s.chooseModel}"]`,
  )!;
  await act(async () => {
    picker.value = "anthropic/claude-opus-5-5";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(api.setAgentConversationLaunchModel).toHaveBeenCalledWith(
    "s1",
    "anthropic/claude-opus-5-5",
  );
  expect(onStart).toHaveBeenCalledOnce();
});

it("switches the model preset with OMP's command, which RPC lacks", async () => {
  vi.mocked(api.ompModelPresets).mockResolvedValue(["Opus"]);
  const { emit, sent } = await openDialogConversation();
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state"
        ? { model: { provider: "anthropic", id: "claude-opus-5-5" } }
        : {},
    ),
  );
  expect(api.ompModelPresets).toHaveBeenCalledWith("p1");
  const picker = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${s.preset}"]`,
  )!;
  for (const [label, message] of [
    ["Opus", "/modelpreset switch Opus"],
    [s.noPreset, "/modelpreset clear"],
  ]) {
    await act(async () => {
      picker.value = [...picker.options].find(
        (option) => option.text === label,
      )!.value;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(api.sendAgentConversationCommand).toHaveBeenLastCalledWith(
      "s1",
      expect.objectContaining({ type: "prompt", message }),
    );
  }
  // The context meter follows the new model.
  const before = sent().length;
  await act(async () => emit({ type: "model_changed" }));
  await act(async () =>
    respond(emit, sent().slice(before), (type) =>
      type === "get_session_stats" ? { contextUsage: { percent: 7 } } : {},
    ),
  );
  expect(container.textContent).toContain(s.context(7));
});

it("offers the presets OMP reports without looking them up", async () => {
  const { emit, sent } = await openConversation();
  await act(async () =>
    respond(emit, sent(), (type) =>
      type === "get_state"
        ? { modelPresets: { names: ["Opus"], active: "Opus" } }
        : {},
    ),
  );
  const picker = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${s.preset}"]`,
  )!;
  expect([...picker.options].map((option) => option.text)).toContain("Opus");
  expect(picker.value).toBe("Opus");
  expect(api.ompModelPresets).not.toHaveBeenCalled();
});

it("remembers a skill and runs it in one click, only when OMP is idle and has it", async () => {
  const { emit, sent } = await openConversation();
  const commands = (...names: string[]) =>
    act(async () =>
      emit({
        type: "available_commands_update",
        commands: names.map((name) => ({ name, source: "skill" })),
      }),
    );
  await act(async () => respond(emit, sent()));
  await commands("skill:review", "skill:release-notes");
  const picker = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${s.pinSkill}"]`,
  )!;
  // Hidden in the settings, so not offered.
  expect([...picker.options].map((option) => option.value)).not.toContain(
    "skill:release-notes",
  );
  await act(async () => {
    picker.value = "skill:review";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(localStorage.getItem("soreno.agents.pinned-skill.v1")).toBe(
    "skill:review",
  );

  const run = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${s.runSkill("review")}"]`,
  )!;
  const composer = container.querySelector("textarea")!;
  await act(async () => setInputValue(composer, "brouillon"));
  const prompts = () => sent().filter(({ type }) => type === "prompt");
  await act(async () => run.click());
  await act(async () => run.click());
  expect(prompts()).toEqual([
    expect.objectContaining({ message: "/skill:review" }),
  ]);
  expect(composer.value).toBe("brouillon");

  // Accepted, but the turn has not shown yet: a second click would steer it.
  const answerLast = (data: unknown = {}) =>
    act(async () => respond(emit, [sent().pop()!], () => data));
  await answerLast();
  await act(async () => run.click());
  expect(prompts()).toHaveLength(1);
  expect(run.disabled).toBe(true);
  expect(sent().pop()).toMatchObject({ type: "get_state" });
  await answerLast({ isStreaming: true });
  expect(run.disabled).toBe(true);
  await act(async () => emit({ type: "session_settled" }));
  expect(run.disabled).toBe(false);

  const refuseLast = () =>
    act(async () => {
      const { id, type } = sent().pop()!;
      emit({
        type: "response",
        id,
        command: type,
        success: false,
        error: "refused",
      });
    });
  await act(async () => run.click());
  expect(sent().pop()).toMatchObject({ message: "/skill:review" });
  await refuseLast();
  expect(run.disabled).toBe(false);
  expect(composer.value).toBe("brouillon");

  // An ordinary message locks the skill from its sending until OMP reports no turn.
  await keydown(composer, "Enter");
  expect(sent().pop()).toMatchObject({ type: "prompt", message: "brouillon" });
  expect(run.disabled).toBe(true);
  await answerLast();
  expect(run.disabled).toBe(true);
  await answerLast();
  expect(run.disabled).toBe(false);

  // Overlapping messages: one settling, even without a state, does not free the skill for the other.
  for (const message of ["un", "deux"]) {
    await act(async () => setInputValue(composer, message));
    await keydown(composer, "Enter");
  }
  const [first, second] = prompts().slice(-2);
  expect([first.message, second.message]).toEqual(["un", "deux"]);
  await act(async () => respond(emit, [first]));
  expect(sent().pop()).toMatchObject({ type: "get_state" });
  await refuseLast();
  expect(run.disabled).toBe(true);
  await act(async () => respond(emit, [second]));
  expect(run.disabled).toBe(true);
  await answerLast();
  expect(run.disabled).toBe(false);

  await commands("skill:other");
  expect(run.disabled).toBe(true);
});

it("tells models of the same name apart", () => {
  const cases: [string[], (string | undefined)[]][] = [
    [
      ["a/x", "a/x-2025", "b/x", "b/x-2025"],
      ["a · x", "a · x-2025", "b · x", "b · x-2025"],
    ],
    [
      ["a/x", "a/x-2025"],
      ["x", "x-2025"],
    ],
    // Another provider without the same ids leaves the long id its room.
    [
      ["a/x-2024", "a/x-2025", "b/x"],
      ["x-2024", "x-2025", "b"],
    ],
    [["a/x"], [undefined]],
  ];
  for (const [models, hints] of cases) {
    const options = modelSelectOptions(
      models.map((key) => {
        const [provider, id] = key.split("/");
        return { provider, id, name: "X", images: false };
      }),
    );
    expect(options.map(({ label, hint }) => [label, hint])).toEqual(
      hints.map((hint) => ["X", hint]),
    );
  }
});

it("asks nothing of a run that exited before the view subscribed", async () => {
  vi.mocked(api.subscribeAgentConversation).mockImplementation(
    async (_sessionId, onRecord) => {
      onRecord({ type: "soreno_exited", exitCode: 0 });
      return () => {};
    },
  );
  vi.mocked(api.sendAgentConversationCommand).mockRejectedValue(
    new Error("Conversation OMP arrêtée."),
  );
  await act(async () =>
    root.render(<AgentConversation {...baseProps} state="exited" resumable />),
  );
  expect(api.sendAgentConversationCommand).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Conversation OMP arrêtée.");
});
