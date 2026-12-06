use crate::{AppState, Reply, error, study::query};
use melly_core::{
    course_workspace::{
        CourseChatDetail, CourseChatSummary, CourseChatTurn, CourseOverview, CourseQuizSummary,
        CourseQuizView, QuizAnswerInput,
    },
    engine::course_tutor::TutorRoute,
    models::WireImage,
};
use tauri::{Emitter, State};

fn native_route(route: &TutorRoute) -> Reply<()> {
    if route.provider_id == "mock" {
        return Err("Select a configured local or cloud model in Settings.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn course_overview(
    s: State<'_, AppState>,
    timezone_offset: Option<i16>,
) -> Reply<CourseOverview> {
    query(s, move |db| db.course_overview(timezone_offset)).await
}

#[tauri::command]
pub async fn course_chats(
    s: State<'_, AppState>,
    course_id: String,
) -> Reply<Vec<CourseChatSummary>> {
    query(s, move |db| db.course_chats(&course_id)).await
}

#[tauri::command]
pub async fn course_chat_detail(
    s: State<'_, AppState>,
    course_id: String,
    chat_id: String,
) -> Reply<CourseChatDetail> {
    query(s, move |db| db.course_chat_detail(&course_id, &chat_id)).await
}

#[tauri::command]
pub async fn course_rename_chat(
    s: State<'_, AppState>,
    course_id: String,
    chat_id: String,
    title: String,
) -> Reply<CourseChatSummary> {
    query(s, move |db| {
        db.course_rename_chat(&course_id, &chat_id, &title)
    })
    .await
}

#[tauri::command]
pub async fn course_delete_chat(
    s: State<'_, AppState>,
    course_id: String,
    chat_id: String,
) -> Reply<()> {
    query(s, move |db| db.course_delete_chat(&course_id, &chat_id)).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn course_send_chat(
    app: tauri::AppHandle,
    s: State<'_, AppState>,
    course_id: String,
    chat_id: Option<String>,
    message: String,
    concept: Option<String>,
    file_id: Option<String>,
    page: Option<u32>,
    image: Option<WireImage>,
    include_page_image: Option<bool>,
    route: TutorRoute,
) -> Reply<CourseChatTurn> {
    native_route(&route)?;
    let mut images = Vec::new();
    if include_page_image.unwrap_or(false)
        && let (Some(fid), Some(pg)) = (file_id.as_deref(), page)
        && pg > 0
    {
        let store = s.engine.store.clone();
        let course = course_id.clone();
        let fid = fid.to_owned();
        if let Some(rendered) = tokio::task::spawn_blocking(move || {
            crate::reader::render_course_page_image(&store, &course, &fid, pg)
        })
        .await
        .map_err(|_| "Could not render the page".to_string())?
        .map_err(error)?
        {
            images.push(rendered);
        }
    }
    if let Some(img) = image {
        images.push(img);
    }
    let request_id = route.request_id.clone();
    s.engine
        .tutor_course_chat(
            &course_id,
            chat_id.as_deref(),
            &message,
            concept.as_deref(),
            file_id.as_deref(),
            page,
            images,
            &route,
            move |cid, delta| {
                let _ = app.emit(
                    "course-chat-stream",
                    serde_json::json!({
                        "requestId": request_id,
                        "chatId": cid,
                        "delta": delta,
                    }),
                );
            },
        )
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_quizzes(
    s: State<'_, AppState>,
    course_id: String,
) -> Reply<Vec<CourseQuizSummary>> {
    query(s, move |db| db.course_quizzes(&course_id)).await
}

#[tauri::command]
pub async fn course_quiz_detail(
    s: State<'_, AppState>,
    course_id: String,
    quiz_id: String,
) -> Reply<CourseQuizView> {
    query(s, move |db| db.course_quiz_detail(&course_id, &quiz_id)).await
}

#[tauri::command]
pub async fn course_quiz_save_draft(
    s: State<'_, AppState>,
    course_id: String,
    quiz_id: String,
    answers: Vec<QuizAnswerInput>,
) -> Reply<()> {
    query(s, move |db| {
        db.course_quiz_save_draft(&course_id, &quiz_id, &answers)
    })
    .await
}

#[tauri::command]
pub async fn course_quiz_hint(
    s: State<'_, AppState>,
    course_id: String,
    quiz_id: String,
    question_id: String,
) -> Reply<CourseQuizView> {
    query(s, move |db| {
        db.course_quiz_reveal_hint(&course_id, &quiz_id, &question_id)
    })
    .await
}

#[tauri::command]
pub async fn course_generate_quiz(
    s: State<'_, AppState>,
    course_id: String,
    chat_id: Option<String>,
    concept: Option<String>,
    count: Option<u8>,
    missed_from_quiz_id: Option<String>,
    route: TutorRoute,
) -> Reply<CourseQuizView> {
    native_route(&route)?;
    s.engine
        .tutor_generate_quiz(
            &course_id,
            chat_id.as_deref(),
            concept.as_deref(),
            count,
            missed_from_quiz_id.as_deref(),
            &route,
        )
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn course_grade_quiz(
    s: State<'_, AppState>,
    course_id: String,
    quiz_id: String,
    answers: Vec<QuizAnswerInput>,
    route: TutorRoute,
) -> Reply<CourseQuizView> {
    native_route(&route)?;
    s.engine
        .tutor_grade_quiz(&course_id, &quiz_id, answers, &route)
        .await
        .map_err(error)
}
