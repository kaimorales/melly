import { backend } from './backend';
import type { LessonView } from './course-lesson-api';
import type { StudySource } from './study-types';

export interface TutorRequest {
  courseId: string;
  providerId: string;
  modelId: string;
  requestId: string;
  allowRemote: boolean;
  approvedBaseUrl?: string | null;
}
export interface ReadingQuestion {
  fileId: string;
  page?: number;
  selection?: StudySource;
  question: string;
  previous?: { question: string; text: string };
}
type SessionRequest = TutorRequest & { sessionId: string };
export interface TutorFollowup {
  text: string;
  sources: StudySource[];
}
export interface OutlineCandidate {
  name: string;
  sourceId: string | null;
}

function call<T>(
  command: string,
  input: TutorRequest & {
    input?: ReadingQuestion;
    concept?: string;
    sessionId?: string;
    exerciseId?: string;
    question?: string;
    fileId?: string;
    page?: number;
    examPractice?: boolean;
  },
) {
  const { providerId, modelId, requestId, allowRemote, approvedBaseUrl, ...args } = input;
  return backend.invoke<T>(command, {
    ...args,
    route: { providerId, modelId, requestId, allowRemote, approvedBaseUrl },
  });
}

export const courseTutor = {
  outline: (input: TutorRequest) => call<OutlineCandidate[]>('course_suggest_outline', input),
  generate: (input: TutorRequest & { concept: string; fileId?: string; page?: number }) =>
    call<LessonView>('course_generate_lesson', input),
  grade: (input: SessionRequest & { exerciseId: string }) => call<LessonView>('course_grade_answer', input),
  askSource: ({ fileId, page, selection, question, previous, ...route }: TutorRequest & ReadingQuestion) =>
    call<TutorFollowup>('course_ask_source', {
      ...route,
      input: { fileId, page, selection, question, previous },
    }),
  followup: (input: SessionRequest & { question: string }) => call<TutorFollowup>('course_followup', input),
  review: (input: SessionRequest & { examPractice?: boolean }) =>
    call<LessonView>('course_new_review', input),
  cancel: (requestId: string) => backend.invoke<void>('course_cancel_tutor', { requestId }),
};
