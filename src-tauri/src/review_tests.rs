use super::*;
use std::path::PathBuf;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "tarmac-review-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir(&path).unwrap();
        let f = Self(path);
        f.git(&["init", "-b", "main"]);
        f.git(&["config", "user.name", "Review Test"]);
        f.git(&["config", "user.email", "test@example.invalid"]);
        f.git(&["config", "commit.gpgsign", "false"]);
        f.git(&["config", "core.hooksPath", ".no-hooks"]);
        f.git(&["config", "core.autocrlf", "false"]);
        f
    }
    fn repo(&self) -> &str {
        self.0.to_str().unwrap()
    }
    fn git(&self, args: &[&str]) -> Vec<u8> {
        run(self.repo(), args, TOTAL_LIMIT).unwrap()
    }
    fn write(&self, name: &str, content: impl AsRef<[u8]>) {
        std::fs::write(self.0.join(name), content).unwrap();
    }
    fn commit(&self) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-m", "fixture"]);
    }
    fn snapshot(&self) -> Snapshot {
        snapshot(Some("session-one"), self.repo()).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn full_selection(file: &ReviewFile) -> Selection {
    let rows = &file.hunks[0].rows;
    Selection {
        hunk: 0,
        start_row: 0,
        end_row: rows.len() - 1,
        start_column: 0,
        end_column: rows.last().unwrap().text.encode_utf16().count(),
    }
}
fn prepare(f: &Fixture, file: &ReviewFile, session: &str) -> Result<String, String> {
    feedback(
        Some((session, "Copilot")),
        f.repo(),
        f.repo(),
        &file.id,
        &file.fingerprint,
        &full_selection(file),
        "Please fix this",
    )
}

#[test]
fn selected_context_does_not_require_comment_but_instruction_size_is_bounded() {
    let f = Fixture::new();
    f.write("context.txt", "Selected code\n");
    let state = f.snapshot();
    let file = &state.files[0];
    let make = |comment: &str| {
        feedback(
            Some(("original-session", "Copilot")),
            f.repo(),
            f.repo(),
            &file.id,
            &file.fingerprint,
            &full_selection(file),
            comment,
        )
    };
    for comment in ["", "  "] {
        let context = make(comment).unwrap();
        assert!(context.contains("Exact selected text:\nSelected code"));
        assert!(context.contains("No additional instructions."));
        assert!(context.starts_with("Review context\nSession: original-session\n"));
    }
    assert!(make(&"a".repeat(32_769)).unwrap_err().contains("32 KiB"));
}

#[test]
fn distinguishes_index_worktree_and_untracked_without_mutation() {
    let f = Fixture::new();
    f.write("file[1].txt", "original\n");
    f.commit();
    f.write("file[1].txt", "staged\n");
    f.git(&["add", "--", "file[1].txt"]);
    f.write("file[1].txt", "working\n");
    f.write("-untracked & test.txt", "new\n");
    let index = f.git(&["ls-files", "--stage", "-z"]);
    let state = f.snapshot();
    assert_eq!(state.total_files, 2);
    assert_eq!(state.files.len(), 3);
    let staged = state
        .files
        .iter()
        .find(|f| f.comparison == "staged")
        .unwrap();
    let unstaged = state
        .files
        .iter()
        .find(|f| f.comparison == "unstaged")
        .unwrap();
    assert_eq!(staged.hunks[0].rows[0].text, "original");
    assert_eq!(staged.hunks[0].rows[1].text, "staged");
    assert_eq!(unstaged.hunks[0].rows[0].text, "staged");
    assert_eq!(unstaged.hunks[0].rows[1].text, "working");
    let new = state
        .files
        .iter()
        .find(|f| f.comparison == "untracked")
        .unwrap();
    assert_eq!(new.hunks[0].rows[0].new_line, Some(1));
    assert_eq!(new.hunks[0].rows[0].old_line, None);
    assert!(prepare(&f, new, "original-session")
        .unwrap()
        .contains("Session: original-session"));
    assert_eq!(index, f.git(&["ls-files", "--stage", "-z"]));
    assert_eq!(
        std::fs::read(f.0.join("file[1].txt")).unwrap(),
        b"working\n"
    );
}

#[test]
fn supports_unborn_added_deleted_renamed_and_mode_only_files() {
    let f = Fixture::new();
    f.write("new.txt", "new\n");
    assert_eq!(f.snapshot().head, "unborn");
    f.git(&["add", "--", "new.txt"]);
    assert!(!f.snapshot().files[0].hunks.is_empty());
    f.write("delete.txt", "remove\n");
    f.commit();
    f.git(&["mv", "new.txt", "renamed.txt"]);
    std::fs::remove_file(f.0.join("delete.txt")).unwrap();
    let state = f.snapshot();
    let renamed = state.files.iter().find(|f| f.status == "R").unwrap();
    assert_eq!(renamed.original_path.as_deref(), Some("new.txt"));
    assert!(renamed.hunks.is_empty());
    assert!(renamed
        .notice
        .as_ref()
        .unwrap()
        .contains("rename/mode-only"));
    let deleted = state.files.iter().find(|f| f.status == "D").unwrap();
    assert_eq!(deleted.hunks[0].rows[0].old_line, Some(1));
    assert_eq!(deleted.hunks[0].rows[0].new_line, None);
}

#[test]
fn metadata_fallbacks_never_expose_partial_or_lossy_text() {
    let f = Fixture::new();
    f.write("binary.bin", [0, 1, 2]);
    f.write("encoding.txt", [0xff, 0xfe, 0x61]);
    f.write("huge.txt", vec![b'a'; PATCH_LIMIT + 1]);
    f.write("minified.js", "a".repeat(LINE_LIMIT + 1));
    f.write("many.txt", "line\n".repeat(4001));
    for file in &f.snapshot().files {
        assert!(file.hunks.is_empty(), "{}", file.path);
        assert!(file.notice.is_some(), "{}", file.path);
    }
    f.git(&["add", "-A"]);
    for file in &f.snapshot().files {
        assert!(file.hunks.is_empty(), "{}", file.path);
        assert!(file.notice.is_some());
    }
}

#[test]
fn rejects_changed_selection_baseline_and_worktree() {
    let f = Fixture::new();
    f.write("code.txt", "before\n");
    f.commit();
    f.write("code.txt", "after\n");
    let state = f.snapshot();
    let file = &state.files[0];
    assert!(prepare(&f, file, "one").is_ok());
    let wrong_root = feedback(
        Some(("one", "Copilot")),
        f.repo(),
        "elsewhere",
        &file.id,
        &file.fingerprint,
        &full_selection(file),
        "fix",
    );
    assert!(wrong_root.unwrap_err().contains("worktree changed"));
    f.write("code.txt", "changed again\n");
    assert!(prepare(&f, file, "one").unwrap_err().contains("changed"));
    f.write("code.txt", "after\n");
    f.write("another.txt", "another\n");
    f.git(&["add", "--", "another.txt"]);
    f.git(&["commit", "-m", "new baseline"]);
    assert!(prepare(&f, file, "one").unwrap_err().contains("changed"));
}

#[test]
fn selected_context_is_file_and_range_bound_with_unicode_columns() {
    let f = Fixture::new();
    f.write("chosen.txt", "one\ntwo\n");
    f.write("other.txt", "MUST NOT LEAK\n");
    let state = f.snapshot();
    let file = state.files.iter().find(|f| f.path == "chosen.txt").unwrap();
    let selection = Selection {
        hunk: 0,
        start_row: 1,
        end_row: 1,
        start_column: 1,
        end_column: 3,
    };
    let context = feedback(
        Some(("one", "Copilot")),
        f.repo(),
        f.repo(),
        &file.id,
        &file.fingerprint,
        &selection,
        "comment",
    )
    .unwrap();
    assert!(context.contains("Exact selected text:\nwo\n"));
    assert!(context.contains("old none / new 2-2"));
    assert!(!context.contains("MUST NOT LEAK"));
    assert!(!context.contains("other.txt"));
    assert_eq!(slice_utf16("a\u{1f600}b", 1, 3).unwrap(), "\u{1f600}");
    assert!(slice_utf16("a\u{1f600}b", 1, 2).is_err());
    assert!(slice_utf16("text", 4, 2).is_err());
}

#[test]
fn resolves_linked_worktree_subdirectories_but_rejects_other_repositories() {
    let f = Fixture::new();
    f.write("code.txt", "base\n");
    f.commit();
    let linked = f.0.join("linked");
    f.git(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
    std::fs::create_dir(linked.join("sub")).unwrap();
    let root = resolve_root(f.repo(), linked.join("sub").to_str()).unwrap();
    assert_eq!(
        std::fs::canonicalize(&root.root).unwrap(),
        std::fs::canonicalize(&linked).unwrap()
    );
    assert!(!root.is_repository);
    f.write("code.txt", "main edit\n");
    std::fs::write(linked.join("code.txt"), "linked edit\n").unwrap();
    let a = snapshot(Some("a"), f.repo()).unwrap();
    let b = snapshot(Some("b"), f.repo()).unwrap();
    assert_eq!(a.files[0].fingerprint, b.files[0].fingerprint);
    let c = snapshot(Some("c"), linked.to_str().unwrap()).unwrap();
    assert!(resolve_root(f.repo(), None).unwrap().is_repository);
    assert!(
        resolve_root(f.repo(), Some(f.repo()))
            .unwrap()
            .is_repository
    );
    assert!(
        !resolve_root(f.repo(), linked.to_str())
            .unwrap()
            .is_repository
    );
    // A linked checkout explicitly opened as a repository owns its repository-level count.
    assert!(
        resolve_root(linked.to_str().unwrap(), None)
            .unwrap()
            .is_repository
    );
    let repository_snapshot = snapshot(None, f.repo()).unwrap();
    assert!(repository_snapshot.session_id.is_none());
    assert_eq!(
        repository_snapshot.files[0].fingerprint,
        a.files[0].fingerprint
    );
    let context = feedback(
        None,
        f.repo(),
        f.repo(),
        &a.files[0].id,
        &a.files[0].fingerprint,
        &full_selection(&a.files[0]),
        "Shared checkout comment",
    )
    .unwrap();
    assert!(context.starts_with("Review context\nScope: Repository changes (shared checkout)\n"));
    assert!(!context.contains("Session:"));
    assert!(!context.contains("Agent:"));
    assert_ne!(a.files[0].fingerprint, c.files[0].fingerprint);
    assert!(prepare(&f, &a.files[0], "b")
        .unwrap()
        .contains("Session: b"));
    let other = Fixture::new();
    assert!(resolve_root(f.repo(), Some(other.repo()))
        .unwrap_err()
        .contains("different repository"));
    assert!(resolve_root(f.repo(), Some("Z:\\missing-worktree")).is_err());
}

#[test]
fn count_batch_resolves_directories_once_and_counts_each_canonical_root_once() {
    let f = Fixture::new();
    f.write("code.txt", "base\n");
    f.commit();
    let linked = f.0.join("linked");
    f.git(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
    std::fs::write(f.0.join(".git").join("info").join("exclude"), "linked/\n").unwrap();
    std::fs::create_dir(linked.join("sub")).unwrap();
    f.write("code.txt", "main edit\n");
    std::fs::write(linked.join("new.txt"), "linked edit\n").unwrap();
    let location = |directory| ReviewLocation {
        repository: f.repo().into(),
        directory,
    };
    let locations = vec![
        location(Ok(None)),
        location(Ok(Some(f.repo().into()))),
        location(Ok(Some(f.repo().into()))),
        location(Ok(Some(linked.to_str().unwrap().into()))),
        location(Ok(Some(linked.join("sub").to_str().unwrap().into()))),
        location(Err("Unreadable session metadata".into())),
        location(Ok(Some(f.0.join("missing").to_str().unwrap().into()))),
    ];
    let resolutions = std::sync::Mutex::new(HashMap::new());
    let statuses = std::sync::Mutex::new(HashMap::new());
    let results = change_counts_with(
        &locations,
        |path| {
            *resolutions
                .lock()
                .unwrap()
                .entry(path.to_owned())
                .or_insert(0) += 1;
            checkout(path)
        },
        |root| {
            *statuses.lock().unwrap().entry(root.to_owned()).or_insert(0) += 1;
            change_count(root)
        },
    )
    .unwrap();
    for (index, result) in results.iter().take(5).enumerate() {
        let count = result.as_ref().unwrap();
        assert_eq!(count.count, 1);
        assert_eq!(count.is_repository, index < 3);
    }
    assert!(results[5].as_ref().unwrap_err().contains("Unreadable"));
    assert!(results[6].as_ref().unwrap_err().contains("unavailable"));
    assert_eq!(resolutions.lock().unwrap().len(), 4);
    assert!(resolutions
        .lock()
        .unwrap()
        .values()
        .all(|count| *count == 1));
    assert_eq!(statuses.lock().unwrap().len(), 2);
    assert!(statuses.lock().unwrap().values().all(|count| *count == 1));
}

#[test]
fn count_batch_bounds_parallel_work_and_preserves_individual_failures() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let running = AtomicUsize::new(0);
    let peak = AtomicUsize::new(0);
    let results = parallel_map(&[0, 1, 2, 3, 4, 5, 6, 7], |index| {
        let active = running.fetch_add(1, Ordering::SeqCst) + 1;
        peak.fetch_max(active, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(20));
        running.fetch_sub(1, Ordering::SeqCst);
        if *index == 1 {
            Err("Slow target failed")
        } else {
            Ok(*index)
        }
    })
    .unwrap();
    assert!(peak.load(Ordering::SeqCst) > 1);
    assert!(peak.load(Ordering::SeqCst) <= 4);
    assert_eq!(results[1], Err("Slow target failed"));
    assert_eq!(results[7], Ok(7));
    assert!(parallel_map::<u8, u8>(&[], |i| *i).unwrap().is_empty());
}

#[test]
fn copy_detection_config_cannot_combine_destination_and_modified_source_patches() {
    let f = Fixture::new();
    let source = (0..100)
        .map(|i| format!("original line {i}\n"))
        .collect::<String>();
    f.write("source.txt", &source);
    f.commit();
    f.git(&["config", "diff.renames", "copies"]);
    f.write("copy.txt", &source);
    f.write("source.txt", source.replacen("line 0", "changed 0", 1));
    f.git(&["add", "-A"]);
    let configured = f.git(&["status", "--porcelain=v1", "-z"]);
    assert!(configured.starts_with(b"C  "), "{configured:?}");
    let state = f.snapshot();
    assert_eq!(state.files.len(), 2);
    for file in &state.files {
        assert!(!file.hunks.is_empty(), "{}: {:?}", file.path, file.notice);
        assert!(file.notice.is_none());
        assert!(prepare(&f, file, "one").is_ok());
    }
    let copy = state
        .files
        .iter()
        .find(|file| file.path == "copy.txt")
        .unwrap();
    assert_eq!(copy.status, "A");
    assert_eq!(copy.hunks[0].rows.len(), 100);
}

#[test]
fn bounded_git_output_and_snapshot_entry_limits_are_explicit() {
    let f = Fixture::new();
    assert!(run(f.repo(), &["status", "--porcelain"], 1).is_ok());
    f.write("code.txt", "test");
    assert!(run(f.repo(), &["status", "--porcelain"], 1)
        .unwrap_err()
        .contains("size limit"));
    for i in 0..FILE_LIMIT {
        f.write(&format!("{i:03}.txt"), "test\n");
    }
    let state = f.snapshot();
    assert_eq!(state.total_files, FILE_LIMIT + 1);
    assert_eq!(state.files.len(), FILE_LIMIT);
    assert!(state.notice.unwrap().contains("omitted"));
}

#[test]
fn parses_multiple_hunks_and_keeps_old_new_sides_distinct() {
    let hunks = parse_hunks("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,2 +1,2 @@\n-old\n+new\n context\n@@ -20 +20 @@\n-old20\n+new20\n\\ No newline at end of file\n").unwrap();
    assert_eq!(hunks.len(), 2);
    assert_eq!(hunks[0].rows[0].old_line, Some(1));
    assert_eq!(hunks[0].rows[1].new_line, Some(1));
    assert_eq!(hunks[0].rows[2].old_line, Some(2));
    assert_eq!(hunks[1].rows[0].old_line, Some(20));
    assert_eq!(hunks[1].rows[1].new_line, Some(20));
}

#[test]
fn submodule_like_source_text_is_not_mistaken_for_git_metadata() {
    let f = Fixture::new();
    f.write("source.txt", "before\n");
    f.commit();
    f.write(
        "source.txt",
        "Subproject commit is ordinary source here\n\\ No newline at end of file\n",
    );
    let state = f.snapshot();
    assert!(!state.files[0].hunks.is_empty());
    assert!(state.files[0].notice.is_none());
}

#[test]
fn snapshot_text_budget_is_a_hard_limit_not_a_truncated_last_patch() {
    let f = Fixture::new();
    let content = format!("{}\n", "a".repeat(79)).repeat(3000);
    for i in 0..10 {
        f.write(&format!("{i}.txt"), &content);
    }
    let state = f.snapshot();
    let shown: usize = state
        .files
        .iter()
        .flat_map(|f| &f.hunks)
        .flat_map(|h| &h.rows)
        .map(|r| r.text.len() + 1)
        .sum();
    assert!(shown <= TOTAL_LIMIT);
    assert!(state
        .files
        .iter()
        .any(|f| f.notice.as_deref().is_some_and(|s| s.contains("2 MiB"))));
    for file in state.files.iter().filter(|f| !f.hunks.is_empty()) {
        assert_eq!(file.hunks[0].rows.len(), 3000);
    }
}

#[test]
fn review_scope_metadata_errors_never_silently_fall_back_to_launch_repo() {
    use crate::session_names::{review_directory, AgentKind};
    let f = Fixture::new();
    let id = "688aaf8b-c831-4d61-9adc-51fbc6dc6b46";
    let dir = f.0.join("session-state").join(id);
    std::fs::create_dir_all(&dir).unwrap();
    let yaml = dir.join("workspace.yaml");
    std::fs::write(&yaml, "git_root: C:\\linked-worktree\n").unwrap();
    assert_eq!(
        review_directory(&f.0, &f.0, id, AgentKind::Copilot)
            .unwrap()
            .as_deref(),
        Some("C:\\linked-worktree")
    );
    std::fs::write(&yaml, "cwd: [broken\n").unwrap();
    assert!(review_directory(&f.0, &f.0, id, AgentKind::Copilot)
        .unwrap_err()
        .contains("Cannot parse"));
    std::fs::write(&yaml, "name: Missing directory\n").unwrap();
    assert!(review_directory(&f.0, &f.0, id, AgentKind::Copilot).is_err());
    std::fs::remove_file(&yaml).unwrap();
    assert!(review_directory(&f.0, &f.0, id, AgentKind::Copilot)
        .unwrap()
        .is_none());
    std::fs::write(dir.join("events.jsonl"), "").unwrap();
    assert!(review_directory(&f.0, &f.0, id, AgentKind::Copilot).is_err());
    assert!(review_directory(&f.0, &f.0, id, AgentKind::Terminal)
        .unwrap()
        .is_none());
}
