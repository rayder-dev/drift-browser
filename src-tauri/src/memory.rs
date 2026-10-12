//! Per-tab memory reporting for the tab preview card.
//!
//! The "Show memory usage" setting existed but its value column was a
//! hard-coded em dash — nothing ever computed a figure, so a user who
//! turned the setting on saw a row that never said anything.
//!
//! Attribution is exact rather than a guess. WebView2 gives each frame a
//! stable id (`ICoreWebView2_20::FrameId`), and
//! `ICoreWebView2Environment13::GetProcessExtendedInfos` reports, per OS
//! process, which frames live in it. Matching a tab's own main-frame id
//! against those lists identifies precisely the renderer process backing
//! that tab; its working set then comes from `GetProcessMemoryInfo`.
//!
//! Two properties follow from how Chromium allocates processes, and both
//! are deliberately visible in the output rather than smoothed over:
//!
//! * Several tabs can share one renderer (same-site tabs frequently do).
//!   The shared process's working set is reported for each of them, and
//!   `shared` marks it, so the numbers are not silently double-counted as
//!   if they were independent.
//! * A suspended tab has no webview at all, so it has no figure to report.

#[cfg(windows)]
mod imp {
    use std::collections::HashMap;

    use serde::Serialize;
    use tauri::{AppHandle, Manager};
    use webview2_com::GetProcessExtendedInfosCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment13, ICoreWebView2FrameInfo2, ICoreWebView2_2, ICoreWebView2_20,
        COREWEBVIEW2_PROCESS_KIND_RENDERER,
    };
    use windows::core::Interface;
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows::Win32::System::SystemInformation::{
        GetSystemInfo, GlobalMemoryStatusEx, MEMORYSTATUSEX, SYSTEM_INFO,
    };
    use windows::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
    };

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct TabMemory {
        pub id: String,
        /// Private working set of the renderer process backing this tab.
        pub bytes: u64,
        /// True when other tabs live in the same renderer process, so this
        /// figure is the shared total rather than this tab's alone.
        pub shared: bool,
        /// 0-100, normalized across all logical processors. `None` on this
        /// pid's first-ever sample (see `cpu_percent`'s doc comment) — the
        /// frontend should render that the same way it already renders a
        /// missing `bytes` figure for a suspended tab, not as zero.
        pub cpu_percent: Option<f32>,
        /// Renderer process id backing this tab. Not sent to the frontend —
        /// it exists purely so callers summing a *total* across tabs (see
        /// `commands::suspension::run_memory_pressure_sweep`) can dedupe
        /// tabs that share a process instead of double-counting it.
        #[serde(skip)]
        pub pid: u32,
    }

    /// Working set of `pid`, or `None` if the process can't be opened
    /// (already gone, or access denied).
    fn working_set(pid: u32) -> Option<u64> {
        unsafe {
            let handle = OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
                false,
                pid,
            )
            .ok()?;
            let mut counters = PROCESS_MEMORY_COUNTERS {
                cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                ..Default::default()
            };
            let ok = GetProcessMemoryInfo(
                handle,
                &mut counters,
                std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            ok.then_some(counters.WorkingSetSize as u64)
        }
    }

    /// Logical processor count, for normalizing CPU time into the
    /// Task-Manager-style 0-100% scale (a process pinning one core on an
    /// 8-core machine reads as 12.5%, not 100%) rather than the
    /// per-core-additive scale `GetProcessTimes` alone would imply.
    fn logical_processor_count() -> u32 {
        let mut info = SYSTEM_INFO::default();
        unsafe { GetSystemInfo(&mut info) };
        info.dwNumberOfProcessors.max(1)
    }

    fn filetime_to_u64(ft: FILETIME) -> u64 {
        ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
    }

    /// `pid`'s creation timestamp and total CPU time (kernel + user, 100ns
    /// units) since process start, or `None` if the process can't be
    /// opened/queried. The creation timestamp is what lets `cpu_percent`
    /// notice a reused pid (see its doc comment) rather than trusting the
    /// number alone.
    fn process_cpu_time(pid: u32) -> Option<(u64, u64)> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut creation = FILETIME::default();
            let mut exit = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut user = FILETIME::default();
            let ok =
                GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user).is_ok();
            let _ = CloseHandle(handle);
            ok.then(|| {
                (
                    filetime_to_u64(creation),
                    filetime_to_u64(kernel) + filetime_to_u64(user),
                )
            })
        }
    }

    /// `pid`'s CPU usage (0-100, normalized across all logical processors)
    /// since the *previous* call for this pid, or `None` on a pid's first
    /// sample — CPU%, unlike a working-set byte count, is a rate and needs
    /// two readings to exist at all. `state` is `BrowserState::cpu_samples`,
    /// which carries the previous reading forward across polls (the
    /// frontend samples every few seconds — see `memoryService.ts`).
    ///
    /// Also `None`, rather than a wrong number, when `pid` was reused: a
    /// renderer exits and Windows hands its pid to an unrelated process
    /// between two polls (`cpu_samples` is only pruned once per poll, in
    /// `sample()`), and diffing that new process's small CPU total against
    /// the old process's much larger one produced a silently-too-low
    /// reading (`saturating_sub` floors it rather than going negative, so
    /// there was nothing visibly wrong to notice) until enough real CPU
    /// time had accrued to climb back past the stale baseline. The stored
    /// creation timestamp catches this: a process's own creation time is
    /// fixed for its whole life, so a mismatch against what's on record for
    /// this pid means it's not the same process being measured, and this
    /// starts over as if it were the pid's first sample.
    fn cpu_percent(
        state: &parking_lot::Mutex<HashMap<u32, (u64, u64, std::time::Instant)>>,
        pid: u32,
    ) -> Option<f32> {
        let (creation, cpu_time) = process_cpu_time(pid)?;
        let now = std::time::Instant::now();
        let prev = state.lock().insert(pid, (creation, cpu_time, now));
        let (prev_creation, prev_time, prev_instant) = prev?;
        if prev_creation != creation {
            return None;
        }
        let wall_ns = now.saturating_duration_since(prev_instant).as_nanos() as f64;
        if wall_ns <= 0.0 {
            return None;
        }
        let cpu_ns = cpu_time.saturating_sub(prev_time) as f64 * 100.0;
        let percent = (cpu_ns / wall_ns / logical_processor_count() as f64) * 100.0;
        Some(percent.clamp(0.0, 100.0) as f32)
    }

    /// Total physical RAM installed on this machine, or `None` if the query
    /// fails. Used by `commands::suspension::run_memory_pressure_sweep` to
    /// size its suspension threshold off the actual machine rather than a
    /// number that would be wrong on both a 4GB laptop and a 64GB desktop.
    pub fn total_system_ram_bytes() -> Option<u64> {
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
        Some(status.ullTotalPhys)
    }

    /// Main-frame id of each live tab, keyed by tab id, plus one of those
    /// tabs' own `Webview` handle for `sample` to query processes through
    /// (see its doc comment for why it can't be the main chrome window's).
    fn tab_frame_ids(app: &AppHandle) -> (HashMap<u32, String>, Option<tauri::Webview>) {
        let state = app.state::<crate::state::browser_state::BrowserState>();
        let tabs = state.tabs.lock().clone();
        let mut out = HashMap::new();
        let mut sample_webview = None;
        for tab in tabs {
            let Some(webview) = app.get_webview(&tab.webview_label()) else {
                continue;
            };
            if sample_webview.is_none() {
                sample_webview = Some(webview.clone());
            }
            let id = tab.id.clone();
            let frame_id = std::sync::Arc::new(parking_lot::Mutex::new(None::<u32>));
            let sink = frame_id.clone();
            let _ = webview.with_webview(move |platform| {
                let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
                    return;
                };
                let Ok(core20) = core.cast::<ICoreWebView2_20>() else {
                    return;
                };
                let mut value = 0u32;
                if unsafe { core20.FrameId(&mut value) }.is_ok() {
                    *sink.lock() = Some(value);
                }
            });
            let resolved = *frame_id.lock();
            if let Some(resolved) = resolved {
                out.insert(resolved, id);
            }
        }
        (out, sample_webview)
    }

    /// Samples per-tab memory and hands the result to `deliver`.
    ///
    /// Asynchronous by necessity: `GetProcessExtendedInfos` is a completion-
    /// handler API, and pumping a nested message loop to await it from the
    /// main thread deadlocks the app (the same trap documented in
    /// `thumbnails::capture_and_emit`).
    pub fn sample(app: AppHandle, deliver: impl FnOnce(Vec<TabMemory>) + Send + 'static) {
        let (frame_to_tab, sample_webview) = tab_frame_ids(&app);
        if frame_to_tab.is_empty() {
            deliver(Vec::new());
            return;
        }

        let Some(sample_webview) = sample_webview else {
            deliver(Vec::new());
            return;
        };

        let mut deliver = Some(deliver);
        let _ = sample_webview.with_webview(move |platform| {
            let deliver = match deliver.take() {
                Some(d) => d,
                None => return,
            };
            let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
                deliver(Vec::new());
                return;
            };
            let Ok(core2) = core.cast::<ICoreWebView2_2>() else {
                deliver(Vec::new());
                return;
            };
            let Ok(env) = (unsafe { core2.Environment() }) else {
                deliver(Vec::new());
                return;
            };
            let Ok(env13) = env.cast::<ICoreWebView2Environment13>() else {
                log::debug!(
                    "WebView2 runtime has no ICoreWebView2Environment13; skipping memory sample"
                );
                deliver(Vec::new());
                return;
            };

            let mut deliver = Some(deliver);
            let app_for_cpu = app.clone();
            let handler =
                GetProcessExtendedInfosCompletedHandler::create(Box::new(move |result, infos| {
                    let deliver = match deliver.take() {
                        Some(d) => d,
                        None => return Ok(()),
                    };
                    if result.is_err() {
                        deliver(Vec::new());
                        return Ok(());
                    }
                    let Some(infos) = infos else {
                        deliver(Vec::new());
                        return Ok(());
                    };

                    let mut out: Vec<TabMemory> = Vec::new();
                    let mut seen_pids: std::collections::HashSet<u32> =
                        std::collections::HashSet::new();
                    let mut count = 0u32;
                    let _ = unsafe { infos.Count(&mut count) };
                    for i in 0..count {
                        let Ok(info) = (unsafe { infos.GetValueAtIndex(i) }) else {
                            continue;
                        };
                        let Ok(process) = (unsafe { info.ProcessInfo() }) else {
                            continue;
                        };
                        let mut kind = COREWEBVIEW2_PROCESS_KIND_RENDERER;
                        let _ = unsafe { process.Kind(&mut kind) };
                        if kind != COREWEBVIEW2_PROCESS_KIND_RENDERER {
                            continue;
                        }
                        let mut pid = 0i32;
                        if unsafe { process.ProcessId(&mut pid) }.is_err() || pid <= 0 {
                            continue;
                        }

                        let mut tabs_here: Vec<String> = Vec::new();
                        if let Ok(frames) = unsafe { info.AssociatedFrameInfos() } {
                            if let Ok(iter) = unsafe { frames.GetIterator() } {
                                loop {
                                    let mut has_current = windows::core::BOOL(0);
                                    if unsafe { iter.HasCurrent(&mut has_current) }.is_err()
                                        || !has_current.as_bool()
                                    {
                                        break;
                                    }
                                    if let Ok(frame) = unsafe { iter.GetCurrent() } {
                                        if let Ok(frame2) = frame.cast::<ICoreWebView2FrameInfo2>()
                                        {
                                            let mut frame_id = 0u32;
                                            if unsafe { frame2.FrameId(&mut frame_id) }.is_ok() {
                                                if let Some(tab_id) = frame_to_tab.get(&frame_id) {
                                                    tabs_here.push(tab_id.clone());
                                                }
                                            }
                                        }
                                    }
                                    let mut moved = windows::core::BOOL(0);
                                    if unsafe { iter.MoveNext(&mut moved) }.is_err()
                                        || !moved.as_bool()
                                    {
                                        break;
                                    }
                                }
                            }
                        }
                        seen_pids.insert(pid as u32);
                        if tabs_here.is_empty() {
                            continue;
                        }
                        let Some(bytes) = working_set(pid as u32) else {
                            continue;
                        };
                        let cpu = cpu_percent(
                            &app_for_cpu
                                .state::<crate::state::browser_state::BrowserState>()
                                .cpu_samples,
                            pid as u32,
                        );
                        let shared = tabs_here.len() > 1;
                        for id in tabs_here {
                            out.push(TabMemory {
                                id,
                                bytes,
                                shared,
                                cpu_percent: cpu,
                                pid: pid as u32,
                            });
                        }
                    }

                    app_for_cpu
                        .state::<crate::state::browser_state::BrowserState>()
                        .cpu_samples
                        .lock()
                        .retain(|pid, _| seen_pids.contains(pid));

                    deliver(out);
                    Ok(())
                }));

            if unsafe { env13.GetProcessExtendedInfos(&handler) }.is_err() {
                log::debug!("GetProcessExtendedInfos failed; skipping memory sample");
            }
        });
    }
}

#[cfg(not(windows))]
mod imp {
    use serde::Serialize;
    use tauri::AppHandle;

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct TabMemory {
        pub id: String,
        pub bytes: u64,
        pub shared: bool,
        pub cpu_percent: Option<f32>,
        #[serde(skip)]
        pub pid: u32,
    }

    /// Per-tab memory attribution is WebView2-specific; every other native
    /// integration in this app is likewise Windows-only.
    pub fn sample(_app: AppHandle, deliver: impl FnOnce(Vec<TabMemory>) + Send + 'static) {
        deliver(Vec::new());
    }

    /// No portable way to query total physical RAM here; every caller of
    /// this treats `None` as "skip, no basis for a threshold" (see
    /// `commands::suspension::run_memory_pressure_sweep`).
    pub fn total_system_ram_bytes() -> Option<u64> {
        None
    }
}

pub use imp::{sample, total_system_ram_bytes, TabMemory};
