import { Router } from 'express';
import { z } from 'zod';
import { and, eq, ne, desc, asc, sql } from 'drizzle-orm';
import { db, pool } from '../db/index.js';
import { conversations, conversationParticipants, messages, users } from '../db/schema.js';
import { ah, HttpError } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { uuidOr404 } from '../lib/access.js';

const router = Router();
router.use(requireAuth);

/** Throw unless the current user participates in the conversation. */
async function assertParticipant(conversationId: string, userId: string) {
  const [p] = await db
    .select({ id: conversationParticipants.id })
    .from(conversationParticipants)
    .where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, userId)));
  if (!p) throw new HttpError(403, 'You are not a participant in this conversation');
}

/** GET /api/messages/contacts?search= — everyone in the school you can DM (except yourself). */
router.get(
  '/contacts',
  ah(async (req, res) => {
    const { search } = req.query as Record<string, string>;
    const rows = await pool.query(
      `SELECT id, name, role, avatar_url AS "avatarUrl"
       FROM users
       WHERE school_id = $1 AND id <> $2 AND is_active = true
       ${search ? 'AND name ILIKE $3' : ''}
       ORDER BY name
       LIMIT 200`,
      search ? [req.user!.schoolId, req.user!.sub, `%${search}%`] : [req.user!.schoolId, req.user!.sub]
    );
    res.json(rows.rows);
  })
);

/** GET /api/messages/unread — total unread message count (for the app-bar badge). */
router.get(
  '/unread',
  ah(async (req, res) => {
    const r = await pool.query(
      `SELECT count(*)::int AS unread
       FROM messages m
       JOIN conversation_participants cp ON cp.conversation_id = m.conversation_id AND cp.user_id = $1
       WHERE m.sender_id <> $1 AND (cp.last_read_at IS NULL OR m.created_at > cp.last_read_at)`,
      [req.user!.sub]
    );
    res.json({ unread: r.rows[0].unread });
  })
);

/** GET /api/messages/conversations — my threads with last message, other participant, unread count. */
router.get(
  '/conversations',
  ah(async (req, res) => {
    const me = req.user!.sub;
    const r = await pool.query(
      `SELECT c.id, c.is_group AS "isGroup", c.title, c.last_message_at AS "lastMessageAt",
              ou.id AS "otherId", ou.name AS "otherName", ou.role AS "otherRole", ou.avatar_url AS "otherAvatar",
              lm.body AS "lastBody", lm.created_at AS "lastAt", lm.sender_id AS "lastSender",
              (SELECT count(*)::int FROM messages m
                 WHERE m.conversation_id = c.id AND m.sender_id <> $1
                   AND (myp.last_read_at IS NULL OR m.created_at > myp.last_read_at)) AS unread
       FROM conversations c
       JOIN conversation_participants myp ON myp.conversation_id = c.id AND myp.user_id = $1
       LEFT JOIN LATERAL (
         SELECT u.id, u.name, u.role, u.avatar_url
         FROM conversation_participants p JOIN users u ON u.id = p.user_id
         WHERE p.conversation_id = c.id AND p.user_id <> $1 LIMIT 1
       ) ou ON true
       LEFT JOIN LATERAL (
         SELECT body, created_at, sender_id FROM messages m
         WHERE m.conversation_id = c.id ORDER BY created_at DESC LIMIT 1
       ) lm ON true
       WHERE c.school_id = $2
       ORDER BY c.last_message_at DESC NULLS LAST`,
      [me, req.user!.schoolId]
    );
    res.json(r.rows);
  })
);

/** POST /api/messages/conversations { userId } — find-or-create a 1:1 conversation. */
router.post(
  '/conversations',
  ah(async (req, res) => {
    const { userId } = z.object({ userId: z.string().uuid() }).parse(req.body);
    const me = req.user!.sub;
    if (userId === me) throw new HttpError(400, 'You cannot message yourself');

    const [other] = await db.select().from(users).where(eq(users.id, userId));
    if (!other || other.schoolId !== req.user!.schoolId) throw new HttpError(404, 'User not found');

    // Serialize find-or-create for this user pair with a transaction-scoped advisory
    // lock, so concurrent requests cannot create duplicate 1:1 conversations.
    const [a, b] = [me, userId].sort();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`dm:${a}:${b}`]);
      const existing = await client.query(
        `SELECT c.id FROM conversations c
         JOIN conversation_participants p1 ON p1.conversation_id = c.id AND p1.user_id = $1
         JOIN conversation_participants p2 ON p2.conversation_id = c.id AND p2.user_id = $2
         WHERE c.is_group = false LIMIT 1`,
        [me, userId]
      );
      if (existing.rows[0]) {
        await client.query('COMMIT');
        return res.json({ id: existing.rows[0].id, created: false });
      }
      const conv = (await client.query(
        `INSERT INTO conversations (school_id, is_group, created_by) VALUES ($1, false, $2) RETURNING id`,
        [req.user!.schoolId, me]
      )).rows[0];
      await client.query(
        `INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1,$2),($1,$3)`,
        [conv.id, me, userId]
      );
      await client.query('COMMIT');
      res.status(201).json({ id: conv.id, created: true });
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch {}
      throw e;
    } finally {
      client.release();
    }
  })
);

/** GET /api/messages/conversations/:id/messages — thread (marks read for me). */
router.get(
  '/conversations/:id/messages',
  ah(async (req, res) => {
    const convId = uuidOr404(String(req.params.id), 'Conversation');
    const me = req.user!.sub;
    await assertParticipant(convId, me);

    const msgs = await db
      .select({
        id: messages.id,
        body: messages.body,
        senderId: messages.senderId,
        senderName: users.name,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .leftJoin(users, eq(messages.senderId, users.id))
      .where(eq(messages.conversationId, convId))
      .orderBy(asc(messages.createdAt));

    // other participant (1:1)
    const others = await pool.query(
      `SELECT u.id, u.name, u.role, u.avatar_url AS "avatarUrl"
       FROM conversation_participants p JOIN users u ON u.id = p.user_id
       WHERE p.conversation_id = $1 AND p.user_id <> $2`,
      [convId, me]
    );

    // mark read
    await db
      .update(conversationParticipants)
      .set({ lastReadAt: new Date() })
      .where(and(eq(conversationParticipants.conversationId, convId), eq(conversationParticipants.userId, me)));

    res.json({ conversationId: convId, other: others.rows[0] ?? null, messages: msgs });
  })
);

/** POST /api/messages/conversations/:id/messages { body } — send. */
router.post(
  '/conversations/:id/messages',
  ah(async (req, res) => {
    const convId = uuidOr404(String(req.params.id), 'Conversation');
    const me = req.user!.sub;
    await assertParticipant(convId, me);
    const { body } = z
      .object({ body: z.string().min(1).max(4000).refine((s) => s.trim().length > 0, 'Message cannot be empty') })
      .parse(req.body);

    const [msg] = await db
      .insert(messages)
      .values({ conversationId: convId, senderId: me, body: body.trim() })
      .returning();
    await db.update(conversations).set({ lastMessageAt: new Date() }).where(eq(conversations.id, convId));
    res.status(201).json(msg);
  })
);

export default router;
