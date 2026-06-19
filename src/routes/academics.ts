import { Router } from 'express';
import { z } from 'zod';
import { eq, and, asc, desc, sql } from 'drizzle-orm';
import { db, pool } from '../db/index.js';
import {
  classes,
  sections,
  subjects,
  exams,
  examResults,
  homework,
  students,
} from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth, requireRole, TEACHING, STAFF } from '../middleware/auth.js';
import { assertStudentAccess, assertSectionInSchool, assertStudentsInSchool, assertSubjectInSchool } from '../lib/access.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function gradeFor(pct: number): string {
  if (pct >= 90) return 'A+';
  if (pct >= 80) return 'A';
  if (pct >= 70) return 'B';
  if (pct >= 60) return 'C';
  if (pct >= 40) return 'D';
  return 'E';
}

const router = Router();
router.use(requireAuth);

/** GET /api/academics/classes — classes with section + student counts */
router.get(
  '/classes',
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const cls = await db
      .select()
      .from(classes)
      .where(eq(classes.schoolId, schoolId))
      .orderBy(asc(classes.grade));
    const secs = await db.select().from(sections);
    const counts = await db
      .select({ classId: students.classId, count: sql<number>`count(*)::int` })
      .from(students)
      .where(eq(students.schoolId, schoolId))
      .groupBy(students.classId);
    res.json(
      cls.map((c) => ({
        ...c,
        sections: secs
          .filter((s) => s.classId === c.id)
          .map((s) => ({ id: s.id, name: s.name, room: s.room })),
        studentCount: counts.find((x) => x.classId === c.id)?.count ?? 0,
      }))
    );
  })
);

/** GET /api/academics/sections?classId= */
router.get(
  '/sections',
  ah(async (req, res) => {
    const { classId } = z.object({ classId: z.string().uuid().optional() }).parse(req.query);
    const rows = classId
      ? await db.select().from(sections).where(eq(sections.classId, classId))
      : await db.select().from(sections);
    res.json(rows);
  })
);

/** GET /api/academics/subjects */
router.get(
  '/subjects',
  ah(async (req, res) => {
    const rows = await db
      .select()
      .from(subjects)
      .where(eq(subjects.schoolId, req.user!.schoolId!));
    res.json(rows);
  })
);

/* ---------------- Exams ---------------- */
router.get(
  '/exams',
  ah(async (req, res) => {
    const rows = await db
      .select()
      .from(exams)
      .where(eq(exams.schoolId, req.user!.schoolId!))
      .orderBy(desc(exams.startDate));
    res.json(rows);
  })
);

/** POST /api/academics/exams — create an exam */
router.post(
  '/exams',
  requireRole(...STAFF),
  ah(async (req, res) => {
    const body = z
      .object({
        name: z.string().min(1).max(120),
        term: z.string().max(40).optional(),
        startDate: z.string().regex(ISO_DATE).optional(),
        endDate: z.string().regex(ISO_DATE).optional(),
      })
      .parse(req.body);
    const [created] = await db.insert(exams).values({ ...body, schoolId: req.user!.schoolId! }).returning();
    res.status(201).json(created);
  })
);

/** GET /api/academics/marksheet?examId=&sectionId=&subjectId= — roster + existing marks for entry */
router.get(
  '/marksheet',
  requireRole(...TEACHING),
  ah(async (req, res) => {
    const { examId, sectionId, subjectId } = z
      .object({ examId: z.string().uuid(), sectionId: z.string().uuid(), subjectId: z.string().uuid() })
      .parse(req.query);
    await assertSectionInSchool(sectionId, req.user!);
    await assertSubjectInSchool(subjectId, req.user!);
    const [exam] = await db.select().from(exams).where(eq(exams.id, examId));
    if (!exam || exam.schoolId !== req.user!.schoolId) throw new HttpError(404, 'Exam not found');
    const rows = await pool.query(
      `SELECT st.id, st.first_name AS "firstName", st.last_name AS "lastName", st.roll_no AS "rollNo",
              er.marks, er.max_marks AS "maxMarks", er.grade
       FROM students st
       LEFT JOIN exam_results er ON er.student_id = st.id AND er.exam_id = $2 AND er.subject_id = $3
       WHERE st.section_id = $1 AND st.status = 'active'
       ORDER BY NULLIF(regexp_replace(st.roll_no, '\\D','','g'),'')::int NULLS LAST, st.first_name`,
      [sectionId, examId, subjectId]
    );
    res.json({ examId, sectionId, subjectId, students: rows.rows });
  })
);

/** POST /api/academics/marks — bulk upsert results for an exam+subject */
router.post(
  '/marks',
  requireRole(...TEACHING),
  ah(async (req, res) => {
    const { examId, subjectId, maxMarks, entries } = z
      .object({
        examId: z.string().uuid(),
        subjectId: z.string().uuid(),
        maxMarks: z.number().positive().max(1000).default(100),
        entries: z.array(z.object({ studentId: z.string().uuid(), marks: z.number().min(0) })).max(500),
      })
      .parse(req.body);
    const [exam] = await db.select().from(exams).where(eq(exams.id, examId));
    if (!exam || exam.schoolId !== req.user!.schoolId) throw new HttpError(404, 'Exam not found');
    await assertSubjectInSchool(subjectId, req.user!);
    if (entries.length === 0) return res.json({ saved: 0 });
    if (entries.some((e) => e.marks > maxMarks)) throw new HttpError(400, 'A mark exceeds maxMarks');
    await assertStudentsInSchool(entries.map((e) => e.studentId), req.user!);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const e of entries) {
        const grade = gradeFor((e.marks / maxMarks) * 100);
        await client.query(
          `INSERT INTO exam_results (exam_id, student_id, subject_id, marks, max_marks, grade)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (exam_id, student_id, subject_id)
           DO UPDATE SET marks = EXCLUDED.marks, max_marks = EXCLUDED.max_marks, grade = EXCLUDED.grade`,
          [examId, e.studentId, subjectId, e.marks, maxMarks, grade]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
    res.status(201).json({ saved: entries.length });
  })
);

/** GET /api/academics/results/:studentId — grouped by exam */
router.get(
  '/results/:studentId',
  ah(async (req, res) => {
    await assertStudentAccess(String(req.params.studentId), req.user!);
    const rows = await db
      .select({
        examId: examResults.examId,
        examName: exams.name,
        subjectId: examResults.subjectId,
        subjectName: subjects.name,
        marks: examResults.marks,
        maxMarks: examResults.maxMarks,
        grade: examResults.grade,
      })
      .from(examResults)
      .leftJoin(exams, eq(examResults.examId, exams.id))
      .leftJoin(subjects, eq(examResults.subjectId, subjects.id))
      .where(eq(examResults.studentId, String(req.params.studentId)));
    res.json(rows);
  })
);

/* ---------------- Homework ---------------- */
router.get(
  '/homework',
  ah(async (req, res) => {
    const { sectionId } = z.object({ sectionId: z.string().uuid().optional() }).parse(req.query);
    const conds = [eq(homework.schoolId, req.user!.schoolId!)];
    if (sectionId) conds.push(eq(homework.sectionId, sectionId));
    const rows = await db
      .select({
        id: homework.id,
        title: homework.title,
        description: homework.description,
        dueDate: homework.dueDate,
        subjectName: subjects.name,
        className: classes.name,
        sectionName: sections.name,
        createdAt: homework.createdAt,
      })
      .from(homework)
      .leftJoin(subjects, eq(homework.subjectId, subjects.id))
      .leftJoin(classes, eq(homework.classId, classes.id))
      .leftJoin(sections, eq(homework.sectionId, sections.id))
      .where(and(...conds))
      .orderBy(desc(homework.createdAt));
    res.json(rows);
  })
);

/** POST /api/academics/homework */
router.post(
  '/homework',
  requireRole(...TEACHING),
  ah(async (req, res) => {
    const body = z
      .object({
        title: z.string().min(1).max(160),
        description: z.string().max(4000).optional(),
        dueDate: z.string().regex(ISO_DATE).optional(),
        classId: z.string().uuid().optional(),
        sectionId: z.string().uuid().optional(),
        subjectId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const [created] = await db
      .insert(homework)
      .values({ ...body, schoolId: req.user!.schoolId! })
      .returning();
    res.status(201).json(created);
  })
);

export default router;
