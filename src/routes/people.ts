import { Router } from 'express';
import { and, eq, ilike, or } from 'drizzle-orm';
import { db } from '../db/index.js';
import { teachers, parents, students, classes, sections } from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth, requireRole, STAFF } from '../middleware/auth.js';
import { assertSameSchool, uuidOr404 } from '../lib/access.js';

const router = Router();
router.use(requireAuth);
// NOTE: this router is mounted at the broad '/api' prefix, so a router-level
// requireRole would intercept sibling routes (leaves, notifications, me/*).
// Apply the role guard PER-ROUTE instead.
const staffOnly = requireRole(...STAFF, 'teacher');

const canSeeSalary = (role: string) => ['owner', 'principal', 'accountant'].includes(role);
const stripSalary = (t: any, role: string) => (canSeeSalary(role) ? t : { ...t, salary: undefined });

/* ---------------- Teachers ---------------- */
router.get(
  '/teachers',
  staffOnly,
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const { search } = req.query as Record<string, string>;
    const conds = [eq(teachers.schoolId, schoolId)];
    if (search)
      conds.push(or(ilike(teachers.name, `%${search}%`), ilike(teachers.specialization, `%${search}%`))!);
    const rows = await db.select().from(teachers).where(and(...conds)).orderBy(teachers.name);
    res.json(rows.map((t) => stripSalary(t, req.user!.role)));
  })
);

router.get(
  '/teachers/:id',
  staffOnly,
  ah(async (req, res) => {
    const [t] = await db.select().from(teachers).where(eq(teachers.id, uuidOr404(String(req.params.id), 'Teacher')));
    if (!t) throw new HttpError(404, 'Teacher not found');
    assertSameSchool(t.schoolId, req.user!, 'Teacher');
    res.json(stripSalary(t, req.user!.role));
  })
);

/* ---------------- Parents ---------------- */
router.get(
  '/parents',
  staffOnly,
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const { search } = req.query as Record<string, string>;
    const conds = [eq(parents.schoolId, schoolId)];
    if (search)
      conds.push(or(ilike(parents.name, `%${search}%`), ilike(parents.phone, `%${search}%`))!);
    const rows = await db.select().from(parents).where(and(...conds)).orderBy(parents.name);
    res.json(rows);
  })
);

router.get(
  '/parents/:id',
  staffOnly,
  ah(async (req, res) => {
    const [p] = await db.select().from(parents).where(eq(parents.id, uuidOr404(String(req.params.id), 'Parent')));
    if (!p) throw new HttpError(404, 'Parent not found');
    assertSameSchool(p.schoolId, req.user!, 'Parent');
    const children = await db
      .select({
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
        photoUrl: students.photoUrl,
        className: classes.name,
        sectionName: sections.name,
      })
      .from(students)
      .leftJoin(classes, eq(students.classId, classes.id))
      .leftJoin(sections, eq(students.sectionId, sections.id))
      .where(eq(students.primaryParentId, p.id));
    res.json({ ...p, children });
  })
);

export default router;
