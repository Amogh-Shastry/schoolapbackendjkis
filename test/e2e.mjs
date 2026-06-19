/**
 * SchoolOS end-to-end API test harness.
 * Drives every endpoint the mobile screens use, as every role, plus auth
 * edge cases and write flows. Run against a live server on :4000.
 *
 *   node test/e2e.mjs
 */
const BASE = process.env.API || 'http://localhost:4000/api';

/* ---------- tiny test framework ---------- */
let pass = 0, fail = 0;
const failures = [];
let section = '';
const C = { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', c: '\x1b[36m', d: '\x1b[2m', x: '\x1b[0m', b: '\x1b[1m' };

function head(s) { section = s; console.log(`\n${C.b}${C.c}■ ${s}${C.x}`); }
function ok(name) { pass++; console.log(`  ${C.g}✓${C.x} ${name}`); }
function bad(name, err) { fail++; failures.push(`[${section}] ${name} — ${err}`); console.log(`  ${C.r}✗ ${name}${C.x} ${C.d}${err}${C.x}`); }
async function test(name, fn) { try { await fn(); ok(name); } catch (e) { bad(name, e.message); } }
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'eq'}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function ge(a, b, msg) { if (!(a >= b)) throw new Error(`${msg || 'ge'}: expected >= ${b}, got ${a}`); }

async function req(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  const text = await res.text();
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json };
}
const login = async (email, password = 'password123') => (await req('POST', '/auth/login', { body: { email, password } })).json;

/* ---------- run ---------- */
const tokens = {};
const ids = {};

async function main() {
  console.log(`${C.b}SchoolOS E2E — ${BASE}${C.x}`);

  /* ===== AUTH ===== */
  head('Auth & sessions');
  await test('health check responds', async () => {
    const r = await req('GET', '/health');
    eq(r.status, 200, 'status'); assert(r.json.ok, 'ok flag');
  });

  const roles = [
    ['owner', 'admin@jkis.edu.in'],
    ['principal', 'principal@jkis.edu.in'],
    ['teacher', 'teacher@jkis.edu.in'],
    ['admission_counselor', 'counselor@jkis.edu.in'],
    ['accountant', 'accountant@jkis.edu.in'],
    ['parent', 'parent@jkis.edu.in'],
    ['student', 'student@jkis.edu.in'],
  ];
  for (const [role, email] of roles) {
    await test(`login as ${role} (${email})`, async () => {
      const r = await req('POST', '/auth/login', { body: { email, password: 'password123' } });
      eq(r.status, 200, 'status');
      assert(r.json.token, 'token present');
      eq(r.json.user.role, role, 'role');
      tokens[role] = r.json.token;
    });
  }

  await test('login with wrong password → 401', async () => {
    const r = await req('POST', '/auth/login', { body: { email: 'admin@jkis.edu.in', password: 'nope' } });
    eq(r.status, 401, 'status');
  });
  await test('login with unknown email → 401', async () => {
    const r = await req('POST', '/auth/login', { body: { email: 'ghost@jkis.edu.in', password: 'password123' } });
    eq(r.status, 401, 'status');
  });
  await test('login with missing fields → 400 (validation)', async () => {
    const r = await req('POST', '/auth/login', { body: { email: 'bad' } });
    eq(r.status, 400, 'status');
  });
  await test('GET /auth/me with token → current user', async () => {
    const r = await req('GET', '/auth/me', { token: tokens.owner });
    eq(r.status, 200, 'status'); eq(r.json.role, 'owner', 'role');
  });
  await test('GET /auth/me without token → 401', async () => {
    const r = await req('GET', '/auth/me');
    eq(r.status, 401, 'status');
  });
  await test('GET /auth/me with bad token → 401', async () => {
    const r = await req('GET', '/auth/me', { token: 'garbage.token.value' });
    eq(r.status, 401, 'status');
  });
  await test('OTP request for known phone → sent', async () => {
    const r = await req('POST', '/auth/otp/request', { body: { phone: '+91 98480 11111' } });
    eq(r.status, 200, 'status'); assert(r.json.sent, 'sent');
  });
  await test('OTP verify wrong code → 401', async () => {
    await req('POST', '/auth/otp/request', { body: { phone: '+91 98480 11111' } });
    const r = await req('POST', '/auth/otp/verify', { body: { phone: '+91 98480 11111', otp: '000000' } });
    eq(r.status, 401, 'status');
  });
  await test('OTP verify correct code (123456) → token', async () => {
    await req('POST', '/auth/otp/request', { body: { phone: '+91 98480 11111' } });
    const r = await req('POST', '/auth/otp/verify', { body: { phone: '+91 98480 11111', otp: '123456' } });
    eq(r.status, 200, 'status'); assert(r.json.token, 'token');
  });
  await test('OTP verify unknown phone (after request) → 404', async () => {
    await req('POST', '/auth/otp/request', { body: { phone: '+91 00000 00000' } });
    const r = await req('POST', '/auth/otp/verify', { body: { phone: '+91 00000 00000', otp: '123456' } });
    eq(r.status, 404, 'status');
  });
  await test('forgot password → 200', async () => {
    const r = await req('POST', '/auth/forgot', { body: { email: 'admin@jkis.edu.in' } });
    eq(r.status, 200, 'status');
  });
  await test('GET /auth/schools → lists the school', async () => {
    const r = await req('GET', '/auth/schools');
    eq(r.status, 200, 'status'); assert(r.json.some((s) => /International/.test(s.name)), 'has school');
  });

  /* ===== ADMIN DASHBOARD ===== */
  head('Admin dashboard (owner)');
  await test('GET /dashboard/overview → KPIs + trends', async () => {
    const r = await req('GET', '/dashboard/overview', { token: tokens.owner });
    eq(r.status, 200, 'status');
    ge(r.json.totalStudents, 60, 'active students');
    ge(r.json.attendance.total, 60, 'attendance total');
    ge(r.json.attendanceTrend.length, 1, 'attendance trend');
    ge(r.json.feeTrend.length, 1, 'fee trend');
    assert(r.json.fees.collectedThisMonth >= 0, 'fees collected');
  });
  await test('GET /dashboard/announcements → list', async () => {
    const r = await req('GET', '/dashboard/announcements', { token: tokens.owner });
    eq(r.status, 200, 'status'); ge(r.json.length, 1, 'announcements');
  });

  /* ===== STUDENTS ===== */
  head('Student management');
  await test('GET /students (active) → 60 total', async () => {
    const r = await req('GET', '/students?status=active&limit=50', { token: tokens.owner });
    eq(r.status, 200, 'status'); ge(r.json.total, 60, 'total'); ge(r.json.data.length, 1, 'page');
    ids.student = r.json.data[0].id;
  });
  await test('GET /students?status=alumni → seeded alumnus', async () => {
    const r = await req('GET', '/students?status=alumni', { token: tokens.owner });
    eq(r.status, 200, 'status'); ge(r.json.total, 1, 'alumni present');
  });
  await test('GET /students?search=Aarav → finds demo student', async () => {
    const r = await req('GET', '/students?search=Aarav', { token: tokens.owner });
    eq(r.status, 200, 'status'); ge(r.json.total, 1, 'found');
    ids.aarav = r.json.data[0].id;
  });
  await test('GET /students/:id → full 360 profile', async () => {
    const r = await req('GET', `/students/${ids.aarav}`, { token: tokens.owner });
    eq(r.status, 200, 'status');
    assert(r.json.attendance && typeof r.json.attendance.percent === 'number', 'attendance summary');
    assert(r.json.fees && Array.isArray(r.json.fees.invoices), 'fees invoices');
    assert(Array.isArray(r.json.documents), 'documents');
    assert('medical' in r.json, 'medical key');
  });
  await test('POST /students → creates (writes to Neon)', async () => {
    const r = await req('POST', '/students', { token: tokens.owner, body: { firstName: 'E2E', lastName: 'TestKid', gender: 'male' } });
    eq(r.status, 201, 'status'); assert(r.json.id, 'id'); ids.newStudent = r.json.id;
  });
  await test('POST /students with no firstName → 400', async () => {
    const r = await req('POST', '/students', { token: tokens.owner, body: { lastName: 'X' } });
    eq(r.status, 400, 'status');
  });

  /* ===== ADMISSIONS ===== */
  head('Admissions CRM');
  await test('GET /admissions/pipeline → 5 stages', async () => {
    const r = await req('GET', '/admissions/pipeline', { token: tokens.admission_counselor });
    eq(r.status, 200, 'status'); eq(r.json.pipeline.length, 5, 'stages'); ge(r.json.total, 24, 'total leads');
  });
  await test('GET /admissions/leads → list', async () => {
    const r = await req('GET', '/admissions/leads', { token: tokens.admission_counselor });
    eq(r.status, 200, 'status'); ge(r.json.length, 24, 'leads');
  });
  await test('GET /admissions/leads?stage=interview → filtered', async () => {
    const r = await req('GET', '/admissions/leads?stage=interview', { token: tokens.admission_counselor });
    eq(r.status, 200, 'status'); assert(r.json.every((l) => l.stage === 'interview'), 'all interview');
  });
  await test('POST /admissions/leads → new inquiry (stage=inquiry)', async () => {
    const r = await req('POST', '/admissions/leads', { token: tokens.admission_counselor, body: { studentName: 'E2E Prospect', parentName: 'E2E Parent', gradeApplying: 'Class VI', source: 'Website', priority: 'high' } });
    eq(r.status, 201, 'status'); eq(r.json.stage, 'inquiry', 'stage'); ids.lead = r.json.id;
  });
  await test('GET /admissions/leads/:id → lead + activities timeline', async () => {
    const r = await req('GET', `/admissions/leads/${ids.lead}`, { token: tokens.admission_counselor });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json.activities), 'activities'); ge(r.json.activities.length, 1, 'created activity');
  });
  await test('PATCH /admissions/leads/:id → advance to interview', async () => {
    const r = await req('PATCH', `/admissions/leads/${ids.lead}`, { token: tokens.admission_counselor, body: { stage: 'interview' } });
    eq(r.status, 200, 'status'); eq(r.json.stage, 'interview', 'stage moved');
  });
  await test('POST /admissions/leads/:id/activities → logs activity', async () => {
    const r = await req('POST', `/admissions/leads/${ids.lead}/activities`, { token: tokens.admission_counselor, body: { type: 'call', summary: 'E2E follow-up call' } });
    eq(r.status, 201, 'status');
  });
  await test('GET /admissions/analytics → bySource', async () => {
    const r = await req('GET', '/admissions/analytics', { token: tokens.admission_counselor });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json.bySource), 'bySource');
  });

  /* ===== ATTENDANCE ===== */
  head('Attendance');
  await test('GET /attendance/dashboard → today counts', async () => {
    const r = await req('GET', '/attendance/dashboard', { token: tokens.owner });
    eq(r.status, 200, 'status'); assert(typeof r.json.percent === 'number', 'percent');
  });
  await test('GET /academics/classes → has a section to mark', async () => {
    const r = await req('GET', '/academics/classes', { token: tokens.owner });
    assert(r.json.find((c) => c.sections.length && c.studentCount > 0), 'class with students');
    // use a definitely-populated section: the demo student's own section
    const profile = await req('GET', `/students/${ids.aarav}`, { token: tokens.owner });
    ids.section = profile.json.sectionId;
    assert(ids.section, 'student section resolved');
  });
  await test('GET /attendance/roster?sectionId= → students', async () => {
    const r = await req('GET', `/attendance/roster?sectionId=${ids.section}`, { token: tokens.teacher });
    eq(r.status, 200, 'status'); ge(r.json.students.length, 1, 'roster');
    ids.rosterStudent = r.json.students[0].id;
  });
  await test('POST /attendance/mark → saves & persists', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const r = await req('POST', '/attendance/mark', { token: tokens.teacher, body: { date: today, entries: [{ studentId: ids.rosterStudent, status: 'late' }] } });
    eq(r.status, 200, 'status'); eq(r.json.saved, 1, 'saved');
    const check = await req('GET', `/attendance/roster?sectionId=${ids.section}&date=${today}`, { token: tokens.teacher });
    const marked = check.json.students.find((s) => s.id === ids.rosterStudent);
    eq(marked.status, 'late', 'persisted status');
  });
  await test('GET /attendance/history/:id → records', async () => {
    const r = await req('GET', `/attendance/history/${ids.aarav}`, { token: tokens.owner });
    eq(r.status, 200, 'status'); ge(r.json.length, 1, 'history');
  });
  await test('GET /attendance/exceptions → array', async () => {
    const r = await req('GET', '/attendance/exceptions', { token: tokens.owner });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json), 'array');
  });

  /* ===== FEES ===== */
  head('Fees & payments');
  await test('GET /fees/dashboard → billed/collected/byStatus', async () => {
    const r = await req('GET', '/fees/dashboard', { token: tokens.accountant });
    eq(r.status, 200, 'status'); ge(r.json.billed, 1, 'billed'); assert(Array.isArray(r.json.byStatus), 'byStatus');
  });
  await test('GET /fees/invoices?status=overdue → filtered', async () => {
    const r = await req('GET', '/fees/invoices?status=overdue', { token: tokens.accountant });
    eq(r.status, 200, 'status'); assert(r.json.every((i) => i.status === 'overdue'), 'all overdue');
  });
  await test('GET /fees/invoices → pick one with balance', async () => {
    const r = await req('GET', '/fees/invoices', { token: tokens.accountant });
    const inv = r.json.find((i) => Number(i.amount) - Number(i.paid_amount ?? i.paidAmount ?? 0) > 0) || r.json[0];
    ids.invoice = inv.id;
  });
  await test('GET /fees/invoice/:id → single invoice w/ student', async () => {
    const r = await req('GET', `/fees/invoice/${ids.invoice}`, { token: tokens.accountant });
    eq(r.status, 200, 'status'); assert(r.json.firstName, 'student name');
    ids.invoiceDue = Number(r.json.amount) - Number(r.json.paidAmount ?? r.json.paid_amount ?? 0);
  });
  await test('POST /fees/collect → records payment + receipt', async () => {
    const r = await req('POST', '/fees/collect', { token: tokens.accountant, body: { invoiceId: ids.invoice, amount: 500, method: 'upi' } });
    eq(r.status, 201, 'status'); assert(r.json.receiptNo, 'receipt'); assert(['paid', 'partial'].includes(r.json.status), 'status updated');
  });
  await test('POST /fees/collect negative amount → 400', async () => {
    const r = await req('POST', '/fees/collect', { token: tokens.accountant, body: { invoiceId: ids.invoice, amount: -10, method: 'upi' } });
    eq(r.status, 400, 'status');
  });
  await test('GET /fees/ledger/:studentId → invoices + payments', async () => {
    const r = await req('GET', `/fees/ledger/${ids.aarav}`, { token: tokens.accountant });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json.invoices) && Array.isArray(r.json.payments), 'shape');
  });

  /* ===== PEOPLE ===== */
  head('Teachers & parents');
  await test('GET /teachers → 12', async () => {
    const r = await req('GET', '/teachers', { token: tokens.owner });
    eq(r.status, 200, 'status'); eq(r.json.length, 12, 'teachers'); ids.teacher = r.json[0].id;
  });
  await test('GET /teachers/:id → profile', async () => {
    const r = await req('GET', `/teachers/${ids.teacher}`, { token: tokens.owner });
    eq(r.status, 200, 'status'); assert(r.json.name, 'name');
  });
  await test('GET /parents → 30', async () => {
    const r = await req('GET', '/parents', { token: tokens.owner });
    eq(r.status, 200, 'status'); eq(r.json.length, 30, 'parents'); ids.parent = r.json[0].id;
  });
  await test('GET /parents/:id → with linked children', async () => {
    const r = await req('GET', `/parents/${ids.parent}`, { token: tokens.owner });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json.children), 'children array');
  });

  /* ===== ACADEMICS ===== */
  head('Academics, exams, homework');
  await test('GET /academics/subjects → 10', async () => {
    const r = await req('GET', '/academics/subjects', { token: tokens.owner });
    eq(r.status, 200, 'status'); eq(r.json.length, 10, 'subjects');
  });
  await test('GET /academics/exams → 1 seeded', async () => {
    const r = await req('GET', '/academics/exams', { token: tokens.owner });
    eq(r.status, 200, 'status'); ge(r.json.length, 1, 'exams');
  });
  await test('GET /academics/results/:id → report card rows', async () => {
    const r = await req('GET', `/academics/results/${ids.aarav}`, { token: tokens.owner });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json), 'array');
  });
  await test('POST /academics/homework → creates', async () => {
    const r = await req('POST', '/academics/homework', { token: tokens.teacher, body: { title: 'E2E homework', dueDate: '2026-07-01' } });
    eq(r.status, 201, 'status'); assert(r.json.id, 'id');
  });
  await test('GET /academics/homework → list includes new', async () => {
    const r = await req('GET', '/academics/homework', { token: tokens.teacher });
    eq(r.status, 200, 'status'); assert(r.json.some((h) => h.title === 'E2E homework'), 'has new hw');
  });

  /* ===== COMMUNICATION ===== */
  head('Communication, notifications, leaves');
  await test('POST /announcements → broadcast', async () => {
    const r = await req('POST', '/announcements', { token: tokens.owner, body: { title: 'E2E Notice', body: 'Testing broadcast', audience: 'school' } });
    eq(r.status, 201, 'status');
  });
  await test('GET /notifications → data + unread count', async () => {
    const r = await req('GET', '/notifications', { token: tokens.owner });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json.data), 'data'); assert(typeof r.json.unread === 'number', 'unread');
    ids.notif = r.json.data.find((n) => !n.isRead)?.id;
  });
  await test('POST /notifications/:id/read → marks read', async () => {
    if (!ids.notif) return; // nothing unread
    const r = await req('POST', `/notifications/${ids.notif}/read`, { token: tokens.owner });
    eq(r.status, 200, 'status');
  });
  await test('POST /notifications/read-all → clears', async () => {
    const r = await req('POST', '/notifications/read-all', { token: tokens.owner });
    eq(r.status, 200, 'status');
    const after = await req('GET', '/notifications', { token: tokens.owner });
    eq(after.json.unread, 0, 'unread cleared');
  });
  await test('POST /leaves (parent) → pending request', async () => {
    const r = await req('POST', '/leaves', { token: tokens.parent, body: { fromDate: '2026-07-10', toDate: '2026-07-11', reason: 'E2E family trip' } });
    eq(r.status, 201, 'status'); eq(r.json.status, 'pending', 'pending'); ids.leave = r.json.id;
  });
  await test('GET /leaves → list', async () => {
    const r = await req('GET', '/leaves', { token: tokens.owner });
    eq(r.status, 200, 'status'); ge(r.json.length, 1, 'leaves');
  });
  await test('PATCH /leaves/:id → approve', async () => {
    const r = await req('PATCH', `/leaves/${ids.leave}`, { token: tokens.owner, body: { status: 'approved' } });
    eq(r.status, 200, 'status'); eq(r.json.status, 'approved', 'approved');
  });

  /* ===== PARENT APP ===== */
  head('Parent app (parent token)');
  await test('GET /me/children → 2 children w/ summaries', async () => {
    const r = await req('GET', '/me/children', { token: tokens.parent });
    eq(r.status, 200, 'status'); ge(r.json.length, 1, 'children');
    assert(typeof r.json[0].attendancePercent === 'number', 'attendance %');
    assert(typeof r.json[0].feeDue === 'number', 'fee due');
    ids.childId = r.json[0].id;
  });
  await test('GET /me/homework (parent) → list', async () => {
    const r = await req('GET', '/me/homework', { token: tokens.parent });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json), 'array');
  });
  await test('parent can view child attendance history', async () => {
    const r = await req('GET', `/attendance/history/${ids.childId}`, { token: tokens.parent });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json), 'array');
  });

  /* ===== TEACHER APP ===== */
  head('Teacher app (teacher token)');
  await test('GET /me/teacher-classes → assigned classes', async () => {
    const r = await req('GET', '/me/teacher-classes', { token: tokens.teacher });
    eq(r.status, 200, 'status'); ge(r.json.length, 1, 'classes');
    assert(typeof r.json[0].studentCount === 'number', 'student count');
  });

  /* ===== STUDENT APP ===== */
  head('Student app (student token)');
  await test('GET /me/student → own summary', async () => {
    const r = await req('GET', '/me/student', { token: tokens.student });
    eq(r.status, 200, 'status'); assert(r.json.firstName, 'name'); assert(typeof r.json.attendancePercent === 'number', 'attendance');
  });
  await test('GET /me/homework (student) → list', async () => {
    const r = await req('GET', '/me/homework', { token: tokens.student });
    eq(r.status, 200, 'status'); assert(Array.isArray(r.json), 'array');
  });

  /* ===== PROFILE / SETTINGS ===== */
  head('Profile & settings');
  await test('PATCH /auth/me → updates name then restores', async () => {
    const r = await req('PATCH', '/auth/me', { token: tokens.owner, body: { name: 'Amogh Rao (E2E)' } });
    eq(r.status, 200, 'status'); eq(r.json.name, 'Amogh Rao (E2E)', 'updated');
    await req('PATCH', '/auth/me', { token: tokens.owner, body: { name: 'Amogh Rao' } });
  });

  /* ===== MESSAGING (DMs) ===== */
  head('Direct messaging');
  await test('GET /messages/contacts → whole-school directory', async () => {
    const r = await req('GET', '/messages/contacts', { token: tokens.parent });
    eq(r.status, 200, 'status'); ge(r.json.length, 50, 'contacts');
    ids.contact = r.json.find((c) => c.role === 'teacher')?.id ?? r.json[0].id;
  });
  await test('POST /messages/conversations → find-or-create 1:1', async () => {
    const r = await req('POST', '/messages/conversations', { token: tokens.parent, body: { userId: ids.contact } });
    assert(r.status === 200 || r.status === 201, 'status'); assert(r.json.id, 'id'); ids.conv = r.json.id;
  });
  await test('find-or-create is idempotent', async () => {
    const r = await req('POST', '/messages/conversations', { token: tokens.parent, body: { userId: ids.contact } });
    eq(r.json.id, ids.conv, 'same conversation');
  });
  await test('cannot DM yourself → 400', async () => {
    const me = (await req('GET', '/auth/me', { token: tokens.parent })).json;
    const r = await req('POST', '/messages/conversations', { token: tokens.parent, body: { userId: me.id } });
    eq(r.status, 400, 'status');
  });
  await test('POST message → delivered', async () => {
    const r = await req('POST', `/messages/conversations/${ids.conv}/messages`, { token: tokens.parent, body: { body: 'E2E hello' } });
    eq(r.status, 201, 'status');
  });
  await test('empty message → 400', async () => {
    const r = await req('POST', `/messages/conversations/${ids.conv}/messages`, { token: tokens.parent, body: { body: '' } });
    eq(r.status, 400, 'status');
  });
  await test('GET thread → messages + marks read', async () => {
    const r = await req('GET', `/messages/conversations/${ids.conv}/messages`, { token: tokens.parent });
    eq(r.status, 200, 'status'); ge(r.json.messages.length, 1, 'messages'); assert(r.json.other, 'other participant');
  });
  await test('non-participant blocked from reading thread → 403', async () => {
    const r = await req('GET', `/messages/conversations/${ids.conv}/messages`, { token: tokens.accountant });
    eq(r.status, 403, 'status');
  });
  await test('GET /messages/unread → number', async () => {
    const r = await req('GET', '/messages/unread', { token: tokens.teacher });
    eq(r.status, 200, 'status'); assert(typeof r.json.unread === 'number', 'unread');
  });

  /* ===== RBAC ===== */
  head('Role-based authorization (RBAC)');
  await test('student cannot create a student → 403', async () => {
    const r = await req('POST', '/students', { token: tokens.student, body: { firstName: 'Hacker' } });
    eq(r.status, 403, 'status');
  });
  await test('parent cannot create admission lead → 403', async () => {
    const r = await req('POST', '/admissions/leads', { token: tokens.parent, body: { studentName: 'X' } });
    eq(r.status, 403, 'status');
  });
  await test('student cannot mark attendance → 403', async () => {
    const r = await req('POST', '/attendance/mark', { token: tokens.student, body: { date: '2026-06-19', entries: [] } });
    eq(r.status, 403, 'status');
  });
  await test('parent cannot broadcast announcement → 403', async () => {
    const r = await req('POST', '/announcements', { token: tokens.parent, body: { title: 'x', body: 'y' } });
    eq(r.status, 403, 'status');
  });
  await test('student cannot approve leave → 403', async () => {
    const r = await req('PATCH', '/leaves/00000000-0000-0000-0000-000000000000', { token: tokens.student, body: { status: 'approved' } });
    eq(r.status, 403, 'status');
  });
  await test('authorized staff write still works (owner creates student)', async () => {
    const r = await req('POST', '/students', { token: tokens.owner, body: { firstName: 'RBAC', lastName: 'OK' } });
    eq(r.status, 201, 'status');
  });
  await test('parent CAN create own leave request (not gated)', async () => {
    const r = await req('POST', '/leaves', { token: tokens.parent, body: { fromDate: '2026-08-01', toDate: '2026-08-02', reason: 'rbac ok' } });
    eq(r.status, 201, 'status');
  });

  /* ===== AUTHZ ===== */
  head('Authorization guards');
  await test('protected route without token → 401', async () => {
    const r = await req('GET', '/dashboard/overview');
    eq(r.status, 401, 'status');
  });
  await test('unknown route → 404', async () => {
    const r = await req('GET', '/this/does/not/exist', { token: tokens.owner });
    eq(r.status, 404, 'status');
  });

  /* ---------- summary ---------- */
  const total = pass + fail;
  console.log(`\n${C.b}──────── Summary ────────${C.x}`);
  console.log(`${C.g}PASS ${pass}${C.x}  ${fail ? C.r : C.d}FAIL ${fail}${C.x}  /  ${total} cases`);
  if (fail) {
    console.log(`\n${C.r}Failures:${C.x}`);
    failures.forEach((f) => console.log(`  ${C.r}•${C.x} ${f}`));
    process.exit(1);
  } else {
    console.log(`${C.g}${C.b}All ${total} test cases passed ✓${C.x}`);
  }
}

main().catch((e) => { console.error('Harness crashed:', e); process.exit(1); });
