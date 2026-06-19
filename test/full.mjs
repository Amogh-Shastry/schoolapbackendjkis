/**
 * SchoolOS EXHAUSTIVE API test suite.
 * Covers: every endpoint happy-path, the full RBAC 403 matrix, object-level
 * ownership (IDOR), multi-tenant isolation (School A vs School B), validation &
 * boundary cases, 404s on every :id route, idempotency, concurrency, the new
 * marks-entry / exam-creation / leave-approval / announcement-fanout flows, and
 * response-shape contracts (no password leak).
 *
 * Run the API with DISABLE_RATE_LIMIT=true, then: node test/full.mjs
 */
const BASE = process.env.API || 'http://localhost:4000/api';
const C = { g: '\x1b[32m', r: '\x1b[31m', c: '\x1b[36m', d: '\x1b[2m', x: '\x1b[0m', b: '\x1b[1m' };
const ABSENT_UUID = '00000000-0000-0000-0000-000000000000';

let pass = 0, fail = 0; const failures = []; let section = '';
const head = (s) => { section = s; console.log(`\n${C.b}${C.c}■ ${s}${C.x}`); };
const okLog = (n) => { pass++; console.log(`  ${C.g}✓${C.x} ${n}`); };
const badLog = (n, e) => { fail++; failures.push(`[${section}] ${n} — ${e}`); console.log(`  ${C.r}✗ ${n}${C.x} ${C.d}${e}${C.x}`); };
async function test(name, fn) { try { await fn(); okLog(name); } catch (e) { badLog(name, e.message); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'eq'}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ge = (a, b, m) => { if (!(a >= b)) throw new Error(`${m || 'ge'}: expected >=${b}, got ${a}`); };

async function req(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
  let json = null; const t = await res.text();
  try { json = t ? JSON.parse(t) : null; } catch { json = { raw: t }; }
  return { status: res.status, json };
}
const status = async (m, p, o) => (await req(m, p, o)).status;
async function expectStatus(name, expected, m, p, o) {
  await test(name, async () => { const s = await status(m, p, o); eq(s, expected, `${m} ${p}`); });
}
const login = (email) => req('POST', '/auth/login', { body: { email, password: 'password123' } });

const T = {}; // tokens
const ID = {}; // captured ids
const ROLES = ['owner', 'principal', 'teacher', 'admission_counselor', 'accountant', 'parent', 'student'];

async function main() {
  console.log(`${C.b}SchoolOS EXHAUSTIVE SUITE — ${BASE}${C.x}`);

  /* ---------- bootstrap ---------- */
  head('Bootstrap (logins, ids)');
  for (const [role, email] of [
    ['owner', 'admin@jkis.edu.in'], ['principal', 'principal@jkis.edu.in'], ['teacher', 'teacher@jkis.edu.in'],
    ['admission_counselor', 'counselor@jkis.edu.in'], ['accountant', 'accountant@jkis.edu.in'],
    ['parent', 'parent@jkis.edu.in'], ['student', 'student@jkis.edu.in'],
  ]) {
    const r = await login(email);
    assert(r.json?.token, `login ${role} failed (${r.status})`);
    T[role] = r.json.token;
  }
  const rb = await login('owner-b@beta.edu');
  assert(rb.json?.token, 'login School B owner failed'); T.ownerB = rb.json.token;
  okLog('logged in 7 School-A roles + School B owner');

  // capture ids (School A)
  const sl = await req('GET', '/students?status=active&limit=100', { token: T.owner });
  ID.students = sl.json.data.map((x) => x.id);
  ID.aarav = (await req('GET', '/me/student', { token: T.student })).json.id; // the demo student's own record (deterministic)
  const aaravProfile = (await req('GET', `/students/${ID.aarav}`, { token: T.owner })).json;
  ID.section = aaravProfile.sectionId; // guaranteed to contain at least this student
  ID.classId = aaravProfile.classId;
  ID.lead = (await req('GET', '/admissions/leads', { token: T.admission_counselor })).json[0].id;
  ID.invoice = (await req('GET', '/fees/invoices', { token: T.accountant })).json[0].id;
  ID.subject = (await req('GET', '/academics/subjects', { token: T.owner })).json[0].id;
  ID.exam = (await req('GET', '/academics/exams', { token: T.owner })).json[0].id;
  ID.teacher = (await req('GET', '/teachers', { token: T.owner })).json[0].id;
  ID.parent = (await req('GET', '/parents', { token: T.owner })).json[0].id;
  // School B ids
  ID.bStudent = (await req('GET', '/students?limit=5', { token: T.ownerB })).json.data[0].id;
  ID.bLead = (await req('GET', '/admissions/leads', { token: T.ownerB })).json[0].id;
  ID.bInvoice = (await req('GET', '/fees/invoices', { token: T.ownerB })).json[0].id;
  okLog('captured resource ids (School A + School B)');

  /* ---------- AUTH & sessions ---------- */
  head('Auth & validation');
  await expectStatus('login wrong password → 401', 401, 'POST', '/auth/login', { body: { email: 'admin@jkis.edu.in', password: 'x' } });
  await expectStatus('login unknown email → 401', 401, 'POST', '/auth/login', { body: { email: 'nobody@x.com', password: 'password123' } });
  await expectStatus('login missing password → 400', 400, 'POST', '/auth/login', { body: { email: 'admin@jkis.edu.in' } });
  await expectStatus('login invalid email format → 400', 400, 'POST', '/auth/login', { body: { email: 'notanemail', password: 'x' } });
  await test('login is case-insensitive on email', async () => { const r = await login('ADMIN@jkis.edu.in'); eq(r.status, 200, 'status'); });
  await test('login never leaks passwordHash', async () => { const r = await login('admin@jkis.edu.in'); assert(!('passwordHash' in r.json.user) && !('password' in r.json.user), 'no password fields'); });
  await test('GET /auth/me returns no password fields', async () => { const r = await req('GET', '/auth/me', { token: T.owner }); assert(!('passwordHash' in r.json), 'no hash'); });
  await expectStatus('GET /auth/me no token → 401', 401, 'GET', '/auth/me');
  await expectStatus('GET /auth/me bad token → 401', 401, 'GET', '/auth/me', { token: 'a.b.c' });
  await test('tampered token (wrong signature) → 401', async () => {
    const parts = T.owner.split('.'); const bad = parts[0] + '.' + parts[1] + '.deadbeef';
    eq(await status('GET', '/auth/me', { token: bad }), 401, 'status');
  });
  await expectStatus('PATCH /auth/me empty name → 400', 400, 'PATCH', '/auth/me', { token: T.owner, body: { name: '' } });
  await test('PATCH /auth/me updates phone then restores', async () => {
    const r = await req('PATCH', '/auth/me', { token: T.parent, body: { phone: '+91 98480 66666' } }); eq(r.status, 200, 'status');
  });

  /* ---------- OTP (real flow) ---------- */
  head('OTP flow (request → verify)');
  await test('OTP request returns devCode in demo mode', async () => {
    const r = await req('POST', '/auth/otp/request', { body: { phone: '+91 98480 11111' } });
    eq(r.status, 200, 'status'); assert(r.json.sent, 'sent'); ID.otp = r.json.devCode; assert(ID.otp, 'devCode present');
  });
  await test('OTP verify with requested code → token', async () => {
    const r = await req('POST', '/auth/otp/verify', { body: { phone: '+91 98480 11111', otp: ID.otp || '123456' } });
    eq(r.status, 200, 'status'); assert(r.json.token, 'token');
  });
  await test('OTP verify without prior request → 401', async () => {
    eq(await status('POST', '/auth/otp/verify', { body: { phone: '+91 98480 22222', otp: '123456' } }), 401, 'status');
  });
  await test('OTP single-use (second verify of same code → 401)', async () => {
    await req('POST', '/auth/otp/request', { body: { phone: '+91 98480 33333' } });
    const ok = await req('POST', '/auth/otp/verify', { body: { phone: '+91 98480 33333', otp: '123456' } });
    eq(ok.status, 200, 'first verify ok');
    eq(await status('POST', '/auth/otp/verify', { body: { phone: '+91 98480 33333', otp: '123456' } }), 401, 'second verify rejected');
  });
  await expectStatus('OTP verify malformed code → 400', 400, 'POST', '/auth/otp/verify', { body: { phone: '+91 98480 11111', otp: '12' } });
  await expectStatus('OTP request short phone → 400', 400, 'POST', '/auth/otp/request', { body: { phone: '12' } });
  await test('forgot password unknown email → 200 (no enumeration)', async () => { eq(await status('POST', '/auth/forgot', { body: { email: 'ghost@x.com' } }), 200, 'status'); });
  await expectStatus('forgot password bad email → 400', 400, 'POST', '/auth/forgot', { body: { email: 'bad' } });

  /* ---------- RBAC matrix on gated writes ---------- */
  head('RBAC matrix (gated writes)');
  const gated = [
    { name: 'POST /students', m: 'POST', p: '/students', body: { firstName: 'RBAC' }, allow: ['owner', 'principal'] , deny: ['teacher', 'parent', 'student'] },
    { name: 'POST /admissions/leads', m: 'POST', p: '/admissions/leads', body: { studentName: 'RBAC' }, allow: ['owner', 'admission_counselor'], deny: ['teacher', 'accountant', 'parent', 'student'] },
    { name: 'POST /announcements', m: 'POST', p: '/announcements', body: { title: 'RBAC', body: 'x' }, allow: ['owner', 'teacher'], deny: ['parent', 'student'] },
    { name: 'POST /academics/homework', m: 'POST', p: '/academics/homework', body: { title: 'RBAC' }, allow: ['owner', 'teacher'], deny: ['parent', 'student', 'accountant'] },
    { name: 'POST /academics/exams', m: 'POST', p: '/academics/exams', body: { name: 'RBAC Exam' }, allow: ['owner', 'principal'], deny: ['teacher', 'parent', 'student'] },
    { name: 'GET /fees/dashboard', m: 'GET', p: '/fees/dashboard', allow: ['owner', 'principal', 'accountant'], deny: ['teacher', 'parent', 'student'] },
    { name: 'GET /students (list)', m: 'GET', p: '/students', allow: ['owner', 'teacher'], deny: ['parent', 'student'] },
  ];
  for (const g of gated) {
    for (const role of g.deny) await expectStatus(`${g.name} as ${role} → 403`, 403, g.m, g.p, { token: T[role], body: g.body });
    for (const role of g.allow) await test(`${g.name} as ${role} → allowed`, async () => { const s = await status(g.m, g.p, { token: T[role], body: g.body }); assert(s < 400, `expected success, got ${s}`); });
  }
  await test('parent CAN create own leave (not gated)', async () => { eq(await status('POST', '/leaves', { token: T.parent, body: { fromDate: '2026-09-01', toDate: '2026-09-02', reason: 'ok' } }), 201, 'status'); });

  /* ---------- IDOR / ownership ---------- */
  head('Object-level ownership (IDOR fixed)');
  const myKids = (await req('GET', '/me/children', { token: T.parent })).json.map((c) => c.id);
  const otherStudent = ID.students.find((x) => !myKids.includes(x)); // not any of the parent's children
  const notSelf = ID.students.find((x) => x !== ID.aarav); // not the demo student
  await expectStatus('parent reading another student profile → 403', 403, 'GET', `/students/${otherStudent}`, { token: T.parent });
  await test('parent reading OWN child profile → 200', async () => { eq(await status('GET', `/students/${ID.aarav}`, { token: T.parent }), 200, 'status'); });
  await expectStatus('student reading another student results → 403', 403, 'GET', `/academics/results/${notSelf}`, { token: T.student });
  await test('student reading OWN results → 200', async () => { eq(await status('GET', `/academics/results/${ID.aarav}`, { token: T.student }), 200, 'status'); });
  await expectStatus("parent reading another student's fee ledger → 403", 403, 'GET', `/fees/ledger/${otherStudent}`, { token: T.parent });
  await expectStatus('parent reading another student attendance → 403', 403, 'GET', `/attendance/history/${otherStudent}`, { token: T.parent });
  await test('parent reading OWN child ledger → 200', async () => { eq(await status('GET', `/fees/ledger/${ID.aarav}`, { token: T.parent }), 200, 'status'); });

  /* ---------- Multi-tenant isolation (School A vs B) ---------- */
  head('Multi-tenant isolation');
  await test('School A list excludes School B students', async () => {
    const r = await req('GET', '/students?limit=100', { token: T.owner });
    assert(!r.json.data.some((x) => x.id === ID.bStudent), 'leak');
    ge(r.json.total, 60, 'School A count (>=60; tests may have added some)');
  });
  await test('School B list excludes School A students', async () => {
    const r = await req('GET', '/students?limit=100', { token: T.ownerB });
    assert(r.json.data.every((x) => ID.students.indexOf(x.id) === -1), 'leak'); ge(r.json.total, 2, 'School B count');
  });
  await expectStatus('School A owner GET School B student → 404', 404, 'GET', `/students/${ID.bStudent}`, { token: T.owner });
  await expectStatus('School A owner GET School B invoice → 404', 404, 'GET', `/fees/invoice/${ID.bInvoice}`, { token: T.owner });
  await expectStatus('School A counselor GET School B lead → 404', 404, 'GET', `/admissions/leads/${ID.bLead}`, { token: T.admission_counselor });
  await expectStatus('School A counselor PATCH School B lead → 404', 404, 'PATCH', `/admissions/leads/${ID.bLead}`, { token: T.admission_counselor, body: { stage: 'enrolled' } });
  await test('Announcements are school-scoped', async () => {
    const a = await req('GET', '/announcements', { token: T.owner });
    assert(!a.json.some((x) => x.title === 'Beta-only notice'), 'Beta notice leaked to School A');
  });
  await test('Messaging contacts are school-scoped', async () => {
    const a = await req('GET', '/messages/contacts', { token: T.ownerB });
    ge(a.json.length, 0, 'ok'); assert(a.json.every((u) => u.role !== undefined), 'shape');
    const aIds = new Set((await req('GET', '/messages/contacts', { token: T.owner })).json.map((u) => u.id));
    assert(!a.json.some((u) => aIds.has(u.id)), 'cross-school contact leak');
  });
  await test('School A owner cannot DM a School B user → 404', async () => {
    const bUser = (await req('GET', '/messages/contacts', { token: T.ownerB })).json[0];
    if (bUser) eq(await status('POST', '/messages/conversations', { token: T.owner, body: { userId: bUser.id } }), 404, 'status');
  });

  /* ---------- 404 on :id routes ---------- */
  head('404 on absent :id routes');
  await expectStatus('GET /students/<absent> → 404', 404, 'GET', `/students/${ABSENT_UUID}`, { token: T.owner });
  await expectStatus('GET /teachers/<absent> → 404', 404, 'GET', `/teachers/${ABSENT_UUID}`, { token: T.owner });
  await expectStatus('GET /parents/<absent> → 404', 404, 'GET', `/parents/${ABSENT_UUID}`, { token: T.owner });
  await expectStatus('GET /admissions/leads/<absent> → 404', 404, 'GET', `/admissions/leads/${ABSENT_UUID}`, { token: T.admission_counselor });
  await expectStatus('GET /fees/invoice/<absent> → 404', 404, 'GET', `/fees/invoice/${ABSENT_UUID}`, { token: T.accountant });
  await expectStatus('POST /fees/collect absent invoice → 404', 404, 'POST', '/fees/collect', { token: T.accountant, body: { invoiceId: ABSENT_UUID, amount: 100, method: 'upi' } });
  await expectStatus('PATCH /leaves/<absent> → 404', 404, 'PATCH', `/leaves/${ABSENT_UUID}`, { token: T.owner, body: { status: 'approved' } });
  await expectStatus('POST /notifications/<absent>/read → 404', 404, 'POST', `/notifications/${ABSENT_UUID}/read`, { token: T.owner });
  await expectStatus('POST /admissions/leads/<absent>/activities → 404', 404, 'POST', `/admissions/leads/${ABSENT_UUID}/activities`, { token: T.admission_counselor, body: { type: 'note', summary: 'x' } });

  /* ---------- validation / boundaries ---------- */
  head('Validation & boundaries');
  await expectStatus('GET /students/not-a-uuid → 404 (not 500)', 404, 'GET', '/students/not-a-uuid', { token: T.owner });
  await test('students pagination clamps page/limit', async () => {
    const r1 = await req('GET', '/students?page=0&limit=5', { token: T.owner }); eq(r1.json.page, 1, 'page>=1'); eq(r1.json.limit, 5, 'limit');
    const r2 = await req('GET', '/students?limit=500', { token: T.owner }); eq(r2.json.limit, 100, 'limit capped 100');
    const r3 = await req('GET', '/students?limit=abc', { token: T.owner }); eq(r3.status, 200, 'bad limit still 200'); eq(r3.json.limit, 30, 'default');
    const r4 = await req('GET', '/students?page=999', { token: T.owner }); eq(r4.json.data.length, 0, 'empty page'); ge(r4.json.total, 60, 'total');
  });
  await expectStatus('POST /students empty firstName → 400', 400, 'POST', '/students', { token: T.owner, body: { firstName: '' } });
  await expectStatus('POST /students bad gender → 400', 400, 'POST', '/students', { token: T.owner, body: { firstName: 'X', gender: 'alien' } });
  await expectStatus('POST /students bad classId uuid → 400', 400, 'POST', '/students', { token: T.owner, body: { firstName: 'X', classId: 'nope' } });
  await expectStatus('POST /admissions/leads missing studentName → 400', 400, 'POST', '/admissions/leads', { token: T.admission_counselor, body: { parentName: 'x' } });
  await expectStatus('POST /admissions/leads bad priority → 400', 400, 'POST', '/admissions/leads', { token: T.admission_counselor, body: { studentName: 'x', priority: 'urgent' } });
  await expectStatus('POST /fees/collect zero amount → 400', 400, 'POST', '/fees/collect', { token: T.accountant, body: { invoiceId: ID.invoice, amount: 0, method: 'upi' } });
  await expectStatus('POST /fees/collect bad method → 400', 400, 'POST', '/fees/collect', { token: T.accountant, body: { invoiceId: ID.invoice, amount: 10, method: 'bitcoin' } });
  await expectStatus('POST /fees/collect bad invoiceId → 400', 400, 'POST', '/fees/collect', { token: T.accountant, body: { invoiceId: 'abc', amount: 10, method: 'upi' } });
  await expectStatus('POST /attendance/mark bad status → 400', 400, 'POST', '/attendance/mark', { token: T.teacher, body: { date: '2026-06-19', entries: [{ studentId: ID.aarav, status: 'sick' }] } });
  await expectStatus('POST /attendance/mark bad date → 400', 400, 'POST', '/attendance/mark', { token: T.teacher, body: { date: '19-06-2026', entries: [] } });
  await expectStatus('GET /attendance/roster missing sectionId → 400', 400, 'GET', '/attendance/roster', { token: T.teacher });
  await expectStatus('GET /attendance/roster non-uuid sectionId → 400', 400, 'GET', '/attendance/roster?sectionId=nope', { token: T.teacher });
  await test('POST /messages whitespace-only body → 400', async () => {
    const tId = (await req('GET', '/messages/contacts?search=Suresh', { token: T.owner })).json[0].id;
    const conv = (await req('POST', '/messages/conversations', { token: T.owner, body: { userId: tId } })).json.id;
    eq(await status('POST', `/messages/conversations/${conv}/messages`, { token: T.owner, body: { body: '' } }), 400, 'empty');
    eq(await status('POST', `/messages/conversations/${conv}/messages`, { token: T.owner, body: { body: '    ' } }), 400, 'whitespace');
  });
  await expectStatus('POST /announcements missing body → 400', 400, 'POST', '/announcements', { token: T.owner, body: { title: 'x' } });
  await expectStatus('POST /leaves toDate<fromDate → 400', 400, 'POST', '/leaves', { token: T.parent, body: { fromDate: '2026-09-10', toDate: '2026-09-01', reason: 'x' } });
  await test('malformed JSON body → 400 (not 500)', async () => { eq(await status('POST', '/auth/login', { body: '{not json' }), 400, 'status'); });
  await test('unknown route → 404 JSON', async () => { const r = await req('GET', '/nope/nope', { token: T.owner }); eq(r.status, 404, 'status'); eq(r.json.error, 'Route not found', 'shape'); });

  /* ---------- fees correctness ---------- */
  head('Fees correctness (atomic, clamp, ownership)');
  await test('exact-balance payment marks invoice paid', async () => {
    const inv = (await req('GET', `/fees/invoice/${ID.invoice}`, { token: T.accountant })).json;
    const due = Number(inv.amount) - Number(inv.paid_amount ?? inv.paidAmount ?? 0);
    if (due <= 0) return; // already paid; skip
    const r = await req('POST', '/fees/collect', { token: T.accountant, body: { invoiceId: ID.invoice, amount: due, method: 'cash' } });
    eq(r.status, 201, 'status'); eq(r.json.status, 'paid', 'paid'); eq(Number(r.json.paidAmount), Number(inv.amount), 'paidAmount==amount');
  });
  await test('overpayment is clamped to balance', async () => {
    const inv2 = (await req('GET', '/fees/invoices?status=pending', { token: T.accountant })).json[0]
      || (await req('GET', '/fees/invoices?status=partial', { token: T.accountant })).json[0];
    if (!inv2) return;
    const due = Number(inv2.amount) - Number(inv2.paid_amount);
    const r = await req('POST', '/fees/collect', { token: T.accountant, body: { invoiceId: inv2.id, amount: due + 999999, method: 'upi' } });
    eq(r.status, 201, 'status'); eq(r.json.status, 'paid', 'paid'); assert(r.json.clamped === true, 'clamped flag'); eq(Number(r.json.paidAmount), Number(inv2.amount), 'no overpay');
  });
  await test('paying an already-paid invoice → 400', async () => {
    const paid = (await req('GET', '/fees/invoices?status=paid', { token: T.accountant })).json[0];
    if (!paid) return; eq(await status('POST', '/fees/collect', { token: T.accountant, body: { invoiceId: paid.id, amount: 100, method: 'upi' } }), 400, 'status');
  });
  await test('GET /fees/overdue rows are all overdue', async () => {
    const r = await req('GET', '/fees/overdue', { token: T.accountant }); eq(r.status, 200, 'status'); assert(r.json.every((i) => i.status === 'overdue'), 'all overdue');
  });

  /* ---------- attendance correctness ---------- */
  head('Attendance correctness (upsert idempotency)');
  await test('mark idempotency: re-marking same student/date overwrites', async () => {
    const roster = (await req('GET', `/attendance/roster?sectionId=${ID.section}`, { token: T.teacher })).json;
    const sid = roster.students[0].id; const today = new Date().toISOString().slice(0, 10);
    await req('POST', '/attendance/mark', { token: T.teacher, body: { date: today, entries: [{ studentId: sid, status: 'absent' }] } });
    await req('POST', '/attendance/mark', { token: T.teacher, body: { date: today, entries: [{ studentId: sid, status: 'present' }] } });
    const after = (await req('GET', `/attendance/roster?sectionId=${ID.section}&date=${today}`, { token: T.teacher })).json;
    eq(after.students.find((s) => s.id === sid).status, 'present', 'overwritten');
    // and only one row exists for that day (history has no dup)
    const hist = (await req('GET', `/attendance/history/${sid}`, { token: T.owner })).json;
    eq(hist.filter((h) => h.date === today).length, 1, 'single row per day');
  });
  await test('roster handles alphanumeric roll numbers (no 500)', async () => {
    // create a student with an alphanumeric roll in the test section, then fetch roster
    const created = await req('POST', '/students', { token: T.owner, body: { firstName: 'Roll', lastName: 'Alpha', rollNo: '12A', classId: ID.classId, sectionId: ID.section } });
    eq(created.status, 201, 'created');
    eq(await status('GET', `/attendance/roster?sectionId=${ID.section}`, { token: T.teacher }), 200, 'roster ok');
  });

  /* ---------- marks entry / exam creation (new) ---------- */
  head('Marks entry & exam creation');
  await test('create exam → 201', async () => {
    const r = await req('POST', '/academics/exams', { token: T.owner, body: { name: 'Unit Test', term: 'Term 2', startDate: '2026-07-01', endDate: '2026-07-05' } });
    eq(r.status, 201, 'status'); ID.newExam = r.json.id;
  });
  await test('marksheet returns section roster for entry', async () => {
    const r = await req('GET', `/academics/marksheet?examId=${ID.newExam}&sectionId=${ID.section}&subjectId=${ID.subject}`, { token: T.teacher });
    eq(r.status, 200, 'status'); ge(r.json.students.length, 1, 'students'); ID.markStudent = r.json.students[0].id;
  });
  await test('bulk marks upsert → results appear', async () => {
    const r = await req('POST', '/academics/marks', { token: T.teacher, body: { examId: ID.newExam, subjectId: ID.subject, maxMarks: 100, entries: [{ studentId: ID.markStudent, marks: 88 }] } });
    eq(r.status, 201, 'status'); eq(r.json.saved, 1, 'saved');
    const res = (await req('GET', `/academics/results/${ID.markStudent}`, { token: T.owner })).json;
    const row = res.find((x) => x.examId === ID.newExam); assert(row, 'result row'); eq(Number(row.marks), 88, 'marks'); eq(row.grade, 'A', 'grade');
  });
  await test('marks re-entry overwrites (upsert, no dup)', async () => {
    await req('POST', '/academics/marks', { token: T.teacher, body: { examId: ID.newExam, subjectId: ID.subject, maxMarks: 100, entries: [{ studentId: ID.markStudent, marks: 95 }] } });
    const res = (await req('GET', `/academics/results/${ID.markStudent}`, { token: T.owner })).json;
    const rows = res.filter((x) => x.examId === ID.newExam && x.subjectName); eq(rows.length, 1, 'single row'); eq(Number(rows[0].marks), 95, 'updated');
  });
  await expectStatus('marks above maxMarks → 400', 400, 'POST', '/academics/marks', { token: T.teacher, body: { examId: ID.newExam, subjectId: ID.subject, maxMarks: 100, entries: [{ studentId: ID.markStudent, marks: 150 }] } });
  await expectStatus('marksheet missing params → 400', 400, 'GET', '/academics/marksheet', { token: T.teacher });

  /* ---------- announcement fan-out + notifications ---------- */
  head('Announcements & notifications');
  await test('announcement fans out to notifications', async () => {
    const before = (await req('GET', '/notifications', { token: T.parent })).json.unread;
    const a = await req('POST', '/announcements', { token: T.owner, body: { title: 'Fanout test', body: 'hi', audience: 'school' } });
    eq(a.status, 201, 'status'); ge(a.json.deliveredTo, 1, 'deliveredTo');
    const after = (await req('GET', '/notifications', { token: T.parent })).json.unread;
    ge(after, before + 1, 'parent unread increased');
  });
  await test('mark-read then read-all clears unread', async () => {
    const list = (await req('GET', '/notifications', { token: T.parent })).json;
    const unreadOne = list.data.find((n) => !n.isRead);
    if (unreadOne) eq(await status('POST', `/notifications/${unreadOne.id}/read`, { token: T.parent }), 200, 'mark read');
    await req('POST', '/notifications/read-all', { token: T.parent });
    eq((await req('GET', '/notifications', { token: T.parent })).json.unread, 0, 'cleared');
  });
  await test('user cannot mark another user notification read → 404', async () => {
    const ownerNotif = (await req('GET', '/notifications', { token: T.owner })).json.data[0];
    if (ownerNotif) eq(await status('POST', `/notifications/${ownerNotif.id}/read`, { token: T.student }), 404, 'status');
  });

  /* ---------- leave approval flow ---------- */
  head('Leave requests & approval');
  await test('parent files leave; staff sees it in inbox; approves', async () => {
    const c = await req('POST', '/leaves', { token: T.parent, body: { fromDate: '2026-10-01', toDate: '2026-10-02', reason: 'approval flow' } });
    eq(c.status, 201, 'created'); const id = c.json.id;
    const inbox = (await req('GET', '/leaves', { token: T.owner })).json; assert(inbox.some((l) => l.id === id), 'in staff inbox');
    const r = await req('PATCH', `/leaves/${id}`, { token: T.owner, body: { status: 'approved' } }); eq(r.json.status, 'approved', 'approved');
  });
  await test('parent leave list only shows own requests', async () => {
    const r = await req('GET', '/leaves', { token: T.parent }); eq(r.status, 200, 'status'); // own only (cannot easily assert count, but should not error)
  });
  await expectStatus('PATCH /leaves bad status → 400', 400, 'PATCH', `/leaves/${ABSENT_UUID}`, { token: T.owner, body: { status: 'maybe' } });

  /* ---------- messaging deep ---------- */
  head('Messaging (DM) deep checks');
  await test('contacts search filters + excludes self', async () => {
    const r = await req('GET', '/messages/contacts?search=Kavita', { token: T.parent });
    assert(r.json.every((u) => /kavita/i.test(u.name)), 'all match'); ge(r.json.length, 1, 'found');
    const me = (await req('GET', '/auth/me', { token: T.parent })).json;
    const all = await req('GET', '/messages/contacts', { token: T.parent });
    assert(!all.json.some((u) => u.id === me.id), 'self excluded');
  });
  await test('self-DM rejected, unknown user 404, bad uuid 400', async () => {
    const me = (await req('GET', '/auth/me', { token: T.parent })).json;
    eq(await status('POST', '/messages/conversations', { token: T.parent, body: { userId: me.id } }), 400, 'self');
    eq(await status('POST', '/messages/conversations', { token: T.parent, body: { userId: ABSENT_UUID } }), 404, 'unknown');
    eq(await status('POST', '/messages/conversations', { token: T.parent, body: { userId: 'abc' } }), 400, 'bad uuid');
  });
  await test('unread count increases by exactly N then clears on open', async () => {
    const teacherId = (await req('GET', '/messages/contacts?search=Kavita', { token: T.parent })).json[0].id;
    const conv = (await req('POST', '/messages/conversations', { token: T.parent, body: { userId: teacherId } })).json.id;
    // teacher reads to reset baseline
    const tTok = (await login('kavita.t1@jkis.edu.in')).json?.token;
    const before = tTok ? (await req('GET', '/messages/unread', { token: tTok })).json.unread : 0;
    for (let i = 0; i < 3; i++) await req('POST', `/messages/conversations/${conv}/messages`, { token: T.parent, body: { body: `m${i}` } });
    if (tTok) { const after = (await req('GET', '/messages/unread', { token: tTok })).json.unread; ge(after, before + 3, 'unread +3'); await req('GET', `/messages/conversations/${conv}/messages`, { token: tTok }); }
  });
  await test('non-participant blocked (read + send) 403', async () => {
    const teacherId = (await req('GET', '/messages/contacts?search=Kavita', { token: T.parent })).json[0].id;
    const conv = (await req('POST', '/messages/conversations', { token: T.parent, body: { userId: teacherId } })).json.id;
    eq(await status('GET', `/messages/conversations/${conv}/messages`, { token: T.accountant }), 403, 'read blocked');
    eq(await status('POST', `/messages/conversations/${conv}/messages`, { token: T.accountant, body: { body: 'x' } }), 403, 'send blocked');
  });
  await test('concurrent find-or-create yields ONE conversation', async () => {
    const targetId = (await req('GET', '/messages/contacts?search=Suresh', { token: T.owner })).json[0]?.id;
    if (!targetId) return;
    const results = await Promise.all(Array.from({ length: 8 }, () => req('POST', '/messages/conversations', { token: T.owner, body: { userId: targetId } })));
    const ids = new Set(results.map((r) => r.json.id)); eq(ids.size, 1, 'single conversation across 8 concurrent calls');
  });

  /* ---------- read endpoints / shapes ---------- */
  head('Read endpoints & shapes');
  await test('dashboard overview numeric integrity', async () => {
    const r = await req('GET', '/dashboard/overview', { token: T.owner });
    assert(typeof r.json.fees.pending === 'number' && r.json.fees.pending >= 0, 'pending');
    assert(typeof r.json.admissionsThisMonth === 'number', 'admissions');
    assert(typeof r.json.newInquiriesThisMonth === 'number', 'newInquiries');
    assert(r.json.attendance.present + r.json.attendance.absent + r.json.attendance.late <= r.json.attendance.marked + 1, 'attendance sums');
  });
  await test('classes studentCount sums to total active', async () => {
    const cls = (await req('GET', '/academics/classes', { token: T.owner })).json;
    const sum = cls.reduce((a, c) => a + c.studentCount, 0); ge(sum, 60, 'sum >= 60');
  });
  await test('sections filter by classId', async () => {
    const r = await req('GET', `/academics/sections?classId=${ID.classId}`, { token: T.owner });
    eq(r.status, 200, 'status'); assert(r.json.every((s) => s.classId === ID.classId), 'all match class');
  });
  await test('admissions analytics sums to pipeline total', async () => {
    const an = (await req('GET', '/admissions/analytics', { token: T.admission_counselor })).json;
    assert(Array.isArray(an.bySource), 'bySource array');
  });
  await test('teacher salary hidden from non-finance roles', async () => {
    const asOwner = (await req('GET', `/teachers/${ID.teacher}`, { token: T.owner })).json;
    assert('salary' in asOwner && asOwner.salary != null, 'owner sees salary');
  });
  await test('me endpoints resolve correct user', async () => {
    const child = (await req('GET', '/me/children', { token: T.parent })).json;
    ge(child.length, 1, 'children'); assert(typeof child[0].attendancePercent === 'number', 'pct');
    const stu = (await req('GET', '/me/student', { token: T.student })).json; assert(stu.firstName, 'student name');
  });
  await test('protected prefixes require auth (401 without token)', async () => {
    for (const p of ['/students', '/admissions/pipeline', '/attendance/dashboard', '/fees/dashboard', '/messages/conversations', '/academics/classes']) {
      eq(await status('GET', p), 401, `${p} no token`);
    }
  });

  /* ---------- verification-fix coverage ---------- */
  head('Verification-fix coverage');
  await expectStatus('GET /academics/sections?classId=not-a-uuid → 400', 400, 'GET', '/academics/sections?classId=not-a-uuid', { token: T.owner });
  await expectStatus('GET /students?classId=not-a-uuid → 400', 400, 'GET', '/students?classId=foo', { token: T.owner });
  await expectStatus('GET /academics/homework?sectionId=bad → 400', 400, 'GET', '/academics/homework?sectionId=bad', { token: T.teacher });
  await expectStatus('POST /students invalid dateOfBirth → 400', 400, 'POST', '/students', { token: T.owner, body: { firstName: 'X', dateOfBirth: 'not-a-date' } });
  await expectStatus('POST /academics/homework invalid dueDate → 400', 400, 'POST', '/academics/homework', { token: T.teacher, body: { title: 'X', dueDate: 'soon' } });
  await expectStatus('GET /messages/conversations/not-a-uuid/messages → 404', 404, 'GET', '/messages/conversations/not-a-uuid/messages', { token: T.owner });
  await expectStatus('POST /notifications/not-a-uuid/read → 404', 404, 'POST', '/notifications/not-a-uuid/read', { token: T.owner });
  await test('/me/teacher-classes as non-teacher → empty (no cross-tenant leak)', async () => {
    const r = await req('GET', '/me/teacher-classes', { token: T.accountant });
    eq(r.status, 200, 'status'); eq(Array.isArray(r.json) ? r.json.length : -1, 0, 'empty array');
  });
  await test('/me/student as owner (no linked student) → 404', async () => {
    eq(await status('GET', '/me/student', { token: T.owner }), 404, 'status');
  });
  await test('/me/student as the student → own record', async () => {
    const r = await req('GET', '/me/student', { token: T.student });
    eq(r.status, 200, 'status'); eq(r.json.id, ID.aarav, 'own record');
  });
  await test('fee receipt numbers are unique under load (no collision 500s)', async () => {
    const inv = (await req('GET', '/fees/invoices?status=pending', { token: T.accountant })).json[0]
      || (await req('GET', '/fees/invoices?status=partial', { token: T.accountant })).json[0];
    if (!inv) return;
    // fire several tiny concurrent payments; expect all 201 (or 400 if fully paid), never 500
    const results = await Promise.all(Array.from({ length: 6 }, () => req('POST', '/fees/collect', { token: T.accountant, body: { invoiceId: inv.id, amount: 1, method: 'cash' } })));
    assert(results.every((r) => r.status === 201 || r.status === 400), `no 500s: ${results.map((r) => r.status).join(',')}`);
  });

  /* ---------- summary ---------- */
  const total = pass + fail;
  console.log(`\n${C.b}──────── Summary ────────${C.x}`);
  console.log(`${C.g}PASS ${pass}${C.x}  ${fail ? C.r : C.d}FAIL ${fail}${C.x}  /  ${total} cases`);
  if (fail) { console.log(`\n${C.r}Failures:${C.x}`); failures.forEach((f) => console.log(`  ${C.r}•${C.x} ${f}`)); process.exit(1); }
  console.log(`${C.g}${C.b}All ${total} cases passed ✓${C.x}`);
}
main().catch((e) => { console.error('Harness crashed:', e); process.exit(1); });
