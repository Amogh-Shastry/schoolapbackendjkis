import { Router } from 'express';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { db, pool } from '../db/index.js';
import { attendance, students, classes, sections } from '../db/schema.js';
import { ah } from '../lib/http.js';
import { requireAuth, requireRole, TEACHING } from '../middleware/auth.js';
import { assertStudentAccess, assertSectionInSchool, assertStudentsInSchool } from '../lib/access.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const router = Router();
router.use(requireAuth);

/** GET /api/attendance/dashboard */
router.get(
  '/dashboard',
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const today = new Date().toISOString().slice(0, 10);
    const rows = await db
      .select({ status: attendance.status, count: sql<number>`count(*)::int` })
      .from(attendance)
      .where(and(eq(attendance.schoolId, schoolId), eq(attendance.date, today)))
      .groupBy(attendance.status);
    const get = (k: string) => rows.find((r) => r.status === k)?.count ?? 0;
    const present = get('present');
    const total = rows.reduce((a, r) => a + r.count, 0);
    res.json({
      date: today,
      present,
      absent: get('absent'),
      late: get('late'),
      halfDay: get('half_day'),
      total,
      percent: total ? Math.round((present / total) * 100) : 0,
    });
  })
);

/** GET /api/attendance/roster?sectionId=&date= — students + today's mark (staff/teacher) */
router.get(
  '/roster',
  requireRole(...TEACHING, 'receptionist'),
  ah(async (req, res) => {
    const { sectionId, date } = z
      .object({ sectionId: z.string().uuid(), date: z.string().regex(ISO_DATE).optional() })
      .parse(req.query);
    await assertSectionInSchool(sectionId, req.user!);
    const day = date || new Date().toISOString().slice(0, 10);
    const rows = await pool.query(
      `SELECT st.id, st.first_name AS "firstName", st.last_name AS "lastName",
              st.roll_no AS "rollNo", st.photo_url AS "photoUrl", a.status
       FROM students st
       LEFT JOIN attendance a ON a.student_id = st.id AND a.date = $2
       WHERE st.section_id = $1 AND st.status = 'active'
       ORDER BY NULLIF(regexp_replace(st.roll_no, '\\D', '', 'g'), '')::int NULLS LAST, st.roll_no NULLS LAST, st.first_name`,
      [sectionId, day]
    );
    res.json({ date: day, students: rows.rows });
  })
);

/** POST /api/attendance/mark — atomic bulk upsert (one row per student/day) */
router.post(
  '/mark',
  requireRole(...TEACHING),
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const { date, entries } = z
      .object({
        date: z.string().regex(ISO_DATE),
        entries: z.array(
          z.object({
            studentId: z.string().uuid(),
            status: z.enum(['present', 'absent', 'late', 'half_day']),
          })
        ).max(500),
      })
      .parse(req.body);

    if (entries.length === 0) return res.json({ saved: 0, date });
    await assertStudentsInSchool(entries.map((e) => e.studentId), req.user!);

    // Atomic upsert in a single transaction using the (student_id, date) unique index.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const e of entries) {
        await client.query(
          `INSERT INTO attendance (student_id, school_id, date, status, marked_by)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (student_id, date)
           DO UPDATE SET status = EXCLUDED.status, marked_by = EXCLUDED.marked_by`,
          [e.studentId, schoolId, date, e.status, req.user!.sub]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
    res.json({ saved: entries.length, date });
  })
);

/** GET /api/attendance/history/:studentId — staff/teacher (school) or owning parent/student */
router.get(
  '/history/:studentId',
  ah(async (req, res) => {
    await assertStudentAccess(String(req.params.studentId), req.user!);
    const rows = await db
      .select()
      .from(attendance)
      .where(eq(attendance.studentId, String(req.params.studentId)))
      .orderBy(sql`${attendance.date} DESC`)
      .limit(60);
    res.json(rows);
  })
);

/** GET /api/attendance/exceptions — students absent today */
router.get(
  '/exceptions',
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const today = new Date().toISOString().slice(0, 10);
    const rows = await pool.query(
      `SELECT st.id, st.first_name AS "firstName", st.last_name AS "lastName",
              c.name AS "className", sec.name AS "sectionName", a.status
       FROM attendance a
       JOIN students st ON st.id = a.student_id
       LEFT JOIN classes c ON c.id = st.class_id
       LEFT JOIN sections sec ON sec.id = st.section_id
       WHERE a.school_id = $1 AND a.date = $2 AND a.status IN ('absent','late','half_day')
       ORDER BY a.status, c.grade`,
      [schoolId, today]
    );
    res.json(rows.rows);
  })
);

export default router;
