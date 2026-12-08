import { describe, expect, it } from "vitest";
import {
  parseProjectServicesManifest,
  ProjectServicesManifestError,
  resolveServices,
} from "./projectServices";

const manifest = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    profiles: [{ id: "main", label: "Main", services: ["tsapi"] }],
    services: [
      {
        id: "tsapi",
        label: "Tsapi",
        cwd: "/workspaces/tsapi",
        executable: "bash",
        args: ["/workspaces/gitpod-flex-front/scripts/tsapi.sh"],
        port: 3012,
      },
    ],
    ...overrides,
  });

describe("parseProjectServicesManifest", () => {
  it("parses a bounded version 1 manifest", () => {
    expect(parseProjectServicesManifest(manifest())).toEqual({
      version: 1,
      profiles: [{ id: "main", label: "Main", services: ["tsapi"] }],
      services: [
        {
          id: "tsapi",
          label: "Tsapi",
          cwd: "/workspaces/tsapi",
          executable: "bash",
          args: ["/workspaces/gitpod-flex-front/scripts/tsapi.sh"],
          port: 3012,
        },
      ],
    });
  });

  it("rejects malformed JSON and unsupported versions with distinct codes", () => {
    expect(() => parseProjectServicesManifest("{")).toThrow(
      ProjectServicesManifestError,
    );
    try {
      parseProjectServicesManifest(manifest({ version: 2 }));
    } catch (error) {
      expect(error).toMatchObject({ code: "unsupportedVersion" });
    }
  });

  it("rejects duplicate ids, unknown references and invalid ports", () => {
    const service = JSON.parse(manifest()).services[0];
    expect(() =>
      parseProjectServicesManifest(
        manifest({ services: [service, { ...service }] }),
      ),
    ).toThrow(/dupliqué/);
    expect(() =>
      parseProjectServicesManifest(
        manifest({
          profiles: [{ id: "main", label: "Main", services: ["missing"] }],
        }),
      ),
    ).toThrow(/inconnu/);
    expect(() =>
      parseProjectServicesManifest(
        manifest({ services: [{ ...service, port: 70000 }] }),
      ),
    ).toThrow(/port/);
    expect(() =>
      parseProjectServicesManifest(
        manifest({
          services: [{ ...service, port: undefined, env: { URL: "${port}" } }],
        }),
      ),
    ).toThrow(/n’a pas de port/);
    expect(() =>
      parseProjectServicesManifest(
        manifest({ services: [{ ...service, url: "localhost/${port}" }] }),
      ),
    ).toThrow(/schéma/);
  });

  it("requires safe POSIX working directories and bounded arguments", () => {
    const service = JSON.parse(manifest()).services[0];
    expect(() =>
      parseProjectServicesManifest(
        manifest({ services: [{ ...service, cwd: "../tsapi" }] }),
      ),
    ).toThrow(/POSIX/);
    expect(() =>
      parseProjectServicesManifest(
        manifest({ services: [{ ...service, args: ["bad\0arg"] }] }),
      ),
    ).toThrow(/args/);
  });

  it.each([
    [{ URL: "${missing.port}" }, /inconnu « missing »/],
    [{ URL: "${db.port}" }, /« db » qui n’a pas de port/],
    [{ "1BAD": "x" }, /nom de variable invalide/],
    [{ SORENO_TOKEN: "x" }, /réservé/],
    [{ URL: "bad\0value" }, /env\.URL est invalide/],
    // 20,000 characters but 40,000 UTF-8 bytes, over the backend's 32 KiB.
    [
      Object.fromEntries(
        ["A", "B", "C", "D", "E"].map((n) => [n, "é".repeat(4000)]),
      ),
      /dépasse 32 Kio/,
    ],
  ])("rejects invalid service env %j", (env, error) => {
    const service = JSON.parse(manifest()).services[0];
    const db = { ...service, id: "db", port: undefined };
    expect(() =>
      parseProjectServicesManifest(
        manifest({ services: [{ ...service, env }, db] }),
      ),
    ).toThrow(error);
  });
});

describe("resolveServices", () => {
  const service = (
    id: string,
    cwd: string,
    port: number,
    env?: Record<string, string>,
  ) => ({ id, label: id, cwd, executable: "run", args: [], port, env });
  const services = {
    services: [
      service("api", "/home/a/tsapi/src", 3012, { SELF: "${port}$HOME" }),
      service("old", "/home/a/tsapi-old", 3020),
      {
        ...service("front", "/home/a/front", 3000, {
          API_URL: "http://localhost:${api.port}",
        }),
        url: "http://localhost:${port}",
      },
      service("proxy", "/home/a/proxy", 8080, { FRONT: "${front.port}" }),
      service("admin", "/home/a/admin", 4000, { API: "${api.port}" }),
      service("admin-proxy", "/home/a/ap", 4100, { ADMIN: "${admin.port}" }),
    ],
  };
  const task = (offset: number) =>
    resolveServices(services, {
      offset,
      worktreePaths: { "/home/a/tsapi/": "/tasks/t1/tsapi" },
      excluded: ["admin"],
    });
  const byId = (resolved: ReturnType<typeof task>) =>
    Object.fromEntries(resolved.map((entry) => [entry.service.id, entry]));

  it("resolves the main environment with base ports", () => {
    const main = byId(resolveServices(services, { offset: 0 }));
    expect(main.api).toMatchObject({
      role: "main",
      service: {
        cwd: "/home/a/tsapi/src",
        port: 3012,
        env: { SELF: "3012$HOME" },
      },
    });
    expect(main.front.service.env).toEqual({
      API_URL: "http://localhost:3012",
    });
  });

  it("relaunches only task code; services calling it stay shared on the main environment", () => {
    const resolved = byId(task(100));
    expect(
      Object.fromEntries(
        Object.entries(resolved).map(([id, entry]) => [id, entry.role]),
      ),
    ).toEqual({
      api: "task-code",
      old: "shared",
      front: "shared",
      proxy: "shared",
      admin: "shared",
      "admin-proxy": "shared",
    });
    expect(resolved.api.service).toMatchObject({
      cwd: "/tasks/t1/tsapi/src",
      port: 3112,
      env: { SELF: "3112$HOME" },
    });
    expect(resolved.api.sourceService.port).toBe(3012);
    expect(resolved.old.service).toMatchObject({
      cwd: "/home/a/tsapi-old",
      port: 3020,
    });
    expect(resolved.front.service).toMatchObject({
      cwd: "/home/a/front",
      port: 3000,
      env: { API_URL: "http://localhost:3012" },
      url: "http://localhost:3000",
    });
    expect(resolved.proxy.service.env).toEqual({ FRONT: "3000" });
    expect(resolved.admin.service).toMatchObject({
      port: 4000,
      env: { API: "3012" },
    });
  });

  it("reports task services whose offset port overflows as unlaunchable", () => {
    const resolved = byId(task(62600));
    expect(resolved.api.unlaunchable).toMatch(/65535/);
    expect(resolved.api.service.port).toBeUndefined();
    expect(resolved.front.unlaunchable).toBeUndefined();
    expect(resolved.old.unlaunchable).toBeUndefined();
  });

  it("keeps an excluded service shared even inside a task repository", () => {
    const group = {
      services: [
        service("api", "/r/api", 3000),
        service("front", "/r/web/front", 3100, { API: "${api.port}" }),
        service("admin", "/r/web/admin", 3200, { API: "${api.port}" }),
      ],
    };
    const roles = resolveServices(group, {
      offset: 100,
      worktreePaths: { "/r/api": "/t/api", "/r/web": "/t/web" },
      excluded: ["admin"],
    }).map(({ role, service }) => [service.id, role, service.cwd, service.env]);
    expect(roles).toEqual([
      ["api", "task-code", "/t/api", undefined],
      ["front", "task-code", "/t/web/front", { API: "3100" }],
      ["admin", "shared", "/r/web/admin", { API: "3000" }],
    ]);
  });
});
