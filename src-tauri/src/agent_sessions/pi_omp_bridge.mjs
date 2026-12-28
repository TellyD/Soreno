// Loaded only by Soreno's Pi/OMP launch; Rust prepends the run-specific `soreno` config.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export default function (api) {
  // A Chat conversation (`omp --mode rpc-ui`) has no `runId` and reports through RPC: it only takes the instruction.
  if (soreno.runId) installBridge(api, soreno);
  else {
    if (soreno.automation) {
      installAutomationReport(api, process.env.SORENO_AUTOMATION_REPORT, soreno.provider);
      const quiet = process.env.SORENO_AUTOMATION_QUIET;
      if (soreno.provider === "omp" && quiet) installQuietMarker(api, quiet);
    }
    appendSystemPrompt(api, soreno.systemAppend);
  }
  if (soreno.designDirectory) confineDesigner(api, soreno.designDirectory, soreno.provider);
}

/**
 * One `soreno design frame` command, optionally redirected (`>` once, last) to an absolute path accepted by `inside`.
 * Tokenizes like the shell but refuses anything it could chain, expand or redirect elsewhere.
 * Pi runs it with the user's `shellPath`, so quoting must also mean the same in PowerShell (curly quotes) and fish (`\'`).
 * shortcut: cmd.exe as `shellPath` is not covered (it ignores `'`, so a quoted `&` would chain), revisit if Soreno supports it or Pi launches cmd.
 */
function frameCommand(command, inside) {
  if (typeof command !== "string" || /[\r\n\u2018-\u201F]/.test(command)) return false;
  const words = [];
  let word;
  let redirectAt;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === " " || c === "\t") {
      word = undefined;
    } else if (c === ">") {
      // Its own token after whitespace: `2>`, `>>`, `>|`, `>&` are refused.
      if (redirectAt !== undefined || !/[ \t]/.test(command[i - 1] ?? "")) return false;
      redirectAt = words.length;
    } else {
      if (!word) {
        if (c === "#") return false;
        word = { value: "", glob: false };
        words.push(word);
      }
      if (c === "'" || c === '"') {
        const close = command.indexOf(c, i + 1);
        if (close < 0) return false;
        const text = command.slice(i + 1, close);
        if (c === '"' ? /[$`\\]/.test(text) : text.endsWith("\\")) return false;
        word.value += text;
        i = close;
      } else if (/[;&|<()$`\\]/.test(c)) {
        return false;
      } else {
        if (/[~*?[\]{}]/.test(c)) word.glob = true;
        word.value += c;
      }
    }
  }
  const length = redirectAt ?? words.length;
  if (length < 3 || words[0].value !== "soreno" || words[1].value !== "design" || words[2].value !== "frame") return false;
  if (redirectAt === undefined) return true;
  const target = words[redirectAt];
  return words.length === redirectAt + 1 && !target.glob && isAbsolute(target.value) && inside(target.value);
}

/** Pi and OMP have no command allowlist: a designer writes only in `directory` and runs only `soreno design frame`. */
export function confineDesigner(api, directory, provider) {
  // `.`/`..` resolve physically through links (and `/e/..` maps to a drive on Windows); OMP turns Unicode spaces into ASCII ones before writing.
  // shortcut: lexical check only, a symlink or junction already inside `directory` would redirect writes; resolve real paths if a designer can ever create links.
  const inside = (path, cwd) => {
    if (typeof path !== "string" || !path) return false;
    if (path.split(/[\\/]/).some((part) => part === "." || part === "..")) return false;
    if (/[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/.test(path)) return false;
    const rest = relative(directory, resolve(cwd, path));
    return rest !== "" && rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
  };
  // OMP's write also takes URIs and `:`-selectors (SQLite rows, conflicts) resolved outside the path.
  // shortcut: a private folder whose path holds a `:` (e.g. XDG_DATA_HOME=/a:b) blocks every draft; parse provider selectors instead if users hit it.
  const draft = (path, cwd) => typeof path === "string" && isAbsolute(path) && !path.replace(/^[A-Za-z]:/, "").includes(":") && inside(path, cwd);
  // OMP materializes unset fields as null, blank strings or a zero port, and ignores a `ready` without a `log` or `port` condition.
  const blank = (value) => value == null || (typeof value === "string" && !value.trim());
  const noService = (input) => provider === "omp"
    ? blank(input.name) && (input.ready == null || (typeof input.ready === "object" && blank(input.ready.log) && (input.ready.port == null || input.ready.port === 0)))
    : input.name === undefined && input.ready === undefined;
  api.on("tool_call", (event, context) => {
    const input = event?.input ?? {};
    const cwd = typeof context?.cwd === "string" ? context.cwd : process.cwd();
    let allowed;
    switch (event?.toolName) {
      case "read":
      case "grep":
      case "glob":
      case "find":
      case "ls":
        return undefined;
      case "bash":
        // The shell may run elsewhere than the session: a redirection names its draft absolutely.
        // OMP's named-service mode replaces any service with that name, another agent's included.
        allowed = noService(input) && frameCommand(input.command, (path) => inside(path, cwd));
        break;
      case "write":
        allowed = draft(input.path, cwd);
        break;
      case "edit":
        // Pi's edit has a single `path` and no rename; Soreno pins OMP's to `replace` (single `path`), other variants name files in `edits` or `input`.
        allowed = draft(input.path, cwd) && (provider === "pi" || (input.edits == null && input.input == null));
        break;
      default:
        // Any other tool, extension ones and subagents included, escapes these checks.
        allowed = false;
    }
    return allowed ? undefined : {
      block: true,
      reason: `Soreno design board: use only file reading and search tools, write only in ${directory} and run only soreno design frame commands, without chaining or expansions; redirect output only to an absolute path in that folder.`,
    };
  });
}

function isMainSession(ctx) {
  // OMP reuses explicit extension paths for its SDK subagents, even with forwarded UI.
  return ctx.mode === undefined ? ctx.hasUI === true : ctx.mode === "tui";
}

function assistantText({ content }) {
  return typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n")
    : "";
}

/** A user-attributed turn start, as OMP's isUserTurnInitiator: reminders and agent handoffs are not requests. */
function isRequest(message) {
  if (message?.role === "user") return (message.attribution ?? "user") === "user";
  return message?.role === "custom" && message.attribution === "user"
    && ["skill-prompt", "collab-prompt", "btw-inject"].includes(message.customType);
}

const AUTOMATION_REPORT = Symbol.for("soreno:automation-report");

export function installAutomationReport(api, path, provider) {
  // Only the initial request's reply is reported; `{}` closes it without one. Later exchanges are never reported.
  // Live message_end events, unlike agent_end's messages, never replay a resumed history.
  let requested = false;
  let closed = false;
  // The initial request's latest reply: its text once finished; steering after a tool call ends it on `toolUse`.
  let reply;
  const answer = (message) => {
    reply = {
      error: message.stopReason === "error",
      text: ["error", "aborted", "toolUse"].includes(message.stopReason) ? undefined : assistantText(message),
    };
  };
  const close = (text) => {
    if (closed) return;
    closed = true;
    reply = undefined;
    if (existsSync(path)) return;
    const json = text === undefined ? "{}" : JSON.stringify({ last_assistant_message: text });
    try {
      writeFileSync(`${path}.tmp`, Buffer.byteLength(json) <= 65536 ? json : "{}", { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    } catch { /* Removing the automation must not interrupt its live session. */ }
  };
  api.on("message_end", (event, context) => {
    if (closed || !isMainSession(context)) return;
    const message = event?.message;
    if (isRequest(message)) {
      if (requested) close(reply?.text);
      else requested = true;
    } else if (requested && provider === "omp" && message?.role === "assistant") {
      answer(message);
    }
  });
  // Pi recreates extensions for /new, /resume, /fork and /reload: the request belonged to an earlier instance.
  api.on("session_start", (event, context) => {
    if (!isMainSession(context)) return;
    if (provider === "omp" && globalThis[AUTOMATION_REPORT]) {
      ({ requested, closed, reply } = globalThis[AUTOMATION_REPORT]);
      delete globalThis[AUTOMATION_REPORT];
    }
    if (!closed && event?.reason !== undefined && event.reason !== "startup") close();
  });
  for (const name of ["session_switch", "session_branch", "session_fork"]) {
    api.on(name, (_event, context) => {
      if (!closed && requested && isMainSession(context)) close(reply?.text);
    });
  }
  if (provider === "omp") {
    // OMP 19.8.15 recreates extensions on /reload, possibly while the request awaits background work: the next instance takes over.
    // shortcut: a last background job cancelled in the few ms before the next instance starts leaves the report open until the next message, take over on any first event if reports go missing.
    api.on("session_shutdown", (event, context) => {
      if (event?.reason === "reload" && isMainSession(context)) globalThis[AUTOMATION_REPORT] = { requested, closed, reply };
    });
    api.on("agent_end", (event, context) => {
      if (closed || !requested || !isMainSession(context) || event.willContinue || event.isTerminal === false || event.awaitingAsyncWork) return;
      // An error may still be retried: wait for its replacement, a follow-up, or the run's exit.
      if (!reply?.error) close(reply?.text);
    });
    return;
  }
  // Pi's turn_end carries the persisted reply, after later-loaded extensions transformed (e.g. redacted) it at message_end.
  api.on("turn_end", (event, context) => {
    if (!closed && requested && isMainSession(context) && event?.message?.role === "assistant") answer(event.message);
  });
  // shortcut: Pi <0.80.4 lacks agent_settled and <1.1 cannot flag a late abort; revisit if older Pi releases need full reports.
  api.on("agent_settled", (event, context) => {
    if (closed || !requested || !isMainSession(context)) return;
    // Pi has retried and run queued follow-ups by now; a cancellation leaves no answer.
    close(event?.aborted === true ? undefined : reply?.text);
  });
}

const RUNNING_AGENTS = Symbol.for("soreno:running-agents");

/** Keeps the ids of OMP's running agents in `running`; returns the unsubscribe function. */
function watchSubagents(api, running, onChange) {
  // OMP 19.8.15: agents outlive the extension instance /reload replaces, so the next one takes over its ids.
  // shortcut: an agent ending in the few ms between both instances stays counted, revisit if OMP lists its running agents to extensions.
  for (const id of globalThis[RUNNING_AGENTS] ?? []) running.add(id);
  globalThis[RUNNING_AGENTS] = running;
  return api.events.on("task:subagent:lifecycle", (event) => {
    if (typeof event?.id !== "string" || !event.id) return;
    if (event.status === "started") running.add(event.id);
    else if (["completed", "failed", "aborted"].includes(event.status)) running.delete(event.id);
    else return;
    onChange?.();
  });
}

/**
 * Keeps an empty file at `path` while no background agent runs. OMP reports `done` even while a `/tan` agent,
 * or one the user prompted directly, still runs: the next scheduled run replaces a `done` session only with this file.
 * Shell jobs OMP does not wait for are ignored: a leftover server would block every later run.
 */
export function installQuietMarker(api, path) {
  // Never cleared: agents survive /new.
  const running = new Set();
  let started = false;
  const mark = () => {
    try {
      if (running.size > 0) rmSync(path, { force: true });
      else writeFileSync(path, "", { mode: 0o600 });
    } catch { /* The session directory may have been removed. */ }
  };
  api.on("session_start", (_event, context) => {
    if (started || !isMainSession(context)) return;
    started = true;
    if (typeof api.events?.on !== "function") return;
    watchSubagents(api, running, mark);
    mark();
  });
}

export function installBridge(api, config) {
  let context;
  let timer;
  let previous;
  let established = false;
  let rejected = false;
  let notified = false;
  const activeSubagents = new Set();
  let unsubscribeSubagents;
  let turn = null;
  // Question tool calls in progress, by toolCallId: the agent waits for the user.
  const pendingQuestions = new Set();
  // OMP replays the whole active history in agent_end, even when no model replied.
  let summarizedReply;
  // /reload recreates extensions, not the CLI run. A previously accepted /new
  // must not be compared again with the conversation originally resumed.
  try {
    if (statSync(config.metadataPath).size <= 64 * 1024) {
      const saved = JSON.parse(readFileSync(config.metadataPath, "utf8"));
      established = saved.version === 1 && saved.runId === config.runId
        && saved.provider === config.provider && saved.error === null
        && typeof saved.sessionId === "string" && typeof saved.sessionFile === "string";
      if (established && typeof saved.turn?.id === "string" && typeof saved.turn.message === "string") turn = saved.turn;
    }
  } catch { /* A new run has no sidecar yet. */ }

  function notify(error) {
    if (notified) return;
    notified = true;
    context?.ui?.notify(`Soreno : ${error}`, "error");
  }

  function hasWorkingSubagents() {
    if (config.provider === "omp") return activeSubagents.size > 0;
    // pi-subagents documents this snapshot for all running/queued children,
    // including workflow agents that do not emit public lifecycle events.
    try {
      const manager = globalThis[Symbol.for("pi-subagents:manager")];
      return typeof manager?.hasRunning === "function" && manager.hasRunning() === true;
    } catch {
      // An optional status integration must not invalidate the conversation link.
      return false;
    }
  }

  function stopObservingSubagents() {
    unsubscribeSubagents?.();
    unsubscribeSubagents = undefined;
    activeSubagents.clear();
  }

  function publish() {
    if (!context || rejected) return;
    let snapshot = {
      version: 1, runId: config.runId, provider: config.provider,
      sessionId: null, sessionFile: null, name: null, working: null, materialized: false, error: null, turn,
      awaiting: pendingQuestions.size > 0,
    };
    try {
      const manager = context.sessionManager;
      const sessionId = manager.getSessionId();
      const sessionFile = manager.getSessionFile();
      if (typeof sessionId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId)
        || typeof sessionFile !== "string" || sessionFile.length > 4096
        || sessionFile.includes("\0") || !isAbsolute(sessionFile)) {
        throw new Error("The active conversation does not provide a usable persistent reference.");
      }
      if (!established && config.expectedSessionId && sessionId !== config.expectedSessionId) {
        rejected = true;
        throw new Error("The open conversation does not match the requested one. Resume stopped.");
      }
      const name = manager.getSessionName();
      const materialized = existsSync(sessionFile);
      snapshot = {
        ...snapshot, sessionId, sessionFile,
        name: typeof name === "string" ? Array.from(name.split(/\r?\n/, 1)[0].replace(/[\x00-\x1f\x7f]/g, "").trim()).slice(0, 512).join("") || null : null,
        working: hasWorkingSubagents() || (typeof context.isIdle === "function" ? context.isIdle() === false : null),
        materialized,
      };
    } catch (error) {
      snapshot.error = error instanceof Error ? error.message : String(error);
      notify(snapshot.error);
    }
    try {
      const serialized = JSON.stringify(snapshot);
      if (serialized !== previous) {
        if (config.remote === true) {
          const frame = `\x1b]777;soreno;${config.runId};${Buffer.from(serialized).toString("base64")}\x07`;
          // OMP's TUI swallows what an extension writes to stdout: the frame goes to the terminal itself.
          if (process.env.SORENO_CONVERSATION_OUTPUT) appendFileSync(process.env.SORENO_CONVERSATION_OUTPUT, frame);
          else process.stdout.write(frame);
        }
        writeFileSync(`${config.metadataPath}.tmp`, serialized, { mode: 0o600 });
        renameSync(`${config.metadataPath}.tmp`, config.metadataPath);
        previous = serialized;
      }
      if (!snapshot.error) { established = true; notified = false; }
    } catch {
      // Retry on the next tick. Never write CLI history or let bridge I/O break it.
      notify("Cannot save the conversation link; resuming is not guaranteed.");
    }
    if (rejected) { clearInterval(timer); stopObservingSubagents(); context.shutdown(); }
  }

  // Bounded: Soreno reads at most 64 KiB of sidecar.
  function finishedTurn(messages) {
    // Only the loop's final reply counts; a trailing user/tool message means none.
    const last = Array.isArray(messages) ? messages.at(-1) : undefined;
    if (last?.role !== "assistant") return null;
    // OMP closes a paused run by replaying its reply: keep the turn Soreno may not have read yet.
    if (last === summarizedReply) return turn;
    const message = assistantText(last);
    if (Buffer.byteLength(JSON.stringify(message)) > 32 * 1024) return null;
    summarizedReply = last;
    return { id: randomUUID(), message };
  }

  function observe(nextContext, sessionChanged) {
    if (!isMainSession(nextContext)) return;
    context = nextContext;
    if (sessionChanged) pendingQuestions.clear();
    if (config.provider === "pi") context.ui?.setWorkingIndicator?.({ frames: ["•"] });
    if (config.provider === "omp" && !unsubscribeSubagents && typeof api.events?.on === "function") {
      unsubscribeSubagents = watchSubagents(api, activeSubagents);
    }
    publish();
    clearInterval(timer);
    if (!rejected) {
      // shortcut: APIs have no common rename event; sample the live manager every
      // 250 ms. A forced kill can lose that last interval, not acknowledged history.
      timer = setInterval(publish, 250);
      timer.unref?.();
    }
  }
  const observeSession = (_event, nextContext) => observe(nextContext, true);
  api.on("session_start", observeSession);
  // A rename keeps the session, and the question still awaiting its answer.
  if (config.provider === "pi") api.on("session_info_changed", (_event, nextContext) => observe(nextContext, false));
  api.on("session_switch", observeSession);
  api.on(config.provider === "pi" ? "session_fork" : "session_branch", observeSession);
  api.on("agent_start", (_event, nextContext) => {
    if (!isMainSession(nextContext)) return;
    turn = null;
    if (pendingQuestions.size > 0) { pendingQuestions.clear(); publish(); }
  });
  api.on("agent_end", (event, nextContext) => {
    if (!isMainSession(nextContext)) return;
    pendingQuestions.clear();
    // OMP also ends loops that continue on their own; one awaiting background work has answered the user (OMP 18.21.0).
    if (event?.awaitingAsyncWork === true || (event?.willContinue !== true && event?.isTerminal !== false)) turn = finishedTurn(event?.messages);
    publish();
  });
  api.on("tool_execution_start", (event, nextContext) => {
    if (!isMainSession(nextContext) || typeof event?.toolCallId !== "string" || !isQuestionTool(event.toolName)) return;
    pendingQuestions.add(event.toolCallId);
    publish();
  });
  api.on("tool_execution_end", (event, nextContext) => {
    if (!isMainSession(nextContext) || !pendingQuestions.delete(event?.toolCallId)) return;
    publish();
  });
  api.on("session_shutdown", (event, nextContext) => {
    if (!isMainSession(nextContext)) return;
    context = nextContext;
    pendingQuestions.clear();
    // On /reload, OMP unsubscribes this instance itself and its agents keep running.
    if (event?.reason !== "reload") stopObservingSubagents();
    publish();
    clearInterval(timer);
  });
  appendSystemPrompt(api, config.systemAppend);
}

export function appendSystemPrompt(api, text) {
  if (typeof text !== "string" || !text) return;
  // Unlike --append-system-prompt, this keeps OMP's APPEND_SYSTEM.md discovery working.
  api.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    // Pi providers such as pi-claude-bridge forward the structured options, not a forced prompt.
    if (options && typeof options.appendSystemPrompt === "string") {
      if (!options.appendSystemPrompt.includes(text)) {
        options.appendSystemPrompt = options.appendSystemPrompt
          ? `${options.appendSystemPrompt}\n\n${text}`
          : text;
      }
      return undefined;
    }
    // OMP passes separate blocks; merging them would defeat its prompt caching.
    if (Array.isArray(event.systemPrompt)) return { systemPrompt: [...event.systemPrompt, text] };
    return { systemPrompt: `${event.systemPrompt}\n\n${text}` };
  });
}

function isQuestionTool(name) {
  return typeof name === "string"
    && ["ask", "askuserquestion", "ask_user_question", "request_user_input"].includes(name.toLowerCase());
}
