import { expect, it } from "vitest";
import { agentStringsForLocale } from "./agentStrings";
import { gitErrorMessage } from "../../domain/projectGit";
import {
  formatOperationError,
  type OperationErrorInput,
} from "./operationError";

const format = (locale: string, input: OperationErrorInput) =>
  formatOperationError(agentStringsForLocale(locale), input);

it("summarizes a DNS log, appends the localized warning and drops the raw log", () => {
  const message = `fatal: unable to access repository: Could not resolve host: example.test\n${"network trace\n".repeat(30)}`;

  expect(
    format("en-US", { message, warning: "The result may be incomplete." }),
  ).toBe(
    "Server name could not be resolved (DNS). Check your network connection and retry. The result may be incomplete.",
  );
});

it("replaces SSH host-key output with actionable localized guidance", () => {
  expect(
    format("fr-FR", {
      message:
        "No ED25519 host key is known for server.test and you have requested strict checking. Host key verification failed.",
    }),
  ).toBe(
    "L’identité du serveur SSH n’a pas pu être vérifiée. Vérifiez sa clé d’hôte avant de réessayer.",
  );
});

it("explains a confirmed locked SSH key without leaking diagnostics", () => {
  expect(
    format("en-US", {
      message:
        "[SSH/keyRequiresAgent]\nuser@private-host: Permission denied (publickey).",
      fileCode: "ssh",
    }),
  ).toBe(agentStringsForLocale("en-US").backendError("[SSH/keyRequiresAgent]"));
});

it("localizes authentication failures in French", () => {
  expect(
    format("fr-FR", {
      message:
        "remote: HTTP Basic: Access denied\nfatal: Authentication failed for repository",
    }),
  ).toBe(
    "L’authentification Git a été refusée. Vérifiez les identifiants Git de cet environnement.",
  );
});

it("localizes Git error codes", () => {
  expect(format("en-US", { message: "[Git/dirty]" })).toBe(
    agentStringsForLocale("en-US").operationDirtyRepository,
  );
  expect(format("fr-FR", { message: "[Git/rebaseConflict] x" })).toBe(
    agentStringsForLocale("fr-FR").operationGitRebaseConflict,
  );
  expect(format("fr-FR", { message: "[Git/switchDirty]" })).toBe(
    agentStringsForLocale("fr-FR").operationSwitchDirty,
  );
});

it("names the repository whose uncommitted changes block a task deletion", () => {
  expect(format("en-US", { message: "[Git/taskWorktreeDirty] tsapi" })).toBe(
    agentStringsForLocale("en-US").taskWorktreeDirty("tsapi"),
  );
  expect(
    format("fr-FR", { message: "[Git/taskWorktreeDirty] tsapi" }),
  ).toContain("tsapi");
});

it("names the repositories that changed while a task was being removed", () => {
  expect(format("en-US", { message: "[Git/taskChanged] Web, Api" })).toBe(
    agentStringsForLocale("en-US").finishTaskChangedDuringRun("Web, Api"),
  );
  expect(format("fr-FR", { message: "[Git/taskChanged] Web" })).toBe(
    "Modifié pendant l’opération : Web. Relancez Terminer.",
  );
});

it("names the project a task cannot include because it is nested in a repository", () => {
  expect(format("en-US", { message: "[Git/taskNestedProject] Docs" })).toBe(
    agentStringsForLocale("en-US").taskNestedProject("Docs"),
  );
  expect(format("fr-FR", { message: "[Git/taskNestedProject] Docs" })).toBe(
    "« Docs » n’est pas à la racine de son dépôt Git : un worktree de groupe ne peut pas l’inclure.",
  );
});

it("explains a deletion blocked by a session automation", () => {
  expect(
    format("fr-FR", {
      message:
        "[Session/hasAutomation]\nSupprimez d’abord l’automatisation de cette session.",
    }),
  ).toBe(agentStringsForLocale("fr-FR").operationSessionHasAutomation);
  expect(
    format("fr-FR", {
      message: gitErrorMessage({
        code: "sessionHasAutomation",
        message: "Le worktree n’a pas été modifié : automatisation",
      }),
    }),
  ).toBe(agentStringsForLocale("fr-FR").operationSessionHasAutomation);
});

it("localizes project file codes instead of the raw message", () => {
  expect(
    format("en-US", {
      message: "Ce fichier binaire n’est pas éditable.",
      fileCode: "binary",
    }),
  ).toBe("This binary file can’t be edited.");
});

it("summarizes project file transport codes without their raw output", () => {
  expect(
    format("en-US", {
      message: "sh: 1: cannot open src/App.tsx: Permission denied",
      fileCode: "ssh",
    }),
  ).toBe(
    "Unable to access the remote project. Check the connection and project permissions.",
  );
});

it("keeps SSH diagnostics ahead of the project file transport summary", () => {
  expect(
    format("en-US", {
      message: "ssh: Could not resolve hostname devbox",
      fileCode: "ssh",
    }),
  ).toBe(
    "Server name could not be resolved (DNS). Check your network connection and retry.",
  );
});

it.each([
  [
    "[Git/timeout]",
    "Unable to read the Git repository. Git didn’t respond in time. Check access to the repository, then try again.",
  ],
  ["[Git/failed]", "Unable to read the Git repository."],
])(
  "prefixes the known cause of %s with the operation context",
  (message, expected) => {
    expect(
      format("en-US", {
        message,
        context: "Unable to read the Git repository.",
      }),
    ).toBe(expected);
  },
);

it("appends the malformed Git detail only in the backend language", () => {
  const detail = "Git returned an invalid porcelain v2 status.";
  const context = "Repository context.";
  const warning = "Warning.";
  const message = `[Git/malformed] ${detail}`;

  expect(format("en-US", { message, context, warning })).toBe(
    `${context} ${agentStringsForLocale("en-US").operationGitMalformed} ${detail} ${warning}`,
  );
  expect(format("fr-FR", { message, context })).toBe(
    `${context} ${agentStringsForLocale("fr-FR").operationGitMalformed}`,
  );
  expect(
    format("en-US", { message: "[Git/failed] secret detail", context }),
  ).not.toContain("secret detail");
});

it("localizes coded backend errors, detail included, before matching raw text", () => {
  expect(
    format("fr-FR", { message: "[Session/entryLimit] 128", context: "Échec." }),
  ).toBe(
    "Échec. Limite de 128 entrées atteinte. Supprimez-en avant d’en ajouter.",
  );
  expect(
    format("en-US", {
      message: "[SSH/notConnected] Authentication failed while connecting.",
    }),
  ).toBe(
    "This SSH project isn’t connected yet. Connect it or start a session first.",
  );
});

it("never shows unknown backend text", () => {
  expect(format("en-US", { message: "Workspace unavailable" })).toBe(
    "The operation failed. Please try again.",
  );
});
