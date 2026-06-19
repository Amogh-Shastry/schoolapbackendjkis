/**
 * SchoolOS stress / simulation harness.
 * Spins up concurrent "virtual users" that perform thousands of realistic,
 * weighted actions (reads + writes + heavy DM usage), plus a focused phase
 * that verifies DM integrity, ordering, unread counts, concurrent delivery,
 * and participant authorization.
 *
 *   node test/stress.mjs            # defaults: 5000 ops, concurrency 16
 *   OPS=8000 CONC=24 node test/stress.mjs
 */
const BASE = process.env.API || 'http://localhost:4000/api';
const OPS = Number(process.env.OPS || 5000);
const CONC = Number(process.env.CONC || 16);
const C = { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', c: '\x1b[36m', d: '\x1b[2m', x: '\x1b[0m', b: '\x1b[1m' };

async function req(method, path, { token, body } = {}) {
  const t0 = performance.now();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let status = 0, json = null, ok = false, err = null;
  // retry only on transient network errors (status 0) — like a real client
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      status = res.status;
      const txt = await res.text();
      try { json = txt ? JSON.parse(txt) : null; } catch { json = null; }
      ok = res.status >= 200 && res.status < 300;
      err = null;
      break;
    } catch (e) {
      err = e.message;
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
  return { status, json, ok, err, ms: performance.now() - t0 };
}
const login = (email) => req('POST', '/auth/login', { body: { email, password: 'password123' } });
const rand = (a) => a[Math.floor(Math.random() * a.length)];
const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : 0;

/* ---------- shared state ---------- */
const actors = {};          // role -> { token, id, role }
let pool = [];               // contact ids (whole school)
let studentIds = [];
const convByActor = {};      // token -> [conversationId]

/* ---------- metrics ---------- */
const lat = [];
let okCount = 0, failCount = 0;
const byAction = {};         // action -> {n, fail, ms}
const errSamples = [];
let dmMessages = 0, dmConvos = 0;

function record(action, r) {
  lat.push(r.ms);
  const a = (byAction[action] ??= { n: 0, fail: 0, ms: 0 });
  a.n++; a.ms += r.ms;
  if (r.ok) okCount++; else { failCount++; a.fail++; if (errSamples.length < 12) errSamples.push(`${action} → ${r.status} ${r.err || (r.json && r.json.error) || ''}`); }
  return r;
}

/* ---------- the actions a "real user" might take ---------- */
async function actDashboard() { return record('dashboard.overview', await req('GET', '/dashboard/overview', { token: rand([actors.owner, actors.principal, actors.accountant]).token })); }
async function actStudents() { const r = record('students.list', await req('GET', `/students?status=active&limit=30&page=${1 + Math.floor(Math.random() * 2)}`, { token: actors.owner.token })); if (r.json?.data?.length) studentIds = r.json.data.map((s) => s.id); return r; }
async function actStudentProfile() { if (!studentIds.length) return actStudents(); return record('students.profile', await req('GET', `/students/${rand(studentIds)}`, { token: actors.owner.token })); }
async function actSearch() { return record('students.search', await req('GET', `/students?search=${rand(['a', 'sharma', 'ka', 'i', 'aar'])}`, { token: actors.owner.token })); }
async function actPipeline() { return record('admissions.pipeline', await req('GET', '/admissions/pipeline', { token: actors.admission_counselor.token })); }
async function actLeads() { return record('admissions.leads', await req('GET', '/admissions/leads', { token: actors.admission_counselor.token })); }
async function actCreateLead() { return record('admissions.createLead', await req('POST', '/admissions/leads', { token: actors.admission_counselor.token, body: { studentName: `Sim ${Math.random().toString(36).slice(2, 7)}`, gradeApplying: rand(['Class I', 'Class VI', 'Class IX']), source: rand(['Website', 'Walk-in', 'Referral']), priority: rand(['low', 'medium', 'high']) } })); }
async function actAttendance() { return record('attendance.dashboard', await req('GET', '/attendance/dashboard', { token: actors.owner.token })); }
async function actFees() { return record('fees.dashboard', await req('GET', '/fees/dashboard', { token: actors.accountant.token })); }
async function actFeeInvoices() { return record('fees.invoices', await req('GET', '/fees/invoices', { token: actors.accountant.token })); }
async function actNotifications() { return record('notifications.list', await req('GET', '/notifications', { token: rand(Object.values(actors)).token })); }
async function actParentChildren() { return record('me.children', await req('GET', '/me/children', { token: actors.parent.token })); }
async function actStudentSelf() { return record('me.student', await req('GET', '/me/student', { token: actors.student.token })); }
async function actTeacherClasses() { return record('me.teacherClasses', await req('GET', '/me/teacher-classes', { token: actors.teacher.token })); }
async function actMessagesList() { const a = rand(Object.values(actors)); return record('messages.conversations', await req('GET', '/messages/conversations', { token: a.token })); }
async function actMessagesContacts() { const a = rand(Object.values(actors)); return record('messages.contacts', await req('GET', '/messages/contacts', { token: a.token })); }

async function actSendDM() {
  const sender = rand(Object.values(actors));
  const targetId = rand(pool.filter((id) => id !== sender.id));
  if (!targetId) return;
  const c = record('messages.openConvo', await req('POST', '/messages/conversations', { token: sender.token, body: { userId: targetId } }));
  if (!c.ok || !c.json?.id) return;
  if (c.json.created) dmConvos++;
  (convByActor[sender.token] ??= []).push(c.json.id);
  const m = record('messages.send', await req('POST', `/messages/conversations/${c.json.id}/messages`, { token: sender.token, body: { body: rand(['Hi!', 'Following up on the homework.', 'Please check the notice.', 'Thank you!', 'Can we talk after class?', 'Fees query — calling you.', 'Noted, thanks.', 'Great work today 👏']) } }));
  if (m.ok) dmMessages++;
}
async function actReadThread() {
  const sender = rand(Object.values(actors));
  const convs = convByActor[sender.token];
  if (!convs?.length) return actMessagesList();
  return record('messages.thread', await req('GET', `/messages/conversations/${rand(convs)}/messages`, { token: sender.token }));
}

/* weighted action table (reads dominate, DMs heavily featured) */
const TABLE = [
  [actDashboard, 8], [actStudents, 6], [actStudentProfile, 8], [actSearch, 5],
  [actPipeline, 4], [actLeads, 4], [actCreateLead, 3], [actAttendance, 4],
  [actFees, 4], [actFeeInvoices, 3], [actNotifications, 5],
  [actParentChildren, 3], [actStudentSelf, 3], [actTeacherClasses, 3],
  [actMessagesList, 7], [actMessagesContacts, 4], [actSendDM, 16], [actReadThread, 10],
];
const WEIGHTED = TABLE.flatMap(([fn, w]) => Array(w).fill(fn));

/* ---------- run ---------- */
async function main() {
  console.log(`${C.b}SchoolOS STRESS — ${BASE}  (${OPS} ops, concurrency ${CONC})${C.x}\n`);

  // login actors
  for (const [role, email] of [['owner', 'admin@jkis.edu.in'], ['principal', 'principal@jkis.edu.in'], ['teacher', 'teacher@jkis.edu.in'], ['admission_counselor', 'counselor@jkis.edu.in'], ['accountant', 'accountant@jkis.edu.in'], ['parent', 'parent@jkis.edu.in'], ['student', 'student@jkis.edu.in']]) {
    const r = await login(email);
    if (!r.ok) throw new Error(`login failed for ${email}: ${r.status}`);
    actors[role] = { token: r.json.token, id: r.json.user.id, role };
  }
  console.log(`${C.g}✓${C.x} logged in ${Object.keys(actors).length} actors across all roles`);
  const contacts = await req('GET', '/messages/contacts', { token: actors.owner.token });
  pool = (contacts.json || []).map((u) => u.id);
  console.log(`${C.g}✓${C.x} contact pool: ${pool.length} users (anyone can DM anyone)\n`);

  /* ===== PHASE 1 — DM integrity & authorization ===== */
  console.log(`${C.b}${C.c}■ Phase 1 — DM correctness${C.x}`);
  let integrity = 0, integrityFail = 0;
  const check = (cond, name) => { if (cond) { integrity++; console.log(`  ${C.g}✓${C.x} ${name}`); } else { integrityFail++; console.log(`  ${C.r}✗ ${name}${C.x}`); } };

  // A(parent) <-> B(teacher)
  const A = actors.parent, B = actors.teacher, D = actors.student;
  const conv = (await req('POST', '/messages/conversations', { token: A.token, body: { userId: B.id } })).json;
  check(conv?.id, 'create/find 1:1 conversation');
  // idempotent: same pair returns same conversation
  const conv2 = (await req('POST', '/messages/conversations', { token: B.token, body: { userId: A.id } })).json;
  check(conv2?.id === conv.id, 'find-or-create is idempotent (same thread both directions)');
  // baseline (the pair may already have a seeded conversation) — assert on deltas
  const baseLen = (await req('GET', `/messages/conversations/${conv.id}/messages`, { token: A.token })).json?.messages?.length ?? 0;
  const baseBUnread = (await req('GET', '/messages/conversations', { token: B.token })).json?.find((c) => c.id === conv.id)?.unread ?? 0;
  // exchange 20 each, alternating
  for (let i = 0; i < 20; i++) {
    await req('POST', `/messages/conversations/${conv.id}/messages`, { token: A.token, body: { body: `A#${i}` } });
    await req('POST', `/messages/conversations/${conv.id}/messages`, { token: B.token, body: { body: `B#${i}` } });
  }
  const threadA = (await req('GET', `/messages/conversations/${conv.id}/messages`, { token: A.token })).json;
  const tMsgs = threadA?.messages ?? [];
  check(tMsgs.length === baseLen + 40, `40 new messages delivered (Δ ${tMsgs.length - baseLen})`);
  const ordered = tMsgs.every((m, i, arr) => i === 0 || new Date(arr[i - 1].createdAt) <= new Date(m.createdAt));
  check(ordered && tMsgs.length > 0, 'messages returned in chronological order');
  // unread: B should gain exactly 20 (A's new messages) before opening
  const bConvos = (await req('GET', '/messages/conversations', { token: B.token })).json;
  const bThread = bConvos.find((c) => c.id === conv.id);
  check(bThread && bThread.unread === baseBUnread + 20, `recipient unread +20 (got ${bThread?.unread}, base ${baseBUnread})`);
  // B opens -> unread clears
  await req('GET', `/messages/conversations/${conv.id}/messages`, { token: B.token });
  const bUnreadAfter = (await req('GET', '/messages/unread', { token: B.token })).json;
  const bConvos2 = (await req('GET', '/messages/conversations', { token: B.token })).json;
  check((bConvos2.find((c) => c.id === conv.id)?.unread ?? -1) === 0, 'unread clears after opening thread');
  // authorization: student D is NOT a participant
  const intrude = await req('GET', `/messages/conversations/${conv.id}/messages`, { token: D.token });
  check(intrude.status === 403, `non-participant blocked from reading (got ${intrude.status})`);
  const intrudeSend = await req('POST', `/messages/conversations/${conv.id}/messages`, { token: D.token, body: { body: 'sneaky' } });
  check(intrudeSend.status === 403, `non-participant blocked from sending (got ${intrudeSend.status})`);
  // empty message rejected
  const empty = await req('POST', `/messages/conversations/${conv.id}/messages`, { token: A.token, body: { body: '' } });
  check(empty.status === 400, `empty message rejected (got ${empty.status})`);
  // self-DM rejected
  const self = await req('POST', '/messages/conversations', { token: A.token, body: { userId: A.id } });
  check(self.status === 400, `self-conversation rejected (got ${self.status})`);
  // concurrent delivery: fire 50 sends at once, expect no lost writes
  const conv3 = (await req('POST', '/messages/conversations', { token: actors.owner.token, body: { userId: actors.accountant.id } })).json;
  const before = (await req('GET', `/messages/conversations/${conv3.id}/messages`, { token: actors.owner.token })).json?.messages?.length ?? 0;
  await Promise.all(Array.from({ length: 50 }, (_, i) => req('POST', `/messages/conversations/${conv3.id}/messages`, { token: i % 2 ? actors.owner.token : actors.accountant.token, body: { body: `burst-${i}` } })));
  const after = (await req('GET', `/messages/conversations/${conv3.id}/messages`, { token: actors.owner.token })).json?.messages?.length ?? 0;
  check(after - before === 50, `50 concurrent messages all persisted (got ${after - before})`);
  console.log(`  ${integrityFail ? C.r : C.g}${integrity} passed, ${integrityFail} failed${C.x}\n`);

  /* ===== PHASE 2 — load simulation ===== */
  console.log(`${C.b}${C.c}■ Phase 2 — load (${OPS} weighted ops × ${CONC} concurrent users)${C.x}`);
  let issued = 0;
  const t0 = performance.now();
  let lastMark = 0;
  async function worker() {
    while (issued < OPS) {
      issued++;
      const n = issued;
      try { await rand(WEIGHTED)(); } catch { /* recorded inside */ }
      if (n - lastMark >= 1000) { lastMark = n; process.stdout.write(`  ${C.d}…${n}/${OPS} ops, ${okCount} ok, ${failCount} fail${C.x}\n`); }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  const dur = (performance.now() - t0) / 1000;

  /* ---------- report ---------- */
  lat.sort((a, b) => a - b);
  const total = okCount + failCount;
  const avg = lat.reduce((s, x) => s + x, 0) / (lat.length || 1);
  console.log(`\n${C.b}──────── Stress report ────────${C.x}`);
  console.log(`Total API calls : ${C.b}${total}${C.x}  (phase-1 + ${OPS} simulated ops)`);
  console.log(`Duration        : ${dur.toFixed(1)}s   Throughput: ${C.b}${(total / dur).toFixed(0)} req/s${C.x}`);
  console.log(`Success         : ${C.g}${okCount}${C.x}   Fail: ${failCount ? C.r : ''}${failCount}${C.x}   Success rate: ${C.b}${((okCount / total) * 100).toFixed(2)}%${C.x}`);
  console.log(`Latency (ms)    : avg ${avg.toFixed(0)} · p50 ${pct(lat, 50).toFixed(0)} · p90 ${pct(lat, 90).toFixed(0)} · p95 ${pct(lat, 95).toFixed(0)} · p99 ${pct(lat, 99).toFixed(0)} · max ${lat[lat.length - 1]?.toFixed(0)}`);
  console.log(`DMs             : ${C.b}${dmMessages}${C.x} messages sent, ${dmConvos} new conversations`);
  console.log(`\n${C.b}Per-action:${C.x}`);
  Object.entries(byAction).sort((a, b) => b[1].n - a[1].n).forEach(([k, v]) => {
    console.log(`  ${k.padEnd(26)} ${String(v.n).padStart(5)} calls  ${(v.ms / v.n).toFixed(0).padStart(4)}ms avg  ${v.fail ? C.r + v.fail + ' fail' + C.x : C.d + 'ok' + C.x}`);
  });
  if (errSamples.length) { console.log(`\n${C.r}Error samples:${C.x}`); errSamples.forEach((e) => console.log(`  • ${e}`)); }

  const healthy = integrityFail === 0 && okCount / total >= 0.99;
  console.log(`\n${healthy ? C.g + C.b + 'STRESS PASSED ✓' : C.r + C.b + 'STRESS FAILED ✗'}${C.x}  (integrity ${integrity}/${integrity + integrityFail}, success ${((okCount / total) * 100).toFixed(2)}%)`);
  process.exit(healthy ? 0 : 1);
}

main().catch((e) => { console.error('Harness crashed:', e); process.exit(1); });
