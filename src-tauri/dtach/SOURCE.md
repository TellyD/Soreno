# dtach 0.9

Soreno bundles four `dtach` executables and deploys them to the SSH user's
cache. `dtach` remains a separate program, licensed under
GPL-2.0-or-later; its license is kept in `LICENSE`.

## Modifications

`soreno-history.patch` modifies `master.c`: the master keeps the last MiB of the
program's output, even with no client, and replays it to every client that
attaches, wrapped in `ESC ] 5379 ; dtach-history-begin BEL` and
`ESC ] 5379 ; dtach-history-end BEL`. If the oldest output was dropped, the
replay starts at a line end and is preceded by the terminal modes (alternate
screen, mouse, bracketed paste, cursor…) still active. This lets Soreno rebuild
the history and screen of a reattached terminal, including what was displayed
while no client was connected.

`soreno-input.patch` modifies `attach.c` and `master.c`: the client sends
everything it reads from the terminal in one write, and the master writes the
consecutive input packets already queued to the program at once. Unmodified
dtach hands input to the program in 8-byte pieces, which splits terminal
replies (mode reports, device attributes) and lets a program with a short
escape timeout read their tail as typed text. The packet format is unchanged:
old and new clients and masters still work together.

Official source:
https://downloads.sourceforge.net/project/dtach/dtach/0.9/dtach-0.9.tar.gz

Source archive SHA-256:
`32e9fd6923c553c443fab4ec9c1f95d83fa47b771e6e1dafb018c567291492f3`

The corresponding source archive is included in `source/dtach-0.9.tar.gz`.
The binaries are rebuilt by `build.sh`, which applies the patches, with
Zig 0.14.1; from a Soreno installation, set `OUTPUT_DIR` to a writable folder.
The script pins the build date and uses static musl targets on Linux and
macOS 11 as the minimum version.

| Target | SHA-256 |
| --- | --- |
| `bin/linux-x86_64/dtach` | `9c2ceec021ee36a9ddf284b02a4dfa0fab7f097570cb6722cd0f10c48740d788` |
| `bin/linux-aarch64/dtach` | `7f4d8ae469cdae33399fe47b6ec3f198ef10538e353b4eed52da7699f307d0cf` |
| `bin/macos-x86_64/dtach` | `1866bcee600e488cd12fd822d021cd7eafe104bff4d4c98874cb6fbb7a22d85f` |
| `bin/macos-arm64/dtach` | `a0e399d5735cf7d91511bbc3e296157f690299512320381f42320b111dadbe2d` |
