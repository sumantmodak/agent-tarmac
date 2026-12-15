use crate::git;
use serde::{Deserialize, Serialize};
use std::collections::{hash_map::DefaultHasher, HashMap};
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const FILE_LIMIT: usize = 100;
const PATCH_LIMIT: usize = 262_144;
const TOTAL_LIMIT: usize = 2_097_152;
const LINE_LIMIT: usize = 4096;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub session_id: Option<String>,
    pub root: String,
    pub branch: String,
    pub head: String,
    pub files: Vec<ReviewFile>,
    pub total_files: usize,
    pub notice: Option<String>,
    pub is_repository: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSummary {
    pub root: String,
    pub count: usize,
    pub is_repository: bool,
}

#[derive(Debug)]
pub struct ResolvedRoot {
    pub root: String,
    pub is_repository: bool,
}

pub struct ReviewLocation {
    pub repository: String,
    pub directory: Result<Option<String>, String>,
}

#[derive(Clone)]
struct Checkout {
    root: String,
    common: PathBuf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFile {
    pub id: String,
    pub path: String,
    pub original_path: Option<String>,
    pub comparison: String,
    pub status: String,
    pub fingerprint: String,
    pub hunks: Vec<Hunk>,
    pub notice: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Hunk {
    pub header: String,
    pub rows: Vec<Row>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub kind: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub hunk: usize,
    pub start_row: usize,
    pub end_row: usize,
    pub start_column: usize,
    pub end_column: usize,
}

// Bound both output and runtime; never let a large diff allocate without a limit.
fn run(repo: &str, args: &[&str], limit: usize) -> Result<Vec<u8>, String> {
    let mut child = git::command(repo)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run Git: {e}"))?;
    let stdout = child.stdout.take().ok_or("Git stdout unavailable")?;
    let stderr = child.stderr.take().ok_or("Git stderr unavailable")?;
    let (tx, rx) = mpsc::channel();
    for (is_stdout, pipe, cap) in [
        (true, Box::new(stdout) as Box<dyn Read + Send>, limit),
        (false, Box::new(stderr) as Box<dyn Read + Send>, 65_536),
    ] {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = pipe.take(cap as u64 + 1).read_to_end(&mut bytes);
            let _ = tx.send((is_stdout, result.map(|_| bytes), cap));
        });
    }
    drop(tx);
    let start = Instant::now();
    let mut output = Vec::new();
    let mut error = Vec::new();
    for _ in 0..2 {
        let received = rx.recv_timeout(Duration::from_secs(8).saturating_sub(start.elapsed()));
        let parsed = match received {
            Ok((is_stdout, Ok(bytes), cap)) if bytes.len() <= cap => Ok((is_stdout, bytes)),
            Ok((_, Ok(_), _)) => Err("Git output exceeds the review size limit.".to_owned()),
            Ok((_, Err(e), _)) => Err(format!("Could not read Git output: {e}")),
            Err(_) => Err("Git review timed out (8 seconds).".to_owned()),
        };
        match parsed {
            Ok((true, bytes)) => output = bytes,
            Ok((false, bytes)) => error = bytes,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        }
    }
    let result = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if start.elapsed() > Duration::from_secs(8) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Git review timed out (8 seconds).".into());
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    if result.success() {
        Ok(output)
    } else {
        Err(format!(
            "Git review failed: {}",
            String::from_utf8_lossy(&error).trim()
        ))
    }
}

fn text(repo: &str, args: &[&str]) -> Result<String, String> {
    String::from_utf8(run(repo, args, TOTAL_LIMIT)?)
        .map(|s| s.trim_end_matches(['\r', '\n']).to_owned())
        .map_err(|_| "Git metadata is not valid UTF-8".into())
}

fn checkout(path: &str) -> Result<Checkout, String> {
    let metadata = text(
        path,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
        ],
    )?;
    let mut lines = metadata.lines();
    let root = lines.next().ok_or("Missing Git checkout root")?;
    let common = lines.next().ok_or("Missing Git common directory")?;
    if lines.next().is_some() {
        return Err("Unsupported Git directory metadata".into());
    }
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let root = root.to_str().ok_or("Git directory is not valid UTF-8")?;
    Ok(Checkout {
        root: crate::session_names::clean_windows_path(root),
        common: std::fs::canonicalize(common).map_err(|e| e.to_string())?,
    })
}

fn resolve_checkout(repo: &Checkout, target: &Checkout) -> Result<ResolvedRoot, String> {
    if repo.common != target.common {
        return Err("The session's recorded directory belongs to a different repository. Resume it in the correct repository before reviewing.".into());
    }
    Ok(ResolvedRoot {
        root: target.root.clone(),
        is_repository: repo.root == target.root,
    })
}

pub fn resolve_root(repository: &str, cwd: Option<&str>) -> Result<ResolvedRoot, String> {
    let repo = checkout(repository)?;
    let Some(cwd) = cwd.filter(|s| !s.is_empty()) else {
        return resolve_checkout(&repo, &repo);
    };
    if cwd == repository {
        return resolve_checkout(&repo, &repo);
    }
    let target = checkout(cwd)
        .map_err(|e| format!("The session's recorded working directory is unavailable: {e}"))?;
    resolve_checkout(&repo, &target)
}

fn parallel_map<T: Sync, U: Send>(
    items: &[T],
    work: impl Fn(&T) -> U + Sync,
) -> Result<Vec<U>, String> {
    std::thread::scope(|scope| {
        let workers = items.len().min(4);
        let handles: Vec<_> = (0..workers)
            .map(|worker| {
                let work = &work;
                scope.spawn(move || {
                    items
                        .iter()
                        .enumerate()
                        .skip(worker)
                        .step_by(workers)
                        .map(|(index, item)| (index, work(item)))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        let mut results = Vec::with_capacity(items.len());
        for handle in handles {
            results.extend(handle.join().map_err(|_| "Review count worker failed")?);
        }
        results.sort_unstable_by_key(|(index, _)| *index);
        Ok(results.into_iter().map(|(_, result)| result).collect())
    })
}

pub fn change_counts(
    locations: &[ReviewLocation],
) -> Result<Vec<Result<ChangeSummary, String>>, String> {
    change_counts_with(locations, checkout, change_count)
}

fn change_counts_with(
    locations: &[ReviewLocation],
    resolve: impl Fn(&str) -> Result<Checkout, String> + Sync,
    count: impl Fn(&str) -> Result<usize, String> + Sync,
) -> Result<Vec<Result<ChangeSummary, String>>, String> {
    let mut directories = HashMap::new();
    for location in locations {
        if let Ok(directory) = &location.directory {
            directories.insert(location.repository.as_str(), ());
            if let Some(directory) = directory.as_deref().filter(|s| !s.is_empty()) {
                directories.insert(directory, ());
            }
        }
    }
    let directories: Vec<_> = directories.into_keys().collect();
    let checkouts = parallel_map(&directories, |path| resolve(path))?;
    let checkouts: HashMap<_, _> = directories.into_iter().zip(checkouts).collect();
    let scopes: Vec<_> = locations
        .iter()
        .map(|location| {
            let directory = location.directory.as_ref().map_err(Clone::clone)?;
            let repo = checkouts[location.repository.as_str()]
                .as_ref()
                .map_err(Clone::clone)?;
            let target = match directory.as_deref().filter(|s| !s.is_empty()) {
                Some(path) => checkouts[path].as_ref().map_err(|e| {
                    format!("The session's recorded working directory is unavailable: {e}")
                })?,
                None => repo,
            };
            resolve_checkout(repo, target)
        })
        .collect();
    let roots: HashMap<_, _> = scopes
        .iter()
        .filter_map(|scope| scope.as_ref().ok().map(|scope| (scope.root.as_str(), ())))
        .collect();
    let roots: Vec<_> = roots.into_keys().collect();
    let counts = parallel_map(&roots, |root| count(root))?;
    let counts: HashMap<_, _> = roots.into_iter().zip(counts).collect();
    Ok(scopes
        .iter()
        .map(|scope| {
            let scope = scope.as_ref().map_err(Clone::clone)?;
            Ok(ChangeSummary {
                count: counts[scope.root.as_str()].clone()?,
                root: scope.root.clone(),
                is_repository: scope.is_repository,
            })
        })
        .collect())
}

fn status(repo: &str) -> Result<Vec<git::FileChange>, String> {
    git::parse_status(&run(
        repo,
        &[
            "-c",
            "diff.renames=true",
            "-c",
            "status.renames=true",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
        TOTAL_LIMIT,
    )?)
}

pub fn change_count(root: &str) -> Result<usize, String> {
    Ok(status(root)?.len())
}

fn identity(repo: &str) -> Result<(String, String), String> {
    let branch = text(repo, &["symbolic-ref", "--short", "-q", "HEAD"]);
    let head = text(repo, &["rev-parse", "--verify", "HEAD"]);
    match (branch, head) {
        (Ok(branch), Ok(head)) => Ok((branch, head)),
        (Ok(branch), Err(_)) => Ok((branch, "unborn".into())),
        (Err(_), Ok(head)) => Ok((format!("detached {}", &head[..12.min(head.len())]), head)),
        (Err(e), Err(_)) => Err(e),
    }
}

fn file_entries(changes: &[git::FileChange]) -> Vec<ReviewFile> {
    let mut files = Vec::new();
    for change in changes {
        let conflict = change.index == "U"
            || change.worktree == "U"
            || (change.index == "A" && change.worktree == "A")
            || (change.index == "D" && change.worktree == "D");
        let comparisons: Vec<(&str, &str)> = if conflict {
            vec![("conflict", "U")]
        } else if change.index == "?" {
            vec![("untracked", "?")]
        } else {
            let mut entries = Vec::new();
            if change.index != " " {
                entries.push(("staged", change.index.as_str()));
            }
            if change.worktree != " " {
                entries.push(("unstaged", change.worktree.as_str()));
            }
            entries
        };
        for (comparison, status) in comparisons {
            files.push(ReviewFile {
                id: serde_json::to_string(&(comparison, &change.path)).unwrap(),
                path: change.path.clone(),
                original_path: if comparison == "staged" {
                    change.original_path.clone()
                } else {
                    None
                },
                comparison: comparison.into(),
                status: status.into(),
                fingerprint: String::new(),
                hunks: vec![],
                notice: None,
            });
        }
    }
    files
}

fn raw_patch(root: &str, file: &ReviewFile) -> Result<Vec<u8>, String> {
    if file.comparison == "conflict" {
        return Err("Unmerged file: resolve the conflict before line-based review.".into());
    }
    if file.comparison == "untracked" {
        let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
        let path = root.join(&file.path);
        let meta = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("Symlink or non-regular file: metadata only.".into());
        }
        let path = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
        if !path.starts_with(&root) {
            return Err("File resolves outside the session worktree: metadata only.".into());
        }
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .map_err(|e| e.to_string())?
            .take(PATCH_LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > PATCH_LIMIT {
            return Err("File exceeds the 256 KiB text review limit.".into());
        }
        return Ok(bytes);
    }
    let mut args = vec![
        "-c",
        "diff.renames=true",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-relative",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--unified=3",
        "--find-renames",
        "--submodule=short",
    ];
    if file.comparison == "staged" {
        args.push("--cached");
    }
    args.extend(["--", &file.path]);
    if let Some(original) = &file.original_path {
        args.push(original);
    }
    run(root, &args, PATCH_LIMIT)
}

fn parse_hunks(patch: &str) -> Result<Vec<Hunk>, String> {
    let mut hunks: Vec<Hunk> = vec![];
    let (mut old, mut new) = (0, 0);
    for line in patch.lines() {
        if line.starts_with("@@ ") {
            let mut fields = line.split_whitespace();
            fields.next();
            let number = |s: Option<&str>, prefix: char| -> Result<u32, String> {
                s.and_then(|s| s.strip_prefix(prefix))
                    .and_then(|s| s.split(',').next())
                    .and_then(|s| s.parse().ok())
                    .ok_or_else(|| "Unsupported Git hunk header".into())
            };
            old = number(fields.next(), '-')?;
            new = number(fields.next(), '+')?;
            hunks.push(Hunk {
                header: line.into(),
                rows: vec![],
            });
        } else if let Some(hunk) = hunks.last_mut() {
            let (kind, old_line, new_line) = match line.as_bytes().first() {
                Some(b'+') => ("add", None, Some(new)),
                Some(b'-') => ("del", Some(old), None),
                Some(b' ') => ("context", Some(old), Some(new)),
                Some(b'\\') => continue,
                _ => return Err("Unsupported Git diff layout: metadata only.".into()),
            };
            if old_line.is_some() {
                old += 1;
            }
            if new_line.is_some() {
                new += 1;
            }
            hunk.rows.push(Row {
                kind: kind.into(),
                old_line,
                new_line,
                text: line[1..].into(),
            });
        }
    }
    Ok(hunks)
}

fn load_file(root: &str, head: &str, file: &mut ReviewFile) -> usize {
    let patch = match raw_patch(root, file) {
        Ok(patch) => patch,
        Err(e) => {
            file.notice = Some(e);
            return 0;
        }
    };
    let mut hash = DefaultHasher::new();
    (
        root,
        head,
        &file.id,
        &file.original_path,
        &file.status,
        &patch,
    )
        .hash(&mut hash);
    file.fingerprint = format!("{:016x}", hash.finish());
    let bytes = patch.len();
    let parsed = (|| {
        if patch.contains(&0) {
            return Err("Binary file: metadata only.".into());
        }
        let patch = std::str::from_utf8(&patch)
            .map_err(|_| "Unsupported encoding (only UTF-8 text is reviewable).")?;
        if patch.lines().any(|line| line.len() > LINE_LIMIT) || patch.lines().count() > 4000 {
            return Err("Oversized/minified text: limit is 4,000 lines and 4 KiB per line.".into());
        }
        if file.comparison == "untracked" {
            let rows: Vec<_> = patch
                .lines()
                .enumerate()
                .map(|(i, line)| Row {
                    kind: "add".into(),
                    old_line: None,
                    new_line: Some(i as u32 + 1),
                    text: line.into(),
                })
                .collect();
            return Ok(if rows.is_empty() {
                vec![]
            } else {
                vec![Hunk {
                    header: format!("@@ -0,0 +1,{} @@ (untracked)", rows.len()),
                    rows,
                }]
            });
        }
        if patch.contains("\nBinary files ") || patch.starts_with("Binary files ") {
            return Err("Binary file: metadata only.".into());
        }
        if patch
            .lines()
            .take_while(|line| !line.starts_with("@@ "))
            .any(|line| {
                (line.starts_with("index ")
                    || line.contains("file mode ")
                    || line.starts_with("old mode ")
                    || line.starts_with("new mode "))
                    && line.ends_with("160000")
            })
        {
            return Err("Submodule change: metadata only; review within the submodule.".into());
        }
        parse_hunks(patch)
    })();
    match parsed {
        Ok(hunks) if !hunks.is_empty() => file.hunks = hunks,
        Ok(_) => {
            file.notice = Some(
                "No line diff (empty file, rename/mode-only, or Git attributes). Metadata only."
                    .into(),
            )
        }
        Err(e) => file.notice = Some(e),
    }
    if !file.hunks.is_empty()
        && std::str::from_utf8(&patch).is_ok_and(|text| {
            text.lines()
                .any(|line| line == "\\ No newline at end of file")
        })
    {
        file.notice = Some("At least one side has no newline at end of file.".into());
    }
    bytes
}

pub fn snapshot(session_id: Option<&str>, root: &str) -> Result<Snapshot, String> {
    let changes = status(root)?;
    let (branch, head) = identity(root)?;
    let mut files = file_entries(&changes);
    let omitted = files.len().saturating_sub(FILE_LIMIT);
    files.truncate(FILE_LIMIT);
    let mut bytes = 0;
    for file in &mut files {
        if bytes >= TOTAL_LIMIT {
            file.notice = Some("Snapshot reached the 2 MiB text budget. Metadata only.".into());
        } else {
            let size = load_file(root, &head, file);
            if !file.hunks.is_empty() {
                if size > TOTAL_LIMIT - bytes {
                    file.hunks.clear();
                    file.notice = Some(
                        "File would exceed the 2 MiB snapshot text budget. Metadata only.".into(),
                    );
                } else {
                    bytes += size;
                }
            }
        }
    }
    if serde_json::to_string(&changes).map_err(|e| e.to_string())?
        != serde_json::to_string(&status(root)?).map_err(|e| e.to_string())?
        || identity(root)?.1 != head
    {
        return Err("Git status changed while reading. Refresh changes.".into());
    }
    Ok(Snapshot {
        session_id: session_id.map(str::to_owned), root: root.into(), branch, head, files, is_repository: false,
        total_files: changes.len(),
        notice: (omitted > 0).then(|| format!("Showing the first {FILE_LIMIT} comparison entries; {omitted} omitted by the review limit.")),
    })
}

fn slice_utf16(text: &str, start: usize, end: usize) -> Result<String, String> {
    let units: Vec<_> = text.encode_utf16().collect();
    let slice = units
        .get(start..end)
        .ok_or("Selection columns are no longer valid")?;
    String::from_utf16(slice).map_err(|_| "Selection splits a Unicode character".into())
}

pub fn selected_text(hunk: &Hunk, selection: &Selection) -> Result<String, String> {
    if selection.start_row > selection.end_row {
        return Err("Invalid selection range".into());
    }
    let rows = hunk
        .rows
        .get(selection.start_row..=selection.end_row)
        .ok_or("Selection rows are no longer valid")?;
    let mut lines = vec![];
    for (i, row) in rows.iter().enumerate() {
        lines.push(slice_utf16(
            &row.text,
            if i == 0 { selection.start_column } else { 0 },
            if i + 1 == rows.len() {
                selection.end_column
            } else {
                row.text.encode_utf16().count()
            },
        )?);
    }
    let text = lines.join("\n");
    if text.is_empty() {
        return Err("Select code text first".into());
    }
    Ok(text)
}

#[allow(clippy::too_many_arguments)]
pub fn feedback(
    session: Option<(&str, &str)>,
    root: &str,
    expected_root: &str,
    file_id: &str,
    fingerprint: &str,
    selection: &Selection,
    comment: &str,
) -> Result<String, String> {
    if root != expected_root {
        return Err(
            "The review worktree changed. Refresh and reselect code; draft retained.".into(),
        );
    }
    if comment.len() > 32_768 {
        return Err("Optional instructions are limited to 32 KiB.".into());
    }
    let changes = status(root)?;
    let (branch, head) = identity(root)?;
    let mut file = file_entries(&changes)
        .into_iter()
        .find(|f| f.id == file_id)
        .ok_or("Selected change no longer exists. Refresh and reselect code; draft retained.")?;
    load_file(root, &head, &mut file);
    if fingerprint.is_empty() || fingerprint != file.fingerprint || file.hunks.is_empty() {
        return Err(
            "Selected file or baseline changed. Refresh and reselect code; draft retained.".into(),
        );
    }
    let hunk = file
        .hunks
        .get(selection.hunk)
        .ok_or("Selected hunk no longer exists")?;
    let selected = selected_text(hunk, selection)?;
    let rows = &hunk.rows[selection.start_row..=selection.end_row];
    let range = |old: bool| {
        let lines: Vec<_> = rows
            .iter()
            .filter_map(|r| if old { r.old_line } else { r.new_line })
            .collect();
        match (lines.first(), lines.last()) {
            (Some(start), Some(end)) => format!("{start}-{end}"),
            _ => "none".into(),
        }
    };
    let context = hunk
        .rows
        .iter()
        .enumerate()
        .filter(|(i, _)| *i >= selection.start_row.saturating_sub(3) && *i <= selection.end_row + 3)
        .map(|(_, r)| {
            format!(
                "{} [old:{} new:{}] {}",
                match r.kind.as_str() {
                    "add" => "+",
                    "del" => "-",
                    _ => " ",
                },
                r.old_line.map_or("-".into(), |n| n.to_string()),
                r.new_line.map_or("-".into(), |n| n.to_string()),
                r.text
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let comment = if comment.trim().is_empty() {
        "(No additional instructions.)"
    } else {
        comment
    };
    let scope = session.map_or_else(
        || "Scope: Repository changes (shared checkout)".to_owned(),
        |(id, agent)| format!("Session: {id}\nAgent: {agent}"),
    );
    Ok(format!(
        "Review context\n{scope}\nWorktree: {root}\nBranch: {branch}\nHEAD: {head}\nFile: {}\nOriginal path: {}\nComparison: {}\nSelected lines: old {} / new {}\nColumns (UTF-16, zero-based, end exclusive): {}-{}\n\nExact selected text:\n{selected}\n\nSurrounding diff context (not an apply-ready patch):\n{context}\n\nComment:\n{comment}",
        file.path, file.original_path.as_deref().unwrap_or("-"), file.comparison,
        range(true), range(false), selection.start_column, selection.end_column,
    ))
}

#[cfg(test)]
#[path = "review_tests.rs"]
mod tests;
