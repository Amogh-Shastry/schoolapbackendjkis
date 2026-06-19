import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { students, parents, sections, classes, subjects } from '../db/schema.js';
import { HttpError } from './http.js';
import type { JwtPayload } from './auth.js';
import { STAFF } from '../middleware/auth.js';

const STAFF_OR_TEACHER = (role: string) => STAFF.includes(role) || role === 'teacher';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reject non-UUID ids with 404 (prevents Postgres uuid-cast 500s). */
export function uuidOr404(id: string, label = 'Resource') {
  if (!UUID_RE.test(id)) throw new HttpError(404, `${label} not found`);
  return id;
}

/**
 * Load a student and assert the caller is allowed to access it.
 * - cross-tenant access → 404 (no existence leak)
 * - staff/teacher → any student in their school
 * - parent → only their own children
 * - student → only their own record
 */
export async function assertStudentAccess(studentId: string, user: JwtPayload) {
  uuidOr404(studentId, 'Student');
  const [student] = await db.select().from(students).where(eq(students.id, studentId));
  if (!student || student.schoolId !== user.schoolId) throw new HttpError(404, 'Student not found');

  if (STAFF_OR_TEACHER(user.role)) return student;

  if (user.role === 'parent') {
    const [parent] = await db.select().from(parents).where(eq(parents.userId, user.sub));
    if (parent && student.primaryParentId === parent.id) return student;
    throw new HttpError(403, 'You can only access your own child');
  }
  if (user.role === 'student') {
    if (student.userId === user.sub) return student;
    throw new HttpError(403, 'You can only access your own record');
  }
  throw new HttpError(403, 'Forbidden');
}

/** Assert a section belongs to the caller's school; returns the section. */
export async function assertSectionInSchool(sectionId: string, user: JwtPayload) {
  const [row] = await db
    .select({ sectionId: sections.id, schoolId: classes.schoolId })
    .from(sections)
    .leftJoin(classes, eq(sections.classId, classes.id))
    .where(eq(sections.id, sectionId));
  if (!row || row.schoolId !== user.schoolId) throw new HttpError(404, 'Section not found');
  return row;
}

/** Verify every studentId belongs to the caller's school (for bulk writes). */
export async function assertStudentsInSchool(studentIds: string[], user: JwtPayload) {
  const ids = [...new Set(studentIds)];
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: students.id })
    .from(students)
    .where(and(eq(students.schoolId, user.schoolId!), inArray(students.id, ids)));
  if (rows.length !== ids.length) throw new HttpError(403, 'One or more students are not in your school');
}

/** Assert a subject belongs to the caller's school. */
export async function assertSubjectInSchool(subjectId: string, user: JwtPayload) {
  uuidOr404(subjectId, 'Subject');
  const [row] = await db.select({ schoolId: subjects.schoolId }).from(subjects).where(eq(subjects.id, subjectId));
  if (!row || row.schoolId !== user.schoolId) throw new HttpError(404, 'Subject not found');
}

/** Generic same-school assertion (404 on mismatch to avoid existence leak). */
export function assertSameSchool(resourceSchoolId: string | null | undefined, user: JwtPayload, label = 'Resource') {
  if (!resourceSchoolId || resourceSchoolId !== user.schoolId) throw new HttpError(404, `${label} not found`);
}
