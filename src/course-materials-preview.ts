// Synthetic browser fixtures. Native file selection and revision checks stay in Rust.
import {
  type CourseImportResult,
  type CourseMaterial,
  type OutlineItem,
  type MaterialRole,
} from './course-materials-api';
import type { StudySource } from './study-types';
import type { FileReaderPage } from './reader-types';

const fixture = [
  [
    'syllabus',
    'Course syllabus.md',
    'syllabus',
    '# Learning objectives\n- Explain net force\n- Predict changes in velocity\nThe first assessment covers net force and acceleration.',
  ],
  [
    'slides',
    'Forces and motion.pdf',
    'slides',
    'Net force is the vector sum of all forces acting on an object. A nonzero net force changes its velocity.',
  ],
  [
    'notes',
    'Lecture notes.md',
    'notes',
    'A cart moving at a constant velocity has zero net force. Its individual forces can still be nonzero.',
  ],
  [
    'practice',
    'Practice set.txt',
    'practice',
    'Predict the acceleration of a cart experiencing two equal forces in opposite directions. Explain your reasoning.',
  ],
] as const;
interface PreviewStore {
  materials: CourseMaterial[];
  outline: OutlineItem[] | null;
}
const courses = new Map<string, PreviewStore>();
function course(id: string): PreviewStore {
  let value = courses.get(id);
  if (!value) {
    value = { materials: [], outline: null };
    courses.set(id, value);
  }
  return value;
}
function fileId(projectId: string, key: string) {
  return 'course-fixture-' + projectId + '-' + key;
}
function sourceFor(projectId: string, id: string): StudySource {
  const key = fixture.find((f) => fileId(projectId, f[0]) === id);
  const material = course(projectId).materials.find((m) => m.file.id === id);
  if (!key || !material) throw new Error('This file is no longer in the course.');
  return {
    kind: 'file',
    id,
    locator: key[0] === 'slides' ? 'page:1' : 'lines:1-' + key[3].split('\n').length,
    title: key[1],
    quote: key[3],
  };
}
function safeFixtureSource(projectId: string, id: string): StudySource {
  const m = course(projectId).materials.find((m) => m.file.id === id);
  if (!m || m.answerContent || ['disputed', 'answer_key'].includes(m.role))
    throw new Error('Source is unavailable for this lesson.');
  return sourceFor(projectId, id);
}
export function courseMaterialReaderPreview(args: Record<string, unknown>): FileReaderPage {
  const id = String(args.fileId),
    src = sourceFor(String(args.projectId), id);
  return {
    title: src.title,
    format: src.locator === 'page:1' ? 'pdf' : 'text',
    page: 1,
    pageCount: 1,
    image: null,
    anchorMissing: false,
    resolvedLocator: src.locator,
    blocks: [
      { locator: src.locator, label: src.locator === 'page:1' ? 'Page 1' : 'Lines 1–3', text: src.quote },
    ],
  };
}
export function courseMaterialsPreview(command: string, args: Record<string, unknown>): unknown {
  const project = String(args.projectId),
    state = course(project);
  const id = String(args.fileId);
  switch (command) {
    case 'course_choose_materials':
      return { ticket: String(args.ticket || 'preview-files'), names: fixture.map((file) => file[1]) };
    case 'course_guidance': {
      const m = state.materials.find(
        (m) => m.file.id === fileId(project, 'syllabus') && m.role === 'syllabus',
      );
      if (!m) return [];
      const source = sourceFor(project, m.file.id);
      return [
        {
          kind: 'assessment',
          source: {
            ...source,
            locator: 'lines:4-4',
            quote: 'The first assessment covers net force and acceleration.',
          },
        },
      ];
    }
    case 'course_materials':
      return structuredClone(state.materials);
    case 'course_import_materials':
      return fixture.map(([key, name, role, text]): CourseImportResult => {
        const id = fileId(project, key);
        const duplicate = state.materials.some((m) => m.file.id === id);
        if (!duplicate)
          state.materials.push({
            file: { id, name, folderId: project, bytes: text.length, revision: 'fixture', linkedPath: null },
            role,
            warning: '',
            indexedPassages: 1,
            answerContent: false,
          });
        return {
          name,
          fileId: id,
          status: duplicate ? 'duplicate' : 'added',
          detail: 'Synthetic browser fixture',
        };
      });
    case 'course_material_role': {
      const m = state.materials.find((m) => m.file.id === id);
      if (!m) throw new Error('Source unavailable');
      m.role = args.role as MaterialRole;
      return;
    }
    case 'course_remove_material':
      state.materials = state.materials.filter((m) => m.file.id !== id);
      return;
    case 'course_open_original':
      throw new Error('Open the Mac app to view the original file.');
    case 'course_open_source': {
      const given = args.source as StudySource | undefined;
      const source = safeFixtureSource(project, given?.id ?? String(args.sourceId).replace(/^file:/, ''));
      return given && source.quote.includes(given.quote)
        ? { ...source, locator: given.locator, quote: given.quote }
        : source;
    }
    case 'course_set_outline': {
      const values = args.items as OutlineItem[];
      if (
        values.some((v) => !v.name.trim()) ||
        new Set(values.map((v) => v.name.toLowerCase())).size !== values.length
      )
        throw new Error('Give each topic a distinct name.');
      state.outline = structuredClone(values);
      return;
    }
    case 'course_outline': {
      if (state.outline) return structuredClone(state.outline);
      const syllabus = state.materials.find(
        (m) => m.file.id === fileId(project, 'syllabus') && !['disputed', 'answer_key'].includes(m.role),
      );
      return syllabus
        ? ['Explain net force', 'Predict changes in velocity'].map((name) => ({
            name,
            sourceId: 'file:' + syllabus.file.id,
          }))
        : [];
    }
    default:
      throw new Error('Unknown course materials action.');
  }
}
