//! Command line of `soreno`: what it asks Soreno, with long texts read from files or stdin.
use crate::message::Command;
use std::{fs, io::Read};

pub const HELP: &str = "\
soreno: read and edit Soreno's Kanban and Design frames from an agent session.

Usage:
  soreno issue show [<ID>]
  soreno issue list [--status S] [--project P]
  soreno issue create --title T [--description-file F] [--linear [--team K]] [--project P]
  soreno issue update [<ID>] [--title T] [--description-file F] [--status S] --expect-revision R
  soreno issue comment [<ID>] --body-file F
  soreno design board list
  soreno design guide
  soreno design frame list [--board B]
  soreno design frame show <ID> [--board B]
  soreno design frame put <ID> --file F
  soreno design frame delete <ID> [--board B]
  soreno --help

Options:
  --json                  print the result as JSON (every command)
  --status S              issue list: only issues with this status; issue update: move the issue to this status
  --project P             issue list/create: the project
  --title T               the issue title
  --description-file F    the issue description, Markdown
  --linear                issue create: create it in Linear instead of the local Kanban
  --team K                issue create --linear: the Linear team key (ENG for ENG-12), or Workspace/KEY when several workspaces use it; required when several Linear workspaces are connected and the project is not linked to a Linear project
  --expect-revision R     issue update: the revision `issue show` printed; refused if the issue changed since
  --body-file F           issue comment: the comment, Markdown
  --board B               design frame list/show: a board id from `design board list`; default: this session's board
                          design frame delete: require that this session is linked to B
  --file F                design frame put: the frame's HTML
  --                      treat all following arguments literally, e.g. soreno design frame delete -- -draft

Long texts are only read from files: F is a path, or `-` for stdin.
<ID> defaults to the issue linked to this session.
`issue update` needs --title, --description-file or --status; --description-file replaces the whole description.
Example: soreno issue update SOR-7 --status \"In Review\" --expect-revision R
Images of an issue are downloaded next to it: keep their paths in a description you write back.
`design frame put` and `design frame delete` only change this session's board; read `design guide` first.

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
    "--file",
    "--board",
    "--team",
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
    let (mut json, mut linear) = (false, false);
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--" => {
                words.extend(rest.map(String::as_str));
                break;
            }
            "--json" => json = true,
            "--linear" => linear = true,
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
    let (command, allowed): (Build, &[&str]) = match words.as_slice() {
        ["issue", "show", ..] => (issue_show, &[]),
        ["issue", "list"] => (issue_list, &["--status", "--project"]),
        ["issue", "create"] => (
            issue_create,
            &["--title", "--description-file", "--project", "--team"],
        ),
        ["issue", "update", ..] => (
            issue_update,
            &[
                "--title",
                "--description-file",
                "--status",
                "--expect-revision",
            ],
        ),
        ["issue", "comment", ..] => (issue_comment, &["--body-file"]),
        ["design", "board", "list"] => (|_| Ok(Command::BoardList), &[]),
        ["design", "guide"] => (|_| Ok(Command::DesignGuide), &[]),
        ["design", "frame", "list"] => (frame_list, &["--board"]),
        ["design", "frame", "show", _] => (frame_show, &["--board"]),
        ["design", "frame", "put", _] => (frame_put, &["--file"]),
        ["design", "frame", "delete", _] => (frame_delete, &["--board"]),
        _ => return Err(usage(format!("unknown command: {}", words.join(" ")))),
    };
    if let Some((name, _)) = values.iter().find(|(name, _)| !allowed.contains(name)) {
        return Err(usage(format!("{name} does not apply to this command")));
    }
    if linear && words != ["issue", "create"] {
        return Err(usage("--linear only applies to issue create"));
    }
    let mut options = Options {
        words: &words,
        values,
        linear,
        stdin,
    };
    command(&mut options).map(|command| Parsed::Call { command, json })
}

type Build = fn(&mut Options) -> Result<Command, ArgError>;

struct Options<'a> {
    words: &'a [&'a str],
    values: Vec<(&'static str, String)>,
    linear: bool,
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

    fn text(&mut self, name: &str) -> Result<Option<String>, ArgError> {
        let Some(path) = self.value(name) else {
            return Ok(None);
        };
        let read = if path == "-" {
            let mut bytes = Vec::new();
            self.stdin.read_to_end(&mut bytes).map(|_| bytes)
        } else {
            fs::read(&path)
        };
        let bytes =
            read.map_err(|error| ArgError::Input(format!("cannot read {path}: {error}")))?;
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
        description: options.text("--description-file")?,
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
    let description = options.text("--description-file")?;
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
        .text("--body-file")?
        .ok_or_else(|| usage("--body-file is required"))?;
    Ok(Command::IssueComment { id, body })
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

fn frame_put(options: &mut Options) -> Result<Command, ArgError> {
    let html = options
        .text("--file")?
        .ok_or_else(|| usage("--file is required"))?;
    Ok(Command::FramePut {
        id: options.words[3].to_owned(),
        html,
    })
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
        ] {
            assert!(matches!(run(args, ""), Err(ArgError::Usage(_))), "{args}");
        }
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
