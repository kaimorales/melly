use crate::{AppState, Reply, error};
use melly_core::courses::Course;
use tauri::State;
#[tauri::command]
pub fn courses(s: State<'_, AppState>) -> Reply<Vec<Course>> {
    s.engine.store.lock().unwrap().courses().map_err(error)
}
#[tauri::command]
pub fn save_course(s: State<'_, AppState>, item: Course, create: bool) -> Reply<Course> {
    s.engine
        .store
        .lock()
        .unwrap()
        .save_course(item, create)
        .map_err(error)
}
#[tauri::command]
pub fn open_course(s: State<'_, AppState>, project_id: String) -> Reply<()> {
    s.engine
        .store
        .lock()
        .unwrap()
        .open_course(&project_id)
        .map_err(error)
}

/// The production webview can reach lesson, source, backup and provider commands only.
/// Preserve old profile readers and historical tests without exposing the coding runtime.
pub(crate) fn allows_command(name: &str) -> bool {
    matches!(
        name,
        "frontend_ready"
            | "course_bootstrap"
            | "courses"
            | "save_course"
            | "open_course"
            | "course_lesson"
            | "course_progress"
            | "course_lesson_action"
            | "course_reader_notes"
            | "course_reader_note"
            | "course_save_reader_note"
            | "course_materials"
            | "course_import_materials"
            | "course_import_pending"
            | "course_choose_materials"
            | "course_material_role"
            | "course_remove_material"
            | "course_open_source"
            | "course_open_original"
            | "course_guidance"
            | "course_flag_feedback"
            | "course_outline"
            | "course_set_outline"
            | "course_generate_lesson"
            | "course_grade_answer"
            | "course_followup"
            | "course_ask_source"
            | "course_cancel_tutor"
            | "course_new_review"
            | "course_suggest_outline"
            | "knowledge_detail"
            | "knowledge_evidence"
            | "reader_file_page"
            | "export_data"
            | "prepare_restore"
            | "finish_restore"
            | "save_settings"
            | "save_connection"
            | "save_compatible_connection"
            | "has_compatible_key"
            | "enter_compatible_key"
            | "open_provider_key_field"
            | "update_provider_key_field"
            | "focus_provider_key_field"
            | "save_provider_key_field"
            | "close_provider_key_field"
            | "remove_provider_key"
            | "connect_chatgpt"
            | "disconnect_chatgpt"
            | "disconnect_local"
            | "models"
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn course_window_cannot_dispatch_legacy_actions_or_write_grades() {
        assert!(super::allows_command("course_lesson_action"));
        assert!(super::allows_command("course_bootstrap"));
        assert!(super::allows_command("reader_file_page"));
        for legacy in [
            "bootstrap",
            "start_chat",
            "apply_file_edit",
            "confirm_coding_action",
            "undo_file_changes",
            "link_project_directory",
            "wiki_download",
            "lecture_capture_audio",
            "knowledge_record",
            "knowledge_update",
            "course_shell",
        ] {
            assert!(!super::allows_command(legacy), "{legacy}");
        }
    }
}
