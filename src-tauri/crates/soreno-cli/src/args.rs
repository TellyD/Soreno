//! Command line of `soreno`: what it asks Soreno, with long texts read from files or stdin.
use crate::message::{Command, DESIGN_ASSET_LIMIT, DESIGN_FRAME_LIMIT, SESSION_PROMPT_LIMIT};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs,
    io::{self, Read},
    path::{self, Path},
};

pub const HELP: &str = "\
soreno: read and edit Soreno's Kanban and Design frames, and request new sessions, from an agent session.

Usage:
  soreno issue show [<ID>]
  soreno issue list [--status S] [--project P]
  soreno issue create --title T [--description-file F] [--linear [--team K]] [--project P]
  soreno issue update [<ID>] [--title T] [--description-file F] [--status S] --expect-revision R
  soreno issue comment [<ID>] --body-file F
  soreno issue delete-comment [<ID>] (--comment C | --all)
  soreno session create [--agent A] [--project P] [--prompt-file F]
  soreno design board list
  soreno design guide
  soreno design frame list [--board B]
  soreno design frame show <ID> [--board B]
  soreno design frame put <ID> --file F
  soreno design frame asset --file F
  soreno design frame asset --url URL
  soreno design frame export <ID> --asset soreno-asset:<SHA-256> [--board B]
  soreno design frame delete <ID> [--board B]
  soreno --help

Options:
  --json                  print the result as JSON (every command)
  --status S              issue list: only issues with this status; issue update: move the issue to this status
  --project P             issue list/create: the project
                          session create: a project name or id; default: this session's project
  --agent A               session create: pi, omp, codex, claude or omp-conversation (OMP in a chat view); default: this session's agent
  --prompt-file F         session create: the new session's first prompt, at most 16 KiB, about 2 KiB on a native Windows project; for more, name a file to read
  --title T               the issue title
  --description-file F    the issue description, Markdown
  --linear                issue create: create it in Linear instead of the local Kanban
  --team K                issue create --linear: the Linear team key (ENG for ENG-12), or Workspace/KEY when several workspaces use it; required when several Linear workspaces are connected and the project is not linked to a Linear project
  --expect-revision R     issue update: the revision `issue show` printed; refused if the issue changed since
  --body-file F           issue comment: the comment, Markdown
  --comment C             issue delete-comment: the comment id `issue show` prints
  --all                   issue delete-comment: delete every comment of the issue
  --board B               design frame list/show/export: a board id from `design board list`; default: this session's board
                          design frame delete: require that this session is linked to B
  --file F                design frame put: the frame's HTML, at most 512 KiB
                          design frame asset: an image or font file to import, at most 32 MiB; never stdin
  --url URL               design frame asset: direct public HTTPS image URL, at most 32 MiB
  --asset A               design frame export: a soreno-asset: reference the frame <ID> uses
  --                      treat all following arguments literally, e.g. soreno design frame delete -- -draft

Long texts are only read from files: F is a path, or `-` for stdin.
<ID> defaults to the issue linked to this session.
`session create` asks the user to approve one new session and returns without waiting for their answer: do not repeat it.
`issue update` needs --title, --description-file or --status; --description-file replaces the whole description.
Example: soreno issue update SOR-7 --status \"In Review\" --expect-revision R
Images of an issue are downloaded next to it: keep their paths in a description you write back.
`design frame put` and `design frame delete` only change this session's board; read `design guide` first.
`design frame asset` imports a file or downloads an image once and prints its soreno-asset:<SHA-256> reference: use it in src=\"…\" or url(…) of the frames you put.
`design frame show` prints the HTML exactly, without adding a final newline, so its output can be put back as is.
`design frame export` writes the image or font A that frame <ID> uses to a local file and prints its path, to add it to the project; design sessions cannot export.

Exit codes:
  0 ok, 1 error, 2 usage, 3 denied, 4 not found, 5 revision conflict (run `issue show` again),
  6 Soreno unreachable or not running inside a Soreno agent session.
";

#[derive(Debug, PartialEq)]
pub enum Parsed {
    Help,
    /// Hidden: pumps bytes between stdio and a Windows named pipe, for the CLI under WSL.
    Relay(String),
    Call {
        command: Command,
        json: bool,
    },
    /// `design frame asset`: the file is read by [`asset`] once the linked board is known.
    Asset {
        path: String,
        json: bool,
    },
}

#[derive(Debug, PartialEq)]
pub enum ArgError {
    /// Exit 2.
    Usage(String),
    /// A text file that cannot be read; exit 1.
    Input(String),
}

const VALUES: &[&str] = &[
    "--status",
    "--project",
    "--title",
    "--description-file",
    "--expect-revision",
    "--body-file",
    "--comment",
    "--file",
    "--url",
    "--board",
    "--team",
    "--asset",
    "--agent",
    "--prompt-file",
];

fn usage(message: impl Into<String>) -> ArgError {
    ArgError::Usage(message.into())
}

/// `args` without the program name; `stdin` is read only for a `-` file.
pub fn parse(args: &[String], stdin: &mut dyn Read) -> Result<Parsed, ArgError> {
    if args.is_empty() || args[0] == "help" {
        return Ok(Parsed::Help);
    }
    // Help takes precedence even over a missing option value or an invalid command.
    let mut expects_value = false;
    for arg in args {
        match arg.as_str() {
            "--help" | "-h" => return Ok(Parsed::Help),
            "--" if !expects_value => break,
            word => expects_value = !expects_value && VALUES.contains(&word),
        }
    }
    if args[0] == "__relay" {
        return match &args[1..] {
            [pipe] => Ok(Parsed::Relay(pipe.clone())),
            _ => Err(usage("__relay takes one pipe name")),
        };
    }
    let mut words = Vec::new();
    let mut values: Vec<(&str, String)> = Vec::new();
    let (mut json, mut linear, mut all) = (false, false, false);
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--" => {
                words.extend(rest.map(String::as_str));
                break;
            }
            "--json" => json = true,
            "--linear" => linear = true,
            "--all" => all = true,
            "-" => return Err(usage("`-` is only a file value")),
            option if option.starts_with('-') => {
                let (name, inline) = match option.split_once('=') {
                    Some((name, value)) => (name, Some(value.to_owned())),
                    None => (option, None),
                };
                let name = *VALUES
                    .iter()
                    .find(|known| **known == name)
                    .ok_or_else(|| usage(format!("unknown option {name}")))?;
                let value = match inline {
                    Some(value) => value,
                    None => rest
                        .next()
                        .cloned()
                        .ok_or_else(|| usage(format!("{name} needs a value")))?,
                };
                if values.iter().any(|(known, _)| *known == name) {
                    return Err(usage(format!("{name} given twice")));
                }
                values.push((name, value));
            }
            word => words.push(word),
        }
    }
    // None: `design frame asset --file`, whose file is read after the linked board.
    let (command, allowed): (Option<Build>, &[&str]) = match words.as_slice() {
        ["issue", "show", ..] => (Some(issue_show), &[]),
        ["issue", "list"] => (Some(issue_list), &["--status", "--project"]),
        ["issue", "create"] => (
            Some(issue_create),
            &["--title", "--description-file", "--project", "--team"],
        ),
        ["issue", "update", ..] => (
            Some(issue_update),
            &[
                "--title",
                "--description-file",
                "--status",
                "--expect-revision",
            ],
        ),
        ["issue", "comment", ..] => (Some(issue_comment), &["--body-file"]),
        ["issue", "delete-comment", ..] => (Some(issue_delete_comment), &["--comment"]),
        ["session", "create"] => (
            Some(session_create),
            &["--agent", "--project", "--prompt-file"],
        ),
        ["design", "board", "list"] => (Some(|_| Ok(Command::BoardList)), &[]),
        ["design", "guide"] => (Some(|_| Ok(Command::DesignGuide)), &[]),
        ["design", "frame", "list"] => (Some(frame_list), &["--board"]),
        ["design", "frame", "show", _] => (Some(frame_show), &["--board"]),
        ["design", "frame", "put", _] => (Some(frame_put), &["--file"]),
        ["design", "frame", "asset"] => (None, &["--file", "--url"]),
        ["design", "frame", "export", _] => (Some(frame_export), &["--asset", "--board"]),
        ["design", "frame", "delete", _] => (Some(frame_delete), &["--board"]),
        _ => return Err(usage(format!("unknown command: {}", words.join(" ")))),
    };
    if let Some((name, _)) = values.iter().find(|(name, _)| !allowed.contains(name)) {
        return Err(usage(format!("{name} does not apply to this command")));
    }
    if linear && words != ["issue", "create"] {
        return Err(usage("--linear only applies to issue create"));
    }
    if all && !words.starts_with(&["issue", "delete-comment"]) {
        return Err(usage("--all only applies to issue delete-comment"));
    }
    let mut options = Options {
        words: &words,
        values,
        linear,
        all,
        stdin,
    };
    let Some(command) = command else {
        return match (options.value("--file"), options.value("--url")) {
            (Some(path), None) if path == "-" => {
                Err(usage("design frame asset does not read stdin"))
            }
            (Some(path), None) => Ok(Parsed::Asset { path, json }),
            (None, Some(url)) if !url.is_empty() => Ok(Parsed::Call {
                command: Command::FrameImage { url },
                json,
            }),
            _ => Err(usage("design frame asset needs either --file or --url")),
        };
    };
    command(&mut options).map(|command| Parsed::Call { command, json })
}

type Build = fn(&mut Options) -> Result<Command, ArgError>;

struct Options<'a> {
    words: &'a [&'a str],
    values: Vec<(&'static str, String)>,
    linear: bool,
    all: bool,
    stdin: &'a mut dyn Read,
}

impl Options<'_> {
    fn value(&mut self, name: &str) -> Option<String> {
        let index = self.values.iter().position(|(known, _)| *known == name)?;
        Some(self.values.remove(index).1)
    }

    fn required(&mut self, name: &str) -> Result<String, ArgError> {
        self.value(name)
            .ok_or_else(|| usage(format!("{name} is required")))
    }

    /// The UTF-8 text of file `name`, refused beyond `limit` bytes.
    fn text(&mut self, name: &str, limit: usize) -> Result<Option<String>, ArgError> {
        let Some(path) = self.value(name) else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        let take = (limit as u64).saturating_add(1);
        let read = if path == "-" {
            (&mut *self.stdin).take(take).read_to_end(&mut bytes)
        } else {
            fs::File::open(&path).and_then(|file| file.take(take).read_to_end(&mut bytes))
        };
        read.map_err(|error| ArgError::Input(format!("cannot read {path}: {error}")))?;
        if bytes.len() > limit {
            return Err(ArgError::Input(format!(
                "{path} is larger than {} KiB",
                limit / 1024
            )));
        }
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| ArgError::Input(format!("{path} is not UTF-8 text")))
    }

    /// The optional issue ID after `issue <verb>`.
    fn issue_id(&self) -> Result<Option<String>, ArgError> {
        match self.words[2..] {
            [] => Ok(None),
            [id] => Ok(Some(id.to_owned())),
            _ => Err(usage("too many arguments")),
        }
    }
}

fn issue_show(options: &mut Options) -> Result<Command, ArgError> {
    Ok(Command::IssueShow {
        id: options.issue_id()?,
    })
}

fn issue_list(options: &mut Options) -> Result<Command, ArgError> {
    Ok(Command::IssueList {
        status: options.value("--status"),
        project: options.value("--project"),
    })
}

fn issue_create(options: &mut Options) -> Result<Command, ArgError> {
    let team = options.value("--team");
    if team.is_some() && !options.linear {
        return Err(usage("--team needs --linear"));
    }
    Ok(Command::IssueCreate {
        title: options.required("--title")?,
        description: options.text("--description-file", usize::MAX)?,
        linear: options.linear,
        project: options.value("--project"),
        team,
    })
}

fn issue_update(options: &mut Options) -> Result<Command, ArgError> {
    let id = options.issue_id()?;
    let expect_revision = options.required("--expect-revision")?;
    let title = options.value("--title");
    let status = options.value("--status");
    let description = options.text("--description-file", usize::MAX)?;
    if title.is_none() && description.is_none() && status.is_none() {
        return Err(usage(
            "issue update needs --title, --description-file or --status",
        ));
    }
    Ok(Command::IssueUpdate {
        id,
        title,
        description,
        status,
        expect_revision,
    })
}

fn issue_comment(options: &mut Options) -> Result<Command, ArgError> {
    let id = options.issue_id()?;
    let body = options
        .text("--body-file", usize::MAX)?
        .ok_or_else(|| usage("--body-file is required"))?;
    Ok(Command::IssueComment { id, body })
}

fn issue_delete_comment(options: &mut Options) -> Result<Command, ArgError> {
    let comment = options.value("--comment");
    if comment.is_some() == options.all {
        return Err(usage(
            "issue delete-comment needs either --comment or --all",
        ));
    }
    Ok(Command::IssueDeleteComment {
        id: options.issue_id()?,
        comment,
    })
}

fn session_create(options: &mut Options) -> Result<Command, ArgError> {
    Ok(Command::SessionCreate {
        agent: options.value("--agent"),
        project: options.value("--project"),
        prompt: options.text("--prompt-file", SESSION_PROMPT_LIMIT)?,
    })
}

fn frame_list(options: &mut Options) -> Result<Command, ArgError> {
    Ok(Command::FrameList {
        board: options.value("--board"),
    })
}

fn frame_show(options: &mut Options) -> Result<Command, ArgError> {
    Ok(Command::FrameShow {
        id: options.words[3].to_owned(),
        board: options.value("--board"),
    })
}

fn frame_delete(options: &mut Options) -> Result<Command, ArgError> {
    Ok(Command::FrameDelete {
        id: options.words[3].to_owned(),
        board: options.value("--board"),
    })
}

fn frame_export(options: &mut Options) -> Result<Command, ArgError> {
    Ok(Command::FrameExport {
        id: options.words[3].to_owned(),
        asset: options.required("--asset")?,
        board: options.value("--board"),
    })
}

fn frame_put(options: &mut Options) -> Result<Command, ArgError> {
    let html = options
        .text("--file", DESIGN_FRAME_LIMIT)?
        .ok_or_else(|| usage("--file is required"))?;
    Ok(Command::FramePut {
        id: options.words[3].to_owned(),
        html,
    })
}

/// The import of file `path` of [`Parsed::Asset`] into `board`; the error exits with 1.
pub fn asset(path: &str, board: String) -> Result<Command, String> {
    let data =
        read_asset(Path::new(path)).map_err(|error| format!("cannot import {path}: {error}"))?;
    let extension = Path::new(path)
        .extension()
        .map_or_else(String::new, |extension| {
            extension.to_string_lossy().to_ascii_lowercase()
        });
    Ok(Command::FrameAsset {
        extension,
        data: STANDARD.encode(data),
        board: Some(board),
    })
}

/// A regular local file: never a network share, a final link, a pipe or a device.
fn read_asset(path: &Path) -> io::Result<Vec<u8>> {
    // Resolved against the current directory, which may itself be a share.
    let path = path::absolute(path)?;
    #[cfg(windows)]
    let file = open_local_windows(&path)?;
    #[cfg(not(windows))]
    let file = {
        // Checked before opening: opening a pipe would wait for a writer, a device may react.
        if !fs::symlink_metadata(&path)?.is_file() {
            return Err(io::Error::other(
                "not a regular file (links, pipes and devices are refused)",
            ));
        }
        let mut options = fs::OpenOptions::new();
        options.read(true);
        // Closes the race with a file swapped since the check.
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        options.open(&path)?
    };
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::other("not a regular file"));
    }
    let too_large = || io::Error::other("larger than 32 MiB");
    if metadata.len() > DESIGN_ASSET_LIMIT as u64 {
        return Err(too_large());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(DESIGN_ASSET_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > DESIGN_ASSET_LIMIT {
        return Err(too_large());
    }
    Ok(bytes)
}

/// Opens a file of a local drive without following any link, junction or mount point of its
/// chain: one of them could lead to a network share that the drive type does not reveal.
#[cfg(windows)]
fn open_local_windows(path: &Path) -> io::Result<fs::File> {
    use path::{Component, Prefix};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_SHARE_WRITE: u32 = 0x2;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    let refused = |message: &'static str| Err(io::Error::other(message));

    let mut components = path.components();
    let (Some(Component::Prefix(prefix)), Some(Component::RootDir)) =
        (components.next(), components.next())
    else {
        return refused("only local disk paths are accepted");
    };
    match prefix.kind() {
        // A drive letter may be a mapped network share.
        Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) if !remote_drive(drive) => {}
        _ => return refused("only local disk paths are accepted"),
    }
    let mut current = path::PathBuf::from(prefix.as_os_str());
    current.push(path::MAIN_SEPARATOR_STR);
    // A name with a drive or root, kept whole by a verbatim path or as `D:x`, would replace
    // the drive checked above when pushed; ':' also names an alternate data stream.
    let plain = |name: &std::ffi::OsStr| {
        !name
            .as_encoded_bytes()
            .iter()
            .any(|byte| matches!(byte, b':' | b'/'))
    };
    let Some(Component::Normal(file_name)) = components.next_back() else {
        return refused("not a regular file");
    };
    if !plain(file_name) {
        return refused("only plain file names are accepted");
    }
    // Held with data access and without FILE_SHARE_DELETE: no directory checked here can be
    // renamed, removed or replaced by a link until the file is open.
    let mut parents = Vec::new();
    for directory in components {
        let Component::Normal(name) = directory else {
            return refused("only plain directory names are accepted");
        };
        if !plain(name) {
            return refused("only plain directory names are accepted");
        }
        current.push(name);
        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&current)?;
        let metadata = handle.metadata()?;
        if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return refused("links, junctions and mount points are refused");
        }
        parents.push(handle);
    }
    current.push(file_name);
    // Without backup semantics a directory fails to open; a final link is opened, not followed.
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&current)?;
    if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return refused("links are refused");
    }
    Ok(file)
}

#[cfg(windows)]
fn remote_drive(drive: u8) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    const DRIVE_REMOTE: u32 = 4;
    let root = [u16::from(drive), u16::from(b':'), u16::from(b'\\'), 0];
    // SAFETY: `root` is a NUL-terminated UTF-16 string that outlives the call.
    unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_REMOTE }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(args: &str, stdin: &str) -> Result<Parsed, ArgError> {
        let args: Vec<String> = args.split(' ').map(str::to_owned).collect();
        parse(&args, &mut stdin.as_bytes())
    }

    fn call(command: Command, json: bool) -> Result<Parsed, ArgError> {
        Ok(Parsed::Call { command, json })
    }

    #[test]
    fn texts_come_from_files_or_stdin() {
        let path = std::env::temp_dir().join(format!("soreno-cli-args-{}", std::process::id()));
        fs::write(&path, "# Body\n").unwrap();
        let result = run(
            &format!("issue comment SOR-1 --body-file {} --json", path.display()),
            "",
        );
        fs::remove_file(&path).unwrap();
        assert_eq!(
            result,
            call(
                Command::IssueComment {
                    id: Some("SOR-1".into()),
                    body: "# Body\n".into(),
                },
                true,
            )
        );
        assert_eq!(
            run("design frame put f1 --file -", "<p>x</p>"),
            call(
                Command::FramePut {
                    id: "f1".into(),
                    html: "<p>x</p>".into(),
                },
                false,
            )
        );
        assert_eq!(
            run(
                "issue create --linear --team ENG --title=Fix --description-file -",
                "text"
            ),
            call(
                Command::IssueCreate {
                    title: "Fix".into(),
                    description: Some("text".into()),
                    linear: true,
                    project: None,
                    team: Some("ENG".into()),
                },
                false,
            )
        );
        assert_eq!(
            run(
                "session create --agent omp --project Soreno --prompt-file -",
                "Fix it"
            ),
            call(
                Command::SessionCreate {
                    agent: Some("omp".into()),
                    project: Some("Soreno".into()),
                    prompt: Some("Fix it".into()),
                },
                false,
            )
        );
        assert!(matches!(
            run("issue comment --body-file /nonexistent/soreno", ""),
            Err(ArgError::Input(_))
        ));
        assert_eq!(
            run("design frame show home --board b1", ""),
            call(
                Command::FrameShow {
                    id: "home".into(),
                    board: Some("b1".into()),
                },
                false,
            )
        );
        assert_eq!(
            run(
                "design frame export --asset soreno-asset:ab --board b1 -- -home",
                ""
            ),
            call(
                Command::FrameExport {
                    id: "-home".into(),
                    asset: "soreno-asset:ab".into(),
                    board: Some("b1".into()),
                },
                false,
            )
        );
    }

    #[test]
    fn frame_delete_treats_ids_after_double_dash_literally() {
        for id in ["-draft", "-h", "--help", "--json", "--"] {
            assert_eq!(
                run(&format!("design frame delete --board b1 -- {id}"), ""),
                call(
                    Command::FrameDelete {
                        id: id.into(),
                        board: Some("b1".into()),
                    },
                    false,
                )
            );
        }
        assert_eq!(
            run("design frame delete --board -- --json home", ""),
            call(
                Command::FrameDelete {
                    id: "home".into(),
                    board: Some("--".into()),
                },
                true,
            )
        );
    }

    #[test]
    fn missing_or_misplaced_options_are_usage_errors() {
        for args in [
            "issue create",
            "issue comment SOR-1",
            "issue delete-comment SOR-1",
            "issue delete-comment SOR-1 --comment c --all",
            "issue show --all",
            "design frame put f1",
            "design frame show",
            "design frame delete",
            "design frame delete -draft",
            "design frame delete --",
            "design frame delete -- -draft --json",
            "design frame delete f1 f2",
            "design frame delete f1 --file -",
            "issue show A B",
            "issue list --title x",
            "issue show --linear",
            "issue create --title x --team ENG",
            "issue list --status",
            "issue list --status a --status b",
            "issue frobnicate",
            "issue update --title x",
            "design frame put f1 --file - --board b1",
            "design board list --board b1",
            "design frame asset",
            "design frame asset --file -",
            "design frame asset --url",
            "design frame asset --url=",
            "design frame asset --file a.png --url https://example.com/image",
            "design frame asset --url https://example.com/image --board b1",
            "design frame asset a.png --file a.png",
            "design frame asset --file a.png --board b1",
            "design frame export f1",
            "design frame export --asset soreno-asset:ab",
            "design frame export f1 --asset soreno-asset:ab --file a.png",
        ] {
            assert!(matches!(run(args, ""), Err(ArgError::Usage(_))), "{args}");
        }
    }

    #[test]
    fn frame_html_is_bounded_but_issue_texts_are_not() {
        let frame = "a".repeat(DESIGN_FRAME_LIMIT);
        assert_eq!(
            run("design frame put f1 --file -", &frame),
            call(
                Command::FramePut {
                    id: "f1".into(),
                    html: frame.clone(),
                },
                false,
            )
        );
        let larger = format!("{frame}\n");
        assert!(matches!(
            run("design frame put f1 --file -", &larger),
            Err(ArgError::Input(_))
        ));
        assert!(matches!(
            run("issue comment SOR-1 --body-file -", &larger),
            Ok(Parsed::Call {
                command: Command::IssueComment { body, .. },
                ..
            }) if body == larger
        ));
    }

    /// Parsed without reading the file, then read for board b1.
    fn asset(path: &Path) -> Result<Command, String> {
        let path = path.to_str().unwrap();
        let args = ["design", "frame", "asset", "--file", path];
        let parsed = parse(&args.map(str::to_owned), &mut &b""[..]);
        assert_eq!(
            parsed,
            Ok(Parsed::Asset {
                path: path.into(),
                json: false
            })
        );
        super::asset(path, "b1".into())
    }

    fn imported(extension: &str, data: &str) -> Result<Command, String> {
        Ok(Command::FrameAsset {
            extension: extension.into(),
            data: data.into(),
            board: Some("b1".into()),
        })
    }

    #[test]
    fn assets_are_regular_local_files() {
        let dir = std::env::temp_dir().join(format!("soreno-cli-asset-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let image = dir.join("Logo.PNG");
        fs::write(&image, [1, 2, 3]).unwrap();
        let bare = dir.join("font");
        fs::write(&bare, [4]).unwrap();
        // Sparse: refused from its size, without reading 32 MiB.
        let huge = dir.join("huge.png");
        fs::File::create(&huge)
            .unwrap()
            .set_len(DESIGN_ASSET_LIMIT as u64 + 1)
            .unwrap();
        let results = [
            asset(&image),
            asset(&bare),
            asset(&huge),
            asset(&dir),
            asset(&dir.join("missing.png")),
        ];
        #[cfg(unix)]
        let unix_results = {
            let link = dir.join("link.png");
            std::os::unix::fs::symlink(&image, &link).unwrap();
            let pipe = dir.join("pipe.png");
            let name = std::ffi::CString::new(pipe.to_str().unwrap()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
            // Neither waits for a writer nor follows the link.
            [asset(&link), asset(&pipe)]
        };
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(results[0], imported("png", "AQID"));
        assert_eq!(results[1], imported("", "BA=="));
        for result in &results[2..] {
            assert!(result.is_err(), "{result:?}");
        }
        #[cfg(unix)]
        for result in &unix_results {
            assert!(result.is_err(), "{result:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn assets_accept_extended_disk_paths_but_no_share() {
        let dir = std::env::temp_dir().join(format!("soreno-cli-extended-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let image = dir.join("image.png");
        fs::write(&image, [1, 2, 3]).unwrap();
        let verbatim = dir.canonicalize().unwrap();
        let result = asset(&verbatim.join("image.png"));
        // A drive or root inside a name must not replace the checked drive once pushed.
        let (plain, verbatim) = (dir.display(), verbatim.display());
        let image = image.to_str().unwrap();
        let (drive, rooted) = image.split_at(2);
        let embedded = [
            format!(r"{plain}\{image}"),
            format!(r"{verbatim}\{image}"),
            format!(r"{plain}\{drive}image.png"),
            format!(r"{verbatim}\{drive}image.png"),
            format!(r"{verbatim}\{}", rooted.replace('\\', "/")),
            format!(r"{verbatim}\image.png:stream"),
        ]
        .map(|path| (asset(Path::new(&path)), path));
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(result, imported("png", "AQID"));
        for (result, path) in &embedded {
            assert!(result.is_err(), "{path}: {result:?}");
        }
        for share in [
            r"\\server\share\a.png",
            r"//server/share/a.png",
            r"\\?\UNC\server\share\a.png",
            r"\\.\pipe\a.png",
        ] {
            assert!(asset(Path::new(share)).is_err(), "{share}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn assets_refuse_a_redirected_directory() {
        let dir = std::env::temp_dir().join(format!("soreno-cli-link-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let link = dir.join("images");
        match std::os::windows::fs::symlink_dir(&dir, &link) {
            Ok(()) => {}
            // 1314, ERROR_PRIVILEGE_NOT_HELD: links need developer mode or elevation.
            Err(error)
                if error.kind() == io::ErrorKind::PermissionDenied
                    || error.raw_os_error() == Some(1314) =>
            {
                fs::remove_dir(dir).unwrap();
                return;
            }
            Err(error) => panic!("cannot create test directory link: {error}"),
        }
        fs::write(dir.join("image.png"), [1, 2, 3]).unwrap();
        let redirected = asset(&link.join("image.png"));
        let direct = asset(&dir.join("image.png"));
        fs::remove_dir(&link).unwrap();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(direct, imported("png", "AQID"));
        assert!(redirected.is_err());
    }

    #[test]
    fn update_needs_a_change() {
        assert!(matches!(
            run("issue update --expect-revision r", ""),
            Err(ArgError::Usage(_))
        ));
        assert_eq!(
            run(
                "issue update SOR-2 --expect-revision r --description-file -",
                "new"
            ),
            call(
                Command::IssueUpdate {
                    id: Some("SOR-2".into()),
                    title: None,
                    description: Some("new".into()),
                    status: None,
                    expect_revision: "r".into(),
                },
                false,
            )
        );
        assert_eq!(
            run("issue update --status=In-Review --expect-revision r", ""),
            call(
                Command::IssueUpdate {
                    id: None,
                    title: None,
                    description: None,
                    status: Some("In-Review".into()),
                    expect_revision: "r".into(),
                },
                false,
            )
        );
        assert!(matches!(
            run("issue update --status a --status b --expect-revision r", ""),
            Err(ArgError::Usage(_))
        ));
    }

    #[test]
    fn help_and_relay() {
        assert_eq!(parse(&[], &mut &b""[..]), Ok(Parsed::Help));
        assert_eq!(run("issue update --help", ""), Ok(Parsed::Help));
        assert_eq!(
            run("design frame delete -h -- -draft", ""),
            Ok(Parsed::Help)
        );
        assert_eq!(run("issue create --title --help", ""), Ok(Parsed::Help));
        assert_eq!(run("issue create --title -- --help", ""), Ok(Parsed::Help));
        assert_eq!(run("__relay --help", ""), Ok(Parsed::Help));
        assert_eq!(
            run("__relay \\\\.\\pipe\\soreno", ""),
            Ok(Parsed::Relay("\\\\.\\pipe\\soreno".into()))
        );
    }
}
