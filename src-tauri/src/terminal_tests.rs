use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::time::{Duration, Instant};

#[test]
fn conpty_accepts_interactive_input_and_resize() {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut command = CommandBuilder::new("powershell.exe");
    command.args([
        "-NoLogo",
        "-NoProfile",
        "-Command",
        "[Console]::WriteLine('PTY_READY'); $line = [Console]::ReadLine(); [Console]::WriteLine('RECEIVED_' + $line)",
    ]);
    let mut reader = pair.master.try_clone_reader().unwrap();
    let mut writer = pair.master.take_writer().unwrap();
    let mut child = pair.slave.spawn_command(command).unwrap();
    drop(pair.slave);
    pair.master
        .resize(PtySize {
            rows: 30,
            cols: 100,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buffer = [0; 4096];
        while let Ok(count) = reader.read(&mut buffer) {
            if count == 0 || sender.send(buffer[..count].to_vec()).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut output = String::new();
    let mut sent = false;
    while Instant::now() < deadline {
        if let Ok(bytes) = receiver.recv_timeout(Duration::from_millis(100)) {
            output.push_str(&String::from_utf8_lossy(&bytes));
            if output.contains("\x1b[6n") {
                let _ = writer.write_all(b"\x1b[1;1R");
            }
            if !sent && output.contains("PTY_READY") {
                writer.write_all(b"hello\r").unwrap();
                writer.flush().unwrap();
                sent = true;
            }
            if output.contains("RECEIVED_hello") {
                break;
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    assert!(output.contains("RECEIVED_hello"), "PTY output: {output}");
}
