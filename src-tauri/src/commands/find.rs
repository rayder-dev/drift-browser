use tauri::{AppHandle, Manager};

use crate::state::tab_state::tab_webview_label;

fn tab_webview(app: &AppHandle, id: &str) -> Result<tauri::Webview, String> {
    app.get_webview(&tab_webview_label(id))
        .ok_or_else(|| "tab webview not found".to_string())
}

#[tauri::command]
pub fn find_in_page(app: AppHandle, id: String, query: String) -> Result<(), String> {
    let query_json = serde_json::to_string(&query).map_err(|e| e.to_string())?;
    // The in-page counter speaks the interface language, not English.
    let labels = if crate::ui_text::russian(&app) {
        r#"{"of":"из","none":"Нет совпадений"}"#
    } else {
        r#"{"of":"of","none":"No results"}"#
    };
    tab_webview(&app, &id)?
        .eval(format!(
            "window.__driftFind && window.__driftFind.search({query_json}, {labels})"
        ))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn find_next(app: AppHandle, id: String) -> Result<(), String> {
    tab_webview(&app, &id)?
        .eval("window.__driftFind && window.__driftFind.next()")
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn find_prev(app: AppHandle, id: String) -> Result<(), String> {
    tab_webview(&app, &id)?
        .eval("window.__driftFind && window.__driftFind.prev()")
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_find(app: AppHandle, id: String) -> Result<(), String> {
    tab_webview(&app, &id)?
        .eval("window.__driftFind && window.__driftFind.clear()")
        .map_err(|e| e.to_string())
}
