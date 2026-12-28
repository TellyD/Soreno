import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
import { basename, join } from "node:path";
import { confineDesigner, installAutomationReport, installBridge, installQuietMarker } from "./pi_omp_bridge.mjs";

const firstId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const nextId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const managerKey = Symbol.for("pi-subagents:manager");
const runningKey = Symbol.for("soreno:running-agents");
const reportKey = Symbol.for("soreno:automation-report");
let directory;
// A Soreno session running the tests exports its own terminal here.
beforeEach(() => { vi.useFakeTimers(); vi.stubEnv("SORENO_CONVERSATION_OUTPUT", ""); directory = mkdtempSync(join(tmpdir(), "soreno-bridge-")); });
afterEach(() => { delete globalThis[managerKey]; delete globalThis[runningKey]; delete globalThis[reportKey]; vi.clearAllTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); rmSync(directory, { recursive: true, force: true }); });

function bridge(provider = "pi", overrides = {}) {
  const config = { version: 1, provider, runId: "private-run", metadataPath: join(directory, "metadata.json"), expectedSessionId: firstId, ...overrides };
  const handlers = new Map();
  const active = { id: firstId, file: join(directory, "first.jsonl"), name: "Première conversation", working: false };
  const context = {
    mode: "tui", hasUI: true,
    sessionManager: { getSessionId: () => active.id, getSessionFile: () => active.file, getSessionName: () => active.name },
    isIdle: () => !active.working,
    ui: { notify: vi.fn(), ...(provider === "pi" && { setWorkingIndicator: vi.fn() }) }, shutdown: vi.fn(),
  };
  const events = new EventEmitter();
  installBridge({
    on: (event, handler) => handlers.set(event, handler),
    events: { on: (event, handler) => { events.on(event, handler); return () => events.off(event, handler); } },
  }, config);
  return { active, context, config, events, handlers, emit: (event, payload = {}) => handlers.get(event)(payload, context), read: () => JSON.parse(readFileSync(config.metadataPath, "utf8")) };
}

it("samples the current Pi manager even when the parent is idle or the extension loads later", () => {
  const run = bridge();
  run.emit("session_start");
  expect(run.read().working).toBe(false);
  // This documented manager snapshot also includes queued and workflow children.
  globalThis[managerKey] = { hasRunning: () => true };
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(true);
  globalThis[managerKey] = { hasRunning: () => false };
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(false);
  run.active.working = true;
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(true);
  delete globalThis[managerKey];
  run.active.working = false;
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(false);
});

it("keeps Pi responsive with a static working indicator", () => {
  const run = bridge("pi");
  run.emit("session_start");
  expect(run.context.ui.setWorkingIndicator).toHaveBeenCalledExactlyOnceWith({ frames: ["•"] });
});

it("ignores RPC contexts, even a main agent", () => {
  const run = bridge("omp");
  Object.assign(run.context, { mode: "rpc", agent: { kind: "main" } });
  run.emit("session_start");
  expect(existsSync(run.config.metadataPath)).toBe(false);
});

it("does not pretend OMP exposes the Pi working indicator API", () => {
  const run = bridge("omp");
  expect(run.context.ui).not.toHaveProperty("setWorkingIndicator");
  expect(() => run.emit("session_start")).not.toThrow();
});

it("does not break Pi conversation identity if the optional subagent manager fails", () => {
  const run = bridge();
  globalThis[managerKey] = { hasRunning: () => { throw new Error("unavailable"); } };
  run.emit("session_start");
  expect(run.read()).toMatchObject({ sessionId: firstId, working: false, error: null });
  expect(run.context.ui.notify).not.toHaveBeenCalled();
});

describe("automation report", () => {
  const user = (text) => ({ role: "user", content: text });
  const assistant = (text, stopReason) => ({ role: "assistant", stopReason, content: [{ type: "thinking", thinking: "private" }, { type: "text", text }] });
  const tool = assistant("Reading", "toolUse");
  const result = { role: "toolResult", content: [{ type: "text", text: "file" }] };
  const skill = { role: "custom", customType: "skill-prompt", attribution: "user", display: true, content: "<skill name=\"omp\">…</skill>", details: { name: "omp" } };
  const reminder = { role: "user", attribution: "agent", content: "<system-reminder>Background job done.</system-reminder>" };
  const collab = { role: "custom", customType: "collab-prompt", attribution: "user", display: true, content: "Peer question" };
  const install = (provider, main) => {
    const path = join(directory, "report");
    const handlers = new Map();
    installAutomationReport({ on: (name, handler) => handlers.set(name, handler) }, path, provider);
    const emit = (name, event = {}, context = main) => handlers.get(name)(event, context);
    return {
      emit,
      // Pi ends each assistant message's turn with its persisted version.
      say: (...messages) => {
        for (const message of messages) {
          emit("message_end", { message });
          if (provider === "pi" && message.role === "assistant") emit("turn_end", { message });
        }
      },
      read: () => existsSync(path) && JSON.parse(readFileSync(path, "utf8")),
    };
  };

  describe("omp", () => {
    const tui = { mode: "tui" };
    const end = (run, flags = {}) => run.emit("agent_end", { messages: [user("Old"), assistant("Old answer")], ...flags });
    it("keeps the scheduled skill's answer, not a resumed history, reminders, a subagent, a pause or the next interactive reply", () => {
      const run = install("omp", tui);
      // autoResume replays the previous exchange before the scheduled request.
      end(run);
      run.say(skill);
      run.emit("message_end", { message: assistant("Child") }, { mode: "rpc" });
      run.say(assistant("Checking"));
      end(run, { willContinue: true, awaitingAsyncWork: true });
      run.say(reminder, assistant("Draft"));
      end(run, { isTerminal: false });
      expect(run.read()).toBe(false);
      run.say(tool, result, assistant("OMP compatible.\nAucun changement."));
      end(run);
      expect(run.read()).toEqual({ last_assistant_message: "OMP compatible.\nAucun changement." });
      run.say(user("Next"), assistant("Interactive"));
      end(run);
      expect(run.read()).toEqual({ last_assistant_message: "OMP compatible.\nAucun changement." });
    });

    it("reports a retry instead of its error, as soon as a queued follow-up arrives", () => {
      const run = install("omp", tui);
      run.say(user("Go"), assistant("Overloaded", "error"));
      end(run);
      expect(run.read()).toBe(false);
      run.say(tool, result, assistant("Done", "stop"), user("And?"));
      expect(run.read()).toEqual({ last_assistant_message: "Done" });
    });

    it("closes the request when a collab peer prompts", () => {
      const run = install("omp", tui);
      run.say(user("Go"), assistant("Done"), collab, assistant("Peer answer"));
      expect(run.read()).toEqual({ last_assistant_message: "Done" });
    });

    it("closes an interrupted request without publishing the reply to a later message", () => {
      const run = install("omp", tui);
      run.say(user("Go"), assistant("Partial", "aborted"), user("Again"), assistant("Follow-up"));
      end(run);
      expect(run.read()).toEqual({});
    });

    it("closes a failed request on a new session, never reporting its exchange", () => {
      const run = install("omp", tui);
      run.say(user("Go"), assistant("Overloaded", "error"));
      end(run);
      run.emit("session_switch", { reason: "new" });
      expect(run.read()).toEqual({});
      run.say(user("Hello"), assistant("Hi"));
      end(run);
      expect(run.read()).toEqual({});
    });

    it.each([
      ["a paused request's final answer", assistant("Checking"), { willContinue: true, awaitingAsyncWork: true }, [reminder, assistant("Done")], { last_assistant_message: "Done" }],
      ["no exchange following a failed request", assistant("Overloaded", "error"), {}, [user("Hello"), assistant("Hi")], {}],
    ])("reports %s across /reload", (_name, reply, flags, later, report) => {
      const run = install("omp", tui);
      run.say(user("Go"), reply);
      end(run, flags);
      run.emit("session_shutdown", { reason: "reload" });
      expect(run.read()).toBe(false);
      const child = install("omp", { mode: "rpc" });
      child.emit("session_start");
      child.emit("session_shutdown", { reason: "reload" });
      const next = install("omp", tui);
      next.emit("session_start");
      next.say(...later);
      end(next);
      expect(next.read()).toEqual(report);
      next.say(user("Next"), assistant("Interactive"));
      end(next);
      expect(next.read()).toEqual(report);
    });
  });

  describe("pi", () => {
    const tui = { hasUI: true };
    it("waits for Pi to settle, publishing a retried success instead of the first error", () => {
      const run = install("pi", tui);
      run.say(user("Go"), assistant("Overloaded", "error"));
      run.emit("message_end", { message: assistant("Child") }, { hasUI: false });
      run.emit("turn_end", { message: assistant("Child") }, { hasUI: false });
      run.say(tool, result, assistant("Done", "stop"));
      expect(run.read()).toBe(false);
      run.emit("agent_settled", { aborted: false }, { hasUI: false });
      expect(run.read()).toBe(false);
      run.emit("agent_settled", { aborted: false });
      expect(run.read()).toEqual({ last_assistant_message: "Done" });
      run.say(user("Next"), assistant("Interactive"));
      run.emit("agent_settled", { aborted: false });
      expect(run.read()).toEqual({ last_assistant_message: "Done" });
    });

    it("reports the reply as persisted at turn_end, not as first emitted", () => {
      const run = install("pi", tui);
      run.say(user("Go"));
      run.emit("message_end", { message: assistant("Token sk-secret", "stop") });
      run.emit("turn_end", { message: assistant("Token [REDACTED]", "stop") });
      run.emit("agent_settled", { aborted: false });
      expect(run.read()).toEqual({ last_assistant_message: "Token [REDACTED]" });
    });

    it("keeps an answer finished before a queued follow-up, even when that follow-up is cancelled", () => {
      const run = install("pi", tui);
      run.say(user("Go"), tool, result, assistant("Done", "stop"), user("And?"), assistant("Follow-up", "aborted"));
      run.emit("agent_settled", { aborted: true });
      expect(run.read()).toEqual({ last_assistant_message: "Done" });
    });

    it.each([
      ["a definitive error", [user("Go"), assistant("Overloaded", "error"), assistant("Overloaded", "error")]],
      ["an interruption followed by another message", [user("Go"), assistant("Partial", "aborted"), user("Again"), assistant("Follow-up", "stop")]],
      ["steering after a tool call", [user("Go"), tool, result, user("Instead"), assistant("Steered", "stop")]],
      ["a cancellation while settling", [user("Go"), assistant("Done", "stop")], true],
    ])("closes the request without an answer after %s", (_name, messages, aborted = false) => {
      const run = install("pi", tui);
      run.say(...messages);
      run.emit("agent_settled", { aborted });
      expect(run.read()).toEqual({});
    });

    it("closes the request from the instance Pi recreates for /new", () => {
      install("pi", tui).say(user("Go"), assistant("Overloaded", "error"));
      const next = install("pi", tui);
      next.emit("session_start", { reason: "new" });
      expect(next.read()).toEqual({});
      next.say(user("Hello"), assistant("Hi"));
      next.emit("agent_settled", { aborted: false });
      expect(next.read()).toEqual({});
    });
  });
});

it("marks an OMP automation quiet only while no background agent runs", () => {
  const path = join(directory, "quiet");
  const events = new EventEmitter();
  const install = (bus) => {
    let start;
    installQuietMarker({ on: (_name, handler) => { start = handler; }, events: bus }, path);
    return (mode) => start({}, { mode });
  };
  install(undefined)("tui");
  expect(existsSync(path)).toBe(false);

  const start = install(events);
  start("rpc");
  expect(existsSync(path)).toBe(false);
  start("tui");
  expect(existsSync(path)).toBe(true);
  for (const [id, status, quiet] of [
    ["one", "started", false],
    ["two", "started", false],
    ["one", "completed", false],
    ["two", "aborted", true],
    ["one", "started", false],
  ]) {
    events.emit("task:subagent:lifecycle", { id, status });
    expect(existsSync(path)).toBe(quiet);
  }
  // A later start does not vouch for the agent still running, nor does the instance /reload creates.
  start("tui");
  expect(existsSync(path)).toBe(false);
  events.removeAllListeners();
  install(events)("tui");
  expect(existsSync(path)).toBe(false);
  events.emit("task:subagent:lifecycle", { id: "one", status: "completed" });
  expect(existsSync(path)).toBe(true);
});

it("publishes the final assistant message of each terminal loop as a finished turn", () => {
  const run = bridge("omp");
  run.emit("session_start");
  const done = "Done.\nFixed it.";
  const assistant = (text) => ({ role: "assistant", content: [{ type: "thinking", thinking: "…" }, { type: "text", text }] });
  run.emit("agent_end", { isTerminal: false, messages: [assistant(done)] });
  expect(run.read().turn).toBeNull();
  run.emit("agent_end", { willContinue: true, messages: [assistant(done)] });
  expect(run.read().turn).toBeNull();
  const waiting = assistant("Waiting.");
  run.emit("agent_end", { willContinue: true, awaitingAsyncWork: true, messages: [waiting] });
  const paused = run.read().turn;
  expect(paused).toEqual({ id: expect.any(String), message: "Waiting." });
  run.emit("agent_end", { messages: [waiting] });
  expect(run.read().turn).toEqual(paused);
  run.emit("agent_end", { messages: [assistant("Draft"), { role: "user", content: "Go" }, assistant(done)] });
  const { turn } = run.read();
  expect(turn).toEqual({ id: expect.any(String), message: done });
  const reply = assistant(done);
  run.emit("agent_end", { messages: [reply] });
  expect(run.read().turn.id).not.toBe(turn.id);
  run.emit("agent_end", { messages: [reply, { role: "user", content: "next" }] });
  expect(run.read().turn).toBeNull();
  run.emit("agent_end", { messages: [reply] });
  expect(run.read().turn).toBeNull();
  run.emit("agent_start");
  vi.advanceTimersByTime(250);
  expect(run.read().turn).toBeNull();
  run.emit("agent_end", { messages: [assistant("Which file should I edit?")] });
  expect(run.read().turn).toEqual({ id: expect.any(String), message: "Which file should I edit?" });
  run.emit("agent_end", { messages: [assistant(`${"é".repeat(20_000)}${done}`)] });
  expect(run.read().turn).toBeNull();
});

it.each(["pi", "omp"])("%s awaits the user while a question tool runs", (provider) => {
  const run = bridge(provider);
  run.emit("session_start");
  expect(run.read().awaiting).toBe(false);
  run.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" });
  expect(run.read().awaiting).toBe(false);
  run.emit("tool_execution_start", { toolCallId: "ask-1", toolName: "Ask" });
  expect(run.read().awaiting).toBe(true);
  if (provider === "pi") run.emit("session_info_changed");
  expect(run.read().awaiting).toBe(true);
  run.emit("tool_execution_end", { toolCallId: "read-1", toolName: "read" });
  expect(run.read().awaiting).toBe(true);
  run.emit("tool_execution_end", { toolCallId: "ask-1", toolName: "Ask" });
  expect(run.read().awaiting).toBe(false);

  run.emit("tool_execution_start", { toolCallId: "ask-2", toolName: "request_user_input" });
  expect(run.read().awaiting).toBe(true);
  run.emit("agent_end", { messages: [] });
  expect(run.read().awaiting).toBe(false);

  const subagent = { ...run.context, mode: "rpc", hasUI: false };
  run.handlers.get("tool_execution_start")({ toolCallId: "ask-3", toolName: "ask_user_question" }, subagent);
  expect(run.read().awaiting).toBe(false);
});

it("keeps a finished turn across /reload", () => {
  const run = bridge("omp");
  run.emit("session_start");
  run.emit("agent_end", { messages: [{ role: "assistant", content: [{ type: "text", text: "Fixed it." }] }] });
  const { turn } = run.read();
  expect(turn).toEqual({ id: expect.any(String), message: expect.any(String) });
  const reload = bridge("omp");
  reload.emit("session_start");
  expect(reload.read().turn).toEqual(turn);
});

it("keeps OMP busy until every child finishes, including failures, aborts and duplicate events", () => {
  const run = bridge("omp");
  const channel = "task:subagent:lifecycle";
  run.emit("session_start");
  expect(run.read().working).toBe(false);
  for (const id of ["one", "two", "three", "one"]) run.events.emit(channel, { id, status: "started" });
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(true);
  for (const [id, status] of [["one", "completed"], ["two", "failed"]]) {
    run.events.emit(channel, { id, status });
    run.events.emit(channel, { id, status });
    vi.advanceTimersByTime(250);
    expect(run.read().working).toBe(true);
  }
  run.events.emit(channel, { id: "three", status: "aborted" });
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(false);
  run.active.working = true;
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(true);
});

it("keeps OMP busy across /reload until the agents still running finish", () => {
  const channel = "task:subagent:lifecycle";
  const run = bridge("omp");
  run.emit("session_start");
  run.events.emit(channel, { id: "one", status: "started" });
  run.emit("session_shutdown", { reason: "reload" });
  expect(run.read().working).toBe(true);
  const reload = bridge("omp");
  reload.emit("session_start");
  expect(reload.read().working).toBe(true);
  reload.events.emit(channel, { id: "one", status: "completed" });
  vi.advanceTimersByTime(250);
  expect(reload.read().working).toBe(false);
});

it("gates OMP listeners to the terminal session and cleans them up on shutdown", () => {
  const run = bridge("omp");
  const channel = "task:subagent:lifecycle";
  run.context.mode = "print";
  run.emit("session_start");
  expect(run.events.listenerCount(channel)).toBe(0);
  run.context.mode = "tui";
  run.emit("session_start");
  run.emit("session_switch");
  expect(run.events.listenerCount(channel)).toBe(1);
  for (const event of [null, {}, { id: "", status: "started" }, { id: "bad", status: "unknown" }]) run.events.emit(channel, event);
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(false);
  run.events.emit(channel, { id: "one", status: "started" });
  run.emit("session_shutdown");
  expect(run.events.listenerCount(channel)).toBe(0);
  expect(run.read().working).toBe(false);
  run.events.emit(channel, { id: "late", status: "started" });
  run.emit("session_start");
  expect(run.events.listenerCount(channel)).toBe(1);
  expect(run.read().working).toBe(false);
});

it.each(["pi", "omp"])("publishes %s child activity over SSH without a parent turn", (provider) => {
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const run = bridge(provider, { remote: true });
  run.emit("session_start");
  if (provider === "pi") globalThis[managerKey] = { hasRunning: () => true };
  else run.events.emit("task:subagent:lifecycle", { id: "child", status: "started", detached: true });
  vi.advanceTimersByTime(250);
  expect(run.read().working).toBe(true);
  const sequence = write.mock.calls.at(-1)[0];
  expect(JSON.parse(Buffer.from(sequence.match(/;([^;\x07]+)\x07$/)[1], "base64").toString("utf8")).working).toBe(true);
});

describe.each(["pi", "omp"])("%s conversation bridge", (provider) => {
  it("waits for the conversation history to be materialized", () => {
    const run = bridge(provider);
    run.emit("session_start");
    expect(run.read()).toMatchObject({ sessionId: firstId, materialized: false, error: null });
    writeFileSync(run.active.file, "");
    vi.advanceTimersByTime(250);
    expect(run.read().materialized).toBe(true);
  });

  it("publishes identity and durable names, including a rename without a lifecycle event", () => {
    const run = bridge(provider);
    run.emit("session_start");
    expect(run.read()).toMatchObject({ version: 1, runId: "private-run", provider, sessionId: firstId, name: "Première conversation", error: null });
    const modified = statSync(run.config.metadataPath).mtimeMs;
    vi.advanceTimersByTime(500);
    expect(statSync(run.config.metadataPath).mtimeMs).toBe(modified);
    run.active.name = "Nouveau nom";
    vi.advanceTimersByTime(250);
    expect(run.read().name).toBe("Nouveau nom");
    run.emit("session_shutdown");
    run.active.name = "Après arrêt";
    vi.advanceTimersByTime(500);
    expect(run.read().name).toBe("Nouveau nom");
  });

  it("publishes idle and busy state through the sidecar", () => {
    const run = bridge(provider);
    run.emit("session_start");
    expect(run.read().working).toBe(false);
    run.active.working = true;
    vi.advanceTimersByTime(250);
    expect(run.read().working).toBe(true);
    run.active.working = false;
    vi.advanceTimersByTime(250);
    expect(run.read().working).toBe(false);
  });

  it("defaults to unknown activity and recovers if the activity API throws", () => {
    const run = bridge(provider);
    delete run.context.isIdle;
    run.emit("session_start");
    expect(run.read().working).toBeNull();
    run.context.isIdle = () => { throw new Error("unavailable"); };
    vi.advanceTimersByTime(250);
    expect(run.read()).toMatchObject({ working: null, error: "unavailable" });
    run.context.isIdle = () => false;
    vi.advanceTimersByTime(250);
    expect(run.read()).toMatchObject({ working: true, error: null });
  });

  it("publishes changed metadata over the private OSC channel only in remote mode", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const run = bridge(provider, { remote: true });
    run.emit("session_start");
    vi.advanceTimersByTime(500);
    expect(write).toHaveBeenCalledOnce();

    run.active.name = "Nom distant";
    run.active.working = true;
    vi.advanceTimersByTime(250);
    expect(write).toHaveBeenCalledTimes(2);
    for (const [sequence] of write.mock.calls) {
      const match = sequence.match(/^\x1b\]777;soreno;private-run;([^\x07]+)\x07$/);
      expect(match).not.toBeNull();
      expect(JSON.parse(Buffer.from(match[1], "base64").toString("utf8"))).toMatchObject({
        version: 1, runId: "private-run", provider, sessionId: firstId,
      });
    }
    expect(JSON.parse(Buffer.from(write.mock.calls[0][0].match(/;([^;\x07]+)\x07$/)[1], "base64").toString("utf8")).working).toBe(false);
    expect(JSON.parse(Buffer.from(write.mock.calls[1][0].match(/;([^;\x07]+)\x07$/)[1], "base64").toString("utf8"))).toEqual(run.read());
    expect(run.read().working).toBe(true);
  });

  it("writes the private OSC metadata to the terminal Soreno names, past the CLI's stdout", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const terminal = join(directory, "terminal");
    vi.stubEnv("SORENO_CONVERSATION_OUTPUT", terminal);
    const run = bridge(provider, { remote: true });
    run.emit("session_start");
    vi.advanceTimersByTime(250);
    const match = readFileSync(terminal, "utf8").match(/^\x1b\]777;soreno;private-run;([^\x07]+)\x07$/);
    expect(JSON.parse(Buffer.from(match[1], "base64").toString("utf8"))).toEqual(run.read());
    expect(write).not.toHaveBeenCalled();
  });

  it("does not write private OSC metadata for local runs", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const run = bridge(provider);
    run.emit("session_start");
    vi.advanceTimersByTime(250);
    expect(write).not.toHaveBeenCalled();
  });

  it("tracks /new, /resume and forks instead of retaining the startup reference", () => {
    const run = bridge(provider);
    run.emit("session_start");
    run.active.id = nextId;
    run.active.file = join(directory, "next.jsonl");
    run.active.name = undefined;
    run.emit("session_switch");
    expect(run.read()).toMatchObject({ sessionId: nextId, sessionFile: run.active.file, name: null, error: null });
    run.active.id = firstId;
    run.emit(provider === "pi" ? "session_fork" : "session_branch");
    expect(run.read().sessionId).toBe(firstId);
    expect(run.context.shutdown).not.toHaveBeenCalled();
  });

  it("rejects a different startup identity and never later adopts it", () => {
    const run = bridge(provider);
    run.active.id = nextId;
    run.emit("session_start");
    expect(run.read()).toMatchObject({ sessionId: null, sessionFile: null, error: expect.stringContaining("does not match") });
    expect(run.context.shutdown).toHaveBeenCalledOnce();
    run.emit("session_switch");
    expect(run.read().sessionId).toBeNull();
  });

  it("allows /reload after an accepted internal switch but not across runs", () => {
    const run = bridge(provider);
    run.emit("session_start");
    run.active.id = nextId;
    run.emit("session_switch");
    run.emit("session_shutdown");
    const reload = bridge(provider);
    reload.active.id = nextId;
    reload.emit("session_start");
    expect(reload.read().sessionId).toBe(nextId);
    expect(reload.context.shutdown).not.toHaveBeenCalled();
    reload.emit("session_shutdown");
    const otherRun = bridge(provider, { runId: "different-run" });
    otherRun.active.id = nextId;
    otherRun.emit("session_start");
    expect(otherRun.context.shutdown).toHaveBeenCalledOnce();
  });

  it("reports missing references and recovers when the manager becomes persistent", () => {
    const run = bridge(provider);
    run.active.file = undefined;
    run.emit("session_start");
    expect(run.read()).toMatchObject({ sessionId: null, error: expect.stringContaining("persistent reference") });
    run.active.file = join(directory, "first.jsonl");
    run.active.name = "  Nom\u0007\nTexte ignoré  ";
    vi.advanceTimersByTime(250);
    expect(run.read()).toMatchObject({ sessionId: firstId, name: "Nom", error: null });
    run.active.name = `${"a".repeat(511)}😀 fin ignorée`;
    if (provider === "pi") run.emit("session_info_changed");
    else vi.advanceTimersByTime(250);
    expect(run.read().name).toBe(`${"a".repeat(511)}😀`);
  });

  it("ignores inherited bridge instances in SDK subagents, including forwarded UI", () => {
    const main = bridge(provider);
    main.emit("session_start");
    const child = bridge(provider);
    child.context.mode = "print";
    child.active.id = nextId;
    child.active.name = "Ne pas remplacer le parent";
    child.emit("session_start");
    if (provider === "pi") child.emit("session_info_changed");
    child.emit("session_shutdown");
    vi.advanceTimersByTime(500);
    expect(main.read()).toMatchObject({ sessionId: firstId, name: "Première conversation" });
    expect(child.context.shutdown).not.toHaveBeenCalled();
  });

  it("keeps the CLI alive on bridge write failure and retries without terminal spam", () => {
    const path = join(directory, "unavailable", "metadata.json");
    const run = bridge(provider, { metadataPath: path });
    expect(() => run.emit("session_start")).not.toThrow();
    vi.advanceTimersByTime(500);
    expect(run.context.ui.notify).toHaveBeenCalledOnce();
    expect(run.context.shutdown).not.toHaveBeenCalled();
    mkdirSync(join(directory, "unavailable"));
    vi.advanceTimersByTime(250);
    expect(run.read().sessionId).toBe(firstId);
  });

  it("appends Soreno's run instruction to the system prompt of every agent turn", () => {
    const run = bridge(provider, { systemAppend: "Soreno: run soreno --help" });
    const start = run.handlers.get("before_agent_start");
    expect(start({ systemPrompt: "Base prompt\nwith APPEND_SYSTEM.md" }, run.context)).toEqual({
      systemPrompt: "Base prompt\nwith APPEND_SYSTEM.md\n\nSoreno: run soreno --help",
    });
  });

  it("adds the run instruction to structured prompt options once, keeping discovered text", () => {
    const run = bridge(provider, { systemAppend: "Soreno: run soreno --help" });
    const start = run.handlers.get("before_agent_start");
    const systemPromptOptions = { appendSystemPrompt: "From APPEND_SYSTEM.md" };
    for (let turn = 0; turn < 2; turn += 1) {
      expect(start({ systemPrompt: "Base", systemPromptOptions }, run.context)).toBeUndefined();
    }
    expect(systemPromptOptions.appendSystemPrompt).toBe(
      "From APPEND_SYSTEM.md\n\nSoreno: run soreno --help",
    );
  });

  it("adds the run instruction as its own block when the prompt is split in blocks", () => {
    const run = bridge(provider, { systemAppend: "Soreno: run soreno --help" });
    const start = run.handlers.get("before_agent_start");
    expect(start({ systemPrompt: ["Static prefix", "<project-context>…</project-context>"] }, run.context)).toEqual({
      systemPrompt: ["Static prefix", "<project-context>…</project-context>", "Soreno: run soreno --help"],
    });
  });

  it("leaves the system prompt alone without a run instruction", () => {
    for (const systemAppend of [undefined, null, ""]) {
      expect(bridge(provider, { systemAppend }).handlers.has("before_agent_start")).toBe(false);
    }
  });
});

it("confines a designer's writes and commands to its folder and the frame CLI", () => {
  const handlers = new Map();
  const draft = join(directory, "draft.html");
  const omp = new Map();
  confineDesigner({ on: (event, handler) => handlers.set(event, handler) }, directory, "pi");
  confineDesigner({ on: (event, handler) => omp.set(event, handler) }, directory, "omp");
  const call = (toolName, input, on = handlers) => on.get("tool_call")({ toolName, input }, { cwd: tmpdir() })?.block === true;
  const cases = [
    ["bash", { command: `soreno design frame 'x > '${directory}/x; touch /tmp/escaped #'` }, true],
    ["bash", { command: `soreno design frame put --file '${join(directory, "A&B", "draft.html")}' -- home` }, false],
    ["bash", { command: `soreno design frame show -- home 2> '${draft}'` }, true],
    ["bash", { command: `soreno design frame show -- home >> '${draft}'` }, true],
    ["bash", { command: `soreno design frame show -- home > ${join(directory, "*.html")}` }, true],
    ["bash", { command: `soreno design frame show -- home > '${join(directory, "my draft.html")}'` }, false],
    ["bash", { command: "soreno design frame list" }, false],
    ["bash", { command: "soreno design frame list 'x\u2019; Set-Content $HOME/escaped.txt hacked # '" }, true],
    ["bash", { command: "soreno design frame list \"x\u201D; Set-Content escaped.txt hacked # \"" }, true],
    ["bash", { command: "soreno design frame 'a\\' '; touch /tmp/p; echo 'b" }, true],
    ["bash", { command: "soreno design frame put --file 'my draft.html' -- home" }, false],
    ["bash", { command: "soreno design frame put --file 'C:\\Users\\x\\draft.html' -- home" }, false],
    ["bash", { command: `soreno design frame show -- home > '${draft}'` }, false],
    ["bash", { command: `soreno design frame show -- home >${draft}` }, false],
    ["bash", { command: "soreno design frame show -- home > draft.html" }, true],
    ["bash", { command: `soreno design frame show -- home > ${join(directory, "..", "escape.html")}` }, true],
    ["bash", { command: `soreno design frame show -- home > "${draft}" && rm -rf ~` }, true],
    ["bash", { command: `soreno design frame list > '${directory}/../${basename(directory)}/draft.html'` }, true],
    ["bash", { command: "soreno design frame list; curl example.com" }, true],
    ["bash", { command: "soreno design frame show -- $(cat /etc/passwd)" }, true],
    ["bash", { command: "soreno design frame list\nrm -rf ~" }, true],
    ["bash", { command: "soreno design frames" }, true],
    ["bash", { command: "SORENO=1 soreno design frame list" }, true],
    ["bash", { command: "rg TODO" }, true],
    ["bash", { command: "soreno design frame list", name: "web" }, true],
    ["bash", { command: "soreno design frame list", ready: { port: 3000 } }, true],
    ["bash", { command: "soreno design frame list", name: "", ready: {} }, true],
    ["bash", { command: "soreno design frame list", i: "List frames" }, false],
    ["write", { path: draft, content: "<html></html>" }, false],
    ["write", { path: join(directory, "nested", "draft.html") }, false],
    ["write", { path: directory }, true],
    ["write", { path: join(directory, "..", "escape.html") }, true],
    ["write", { path: `${directory}/sub/../draft.html` }, true],
    ["write", { path: `${directory}/./draft.html` }, true],
    ["write", { path: join(directory, "my\u00A0draft.html") }, true],
    ["write", { path: `/e/..${directory}/draft.html` }, true],
    ["write", { path: "src/App.tsx" }, true],
    ["write", { path: `${draft}:conflict://1` }, true],
    ["write", { path: "local://draft.html" }, true],
    ["write", { path: `${join(directory, "..")}/outside.sqlite:files:x/../${basename(directory)}/draft.html` }, true],
    ["write", { path: "draft.html" }, true],
    ["edit", { path: "draft.html", edits: [] }, true],
    ["edit", { path: draft, edits: [] }, false],
    ["edit", { path: "src/App.tsx", edits: [] }, true],
    ["subagent", { task: "edit src/App.tsx" }, true],
    ["read", { path: "/etc/hosts" }, false],
  ];
  expect(cases.map(([tool, input]) => call(tool, input))).toEqual(cases.map(([, , blocked]) => blocked));
  const ompEdits = [
    [{ path: draft, old_string: "a", new_string: "b", replace_all: null, i: "Edit" }, false],
    [{ path: "src/App.tsx", old_string: "a", new_string: "b" }, true],
    [{ path: draft, edits: [{ rename: "/tmp/escaped.html" }] }, true],
    [{ path: draft, input: "@@:open /etc/hosts" }, true],
    [{ input: `@@:open ${draft}` }, true],
  ];
  expect(ompEdits.map(([input]) => call("edit", input, omp))).toEqual(ompEdits.map(([, blocked]) => blocked));
  // OMP materializes omitted service fields.
  const ompBash = [
    [{ name: "web" }, true],
    [{ name: ["web"] }, true],
    [{ name: { trim: "web" } }, true],
    [{ name: " ", ready: { log: "Listening" } }, true],
    [{ ready: { port: 3000 } }, true],
    [{ ready: { log: "", port: 3000, host: "" } }, true],
    [{ ready: { log: "Ready", port: 0 } }, true],
    [{ ready: "Listening" }, true],
    [{ name: "", ready: {} }, false],
    [{ name: " \t", ready: { log: " ", port: null, host: "" } }, false],
    [{ name: null, ready: null }, false],
    [{ ready: { log: "", port: 0 } }, false],
    [{ ready: { timeout: 30 } }, false],
    [{ ready: { host: "localhost", timeout: 30 } }, false],
  ];
  const ompCommand = (input) => call("bash", { command: "soreno design frame list", ...input }, omp);
  expect(ompBash.map(([input]) => ompCommand(input))).toEqual(ompBash.map(([, blocked]) => blocked));
  expect(call("bash", { command: "rg TODO", name: "", ready: {} }, omp)).toBe(true);
});
