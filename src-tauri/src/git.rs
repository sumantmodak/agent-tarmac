use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    path: String,
    name: String,
    branch: Option<String>,
    worktree: Option<String>,
}

impl Repository {
    pub fn path(&self) -> &str {
        &self.path
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub(super) path: String,
    pub(super) original_path: Option<String>,
    pub(super) index: String,
    pub(super) worktree: String,
}

#[derive(Serialize)]
pub struct GitStatus {
    branch: String,
    files: Vec<FileChange>,
}

#[derive(Serialize)]
pub struct GitCommit {
    id: String,
    author: String,
    date: String,
    subject: String,
}

pub(super) fn command(repo: &str) -> Command {
    let mut command = Command::new("git");
    command.args(["--no-pager", "--literal-pathspecs", "-C", repo]);
    command.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

fn checked(output: std::io::Result<Output>) -> Result<Vec<u8>, String> {
    let output = output.map_err(|e| format!("Could not run Git: {e}"))?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

fn git(repo: &str, args: &[&str]) -> Result<String, String> {
    checked(command(repo).args(args).output()).map(|b| String::from_utf8_lossy(&b).into_owned())
}

pub fn repository(path: &str) -> Result<Repository, String> {
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let root = root.trim_end_matches(['\r', '\n']);
    let canonical = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let path = canonical.to_string_lossy().to_string();
    // Git and PowerShell accept normal drive paths; strip the Win32 extended prefix.
    let path = if let Some(unc) = path.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{unc}")
    } else {
        path.strip_prefix("\\\\?\\").unwrap_or(&path).to_owned()
    };
    let name = Path::new(&path)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    let branch = git(&path, &["symbolic-ref", "--short", "HEAD"])
        .or_else(|_| git(&path, &["rev-parse", "--short", "HEAD"]))
        .ok()
        .map(|b| b.trim().to_owned())
        .filter(|b| !b.is_empty());
    let worktree = crate::session_names::detect_worktree(Path::new(&path));
    Ok(Repository {
        path,
        name,
        branch,
        worktree,
    })
}

pub(super) fn parse_status(bytes: &[u8]) -> Result<Vec<FileChange>, String> {
    let mut fields = bytes.split(|b| *b == 0).filter(|b| !b.is_empty());
    let mut files = Vec::new();
    while let Some(field) = fields.next() {
        if field.len() < 4 || field[2] != b' ' {
            return Err("Unexpected Git status output".into());
        }
        let renamed = matches!(field[0], b'R' | b'C') || matches!(field[1], b'R' | b'C');
        let original_path = if renamed {
            Some(
                String::from_utf8(
                    fields
                        .next()
                        .ok_or("Missing source path in Git status")?
                        .to_vec(),
                )
                .map_err(|_| "Git path is not valid UTF-8")?,
            )
        } else {
            None
        };
        files.push(FileChange {
            path: String::from_utf8(field[3..].to_vec())
                .map_err(|_| "Git path is not valid UTF-8")?,
            original_path,
            index: (field[0] as char).to_string(),
            worktree: (field[1] as char).to_string(),
        });
    }
    Ok(files)
}

pub fn status(repo: &str) -> Result<GitStatus, String> {
    let bytes = checked(
        command(repo)
            .args(["status", "--porcelain=v1", "-z", "--untracked-files=all"])
            .output(),
    )?;
    let branch = git(repo, &["symbolic-ref", "--short", "HEAD"])
        .or_else(|_| git(repo, &["rev-parse", "--short", "HEAD"]))?;
    Ok(GitStatus {
        branch: branch.trim().to_owned(),
        files: parse_status(&bytes)?,
    })
}

fn relative_path(path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if path.as_os_str().is_empty()
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err("Expected a repository-relative file path".into());
    }
    Ok(path.to_owned())
}

pub fn diff(repo: &str, path: &str, staged: bool, untracked: bool) -> Result<String, String> {
    let relative = relative_path(path)?;
    if untracked {
        use std::io::Read;
        let root = std::fs::canonicalize(repo).map_err(|e| e.to_string())?;
        let file_path = std::fs::canonicalize(root.join(relative)).map_err(|e| e.to_string())?;
        if !file_path.starts_with(&root) {
            return Err("Cannot preview a file outside the repository".into());
        }
        let file = std::fs::File::open(file_path).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(1_048_577)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > 1_048_576 {
            return Ok("Preview unavailable: file exceeds 1 MiB.".into());
        }
        if bytes.contains(&0) {
            return Ok("Binary file -- no text preview.".into());
        }
        return Ok(String::from_utf8_lossy(&bytes).into_owned());
    }
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--no-color"];
    if staged {
        args.push("--cached");
    }
    args.extend(["--", path]);
    let text = git(repo, &args)?;
    if text.len() > 1_048_576 {
        Ok("Preview unavailable: diff exceeds 1 MiB.".into())
    } else {
        Ok(text)
    }
}

pub fn stage(repo: &str, path: &str, original: Option<&str>, staged: bool) -> Result<(), String> {
    relative_path(path)?;
    if let Some(original) = original {
        relative_path(original)?;
    }
    let has_head = git(repo, &["rev-parse", "--verify", "HEAD"]).is_ok();
    let mut args = if staged {
        vec!["add", "-A", "--", path]
    } else if has_head {
        vec!["reset", "-q", "HEAD", "--", path]
    } else {
        vec!["rm", "--cached", "-f", "--", path]
    };
    if let Some(original) = original {
        args.push(original);
    }
    git(repo, &args).map(|_| ())
}

pub fn history(repo: &str) -> Result<Vec<GitCommit>, String> {
    // An unborn repository has no log, but is still a valid workspace.
    if git(repo, &["rev-parse", "--verify", "HEAD"]).is_err() {
        git(repo, &["rev-parse", "--git-dir"])?;
        return Ok(vec![]);
    }
    let output = git(repo, &["log", "-30", "--format=%H%x00%an%x00%aI%x00%s%x00"])?;
    Ok(output
        .split('\0')
        .collect::<Vec<_>>()
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| GitCommit {
            id: c[0].trim_start_matches('\n').to_owned(),
            author: c[1].to_owned(),
            date: c[2].to_owned(),
            subject: c[3].to_owned(),
        })
        .collect())
}

pub fn commit(repo: &str, message: &str) -> Result<(), String> {
    if message.trim().is_empty() {
        return Err("Enter a commit message first.".into());
    }
    git(repo, &["commit", "-m", message]).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "agency-shell-test-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir(&path).unwrap();
            let repo = path.to_str().unwrap();
            git(repo, &["init"]).unwrap();
            git(repo, &["config", "user.name", "Test"]).unwrap();
            git(repo, &["config", "user.email", "test@example.invalid"]).unwrap();
            git(repo, &["config", "commit.gpgsign", "false"]).unwrap();
            git(repo, &["config", "core.hooksPath", ".no-hooks"]).unwrap();
            Self(path)
        }
        fn repo(&self) -> &str {
            self.0.to_str().unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn parses_renames_and_unusual_filenames() {
        let files = parse_status(b"R  new name.txt\0old name.txt\0?? a\nb.txt\0").unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].original_path.as_deref(), Some("old name.txt"));
        assert_eq!(files[1].path, "a\nb.txt");
    }

    #[test]
    fn git_workflow_including_unborn_repository_and_literal_paths() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        let name = "file[1].txt";
        std::fs::write(fixture.0.join(name), "hello\n").unwrap();
        assert!(history(repo).unwrap().is_empty());
        assert_eq!(status(repo).unwrap().files[0].index, "?");
        assert_eq!(diff(repo, name, false, true).unwrap(), "hello\n");
        stage(repo, name, None, true).unwrap();
        assert_eq!(status(repo).unwrap().files[0].index, "A");
        stage(repo, name, None, false).unwrap();
        assert!(fixture.0.join(name).exists());
        assert_eq!(status(repo).unwrap().files[0].index, "?");
        stage(repo, name, None, true).unwrap();
        commit(repo, "First commit").unwrap();
        assert!(status(repo).unwrap().files.is_empty());
        assert_eq!(history(repo).unwrap()[0].subject, "First commit");
        std::fs::write(fixture.0.join(name), "updated\n").unwrap();
        assert!(diff(repo, name, false, false).unwrap().contains("+updated"));
        stage(repo, name, None, true).unwrap();
        assert!(diff(repo, name, true, false).unwrap().contains("+updated"));
        stage(repo, name, None, false).unwrap();
        assert_eq!(status(repo).unwrap().files[0].worktree, "M");
    }

    #[test]
    fn rejects_preview_path_traversal() {
        assert!(relative_path("..\\secret").is_err());
        assert!(relative_path("C:\\secret").is_err());
    }
}
