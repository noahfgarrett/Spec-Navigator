#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_process::init())
        .setup(|_app| {
            // The production updater is enabled after its public verification key is
            // injected into the release configuration. Development builds stay usable
            // before that one-time release credential is provisioned.
            #[cfg(all(desktop, feature = "production-updater"))]
            _app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Spec Navigator");
}
