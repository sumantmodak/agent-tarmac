use serde::Serialize;
use std::sync::Mutex;

#[derive(Clone, Copy)]
struct CpuSample {
    idle: u64,
    kernel: u64,
    user: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub cpu_percent: Option<f32>,
    pub memory_used_bytes: Option<u64>,
    pub memory_total_bytes: Option<u64>,
    pub memory_percent: Option<u32>,
    pub uptime_secs: Option<u64>,
}

pub struct SystemMonitor {
    last_cpu: Mutex<Option<CpuSample>>,
}

impl Default for SystemMonitor {
    fn default() -> Self {
        Self {
            last_cpu: Mutex::new(read_cpu_sample()),
        }
    }
}

fn cpu_percent_from_samples(prev: CpuSample, curr: CpuSample) -> Option<f32> {
    let idle = curr.idle.saturating_sub(prev.idle);
    let kernel = curr.kernel.saturating_sub(prev.kernel);
    let user = curr.user.saturating_sub(prev.user);
    // On Windows, kernel time includes idle time.
    let total = kernel.saturating_add(user);
    if total == 0 {
        return None;
    }
    let busy = total.saturating_sub(idle);
    let pct = (busy as f64 / total as f64) * 100.0;
    Some((pct.clamp(0.0, 100.0) * 10.0).round() as f32 / 10.0)
}

impl SystemMonitor {
    pub fn snapshot(&self) -> SystemStats {
        let cpu_percent = read_cpu_sample().and_then(|current| {
            let mut guard = self.last_cpu.lock().ok()?;
            let pct = guard.and_then(|prev| cpu_percent_from_samples(prev, current));
            *guard = Some(current);
            pct
        });
        let (memory_used_bytes, memory_total_bytes, memory_percent) = read_memory_stats();
        let uptime_secs = read_uptime_secs();
        SystemStats {
            cpu_percent,
            memory_used_bytes,
            memory_total_bytes,
            memory_percent,
            uptime_secs,
        }
    }
}

#[cfg(windows)]
mod win {
    use super::CpuSample;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn as_u64(self) -> u64 {
            ((self.high as u64) << 32) | (self.low as u64)
        }
    }

    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }

    extern "system" {
        fn GetSystemTimes(
            idle_time: *mut FileTime,
            kernel_time: *mut FileTime,
            user_time: *mut FileTime,
        ) -> i32;
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
        fn GetTickCount64() -> u64;
    }

    pub fn read_cpu_sample() -> Option<CpuSample> {
        let mut idle = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
        if ok == 0 {
            return None;
        }
        Some(CpuSample {
            idle: idle.as_u64(),
            kernel: kernel.as_u64(),
            user: user.as_u64(),
        })
    }

    pub fn read_memory_stats() -> (Option<u64>, Option<u64>, Option<u32>) {
        let mut status = MemoryStatusEx {
            length: std::mem::size_of::<MemoryStatusEx>() as u32,
            memory_load: 0,
            total_phys: 0,
            avail_phys: 0,
            total_page_file: 0,
            avail_page_file: 0,
            total_virtual: 0,
            avail_virtual: 0,
            avail_extended_virtual: 0,
        };
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 || status.total_phys == 0 {
            return (None, None, None);
        }
        let used = status.total_phys.saturating_sub(status.avail_phys);
        (
            Some(used),
            Some(status.total_phys),
            Some(status.memory_load.min(100)),
        )
    }

    pub fn read_uptime_secs() -> Option<u64> {
        Some(unsafe { GetTickCount64() } / 1000)
    }
}

#[cfg(windows)]
use win::{read_cpu_sample, read_memory_stats, read_uptime_secs};

#[cfg(not(windows))]
fn read_cpu_sample() -> Option<CpuSample> {
    None
}

#[cfg(not(windows))]
fn read_memory_stats() -> (Option<u64>, Option<u64>, Option<u32>) {
    (None, None, None)
}

#[cfg(not(windows))]
fn read_uptime_secs() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_cpu_percent_from_kernel_user_idle_deltas() {
        let prev = CpuSample {
            idle: 1000,
            kernel: 1500,
            user: 500,
        };
        let curr = CpuSample {
            idle: 1600,
            kernel: 2300,
            user: 700,
        };
        // kernel delta = 800, user delta = 200 -> total = 1000; idle delta = 600 -> busy = 400 (40%)
        assert_eq!(cpu_percent_from_samples(prev, curr), Some(40.0));
        assert_eq!(cpu_percent_from_samples(curr, curr), None);
    }

    #[cfg(windows)]
    #[test]
    fn reads_windows_memory_and_uptime_snapshot() {
        let monitor = SystemMonitor::default();
        let stats = monitor.snapshot();
        let total = stats.memory_total_bytes.expect("total RAM");
        let used = stats.memory_used_bytes.expect("used RAM");
        assert!(total > 0);
        assert!(used <= total);
        assert!(stats.memory_percent.unwrap_or(101) <= 100);
        assert!(stats.uptime_secs.is_some());
    }
}
