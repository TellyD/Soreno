export const PROJECT_SERVICES_MANIFEST_PATH = ".soreno/services.json";

const MAX_MANIFEST_SIZE = 128 * 1024;
const MAX_PROFILES = 32;
const MAX_SERVICES = 64;
const MAX_ARGS = 256;
const MAX_TEXT = 4096;
const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MAX_ENV = 64;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
// `${port}` or `${<serviceId>.port}`; any other `$` text stays literal.
const PORT_PLACEHOLDER = /\$\{(?:([a-z0-9][a-z0-9-]*)\.)?port\}/g;

export type ProjectService = {
  id: string;
  label: string;
  cwd: string;
  executable: string;
  args: string[];
  port?: number;
  url?: string;
  env?: Record<string, string>;
};

/** Service ids are unique only within their project's manifest. */
export const projectServiceKey = (projectId: string, serviceId: string) =>
  `${projectId}\n${serviceId}`;

type ProjectServiceProfile = {
  id: string;
  label: string;
  services: string[];
};

export type ProjectServicesManifest = {
  version: 1;
  profiles: ProjectServiceProfile[];
  services: ProjectService[];
};

export class ProjectServicesManifestError extends Error {
  constructor(
    readonly code: "invalid" | "unsupportedVersion",
    message: string,
  ) {
    super(message);
    this.name = "ProjectServicesManifestError";
  }
}

const invalid = (message: string): never => {
  throw new ProjectServicesManifestError("invalid", message);
};

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid(`${label} doit être un objet.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max = MAX_TEXT): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\u0000\r\n]/.test(value)
  )
    invalid(`${label} est invalide.`);
  return value as string;
}

function identifier(value: unknown, label: string): string {
  const id = text(value, label, 64);
  if (!ID_PATTERN.test(id)) invalid(`${label} est invalide.`);
  return id;
}

function uniqueIds<T extends { id: string }>(items: T[], label: string) {
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id))
      invalid(`${label} contient l’identifiant dupliqué « ${item.id} ».`);
    ids.add(item.id);
  }
  return ids;
}

function parseService(value: unknown, index: number): ProjectService {
  const entry = object(value, `services[${index}]`);
  const cwd = text(entry.cwd, `services[${index}].cwd`);
  if (
    !cwd.startsWith("/") ||
    cwd.split("/").some((part) => part === "." || part === "..")
  )
    invalid(`services[${index}].cwd doit être un chemin POSIX absolu.`);
  const executable = text(entry.executable, `services[${index}].executable`);
  if (executable.startsWith("-"))
    invalid(`services[${index}].executable est invalide.`);
  const rawArgs = entry.args;
  if (!Array.isArray(rawArgs) || rawArgs.length > MAX_ARGS)
    invalid(`services[${index}].args est invalide.`);
  const args = (rawArgs as unknown[]).map((arg, argumentIndex) => {
    if (typeof arg !== "string" || arg.length > MAX_TEXT || arg.includes("\0"))
      invalid(`services[${index}].args[${argumentIndex}] est invalide.`);
    return arg as string;
  });
  if (args.reduce((total, arg) => total + arg.length, 0) > 64 * 1024)
    invalid(`services[${index}].args est trop volumineux.`);
  const port = entry.port;
  if (
    port !== undefined &&
    (!Number.isInteger(port) ||
      (port as number) < 1 ||
      (port as number) > 65535)
  )
    invalid(`services[${index}].port est invalide.`);
  return {
    id: identifier(entry.id, `services[${index}].id`),
    label: text(entry.label, `services[${index}].label`, 128),
    cwd,
    executable,
    args,
    ...(port === undefined ? {} : { port: port as number }),
    ...(entry.env === undefined
      ? {}
      : { env: parseEnv(entry.env, `services[${index}].env`) }),
    ...(entry.url === undefined
      ? {}
      : { url: parseUrl(entry.url, `services[${index}].url`) }),
  };
}

function parseProfile(value: unknown, index: number): ProjectServiceProfile {
  const entry = object(value, `profiles[${index}]`);
  const rawServices = entry.services;
  if (
    !Array.isArray(rawServices) ||
    rawServices.length === 0 ||
    rawServices.length > MAX_SERVICES
  )
    invalid(`profiles[${index}].services est invalide.`);
  const services = (rawServices as unknown[]).map((service, serviceIndex) =>
    identifier(service, `profiles[${index}].services[${serviceIndex}]`),
  );
  if (new Set(services).size !== services.length)
    invalid(`profiles[${index}].services contient un doublon.`);
  return {
    id: identifier(entry.id, `profiles[${index}].id`),
    label: text(entry.label, `profiles[${index}].label`, 128),
    services,
  };
}

export function parseProjectServicesManifest(
  content: string,
): ProjectServicesManifest {
  if (content.length > MAX_MANIFEST_SIZE)
    invalid("Le manifeste de services est trop volumineux.");
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    invalid("Le manifeste de services n’est pas un JSON valide.");
  }
  const manifest = object(value, "Le manifeste");
  if (manifest.version !== 1)
    throw new ProjectServicesManifestError(
      "unsupportedVersion",
      `Version de manifeste non prise en charge : ${String(manifest.version)}.`,
    );
  const rawServices = manifest.services;
  const rawProfiles = manifest.profiles;
  if (
    !Array.isArray(rawServices) ||
    rawServices.length === 0 ||
    rawServices.length > MAX_SERVICES
  )
    invalid("Le manifeste doit contenir entre 1 et 64 services.");
  if (
    !Array.isArray(rawProfiles) ||
    rawProfiles.length === 0 ||
    rawProfiles.length > MAX_PROFILES
  )
    invalid("Le manifeste doit contenir entre 1 et 32 profils.");
  const services = (rawServices as unknown[]).map(parseService);
  const profiles = (rawProfiles as unknown[]).map(parseProfile);
  const serviceIds = uniqueIds(services, "services");
  uniqueIds(profiles, "profiles");
  checkPortPlaceholders(services);
  for (const profile of profiles) {
    const unknown = profile.services.find((id) => !serviceIds.has(id));
    if (unknown)
      invalid(
        `Le profil « ${profile.id} » référence le service inconnu « ${unknown} ».`,
      );
  }
  return { version: 1, profiles, services };
}

const utf8 = new TextEncoder();

function parseEnv(value: unknown, label: string): Record<string, string> {
  const entries = Object.entries(object(value, label));
  if (entries.length > MAX_ENV)
    invalid(`${label} contient plus de ${MAX_ENV} variables.`);
  let size = 0;
  for (const [name, variable] of entries) {
    if (!ENV_NAME_PATTERN.test(name))
      invalid(`${label} contient le nom de variable invalide « ${name} ».`);
    if (name.startsWith("SORENO_"))
      invalid(`${label}.${name} est réservé à Soreno.`);
    if (
      typeof variable !== "string" ||
      variable.length > MAX_TEXT ||
      variable.includes("\0")
    )
      invalid(`${label}.${name} est invalide.`);
    size += name.length + utf8.encode(variable as string).length;
  }
  // Same rule as the backend: names plus values, in UTF-8 bytes, 32 KiB max.
  if (size > 32 * 1024) invalid(`${label} dépasse 32 Kio.`);
  return Object.fromEntries(entries) as Record<string, string>;
}

function parseUrl(value: unknown, label: string): string {
  const url = text(value, label);
  try {
    // Placeholders stand for ports, so a sample port lets `host:${port}` parse.
    new URL(url.replace(PORT_PLACEHOLDER, "1"));
  } catch {
    invalid(`${label} doit être une URL avec un schéma.`);
  }
  return url;
}

// Placeholders cross-reference services, so they are checked once all are parsed.
function checkPortPlaceholders(services: ProjectService[]) {
  const ports = new Map(services.map((service) => [service.id, service.port]));
  services.forEach((service, index) => {
    const templates: [string, string][] = Object.entries(service.env ?? {}).map(
      ([name, value]) => [`env.${name}`, value],
    );
    if (service.url !== undefined) templates.push(["url", service.url]);
    for (const [field, value] of templates)
      for (const [, id] of value.matchAll(PORT_PLACEHOLDER)) {
        const label = `services[${index}].${field}`;
        if (id === undefined) {
          if (service.port === undefined)
            invalid(
              `${label} utilise \${port} mais le service « ${service.id} » n’a pas de port.`,
            );
        } else if (!ports.has(id))
          invalid(`${label} référence le service inconnu « ${id} ».`);
        else if (ports.get(id) === undefined)
          invalid(
            `${label} référence le service « ${id} » qui n’a pas de port.`,
          );
      }
  });
}

export type ServiceRole = "main" | "task-code" | "shared";

/**
 * `{ offset: 0 }` for the main environment. For a task, `worktreePaths` maps each picked
 * source repo path to its worktree path; future paths preview a task not created yet.
 */
export type ServiceScope =
  | { offset: 0 }
  | {
      offset: number;
      worktreePaths: Record<string, string>;
      excluded: readonly string[];
    };

export type ResolvedService = {
  /** Effective: cwd in the worktree, port offset, env placeholders resolved. */
  service: ProjectService;
  role: ServiceRole;
  sourceService: ProjectService;
  /** Why the service cannot run in this scope. */
  unlaunchable?: string;
};

const trimPath = (path: string) => path.replace(/\/+$/, "");

// Path-segment prefix: `/a/tsapi` holds `/a/tsapi/src`, not `/a/tsapi-old`; the deepest root wins.
function rootOf(cwd: string, roots: Iterable<string>) {
  let found: string | null = null;
  for (const root of roots) {
    const candidate = trimPath(root);
    if (
      (cwd === candidate || cwd.startsWith(`${candidate}/`)) &&
      (found === null || candidate.length > trimPath(found).length)
    )
      found = root;
  }
  return found;
}

function worktreeCwd(cwd: string, worktreePaths: Record<string, string>) {
  const root = rootOf(cwd, Object.keys(worktreePaths));
  return root === null
    ? null
    : trimPath(worktreePaths[root]) + cwd.slice(trimPath(root).length);
}

/** Other services whose port `service`'s env reads. */
export const portReferences = (service: ProjectService) => [
  ...new Set(
    Object.values(service.env ?? {}).flatMap((value) =>
      [...value.matchAll(PORT_PLACEHOLDER)].flatMap(([, id]) =>
        id && id !== service.id ? [id] : [],
      ),
    ),
  ),
];

export function resolveServices(
  manifest: Pick<ProjectServicesManifest, "services">,
  scope: ServiceScope,
): ResolvedService[] {
  const task = "worktreePaths" in scope ? scope : null;
  const excluded = new Set(task?.excluded);
  const codeCwds = new Map<string, string>();
  // An excluded service stays shared even inside a task repository.
  if (task)
    for (const service of manifest.services) {
      const cwd = worktreeCwd(service.cwd, task.worktreePaths);
      if (cwd !== null && !excluded.has(service.id))
        codeCwds.set(service.id, cwd);
    }
  const basePorts = new Map(
    manifest.services.map((service) => [service.id, service.port]),
  );
  return manifest.services.map((source) => {
    const role: ServiceRole = !task
      ? "main"
      : codeCwds.has(source.id)
        ? "task-code"
        : "shared";
    // Only the worktrees' services run in the task; shared ones keep talking to the main environment.
    const portOf = (id: string) => {
      const base = basePorts.get(id);
      return base === undefined || role === "shared" || !codeCwds.has(id)
        ? base
        : base + scope.offset;
    };
    let unlaunchable: string | undefined;
    const port = portOf(source.id);
    if (port !== undefined && port > 65535)
      unlaunchable = `Le port ${port} dépasse 65535.`;
    const resolve = (value: string) =>
      value.replace(PORT_PLACEHOLDER, (placeholder, id?: string) => {
        const target = id ?? source.id;
        const resolved = portOf(target);
        if (resolved !== undefined && resolved <= 65535)
          return String(resolved);
        unlaunchable ??= `Le port du service « ${target} » dépasse 65535.`;
        return placeholder;
      });
    const env =
      source.env &&
      Object.fromEntries(
        Object.entries(source.env).map(([name, value]) => [
          name,
          resolve(value),
        ]),
      );
    const { port: _basePort, ...rest } = source;
    return {
      service: {
        ...rest,
        cwd: codeCwds.get(source.id) ?? source.cwd,
        ...(port === undefined || port > 65535 ? {} : { port }),
        ...(env ? { env } : {}),
        ...(source.url === undefined ? {} : { url: resolve(source.url) }),
      },
      role,
      sourceService: source,
      ...(unlaunchable ? { unlaunchable } : {}),
    };
  });
}
