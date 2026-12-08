// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  agentConversationFormData,
  agentConversationFormError,
  agentConversationFormInputs,
  agentConversationFormValue,
  parseAgentConversationForm,
  type AgentConversationFormInput,
} from "./agentConversationForm";

// The `form` request OMP 19.1.0 sent for a short `ask` call.
const PROBE = `<form>
  <label><input type="checkbox" name="agree"> Agree</label>
  <fieldset>
    <legend>Color</legend>
    <label><input type="radio" name="color" value="red" checked> Red</label>
    <label><input type="radio" name="color" value="blue"> Blue</label>
  </fieldset>
  <label>Note <input type="text" name="note" required></label>
  <label>Count <input type="number" name="count" min="1" max="5"></label>
</form>`;

describe("agentConversationForm", () => {
  it("submits defaults, then the user's answers as OMP reads them", () => {
    const form = parseAgentConversationForm(PROBE);
    expect(
      form.fields.map(({ name, question, kind }) => ({ name, question, kind })),
    ).toEqual([
      { name: "agree", question: "Agree", kind: "choice" },
      { name: "color", question: "Color", kind: "choice" },
      { name: "note", question: "Note", kind: "text" },
      { name: "count", question: "Count", kind: "text" },
    ]);
    const defaults = agentConversationFormInputs(form);
    expect({ ...agentConversationFormData(form, defaults) }).toEqual({
      color: "red",
      note: "",
      count: "",
    });
    expect(
      form.fields.map((field, index) =>
        agentConversationFormError(
          field,
          agentConversationFormValue(field, defaults[index]),
        ),
      ),
    ).toEqual([undefined, undefined, { kind: "required" }, undefined]);

    const answered: AgentConversationFormInput[] = [
      { checked: [0], other: "" },
      // Typing an "Other" answer clears the radio.
      { checked: [], other: " pink " },
      "hello",
      "3",
    ];
    expect({ ...agentConversationFormData(form, answered) }).toEqual({
      agree: "on",
      color: "pink",
      note: "hello",
      count: 3,
    });
  });

  it("keeps choices to the values OMP accepts", () => {
    const form = parseAgentConversationForm(`<form>
      <p>Which fruits?</p>
      <label><input type="checkbox" name="fruit" value="apple" checked> Apple</label>
      <label><input type="checkbox" name="fruit" value="pear" disabled> Pear</label>
      <label><input type="checkbox" name="solo" value="yes"> Only one</label>
      <select name="size"><option disabled>XS</option><option value="m">M</option></select>
      <select name="tags" multiple><option>a</option><option>b</option></select>
      <label><input type="radio" name="pick" value="x"> X</label>
      <label><input type="radio" name="pick" value="o"> Other</label>
    </form>`);
    const [fruit, solo, size, tags, pick] = form.fields;
    expect(fruit).toMatchObject({ question: "Which fruits?", other: true });
    // No free-text answer for a lone checkbox, a select or a group with its own "Other".
    expect(
      [solo, size, pick].map((field) => field.kind === "choice" && field.other),
    ).toEqual([false, false, false]);
    const inputs = agentConversationFormInputs(form);
    inputs[0] = { checked: [0, 1], other: "apple" };
    inputs[3] = { checked: [1], other: "" };
    expect({ ...agentConversationFormData(form, inputs) }).toEqual({
      // A disabled option is never sent, nor a duplicate.
      fruit: ["apple"],
      // A single select starts on its first enabled option.
      size: "m",
      tags: ["b"],
    });
    expect(agentConversationFormError(tags, [])).toBeUndefined();
    expect(
      agentConversationFormError({ ...fruit, required: true }, []),
    ).toEqual({ kind: "selectOne" });
  });

  it.each([
    ['<input name="v" required>', "   ", { kind: "required" }],
    ['<input name="v">', "   ", undefined],
    ['<input name="v" type="number" min="1">', "0", { kind: "min", limit: 1 }],
    ['<input name="v" type="number" max="5">', "6", { kind: "max", limit: 5 }],
    ['<input name="v" type="number">', "1e999", { kind: "number" }],
    ['<input name="v" minlength="3">', "ab", { kind: "minLength", limit: 3 }],
    [
      '<textarea name="v" maxlength="2"></textarea>',
      "abc",
      { kind: "maxLength", limit: 2 },
    ],
    ['<input name="v" pattern="[a-z]+">', "abc1", { kind: "pattern" }],
    ['<input name="v" pattern="[a-z">', "anything", undefined],
    ['<input name="v" type="email">', "a@b", undefined],
    ['<input name="v" type="email">', "a b@c", { kind: "email" }],
    ['<input name="v" type="url">', "example.com", { kind: "url" }],
  ])("checks %s with %j", (html, text, error) => {
    const [field] = parseAgentConversationForm(`<form>${html}</form>`).fields;
    expect(
      agentConversationFormError(
        field,
        agentConversationFormValue(field, text),
      ),
    ).toEqual(error);
  });

  it("keeps context in order and pictures out of the page", () => {
    const form = parseAgentConversationForm(`<p>Pick <b>one</b>:</p>
      <ul><li>fast</li><li>safe</li></ul>
      <table><tr><th>A</th></tr><tr><td>1</td></tr></table>
      <svg onload="alert(1)"><title>Chart</title></svg>
      <script>alert(1)</script>`);
    expect(form.blocks).toMatchObject([
      { kind: "text", text: "Pick one:" },
      { kind: "list", items: ["fast", "safe"] },
      { kind: "table", rows: [["A"], ["1"]], headerRows: 1 },
      { kind: "image", alt: "Chart" },
    ]);
    expect(form.blocks).toHaveLength(4);
    const svg = form.blocks[3];
    expect(svg.kind === "image" && svg.src).toMatch(/^data:image\/svg\+xml,/);
  });

  it("labels options listed one per table row by their row, a matrix by its headers", () => {
    // The `form` request OMP 19.4.8 sent.
    const list = parseAgentConversationForm(`<form><p>Which approach?</p><table>
<tr><th>Pick</th><th>Approach</th><th>Cost</th></tr>
<tr><td><input type="radio" name="approach" value="rewrite" checked></td><td>Rewrite the cache</td><td>2 days</td></tr>
<tr><td><input type="radio" name="approach" value="ttl"></td><td>Patch the TTL</td><td>1 hour</td></tr>
</table><label><input type="checkbox" name="agree"> Agree</label></form>`);
    expect(
      list.fields.map(({ question, ...field }) => [
        question,
        field.kind === "choice" && field.options.map(({ label }) => label),
      ]),
    ).toEqual([
      [
        "Which approach?",
        ["Rewrite the cache · 2 days", "Patch the TTL · 1 hour"],
      ],
      ["Agree", ["Agree"]],
    ]);
    expect(list.blocks.filter(({ kind }) => kind === "text")).toHaveLength(1);

    const matrix = parseAgentConversationForm(`<table>
<tr><th>Finding</th><th>Fix</th><th>Skip</th></tr>
<tr><td>Slow query</td><td><input type="radio" name="a" value="fix"></td><td><input type="radio" name="a" value="skip"></td></tr>
<tr><td>Stale badge</td><td><input type="radio" name="b" value="fix"></td><td><input type="radio" name="b" value="skip"></td></tr>
</table>`);
    expect(
      matrix.fields.map(({ question, ...field }) => [
        question,
        field.kind === "choice" && field.options.map(({ label }) => label),
      ]),
    ).toEqual([
      ["Slow query", ["Fix", "Skip"]],
      ["Stale badge", ["Fix", "Skip"]],
    ]);
  });

  it("answers OMP 19.4.0 deck cards with booleans, skipped ones left out", () => {
    // The `form` request OMP 19.4.0 sent.
    const form = parseAgentConversationForm(
      '<form><p>Contexte <mark>important</mark> ici.</p><pre class="mermaid">flowchart LR\n  a --> b</pre><booldeck yes="Fix" no="Ignore"><card name="c1"><p>Corriger A ?</p></card><card name="c2" no="Later"><p>Corriger B ?</p></card><card name="c3"><p>Corriger C ?</p></card></booldeck></form>',
    );
    expect(form.blocks.slice(0, 2)).toEqual([
      {
        kind: "text",
        text: "Contexte important ici.",
        heading: false,
        runs: [
          { text: "Contexte ", styles: [] },
          { text: "important", styles: ["mark"] },
          { text: " ici.", styles: [] },
        ],
      },
      { kind: "mermaid", source: "flowchart LR\n  a --> b" },
    ]);
    expect(
      form.fields.map(
        (field) =>
          field.kind === "choice" && {
            name: field.name,
            question: field.question,
            other: field.other,
            labels: field.options.map(({ label }) => label),
          },
      ),
    ).toEqual([
      {
        name: "c1",
        question: "Corriger A ?",
        other: false,
        labels: ["Fix", "Ignore"],
      },
      {
        name: "c2",
        question: "Corriger B ?",
        other: false,
        labels: ["Fix", "Later"],
      },
      {
        name: "c3",
        question: "Corriger C ?",
        other: false,
        labels: ["Fix", "Ignore"],
      },
    ]);
    const answered: AgentConversationFormInput[] = [
      { checked: [0], other: "" },
      { checked: [1], other: "" },
      { checked: [], other: "" },
    ];
    expect({ ...agentConversationFormData(form, answered) }).toEqual({
      c1: true,
      c2: false,
    });
    const card = parseAgentConversationForm(
      '<form><booldeck><card name="c1"><p>Q</p><pre>x</pre></card></booldeck></form>',
    ).fields[0];
    expect(card.kind === "choice" && card.question).toBe("Q");
  });
});
