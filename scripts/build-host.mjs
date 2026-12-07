#!/usr/bin/env node
// Builds the soreno-host binaries that Soreno embeds, from any host: static musl for Linux
// (linked by rust-lld), macOS through cargo-zigbuild. Pass `linux` or `macos` to build only those.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const targetsByOs = {
  linux: [
    ["x86_64-unknown-linux-musl", "linux-x86_64"],
    ["aarch64-unknown-linux-musl", "linux-aarch64"],
  ],
  macos: [
    ["x86_64-apple-darwin", "macos-x86_64"],
    ["aarch64-apple-darwin", "macos-arm64"],
  ],
};
const selected = process.argv[2];
if (selected !== undefined && !targetsByOs[selected]) {
  console.error("Usage: node scripts/build-host.mjs [linux|macos]");
  process.exit(2);
}
const targets = selected
  ? targetsByOs[selected]
  : [...targetsByOs.linux, ...targetsByOs.macos];

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: projectDir,
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function capture(command, args) {
  const result = spawnSync(command, args, {
    cwd: projectDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout;
}

const installed = capture("rustup", ["target", "list", "--installed"]);
const missing = targets
  .map(([target]) => target)
  .filter((target) => !installed.split(/\r?\n/).includes(target));
if (missing.length > 0) run("rustup", ["target", "add", ...missing]);

// Honors CARGO_TARGET_DIR and .cargo/config build.target-dir.
const { target_directory: targetDir } = JSON.parse(
  capture("cargo", [
    "metadata",
    "--format-version",
    "1",
    "--no-deps",
    "--manifest-path",
    "src-tauri/Cargo.toml",
  ]),
);

// Panic locations embed source paths: the same bytes come out of any checkout and machine.
const cargoHome = process.env.CARGO_HOME ?? resolve(homedir(), ".cargo");
const rustflags = [
  `--remap-path-prefix=${projectDir}=/soreno`,
  `--remap-path-prefix=${cargoHome}=/cargo`,
];

for (const [target, dir] of targets) {
  const darwin = target.endsWith("-apple-darwin");
  run(
    "cargo",
    [
      darwin ? "zigbuild" : "build",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--release",
      "--locked",
      "-p",
      "soreno-host",
      "--target",
      target,
    ],
    {
      ...process.env,
      // musl targets are self-contained: rust-lld links them without a cross toolchain.
      CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER: "rust-lld",
      CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER: "rust-lld",
      CARGO_PROFILE_RELEASE_STRIP: "symbols",
      // Separated by 0x1f, unlike RUSTFLAGS, so a path with spaces stays one argument. Without
      // debug notes, the Mach-O UUID no longer depends on the object files' paths.
      CARGO_ENCODED_RUSTFLAGS: (darwin
        ? [...rustflags, "-C", "link-arg=-Wl,-S"]
        : rustflags
      ).join("\x1f"),
    },
  );
  const built = resolve(targetDir, target, "release/soreno-host");
  const embedded = resolve(projectDir, "src-tauri/host/bin", dir, "soreno-host");
  // An unchanged copy keeps its date: rewriting it would make Cargo rebuild Soreno.
  if (
    existsSync(embedded) &&
    readFileSync(embedded).equals(readFileSync(built))
  )
    continue;
  mkdirSync(dirname(embedded), { recursive: true });
  copyFileSync(built, embedded);
}
