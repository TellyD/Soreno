import { describe, expect, it } from "vitest";
import {
  applyAgentConversationRecord,
  initialAgentConversationState,
  type AgentConversationRecord,
} from "./agentConversation";

const apply = (
  records: AgentConversationRecord[],
  state = initialAgentConversationState,
) => records.reduce(applyAgentConversationRecord, state);

const update = (event: Record<string, unknown>): AgentConversationRecord => ({
  type: "message_update",
  message: { role: "assistant" },
  assistantMessageEvent: event,
});

const bashCall = {
  type: "toolCall",
  id: "call-1",
  name: "bash",
  arguments: { command: "npm test" },
};

describe("OMP conversation transcript", () => {
  it("streams delta updates, names a call once written and keeps its live progress", () => {
    const state = apply([
      { type: "agent_start" },
      { type: "message_start", message: { role: "assistant", content: [] } },
      update({ type: "text_start", contentIndex: 0 }),
      update({ type: "text_delta", contentIndex: 0, delta: "Je " }),
      update({ type: "text_delta", contentIndex: 0, delta: "lance." }),
      // Delta updates omit the partial message: the call is anonymous until its end.
      update({ type: "toolcall_start", contentIndex: 1 }),
      update({ type: "toolcall_end", contentIndex: 1, toolCall: bashCall }),
      {
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "bash",
        args: { command: "npm test" },
        intent: "Running the tests",
        receivedAt: 1_000,
      },
      {
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Je lance." }, bashCall],
        },
      },
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        result: { content: [{ type: "text", text: "ok\n" }] },
        isError: false,
        receivedAt: 3_500,
      },
    ]);
    expect(state.busy).toBe(true);
    expect(state.entries).toEqual([
      expect.objectContaining({
        role: "assistant",
        streaming: false,
        blocks: [
          { type: "text", text: "Je lance." },
          expect.objectContaining({
            id: "call-1",
            name: "bash",
            intent: "Running the tests",
            status: "done",
            output: "ok\n",
            durationMs: 2_500,
          }),
        ],
      }),
    ]);

    // OMP 18.13.2 names the call from its start.
    expect(
      apply([
        { type: "message_start", message: { role: "assistant", content: [] } },
        update({
          type: "toolcall_start",
          contentIndex: 0,
          block: { ...bashCall, arguments: {} },
        }),
      ]).entries[0],
    ).toMatchObject({ blocks: [{ id: "call-1", name: "bash" }] });

    // Before, a diff streamed while the arguments are written reaches the anonymous call.
    const started = apply([
      { type: "message_start", message: { role: "assistant", content: [] } },
      update({ type: "toolcall_start", contentIndex: 0 }),
    ]);
    const ignored = update({
      type: "toolcall_delta",
      contentIndex: 0,
      delta: "{",
    });
    expect(applyAgentConversationRecord(started, ignored)).toBe(started);
    const changes = [
      {
        path: "/p/a.ts",
        lines: [{ kind: "added", line: 1, text: "x" }],
      },
    ];
    const streamed = apply(
      [
        {
          type: "tool_stream_update",
          toolCallId: "edit-1",
          toolName: "edit",
          update: { path: "/p/a.ts", diff: "+1|x" },
        },
      ],
      started,
    );
    const closed = apply(
      [
        update({
          type: "toolcall_end",
          contentIndex: 0,
          toolCall: {
            type: "toolCall",
            id: "edit-1",
            name: "edit",
            arguments: {},
          },
        }),
      ],
      streamed,
    );
    for (const { entries } of [streamed, closed])
      expect(entries[0]).toMatchObject({
        blocks: [{ id: "edit-1", name: "edit", changes }],
      });
  });

  it("reads an edit's numbered diff and a read's plain lines", () => {
    const call = {
      type: "toolCall",
      id: "edit-1",
      name: "edit",
      arguments: {},
    };
    const state = apply([
      {
        type: "message_start",
        message: { role: "assistant", content: [call] },
      },
      {
        type: "tool_execution_end",
        toolCallId: "edit-1",
        result: {
          content: [{ type: "text", text: "[math.ts#C393]\n1:a\n2:b" }],
          details: {
            path: "/p/math.ts",
            diff: " 1|a\n-2|old\n+2|new\n ...\n 9|}",
            displayContent: { text: "a\nb" },
          },
        },
      },
    ]);
    const entry = state.entries[0];
    const tool = entry.role === "assistant" ? entry.blocks[0] : null;
    expect(tool).toMatchObject({
      status: "done",
      output: "a\nb",
      changes: [
        {
          path: "/p/math.ts",
          lines: [
            { kind: "context", line: 1, text: "a" },
            { kind: "removed", line: 2, text: "old" },
            { kind: "added", line: 2, text: "new" },
            { kind: "gap", line: null, text: "..." },
            { kind: "context", line: 9, text: "}" },
          ],
        },
      ],
    });
  });

  it("links an approval to its running call, times the call from the answer and clears requests once settled", () => {
    const running = apply([
      { type: "agent_start" },
      {
        type: "message_start",
        message: { role: "assistant", content: [bashCall] },
      },
      {
        type: "tool_execution_start",
        toolCallId: "call-1",
        args: { command: "npm test" },
        receivedAt: 1_000,
      },
      {
        type: "extension_ui_request",
        id: "ui-1",
        method: "select",
        title: "Allow tool: bash\nCommand: npm test",
        options: ["Approve", "Deny"],
      },
      {
        type: "extension_ui_request",
        id: "ui-2",
        method: "confirm",
        title: "Continue?",
        message: "Really?",
      },
    ]);
    expect(running.dialogs).toEqual([
      {
        kind: "approval",
        id: "ui-1",
        tool: "bash",
        detail: "Command: npm test",
        options: ["Approve", "Deny"],
        toolCallId: "call-1",
        nested: false,
      },
      { kind: "confirm", id: "ui-2", title: "Continue?", message: "Really?" },
    ]);

    const answered = apply(
      [
        { type: "soreno_dialog_answered", id: "ui-1", receivedAt: 9_000 },
        { type: "extension_ui_request", method: "cancel", targetId: "ui-2" },
        {
          type: "tool_execution_end",
          toolCallId: "call-1",
          result: { content: [] },
          receivedAt: 9_400,
        },
      ],
      running,
    );
    expect(answered.dialogs).toEqual([]);
    const entry = answered.entries[0];
    expect(entry.role === "assistant" && entry.blocks[0]).toMatchObject({
      durationMs: 400,
    });

    const settled = apply(
      [
        {
          type: "extension_ui_request",
          id: "ui-3",
          method: "input",
          title: "Name?",
        },
        { type: "session_settled" },
      ],
      answered,
    );
    expect(settled).toMatchObject({ busy: false, dialogs: [] });
  });

  it("links an approval to the call OMP names, or to the enclosing call of a nested one", () => {
    const call = (id: string, name: string) => ({
      type: "toolCall",
      id,
      name,
      arguments: {},
    });
    const state = apply([
      {
        type: "message_start",
        message: {
          role: "assistant",
          content: [
            call("call-1", "bash"),
            call("call-2", "bash"),
            call("eval-1", "eval"),
          ],
        },
      },
      ...["call-1", "call-2", "eval-1"].map((toolCallId) => ({
        type: "tool_execution_start",
        toolCallId,
        receivedAt: 1_000,
      })),
      {
        type: "extension_ui_request",
        id: "ui-1",
        method: "select",
        title: "Allow tool: bash\nCommand: a",
        options: ["Approve"],
        toolCallId: "call-1",
      },
      {
        type: "extension_ui_request",
        id: "ui-2",
        method: "select",
        title: "Allow tool: bash\nCommand: b",
        options: ["Approve"],
        toolCallId: "inner-1",
        parentToolCallId: "eval-1",
      },
    ]);
    expect(
      state.dialogs.map(
        (dialog) => dialog.kind === "approval" && dialog.toolCallId,
      ),
    ).toEqual(["call-1", "eval-1"]);

    // Answering a nested approval keeps the enclosing call's elapsed time.
    const ended = apply(
      [
        { type: "soreno_dialog_answered", id: "ui-2", receivedAt: 12_000 },
        {
          type: "tool_execution_end",
          toolCallId: "eval-1",
          result: { content: [] },
          receivedAt: 13_000,
        },
      ],
      state,
    );
    const entry = ended.entries[0];
    expect(entry.role === "assistant" && entry.blocks[2]).toMatchObject({
      id: "eval-1",
      durationMs: 12_000,
    });
  });

  it("reads every question of an ask request", () => {
    const state = apply([
      {
        type: "extension_ui_request",
        id: "ui-9",
        method: "ask",
        questions: [
          {
            id: "db",
            question: "Which database?",
            options: [{ label: "Postgres" }, { label: "SQLite" }],
            recommended: 1,
          },
          {
            id: "features",
            question: "Which features?",
            options: [{ label: "Auth", description: "Sign-in" }],
            multi: true,
          },
        ],
      },
    ]);
    expect(state.dialogs).toEqual([
      {
        kind: "ask",
        id: "ui-9",
        questions: [
          {
            id: "db",
            question: "Which database?",
            header: null,
            options: [
              { label: "Postgres", description: null },
              { label: "SQLite", description: null },
            ],
            multi: false,
            recommended: 1,
          },
          {
            id: "features",
            question: "Which features?",
            header: null,
            options: [{ label: "Auth", description: "Sign-in" }],
            multi: true,
            recommended: null,
          },
        ],
      },
    ]);
  });

  it("reads an ask form field's context and checked options from a select", () => {
    const state = apply([
      {
        type: "extension_ui_request",
        id: "ui-10",
        method: "select",
        title: "Context paragraph.\n\n- item\n\n(2 selected) Fruits",
        options: ["Apple", "Pear", "Other (type your own)", "✔ Done selecting"],
        initialIndex: 1,
        selectionMarker: "checkbox",
        checkedIndices: [0, 1],
        markableCount: 3,
      },
      {
        type: "extension_ui_request",
        id: "ui-11",
        method: "input",
        title: "Note\n",
      },
    ]);
    expect(state.dialogs[1]).toMatchObject({
      kind: "input",
      title: "Note",
      context: "",
    });
    expect(state.dialogs.slice(0, 1)).toEqual([
      {
        kind: "select",
        id: "ui-10",
        approval: false,
        title: "(2 selected) Fruits",
        context: "Context paragraph.\n\n- item",
        marker: "checkbox",
        options: [
          { label: "Apple", description: null, marked: true, checked: true },
          { label: "Pear", description: null, marked: true, checked: true },
          {
            label: "Other (type your own)",
            description: null,
            marked: true,
            checked: false,
          },
          {
            label: "✔ Done selecting",
            description: null,
            marked: false,
            checked: false,
          },
        ],
        initial: 1,
      },
    ]);
  });

  it("rebuilds the history without the messages OMP adds on the user's behalf", () => {
    const state = apply([
      {
        type: "response",
        command: "get_messages",
        success: true,
        data: {
          messages: [
            { role: "user", content: [{ type: "text", text: "Bonjour" }] },
            {
              role: "user",
              attribution: "agent",
              content: [{ type: "text", text: "<system-notice>…" }],
            },
            {
              role: "compactionSummary",
              method: "handoff",
              summary:
                "## Goal\n\nStrip the `<files>` block.\n\n## Next\n\n<files>\na.ts (Read)\n</files>",
              tokensBefore: 21000,
              tokensAfter: 18000,
            },
            {
              role: "compactionSummary",
              summary:
                "<context-window-rollover>\nContinue the task.\n</context-window-rollover>",
              tokensBefore: 50000,
            },
            {
              role: "assistant",
              content: [{ type: "text", text: "Salut" }],
              stopReason: "stop",
            },
          ],
        },
      },
    ]);
    expect(state.historyLoaded).toBe(true);
    expect(state.entries).toMatchObject([
      { role: "user", text: "Bonjour" },
      {
        role: "notice",
        notice: {
          kind: "compacted",
          method: "handoff",
          tokensBefore: 21000,
          tokensAfter: 18000,
          summary: "## Goal\n\nStrip the `<files>` block.\n\n## Next",
        },
      },
      {
        role: "notice",
        notice: { kind: "compacted", tokensBefore: 50000, summary: "" },
      },
      { role: "assistant", blocks: [{ type: "text", text: "Salut" }] },
    ]);
  });

  it("keeps the reply streaming while the history loads, so its next deltas still reach it", () => {
    const state = apply([
      { type: "message_start", message: { role: "user", content: "Bonjour" } },
      { type: "message_start", message: { role: "assistant", content: [] } },
      update({ type: "text_start", contentIndex: 0 }),
      update({ type: "text_delta", contentIndex: 0, delta: "Sa" }),
      {
        type: "response",
        command: "get_messages",
        success: true,
        data: { messages: [{ role: "user", content: "Bonjour" }] },
      },
      update({ type: "text_delta", contentIndex: 0, delta: "lut" }),
    ]);
    expect(state.entries).toMatchObject([
      { role: "user", text: "Bonjour" },
      {
        role: "assistant",
        streaming: true,
        blocks: [{ type: "text", text: "Salut" }],
      },
    ]);
    expect(new Set(state.entries.map(({ id }) => id)).size).toBe(2);
  });

  it("shows a skill command as the user typed it and a side question's steer as its own, live and from history", () => {
    const image = { type: "image", data: "aGk=", mimeType: "image/png" };
    const steer = {
      role: "custom",
      customType: "btw-inject",
      content: "Fix the build first.",
      display: true,
      attribution: "user",
    };
    const skill = (details: Record<string, unknown>) => ({
      role: "custom",
      customType: "skill-prompt",
      attribution: "user",
      display: true,
      content: [{ type: "text", text: "<skill>expanded body</skill>" }, image],
      details: { path: "/skills/review/SKILL.md", lineCount: 12, ...details },
    });
    const live = apply([
      {
        type: "message_start",
        message: skill({
          name: "review",
          args: "src",
          prompt: "/skill:review src",
        }),
      },
      {
        type: "message_start",
        message: {
          ...steer,
          content: [{ type: "text", text: steer.content }, image],
        },
      },
    ]);
    expect(live.entries).toMatchObject([
      {
        role: "user",
        text: "/skill:review src",
        images: [{ data: "aGk=", mimeType: "image/png" }],
      },
      {
        role: "btw",
        text: steer.content,
        images: [{ data: image.data, mimeType: image.mimeType }],
      },
    ]);
    const history = apply([
      {
        type: "response",
        command: "get_messages",
        success: true,
        data: {
          messages: [
            skill({ name: "review", args: "src" }),
            { ...skill({ name: "review" }), attribution: "agent" },
            { ...skill({}), customType: "custom-message", display: false },
            steer,
            { ...steer, display: false },
          ],
        },
      },
    ]);
    expect(history.entries).toMatchObject([
      { role: "user", text: "/skill:review src" },
      { role: "btw", text: "Fix the build first." },
    ]);
    expect(history.entries).toHaveLength(2);
  });

  it("shows another agent's message once, without cutting the reply it lands in", () => {
    const peer = (id: string, details: Record<string, unknown> = {}) => ({
      role: "custom",
      customType: "irc:incoming",
      content: "<irc>\nIncoming IRC message…",
      display: true,
      attribution: "agent",
      details: {
        id,
        from: "294801",
        message: "Le build est **vert**.",
        ...details,
      },
    });
    const labelled = peer("a", { fromLabel: "Mode inbox" });
    const live = apply([
      { type: "message_start", message: { role: "assistant", content: [] } },
      update({ type: "text_start", contentIndex: 0 }),
      update({ type: "text_delta", contentIndex: 0, delta: "Sa" }),
      { type: "irc_message", message: labelled },
      {
        type: "irc_message",
        message: { ...peer("r"), customType: "irc:relay" },
      },
      update({ type: "text_delta", contentIndex: 0, delta: "lut" }),
      { type: "message_start", message: labelled },
    ]);
    expect(live.entries).toMatchObject([
      {
        role: "peer",
        from: "Mode inbox",
        title: "Mode inbox",
        text: "Le build est **vert**.",
      },
      { role: "assistant", blocks: [{ type: "text", text: "Salut" }] },
    ]);
    expect(live.entries).toHaveLength(2);

    const history = apply([
      { type: "irc_message", message: labelled },
      {
        type: "response",
        command: "get_messages",
        success: true,
        data: {
          messages: [labelled, peer("b"), { ...peer("c"), display: false }],
        },
      },
    ]);
    expect(history.entries).toMatchObject([
      { role: "peer", from: "Mode inbox", title: "Mode inbox" },
      { role: "peer", from: "294801", title: "" },
    ]);
    expect(history.entries).toHaveLength(2);
  });

  it("shows what reaches the agent from its background tasks, its advisor and extensions", () => {
    const image = { type: "image", data: "aGk=", mimeType: "image/png" };
    const custom = (
      customType: string,
      content: unknown,
      details?: Record<string, unknown>,
    ) => ({
      role: "custom",
      customType,
      content,
      details,
      display: true,
      attribution: "agent",
    });
    const state = apply([
      { type: "message_start", message: { role: "assistant", content: [] } },
      update({ type: "text_start", contentIndex: 0 }),
      ...[
        custom(
          "async-result",
          [
            {
              type: "text",
              text: "<system-notice>\nBackground job bg_1 (npm test) has completed.\nResume your work using the result below.\n  Tests 12 passed\nWall time: 4 seconds\n\n</system-notice>",
            },
            image,
          ],
          {
            jobs: [
              {
                jobId: "bg_1",
                label: "npm test",
                status: "completed",
                durationMs: 4000,
              },
            ],
          },
        ),
        custom(
          "async-result",
          "<system-notice>\n2 background jobs have completed. Resume your work using the results below.\n\n── Job bg_2 (cargo test) ──\nerror\n── Job autre ──\nwarning\n\n── Job Relire (Relire) ──\nRien à signaler.\n\n</system-notice>",
          {
            jobs: [
              {
                jobId: "bg_2",
                label: "cargo test",
                intent: "Tester le backend",
                status: "failed",
                exitCode: 101,
              },
              { jobId: "Relire", label: "Relire" },
            ],
          },
        ),
        custom(
          "async-result",
          "<system-notice>\nBackground job bg_0 has completed.\nResume your work using the result below.\nBuild terminé.\n</system-notice>",
          {
            jobId: "bg_0",
            label: "npm run build",
            type: "bash",
            durationMs: 7,
          },
        ),
        custom(
          "launch-completion",
          "Supervised process dev exited with exit code 143.",
          {
            daemons: [
              {
                key: "dev",
                state: "exited",
                exitCode: 143,
                startedAt: 1000,
                exitedAt: 3000,
              },
            ],
          },
        ),
        custom(
          "async-notify",
          "<system-notice>\nBackground job bg_3 (npm run dev) is still running. Its output matched /ready|listening/:\nready\nlistening\n… plus 4 not shown; read proc://bg_3 for the output.\n</system-notice>",
          {
            reports: [
              { id: "bg_3", lines: ["ready", "listening"], omitted: 4 },
            ],
          },
        ),
        custom("advisor", "<advisory>…</advisory>", {
          notes: [{ note: "Vérifie le cache.", severity: "concern" }],
        }),
        custom("my-extension", "Déploiement prêt."),
      ].map((message) => ({ type: "message_start", message })),
      update({ type: "text_delta", contentIndex: 0, delta: "Suite" }),
    ]);
    expect(state.entries).toMatchObject([
      {
        role: "background",
        tasks: [
          {
            name: "npm test",
            outcome: "completed",
            durationMs: 4000,
            output: "  Tests 12 passed\nWall time: 4 seconds",
          },
        ],
        images: [{ data: "aGk=", mimeType: "image/png" }],
      },
      {
        role: "background",
        tasks: [
          {
            name: "Tester le backend",
            outcome: "failed",
            exitCode: 101,
            output: "error\n── Job autre ──\nwarning",
          },
          {
            name: "Relire",
            outcome: "completed",
            durationMs: null,
            output: "Rien à signaler.",
          },
        ],
      },
      {
        role: "background",
        tasks: [
          {
            name: "npm run build",
            outcome: "completed",
            durationMs: 7,
            output: "Build terminé.",
          },
        ],
      },
      {
        role: "background",
        tasks: [
          {
            name: "dev",
            outcome: "failed",
            exitCode: 143,
            durationMs: 2000,
            output: "Supervised process dev exited with exit code 143.",
          },
        ],
      },
      {
        role: "background",
        tasks: [
          {
            name: "bg_3",
            outcome: "output",
            output:
              "Background job bg_3 (npm run dev) is still running. Its output matched /ready|listening/:\nready\nlistening\n… plus 4 not shown; read proc://bg_3 for the output.",
          },
        ],
      },
      {
        role: "peer",
        from: "advisor",
        text: "**concern** — Vérifie le cache.",
      },
      {
        role: "peer",
        from: "my-extension",
        title: "",
        text: "Déploiement prêt.",
      },
      { role: "assistant", blocks: [{ type: "text", text: "Suite" }] },
    ]);
  });

  it("keeps the images a tool returns, live and from history", () => {
    const content = [
      { type: "text", text: "(1 image)" },
      { type: "image", data: "aGk=", mimeType: "image/webp" },
      {
        type: "video",
        videoId: "v1",
        sourcePath: "/clip.mp4",
        mimeType: "video/mp4",
        preview: { type: "image", data: "aG8=", mimeType: "image/png" },
      },
      { type: "video", videoId: "v2", sourcePath: "/b.mp4" },
    ];
    const call = { type: "toolCall", id: "c1", name: "eval", arguments: {} };
    const tool = {
      type: "tool",
      output: "(1 image)",
      images: [
        { data: "aGk=", mimeType: "image/webp" },
        { data: "aG8=", mimeType: "image/png" },
      ],
    };
    const assistant = {
      role: "assistant",
      content: [call],
      stopReason: "toolUse",
    };
    const live = apply([
      { type: "message_start", message: { role: "assistant", content: [] } },
      update({ type: "toolcall_start", contentIndex: 0, block: call }),
      {
        type: "tool_execution_end",
        toolCallId: "c1",
        toolName: "eval",
        result: { content },
      },
      { type: "message_end", message: assistant },
    ]);
    expect(live.entries).toMatchObject([{ blocks: [tool] }]);
    const history = apply([
      {
        type: "response",
        command: "get_messages",
        success: true,
        data: {
          messages: [
            assistant,
            { role: "toolResult", toolCallId: "c1", toolName: "eval", content },
          ],
        },
      },
    ]);
    expect(history.entries).toMatchObject([{ blocks: [tool] }]);
  });

  it("shows a local command's output as plain text and follows the model it switched to", () => {
    const state = apply([
      { type: "command_output", text: "\u001b[1mModel\u001b[22m set." },
      {
        type: "config_update",
        model: {
          provider: "openai-codex",
          id: "gpt-5.6",
          name: "GPT-5.6",
          input: ["text", "image"],
        },
      },
      { type: "thinking_level_changed", thinkingLevel: "high" },
    ]);
    expect(state.entries).toMatchObject([
      { role: "notice", notice: { kind: "output", message: "Model set." } },
    ]);
    expect(state.model).toEqual({
      provider: "openai-codex",
      id: "gpt-5.6",
      name: "GPT-5.6",
      images: true,
    });
    expect(state.thinkingLevel).toBe("high");

    // Before OMP 19.9.0, only `/modelpreset`'s output reports the model preset.
    const presets = [
      [{ text: 'Switched to preset "Opus" (anthropic/opus · high)' }, "Opus"],
      [{ text: 'Preset "Astra" not applied: no credentials' }, "Opus"],
      [
        {
          text: 'Session is on preset "Astra", but the model was not switched',
        },
        "Astra",
      ],
      [{ command: "new_session" }, "Astra"],
      [{ text: "Left model preset; on config roles (anthropic/opus)" }, null],
      [{ text: 'Switched to preset "Opus" (anthropic/opus)' }, "Opus"],
      [{ command: "switch_session" }, undefined],
    ] as const;
    let presetState = initialAgentConversationState;
    for (const [step, preset] of presets) {
      presetState = applyAgentConversationRecord(
        presetState,
        "text" in step
          ? { type: "command_output", text: step.text }
          : {
              type: "response",
              command: step.command,
              success: true,
              data: {},
            },
      );
      expect(presetState.modelPreset).toBe(preset);
    }

    // OMP 19.9.0 reports it in its state, with where it compacts.
    const reported = (data: Record<string, unknown>) =>
      apply([{ type: "response", command: "get_state", success: true, data }], {
        ...initialAgentConversationState,
        modelPreset: "Opus",
      });
    expect(
      reported({
        modelPresets: { names: ["Astra", "Opus"], active: "Astra" },
        compactionBoundaries: {
          thresholdPercent: 85,
          speculationPercent: null,
        },
      }),
    ).toMatchObject({
      modelPreset: "Astra",
      modelPresets: ["Astra", "Opus"],
      compactionPercent: 85,
    });
    expect(
      reported({
        modelPresets: { names: ["Opus"], active: null },
        compactionBoundaries: null,
      }),
    ).toMatchObject({ modelPreset: null, compactionPercent: null });
    expect(reported({})).toMatchObject({
      modelPreset: "Opus",
      modelPresets: null,
      compactionPercent: null,
    });

    // OMP 19.1.0 resolves `auto` per turn: the chosen level is the one to show and offer.
    const auto = apply(
      [
        {
          type: "thinking_level_changed",
          thinkingLevel: "high",
          configured: "auto",
        },
      ],
      state,
    );
    expect(auto.thinkingLevel).toBe("auto");
    const reloaded = apply([
      {
        type: "response",
        command: "get_state",
        success: true,
        data: {
          thinkingLevel: "high",
          configuredThinkingLevel: "auto",
          thinkingLevels: ["off", "auto", "low", "high"],
        },
      },
    ]);
    expect(reloaded).toMatchObject({
      thinkingLevel: "auto",
      thinkingAuto: true,
    });
  });
  it("shows OMP's changelog as Markdown, apart from other command output", () => {
    const changelog = "## [18.12.1] - 2026-10-17\n\n### Fixed\n\n- Fixed `x`";
    expect(
      apply([
        { type: "command_output", text: changelog },
        { type: "command_output", text: "No changelog entries found." },
      ]).entries,
    ).toMatchObject([
      { notice: { kind: "changelog", markdown: changelog } },
      { notice: { kind: "output", message: "No changelog entries found." } },
    ]);
  });
  it("offers every installed command but only the builtins that fit the chat", () => {
    const state = apply([
      {
        type: "available_commands_update",
        commands: [
          { name: "switch", source: "builtin" },
          { name: "compact", source: "builtin" },
          { name: "plan", source: "builtin" },
          { name: "skill:review", source: "skill" },
          { name: "ponytail", source: "extension" },
          { name: "green", source: "custom" },
          { name: "init", source: "file" },
        ],
      },
    ]);
    expect(state.commands.map(({ name }) => name)).toEqual([
      "goal",
      "btw",
      "compact",
      "plan",
      "skill:review",
      "ponytail",
      "green",
      "init",
    ]);
  });
  it("distinguishes forced Fast and attached advisors from settings, and clears plan mode on switch", () => {
    const active = apply([
      {
        type: "response",
        command: "get_state",
        success: true,
        data: {
          planModeEnabled: true,
          computerActive: true,
          extendedContextEnabled: true,
          loop: { state: "running", limit: { kind: "count" } },
          fastModeActive: true,
          fastModeSupported: false,
          advisorEnabled: true,
          advisors: [
            {
              name: "a",
              status: "quota_exhausted",
              model: { provider: "p", id: "m" },
            },
            { name: "b", status: "paused" },
          ],
        },
      },
    ]);
    expect(active).toMatchObject({
      planMode: true,
      computerActive: true,
      extendedContext: true,
      loop: "running",
      fastMode: "always",
      advisors: [
        {
          name: "a",
          status: "quota_exhausted",
          model: { provider: "p", id: "m" },
        },
        { name: "b", status: "paused", model: null },
      ],
    });
    const paused = apply(
      [{ type: "loop_updated", loop: { state: "paused" } }],
      active,
    );
    expect(paused.loop).toBe("paused");
    expect(
      apply([{ type: "loop_updated", loop: null }], paused).loop,
    ).toBeNull();
    // The composer outlives the process, but none of its modes does.
    expect(
      apply([{ type: "soreno_exited", exitCode: 0 }], active),
    ).toMatchObject({
      planMode: false,
      computerActive: false,
      extendedContext: false,
      loop: null,
      fastMode: null,
      advisors: null,
    });
    const switched = apply(
      [{ type: "response", command: "switch_session", success: true }],
      active,
    );
    expect(switched.planMode).toBe(false);
    expect(
      apply(
        [
          {
            type: "response",
            command: "get_state",
            success: true,
            data: { fastModeEnabled: true, fastModeActive: false },
          },
        ],
        switched,
      ),
    ).toMatchObject({
      fastMode: null,
      advisors: null,
      extendedContext: false,
      computerActive: false,
    });
  });
  it("follows OMP's goal until it is completed or dropped", () => {
    const goal = { objective: "Ship v2", status: "active" };
    const active = apply([{ type: "goal_updated", goal }]);
    expect(active.goal).toEqual(goal);
    expect(
      apply(
        [{ type: "goal_updated", goal: { ...goal, status: "complete" } }],
        active,
      ).goal,
    ).toBeNull();
    const paused = apply(
      [
        {
          type: "response",
          command: "get_state",
          success: true,
          data: {
            goal: {
              enabled: false,
              mode: "active",
              goal: { ...goal, status: "paused" },
            },
          },
        },
      ],
      active,
    );
    expect(paused.goal).toEqual({ ...goal, status: "paused" });
    const dropped = apply(
      [
        {
          type: "response",
          command: "goal",
          success: true,
          data: { goal: null },
        },
      ],
      paused,
    );
    expect(dropped.goal).toBeNull();
  });
  it("streams a side question outside the transcript, then its follow-ups in the same topic", () => {
    const asked = {
      id: "b1",
      question: "Capitale ?",
      answer: "",
      status: "running",
      createdAt: 1,
      updatedAt: 1,
    };
    const answered = apply([
      { type: "btw_record", record: asked },
      { type: "btw_delta", recordId: "b1", delta: "Pa" },
      // OMP's answer to the request comes after its first record and must not reset the deltas.
      {
        type: "response",
        command: "btw",
        success: true,
        data: { record: asked },
      },
      { type: "btw_delta", recordId: "b1", delta: "ris" },
    ]);
    expect(answered.entries).toEqual([]);
    expect(answered.btwView).toEqual({ topic: "b1" });
    expect(answered.btw[0].turns).toEqual([
      {
        question: "Capitale ?",
        answer: "Paris",
        status: "running",
        error: null,
      },
    ]);
    const cancelled = apply(
      [
        {
          type: "btw_record",
          record: { ...asked, answer: "Paris", status: "cancelled" },
        },
        { type: "btw_delta", recordId: "b1", delta: " !" },
        // The end of a topic left with its conversation never shows.
        {
          type: "btw_record",
          record: { ...asked, id: "old", status: "cancelled" },
        },
      ],
      answered,
    );
    expect(cancelled.btw.map(({ id }) => id)).toEqual(["b1"]);
    expect(cancelled.btw[0].turns[0]).toMatchObject({
      answer: "Paris",
      status: "cancelled",
    });
    const followUp = apply(
      [
        { type: "soreno_btw_view", view: null },
        {
          type: "btw_record",
          record: {
            ...asked,
            answer: "Paris",
            status: "cancelled",
            followUps: [
              { question: "Et Lyon ?", answer: "", status: "running" },
            ],
          },
        },
        { type: "btw_delta", recordId: "b1", delta: "Non." },
        { type: "soreno_exited", exitCode: 1 },
      ],
      cancelled,
    );
    expect(followUp.btwView).toEqual({ topic: "b1" });
    expect(
      followUp.btw[0].turns.map(({ answer, status }) => [answer, status]),
    ).toEqual([
      ["Paris", "cancelled"],
      ["Non.", "interrupted"],
    ]);
    // OMP names a draft only in the record that ends its turn, then resends the raw answer.
    const drafted = {
      ...asked,
      answer: "Oui.\n<inject>Corrige le build.</inject>",
      status: "complete",
    };
    const suggested = apply(
      [{ type: "btw_record", record: drafted, inject: "Corrige le build." }],
      apply([{ type: "btw_record", record: asked }]),
    );
    const kept = { answer: "Oui.\n", inject: "Corrige le build." };
    expect(suggested.btw[0].turns[0]).toMatchObject(kept);
    // The last tag is the draft, in either form.
    for (const [answer, shown] of [
      ["Oui.\n<inject/>", "Oui.\n"],
      ["<inject />\nOui.", "\nOui."],
      ["`<inject>x</inject>` cité.\n<inject/>", "`<inject>x</inject>` cité.\n"],
      ["`<inject/>` cité.\n<inject>x</inject>", "`<inject/>` cité.\n"],
    ])
      expect(
        apply(
          [
            {
              type: "btw_record",
              record: { ...drafted, answer },
              inject: "Capitale ?",
            },
          ],
          suggested,
        ).btw[0].turns[0],
      ).toMatchObject({ answer: shown, inject: "Capitale ?", raw: answer });
    const next = { question: "Et Lyon ?", answer: "", status: "running" };
    const continued = apply(
      [{ type: "btw_record", record: { ...drafted, followUps: [next] } }],
      suggested,
    );
    expect(continued.btw[0].turns[0]).toMatchObject(kept);
    expect(continued.btw[0].turns[1].inject).toBeUndefined();
    const history = (record: object) =>
      apply(
        [
          {
            type: "response",
            command: "get_btw_history",
            success: true,
            data: { records: [record] },
          },
        ],
        continued,
      ).btw[0].turns[0];
    expect(history(drafted)).toMatchObject(kept);
    // A changed answer, block or status, or a draft OMP never confirmed, keeps its raw text.
    for (const changed of [
      { ...drafted, answer: "Non.\n<inject>x</inject>" },
      { ...drafted, answer: "Oui.\n<inject>Autre chose.</inject>" },
      { ...drafted, answer: "Oui.\n" },
      { ...drafted, status: "running" },
      { ...drafted, status: "error" },
    ])
      expect(history(changed)).toEqual({
        question: "Capitale ?",
        answer: changed.answer,
        status: changed.status,
        error: null,
      });
    expect(
      apply([{ type: "btw_record", record: drafted }], cancelled).btw[0]
        .turns[0].answer,
    ).toBe(drafted.answer);
    // Another conversation's history does not inherit it.
    const switched = apply(
      [
        { type: "response", command: "new_session", success: true, data: {} },
        {
          type: "response",
          command: "get_btw_history",
          success: true,
          data: { records: [drafted] },
        },
      ],
      continued,
    );
    expect(switched.btw[0].turns[0].answer).toBe(drafted.answer);
  });
  it("finds a running side question in OMP's history, and forgets them with the conversation", () => {
    const record = (id: string, status: string, createdAt: number) => ({
      id,
      question: id,
      answer: "",
      status,
      createdAt,
    });
    const loaded = apply([
      {
        type: "response",
        command: "get_btw_history",
        success: true,
        data: {
          records: [record("live", "running", 2), record("tui", "complete", 1)],
        },
      },
    ]);
    expect(loaded.btw.map(({ id }) => id)).toEqual(["live", "tui"]);
    expect(loaded.btwView).toEqual({ topic: "live" });
    // An OMP without side questions refuses the request silently.
    expect(
      apply([
        {
          type: "response",
          command: "get_btw_history",
          success: false,
          error: "Unknown",
        },
      ]),
    ).toEqual(initialAgentConversationState);
    const replaced = apply(
      [{ type: "response", command: "new_session", success: true, data: {} }],
      loaded,
    );
    expect([replaced.btw, replaced.btwView]).toEqual([[], null]);
  });
  it("follows the agents a task call starts, and stops them with the process", () => {
    const state = apply([
      {
        type: "subagent_lifecycle",
        payload: {
          id: "Reader",
          agent: "reviewer",
          index: 1,
          status: "started",
          parentToolCallId: "task-1",
        },
      },
      {
        type: "subagent_lifecycle",
        payload: { id: "Counter", index: 0, status: "started" },
      },
      {
        type: "subagent_progress",
        payload: {
          parentToolCallId: "task-1",
          progress: {
            id: "Reader",
            status: "running",
            description: "Read a.txt",
            resolvedModel: "openai-codex/gpt-6.3-astra:high",
            resolvedModelIdentity: "openai-codex/gpt-6.3-astra",
            resolvedThinkingLevel: "high",
            lastIntent: "Reading a.txt",
            toolCount: 1,
            tokens: 5_709,
            durationMs: 2_690,
          },
        },
      },
      // A retry fallback moved it to a model without a level.
      {
        type: "subagent_progress",
        payload: {
          parentToolCallId: "task-1",
          progress: {
            id: "Reader",
            status: "running",
            resolvedModel: "anthropic/claude-opus-5-6",
            resolvedModelIdentity: "anthropic/claude-opus-5-6",
          },
        },
      },
      {
        type: "subagent_lifecycle",
        payload: { id: "Counter", status: "completed" },
      },
      // An extension refused the new conversation: the session and its agents remain.
      {
        type: "response",
        command: "new_session",
        success: true,
        data: { cancelled: true },
      },
      { type: "soreno_exited", exitCode: 0, stderr: "" },
    ]);
    expect(state.subagents).toEqual([
      {
        id: "Counter",
        agent: null,
        model: null,
        thinkingLevel: null,
        index: 0,
        description: null,
        status: "completed",
        activity: null,
        toolCount: 0,
        tokens: 0,
        durationMs: null,
        parentToolCallId: null,
      },
      {
        id: "Reader",
        agent: "reviewer",
        model: "claude-opus-5-6",
        thinkingLevel: null,
        index: 1,
        description: "Read a.txt",
        status: "aborted",
        activity: "Reading a.txt",
        toolCount: 1,
        tokens: 5_709,
        durationMs: 2_690,
        parentToolCallId: "task-1",
      },
    ]);
    expect(
      apply([
        {
          type: "subagent_lifecycle",
          payload: { id: "Odd", status: "__proto__" },
        },
      ]).subagents[0].status,
    ).toBe("running");
    expect(
      apply([
        {
          type: "subagent_lifecycle",
          payload: { id: "Counter", index: 0, status: "started" },
        },
        {
          type: "response",
          command: "switch_session",
          success: true,
          data: { cancelled: false },
        },
      ]).subagents,
    ).toEqual([]);
    const crashed = apply([
      { type: "agent_start" },
      { type: "message_start", message: { role: "assistant", content: [] } },
      update({ type: "toolcall_end", contentIndex: 0, toolCall: bashCall }),
      update({
        type: "toolcall_end",
        contentIndex: 1,
        toolCall: { ...bashCall, id: "call-2" },
      }),
      { type: "tool_execution_start", toolCallId: "call-1", receivedAt: 1_000 },
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        result: { content: [{ type: "text", text: "ok\n" }] },
        receivedAt: 2_000,
      },
      { type: "tool_execution_start", toolCallId: "call-2", receivedAt: 2_000 },
      { type: "soreno_exited", exitCode: null, stderr: "" },
    ]);
    expect(
      crashed.entries.flatMap((entry) =>
        entry.role === "assistant"
          ? entry.blocks.map((block) => block.type === "tool" && block.status)
          : [],
      ),
    ).toEqual(["done", "error"]);
  });

  it("follows a compaction from OMP's state and events", () => {
    const state = (isCompacting: boolean): AgentConversationRecord => ({
      type: "response",
      command: "get_state",
      success: true,
      data: { isCompacting },
    });
    const manual = apply([state(true)]);
    expect(manual.compacting).toBe(true);
    expect(apply([state(false)], manual).compacting).toBe(false);
    const automatic = apply([{ type: "auto_compaction_start" }]);
    expect(automatic.compacting).toBe(true);
    expect(
      apply([{ type: "auto_compaction_end", aborted: true }], automatic)
        .compacting,
    ).toBe(false);
    expect(
      apply(
        [{ type: "auto_compaction_end", aborted: false, skipped: true }],
        automatic,
      ),
    ).toMatchObject({ compacting: false, entries: [] });
    // A method that leaves it to the next one is not a failure; one that broke is.
    const smolscan =
      "Auto-smolscan could not free enough context; trying the next method.";
    const broken = "Auto-compaction failed: provider error";
    expect(
      apply(
        [
          {
            type: "auto_compaction_end",
            aborted: false,
            skipped: true,
            errorMessage: smolscan,
          },
          {
            type: "auto_compaction_end",
            aborted: false,
            errorMessage: broken,
          },
        ],
        automatic,
      ),
    ).toMatchObject({
      compacting: false,
      entries: [
        { notice: { kind: "info", message: smolscan } },
        { notice: { kind: "error", message: broken } },
      ],
    });
    // OMP 18.13.3 also announces a manual one; its text still brings the result.
    const compact = apply([{ type: "manual_compaction_start" }]);
    expect(compact.compacting).toBe(true);
    expect(
      apply(
        [{ type: "manual_compaction_end", aborted: false, skipped: true }],
        compact,
      ),
    ).toMatchObject({ compacting: false, entries: [] });

    // `/compact` ends with its text only; both paths leave the same marker.
    const notices = apply([
      {
        type: "command_output",
        text: "Compaction complete. Tokens: 21000 -> 18000 (saved 3000).",
      },
      { type: "command_output", text: "Compaction failed: provider error" },
      // OMP 19.9.1 names the method instead.
      {
        type: "manual_compaction_end",
        aborted: false,
        result: { summary: "## Goal", tokensBefore: 43509 },
      },
      {
        type: "command_output",
        text: "Handed off. Tokens: 42952 -> 31137 (saved 11815).",
      },
      {
        type: "message_start",
        message: {
          role: "custom",
          customType: "idle-compaction-marker",
          content: "Shaken · 60 tokens freed",
          display: true,
          details: {
            method: "shake",
            trigger: "shake",
            tokensBefore: 42952,
            tokensFreed: 60,
          },
          attribution: "agent",
        },
      },
      { type: "command_output", text: "Shaken." },
      {
        type: "command_output",
        text: "Session renamed to Bench. Tokens: 90000 -> 30000.",
      },
      // An automatic compaction reports only the count before; the context usage that follows is the one after.
      {
        type: "auto_compaction_end",
        action: "context-full",
        result: { summary: "## Next", tokensBefore: 90000 },
      },
      {
        type: "response",
        command: "get_session_stats",
        success: true,
        data: { contextUsage: { tokens: 20000 } },
      },
      {
        type: "auto_compaction_end",
        action: "remote",
        result: {
          summary: "Remote compaction preserved provider history.",
          tokensBefore: 80000,
        },
      },
      { type: "message_start", message: { role: "user", content: "Suite" } },
      {
        type: "response",
        command: "get_session_stats",
        success: true,
        data: { contextUsage: { tokens: 30000 } },
      },
    ]).entries;
    expect(notices).toMatchObject([
      {
        notice: { kind: "compacted", tokensBefore: 21000, tokensAfter: 18000 },
      },
      {
        notice: {
          kind: "output",
          message: "Compaction failed: provider error",
        },
      },
      {
        notice: {
          method: "handoff",
          tokensBefore: 42952,
          tokensAfter: 31137,
          summary: "## Goal",
        },
      },
      // The summary went to the compaction it came with.
      { notice: { method: "shake", tokensBefore: null, summary: "" } },
      {
        notice: {
          kind: "output",
          message: "Session renamed to Bench. Tokens: 90000 -> 30000.",
        },
      },
      {
        notice: {
          method: "soft",
          tokensBefore: 90000,
          tokensAfter: 20000,
          summary: "## Next",
        },
      },
      {
        notice: {
          method: "remote",
          tokensBefore: 80000,
          tokensAfter: null,
          summary: "",
        },
      },
      { role: "user", text: "Suite" },
    ]);
  });

  it("tells when only background jobs keep the session busy, until a turn or the end", () => {
    const state = (data: Record<string, unknown>): AgentConversationRecord => ({
      type: "response",
      command: "get_state",
      success: true,
      data,
    });
    const jobs = { isSettled: false, hasPendingAsyncWork: true };
    const streaming = apply([state({ ...jobs, isStreaming: true })]);
    expect(streaming).toMatchObject({ busy: true, background: false });
    const waiting = apply([state({ ...jobs, isStreaming: false })]);
    expect(waiting).toMatchObject({ busy: true, background: true });
    // A job result wakes the agent: Stop is for its turn again.
    expect(apply([{ type: "agent_start" }], waiting).background).toBe(false);
    expect(apply([{ type: "session_settled" }], waiting)).toMatchObject({
      busy: false,
      background: false,
    });
    const yielded = apply([
      { type: "agent_start" },
      { type: "agent_end", awaitingAsyncWork: true },
    ]);
    expect(yielded).toMatchObject({ busy: true, background: true });
    // A compaction is Stop's target, not the jobs.
    expect(
      apply([state({ ...jobs, isStreaming: false, isCompacting: true })]),
    ).toMatchObject({ compacting: true, background: false });
    expect(apply([{ type: "compaction_start" }], waiting)).toMatchObject({
      compacting: true,
      background: false,
    });
  });

  it("keeps each queued message's queue and marks the ones already steered into the reply", () => {
    const { queued } = apply([
      {
        type: "queue_update",
        steering: ["sent", "waiting"],
        followUp: ["later"],
        liveSteered: 1,
      },
    ]);
    expect(queued).toEqual([
      { text: "sent", queue: "steering", live: true },
      { text: "waiting", queue: "steering", live: false },
      { text: "later", queue: "followUp", live: false },
    ]);
  });

  it("follows OMP's todo list from its state and its todo tool, until OMP clears it", () => {
    const loaded = apply([
      {
        type: "response",
        command: "get_state",
        success: true,
        data: {
          todoPhases: [
            { name: "Empty", tasks: [] },
            {
              name: "Fix",
              tasks: [
                { content: "Read the code", status: "completed" },
                { content: "Patch", status: "in_progress" },
                { content: "Mystery", status: "unknown" },
                { content: "Hostile", status: "__proto__" },
              ],
            },
          ],
        },
      },
    ]);
    expect(loaded.todos).toEqual([
      {
        name: "Fix",
        tasks: [
          { content: "Read the code", status: "completed" },
          { content: "Patch", status: "in_progress" },
          { content: "Mystery", status: "pending" },
          { content: "Hostile", status: "pending" },
        ],
      },
    ]);

    const updated = apply(
      [
        {
          type: "tool_execution_end",
          toolCallId: "read-1",
          toolName: "read",
          result: { details: { phases: [] } },
        },
        {
          type: "tool_execution_end",
          toolCallId: "todo-1",
          toolName: "todo",
          result: {
            details: {
              phases: [
                {
                  name: "Fix",
                  tasks: [{ content: "Patch", status: "completed" }],
                },
              ],
            },
          },
        },
      ],
      loaded,
    );
    expect(updated.todos).toEqual([
      { name: "Fix", tasks: [{ content: "Patch", status: "completed" }] },
    ]);
    // OMP 19.8.7: a subagent or an eval cell changed the list, outside the `todo` tool.
    const phases = [
      { name: "Fix", tasks: [{ content: "Ship", status: "in_progress" }] },
    ];
    expect(apply([{ type: "todo_updated", phases }], updated).todos).toEqual(
      phases,
    );
    expect(apply([{ type: "todo_auto_clear" }], updated).todos).toEqual([]);
  });
});
