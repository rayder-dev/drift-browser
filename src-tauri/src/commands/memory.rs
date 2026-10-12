use tauri::AppHandle;

use crate::memory::TabMemory;

/// Per-tab memory for the preview card's "Memory" row, shown when
/// `settings.show_memory_usage` is on. See `crate::memory` for how a tab is
/// matched to the renderer process backing it.
///
/// Async with a oneshot rather than returning directly, because the
/// underlying WebView2 call is completion-handler based and must not be
/// awaited by pumping a nested message loop from the main thread.
#[tauri::command]
pub async fn get_tab_memory(app: AppHandle) -> Result<Vec<TabMemory>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_sample = app.clone();
    app.run_on_main_thread(move || {
        let mut tx = Some(tx);
        crate::memory::sample(app_for_sample, move |result| {
            if let Some(tx) = tx.take() {
                let _ = tx.send(result);
            }
        });
    })
    .map_err(|e| e.to_string())?;

    rx.await
        .map_err(|_| "memory sample was dropped".to_string())
}

/// The task manager's "End process": ends the renderer behind tab `id`, as
/// Chrome's does. The tab — and any other tab sharing that renderer — then
/// shows the browser's own crash page (`error_page::install_crash_handler`)
/// with a button to load it again.
///
/// The process id comes from the same sample the task manager shows, which
/// lists the engine's renderers only, so nothing but a page of this
/// browser's can be ended this way.
#[tauri::command]
pub async fn end_tab_process(app: AppHandle, id: String) -> Result<(), String> {
    let pid = get_tab_memory(app)
        .await?
        .into_iter()
        .find(|tab| tab.id == id)
        .map(|tab| tab.pid)
        .ok_or("this tab has no process running")?;
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
        let handle = OpenProcess(PROCESS_TERMINATE, false, pid).map_err(|e| e.to_string())?;
        let ended = TerminateProcess(handle, 1);
        let _ = CloseHandle(handle);
        ended.map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    let _ = pid;
    Ok(())
}
