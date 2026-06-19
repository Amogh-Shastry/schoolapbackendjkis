import { Router } from 'express';
import { z } from 'zod';
import { and, eq, desc, sql, ilike, or } from 'drizzle-orm';
import { db } from '../db/index.js';
import { leads, leadActivities, users } from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth, requireRole, ADMISSIONS } from '../middleware/auth.js';
import { uuidOr404 } from '../lib/access.js';

const router = Router();
router.use(requireAuth);

const STAGES = ['inquiry', 'application', 'interview', 'accepted', 'enrolled'] as const;

/** GET /api/admissions/pipeline — counts per stage */
router.get(
  '/pipeline',
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const rows = await db
      .select({ stage: leads.stage, count: sql<number>`count(*)::int` })
      .from(leads)
      .where(eq(leads.schoolId, schoolId))
      .groupBy(leads.stage);
    const pipeline = STAGES.map((stage) => ({
      stage,
      count: rows.find((r) => r.stage === stage)?.count ?? 0,
    }));
    const total = pipeline.reduce((a, p) => a + p.count, 0);
    const enrolled = pipeline.find((p) => p.stage === 'enrolled')?.count ?? 0;
    res.json({ pipeline, total, conversionRate: total ? Math.round((enrolled / total) * 100) : 0 });
  })
);

/** GET /api/admissions/leads?stage=&search= */
router.get(
  '/leads',
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const { stage, search } = req.query as Record<string, string>;
    const conds = [eq(leads.schoolId, schoolId)];
    if (stage) conds.push(eq(leads.stage, stage as any));
    if (search)
      conds.push(
        or(
          ilike(leads.studentName, `%${search}%`),
          ilike(leads.parentName, `%${search}%`),
          ilike(leads.phone, `%${search}%`)
        )!
      );
    const rows = await db
      .select()
      .from(leads)
      .where(and(...conds))
      .orderBy(desc(leads.createdAt));
    res.json(rows);
  })
);

/** GET /api/admissions/leads/:id */
router.get(
  '/leads/:id',
  ah(async (req, res) => {
    const [lead] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, uuidOr404(String(req.params.id), 'Lead')), eq(leads.schoolId, req.user!.schoolId!)));
    if (!lead) throw new HttpError(404, 'Lead not found');
    const activities = await db
      .select({
        id: leadActivities.id,
        type: leadActivities.type,
        summary: leadActivities.summary,
        createdAt: leadActivities.createdAt,
        by: users.name,
      })
      .from(leadActivities)
      .leftJoin(users, eq(leadActivities.createdBy, users.id))
      .where(eq(leadActivities.leadId, String(req.params.id)))
      .orderBy(desc(leadActivities.createdAt));
    res.json({ ...lead, activities });
  })
);

/** POST /api/admissions/leads — new inquiry */
router.post(
  '/leads',
  requireRole(...ADMISSIONS),
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const body = z
      .object({
        studentName: z.string().min(1),
        parentName: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        gradeApplying: z.string().optional(),
        source: z.string().optional(),
        priority: z.enum(['low', 'medium', 'high']).optional(),
        notes: z.string().optional(),
      })
      .parse(req.body);
    const [created] = await db
      .insert(leads)
      .values({ ...body, schoolId, stage: 'inquiry', assignedTo: req.user!.sub })
      .returning();
    await db.insert(leadActivities).values({
      leadId: created.id,
      type: 'note',
      summary: 'Lead created.',
      createdBy: req.user!.sub,
    });
    res.status(201).json(created);
  })
);

/** PATCH /api/admissions/leads/:id — update stage / fields */
router.patch(
  '/leads/:id',
  requireRole(...ADMISSIONS),
  ah(async (req, res) => {
    const body = z
      .object({
        stage: z.enum(STAGES).optional(),
        priority: z.enum(['low', 'medium', 'high']).optional(),
        interviewAt: z.string().datetime().optional(),
        nextFollowUp: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        notes: z.string().max(4000).optional(),
      })
      .parse(req.body);
    const patch: any = { ...body };
    if (body.interviewAt) patch.interviewAt = new Date(body.interviewAt);
    const [updated] = await db
      .update(leads)
      .set(patch)
      .where(and(eq(leads.id, uuidOr404(String(req.params.id), 'Lead')), eq(leads.schoolId, req.user!.schoolId!)))
      .returning();
    if (!updated) throw new HttpError(404, 'Lead not found');
    if (body.stage) {
      await db.insert(leadActivities).values({
        leadId: updated.id,
        type: 'stage_change',
        summary: `Moved to ${body.stage}.`,
        createdBy: req.user!.sub,
      });
    }
    res.json(updated);
  })
);

/** POST /api/admissions/leads/:id/activities */
router.post(
  '/leads/:id/activities',
  requireRole(...ADMISSIONS),
  ah(async (req, res) => {
    const body = z
      .object({ type: z.string().min(1).max(40), summary: z.string().min(1).max(2000) })
      .parse(req.body);
    const [lead] = await db
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.id, uuidOr404(String(req.params.id), 'Lead')), eq(leads.schoolId, req.user!.schoolId!)));
    if (!lead) throw new HttpError(404, 'Lead not found');
    const [created] = await db
      .insert(leadActivities)
      .values({ ...body, leadId: lead.id, createdBy: req.user!.sub })
      .returning();
    res.status(201).json(created);
  })
);

/** GET /api/admissions/analytics */
router.get(
  '/analytics',
  ah(async (req, res) => {
    const schoolId = req.user!.schoolId!;
    const bySource = await db
      .select({ source: leads.source, count: sql<number>`count(*)::int` })
      .from(leads)
      .where(eq(leads.schoolId, schoolId))
      .groupBy(leads.source);
    res.json({ bySource });
  })
);

export default router;
