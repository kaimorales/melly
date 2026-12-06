import { backend } from './backend';
import type { Course } from './course-api';
import type { StudySource } from './study-types';

export interface ActivityDay {
  date: string;
  count: number;
}

export interface ClassSummary {
  course: Course;
  totalTopics: number;
  masteredTopics: number;
  practicedTopics: number;
  dueCount: number;
  daysUntilExam: number | null;
  nextTopicConcept: string | null;
  nextTopicLabel: string | null;
  fileCount: number;
  chatCount: number;
  quizCount: number;
}

export interface CourseOverview {
  activity: ActivityDay[];
  activeDays: number;
  streakDays: number;
  classes: ClassSummary[];
}

export interface CourseChatSummary {
  id: string;
  projectId: string;
  title: string;
  concept: string | null;
  createdAt: number;
  updatedAt: number;
  preview: string;
  messageCount: number;
}

export interface CourseChatMessage {
  id: string;
  chatId: string;
  role: 'user' | 'assistant' | string;
  content: string;
  sources: StudySource[];
  createdAt: number;
}

export interface CourseChatDetail {
  chat: CourseChatSummary;
  messages: CourseChatMessage[];
}

export interface CourseChatTurn {
  chat: CourseChatSummary;
  userMessage: CourseChatMessage;
  assistantMessage: CourseChatMessage;
}

export interface ChatImageInput {
  mime: string;
  base64: string;
}

export interface ChatStreamEvent {
  requestId: string;
  chatId: string;
  delta: string;
}

export interface QuizQuestionView {
  id: string;
  prompt: string;
  kind: string;
  choices?: string[];
  correctChoice?: number | null;
  hint: string | null;
  answer: string;
  usedHint: boolean;
  verdict: 'correct' | 'partial' | 'incorrect' | string | null;
  feedback: string | null;
  solution: string | null;
}

export interface CourseQuizSummary {
  id: string;
  projectId: string;
  chatId: string | null;
  concept: string | null;
  title: string;
  questionCount: number;
  correctCount: number | null;
  createdAt: number;
  gradedAt: number | null;
}

export interface CourseQuizView {
  id: string;
  projectId: string;
  chatId: string | null;
  concept: string | null;
  title: string;
  createdAt: number;
  gradedAt: number | null;
  questions: QuizQuestionView[];
  sources: StudySource[];
}

export interface QuizAnswerInput {
  questionId: string;
  answer: string;
}

export interface TutorRouteParams {
  courseId: string;
  providerId: string;
  modelId: string;
  requestId: string;
  allowRemote: boolean;
  approvedBaseUrl?: string;
}

export const workspaceApi = {
  overview: () =>
    backend.invoke<CourseOverview>('course_overview', {
      timezoneOffset: new Date().getTimezoneOffset(),
    }),
  chats: (courseId: string) => backend.invoke<CourseChatSummary[]>('course_chats', { courseId }),
  chatDetail: (courseId: string, chatId: string) =>
    backend.invoke<CourseChatDetail>('course_chat_detail', { courseId, chatId }),
  renameChat: (courseId: string, chatId: string, title: string) =>
    backend.invoke<CourseChatSummary>('course_rename_chat', { courseId, chatId, title }),
  deleteChat: (courseId: string, chatId: string) =>
    backend.invoke<void>('course_delete_chat', { courseId, chatId }),
  sendChat: ({
    courseId,
    chatId,
    message,
    concept,
    fileId,
    page,
    image,
    includePageImage,
    ...route
  }: TutorRouteParams & {
    chatId?: string;
    message: string;
    concept?: string;
    fileId?: string;
    page?: number;
    image?: ChatImageInput;
    includePageImage?: boolean;
  }) =>
    backend.invoke<CourseChatTurn>('course_send_chat', {
      courseId,
      chatId,
      message,
      concept,
      fileId,
      page,
      image,
      includePageImage,
      route,
    }),
  quizzes: (courseId: string) => backend.invoke<CourseQuizSummary[]>('course_quizzes', { courseId }),
  quizDetail: (courseId: string, quizId: string) =>
    backend.invoke<CourseQuizView>('course_quiz_detail', { courseId, quizId }),
  saveQuizDraft: (courseId: string, quizId: string, answers: QuizAnswerInput[]) =>
    backend.invoke<void>('course_quiz_save_draft', { courseId, quizId, answers }),
  quizHint: (courseId: string, quizId: string, questionId: string) =>
    backend.invoke<CourseQuizView>('course_quiz_hint', { courseId, quizId, questionId }),
  generateQuiz: ({
    courseId,
    chatId,
    concept,
    count,
    missedFromQuizId,
    ...route
  }: TutorRouteParams & {
    chatId?: string;
    concept?: string;
    count?: number;
    missedFromQuizId?: string;
  }) =>
    backend.invoke<CourseQuizView>('course_generate_quiz', {
      courseId,
      chatId,
      concept,
      count,
      missedFromQuizId,
      route,
    }),
  gradeQuiz: ({
    courseId,
    quizId,
    answers,
    ...route
  }: TutorRouteParams & { quizId: string; answers: QuizAnswerInput[] }) =>
    backend.invoke<CourseQuizView>('course_grade_quiz', {
      courseId,
      quizId,
      answers,
      route,
    }),
};
