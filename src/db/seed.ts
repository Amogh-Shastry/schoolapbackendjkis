import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { pool, db } from './index.js';
import * as s from './schema.js';

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */
const pick = <T>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
const rand = (min: number, max: number) =>
  Math.floor(Math.random() * (max - min + 1)) + min;
const pad = (n: number, len = 3) => String(n).padStart(len, '0');

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10);
}
function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
}

const FIRST_NAMES = [
  'Aarav', 'Vivaan', 'Aditya', 'Vihaan', 'Arjun', 'Sai', 'Reyansh', 'Ayaan',
  'Krishna', 'Ishaan', 'Saanvi', 'Aanya', 'Aadhya', 'Aaradhya', 'Ananya',
  'Pari', 'Anika', 'Navya', 'Diya', 'Myra', 'Kabir', 'Anaya', 'Ira', 'Riya',
  'Kiara', 'Advik', 'Dhruv', 'Kayra', 'Mira', 'Rudra',
];
const LAST_NAMES = [
  'Sharma', 'Verma', 'Gupta', 'Patel', 'Reddy', 'Nair', 'Iyer', 'Singh',
  'Khan', 'Mehta', 'Joshi', 'Kapoor', 'Rao', 'Desai', 'Bose', 'Chopra',
];
const BLOOD = ['A+', 'B+', 'O+', 'AB+', 'A-', 'O-'];
const SOURCES = ['Walk-in', 'Website', 'Referral', 'Social Media', 'Newspaper Ad'];

async function main() {
  console.log('Seeding SchoolOS database…');

  // Wipe in FK-safe order
  await pool.query(`TRUNCATE TABLE
    lead_activities, leads, exam_results, exams, homework, fee_payments,
    fee_invoices, attendance, student_documents, medical_records,
    student_parents, leave_requests, notifications, announcements,
    students, parents, teachers, subjects, sections, classes, users, schools
    RESTART IDENTITY CASCADE;`);

  /* --- School --- */
  const [school] = await db
    .insert(s.schools)
    .values({
      name: 'J. K. International School',
      shortName: 'JKIS',
      address: 'Agru, Ratu',
      city: 'Ranchi, Jharkhand 835222',
      phone: '+91 651 224146',
      email: 'jkinternationalschoolranchi@gmail.com',
      academicYear: '2025-2026',
      logoUrl: 'https://i.pravatar.cc/150?u=jkis-logo',
    })
    .returning();
  const schoolId = school.id;
  console.log('  ✓ school');

  /* --- Users (one per key role, known passwords) --- */
  const hash = await bcrypt.hash('password123', 10);
  const baseUsers = [
    { name: 'Amogh Rao', email: 'admin@jkis.edu.in', role: 'owner' as const, phone: '+91 98480 11111' },
    { name: 'Sunita Menon', email: 'principal@jkis.edu.in', role: 'principal' as const, phone: '+91 98480 22222' },
    { name: 'Rohit Sharma', email: 'teacher@jkis.edu.in', role: 'teacher' as const, phone: '+91 98480 33333' },
    { name: 'Priya Nair', email: 'counselor@jkis.edu.in', role: 'admission_counselor' as const, phone: '+91 98480 44444' },
    { name: 'Anil Kumar', email: 'accountant@jkis.edu.in', role: 'accountant' as const, phone: '+91 98480 55555' },
    { name: 'Meena Gupta', email: 'parent@jkis.edu.in', role: 'parent' as const, phone: '+91 98480 66666' },
    { name: 'Aarav Gupta', email: 'student@jkis.edu.in', role: 'student' as const, phone: '+91 98480 77777' },
  ];
  const insertedUsers = await db
    .insert(s.users)
    .values(
      baseUsers.map((u) => ({
        schoolId,
        name: u.name,
        email: u.email,
        phone: u.phone,
        passwordHash: hash,
        role: u.role,
        avatarUrl: `https://i.pravatar.cc/150?u=${u.email}`,
      }))
    )
    .returning();
  const adminUser = insertedUsers.find((u) => u.role === 'owner')!;
  const counselorUser = insertedUsers.find((u) => u.role === 'admission_counselor')!;
  console.log('  ✓ users');

  /* --- Classes & Sections --- */
  const classDefs = [
    'Nursery', 'LKG', 'UKG', 'Class I', 'Class II', 'Class III', 'Class IV',
    'Class V', 'Class VI', 'Class VII', 'Class VIII', 'Class IX', 'Class X',
    'Class XI', 'Class XII',
  ];
  const insertedClasses = await db
    .insert(s.classes)
    .values(classDefs.map((name, i) => ({ schoolId, name, grade: i })))
    .returning();

  const sectionRows: { classId: string; name: string; room: string }[] = [];
  for (const c of insertedClasses) {
    for (const sec of ['A', 'B']) {
      sectionRows.push({ classId: c.id, name: sec, room: `${c.name.replace('Class ', '')}-${sec}` });
    }
  }
  const insertedSections = await db.insert(s.sections).values(sectionRows).returning();
  console.log('  ✓ classes & sections');

  /* --- Subjects --- */
  const subjectDefs = [
    ['English', 'ENG'], ['Mathematics', 'MAT'], ['Science', 'SCI'],
    ['Social Studies', 'SST'], ['Hindi', 'HIN'], ['Computer Science', 'CS'],
    ['Physics', 'PHY'], ['Chemistry', 'CHE'], ['Biology', 'BIO'],
    ['Physical Education', 'PE'],
  ];
  const insertedSubjects = await db
    .insert(s.subjects)
    .values(subjectDefs.map(([name, code]) => ({ schoolId, name, code })))
    .returning();
  console.log('  ✓ subjects');

  /* --- Teachers --- */
  const teacherDefs = [
    ['Rohit Sharma', 'Mathematics'], ['Kavita Reddy', 'English'],
    ['Suresh Iyer', 'Physics'], ['Anita Desai', 'Chemistry'],
    ['Vikram Singh', 'Biology'], ['Pooja Mehta', 'Social Studies'],
    ['Rahul Verma', 'Computer Science'], ['Lakshmi Rao', 'Hindi'],
    ['Deepak Joshi', 'Physical Education'], ['Neha Kapoor', 'English'],
    ['Sanjay Patel', 'Mathematics'], ['Ritu Bose', 'Science'],
  ];
  const insertedTeachers = await db
    .insert(s.teachers)
    .values(
      teacherDefs.map(([name, spec], i) => ({
        schoolId,
        employeeNo: `EMP${pad(i + 101)}`,
        name,
        email: `${name.split(' ')[0].toLowerCase()}.t${i}@jkis.edu.in`,
        phone: `+91 9${rand(700000000, 999999999)}`,
        gender: i % 2 === 0 ? ('male' as const) : ('female' as const),
        qualification: pick(['M.Sc, B.Ed', 'M.A, B.Ed', 'Ph.D', 'B.Tech, B.Ed']),
        specialization: spec,
        dateOfJoining: isoDate(daysAgo(rand(200, 2200))),
        photoUrl: `https://i.pravatar.cc/150?u=teacher${i}`,
        rating: (rand(38, 50) / 10).toFixed(2),
        salary: String(rand(40000, 90000)),
      }))
    )
    .returning();

  // Assign class teachers to senior sections
  const seniorSections = insertedSections.filter((sec) => {
    const cls = insertedClasses.find((c) => c.id === sec.classId)!;
    return (cls.grade ?? 0) >= 9;
  });
  for (let i = 0; i < seniorSections.length; i++) {
    await db
      .update(s.sections)
      .set({ classTeacherId: insertedTeachers[i % insertedTeachers.length].id })
      .where(eq(s.sections.id, seniorSections[i].id));
  }
  console.log('  ✓ teachers');

  /* --- Parents --- */
  const parentRows = Array.from({ length: 30 }).map((_, i) => ({
    schoolId,
    name: `${pick(['Rajesh', 'Suresh', 'Meena', 'Anita', 'Vinod', 'Sangeeta', 'Manoj', 'Deepa'])} ${pick(LAST_NAMES)}`,
    email: `parent${i}@example.com`,
    phone: `+91 9${rand(700000000, 999999999)}`,
    relation: pick(['Father', 'Mother', 'Guardian']),
    occupation: pick(['Business', 'Engineer', 'Doctor', 'Teacher', 'Govt. Service', 'Self-employed']),
    address: `${rand(1, 99)} ${pick(['Jubilee Hills', 'Madhapur', 'Gachibowli', 'Kondapur'])}, Hyderabad`,
    photoUrl: `https://i.pravatar.cc/150?u=parent${i}`,
  }));
  const insertedParents = await db.insert(s.parents).values(parentRows).returning();
  console.log('  ✓ parents');

  /* --- Students (~60) --- */
  const teachableSections = insertedSections;
  const studentValues = [];
  for (let i = 0; i < 60; i++) {
    const sec = pick(teachableSections);
    const cls = insertedClasses.find((c) => c.id === sec.classId)!;
    const fn = pick(FIRST_NAMES);
    const ln = pick(LAST_NAMES);
    studentValues.push({
      schoolId,
      admissionNo: `GRW-2025-${pad(i + 1, 4)}`,
      firstName: fn,
      lastName: ln,
      rollNo: String(rand(1, 45)),
      classId: cls.id,
      sectionId: sec.id,
      gender: i % 2 === 0 ? ('male' as const) : ('female' as const),
      dateOfBirth: isoDate(daysAgo(rand(2000, 6500))),
      bloodGroup: pick(BLOOD),
      address: `${rand(1, 99)} ${pick(['Jubilee Hills', 'Madhapur', 'Banjara Hills'])}, Hyderabad`,
      photoUrl: `https://i.pravatar.cc/150?u=student${i}`,
      status: 'active' as const,
      admissionDate: isoDate(daysAgo(rand(100, 900))),
      primaryParentId: insertedParents[i % insertedParents.length].id,
    });
  }
  // Ensure the demo "Aarav Gupta" student exists in Class X-A
  const classX = insertedClasses.find((c) => c.name === 'Class X')!;
  const secXA = insertedSections.find((sec) => sec.classId === classX.id && sec.name === 'A')!;
  const demoParent = insertedParents[0];
  studentValues[0] = {
    schoolId,
    admissionNo: 'GRW-2025-0001',
    firstName: 'Aarav',
    lastName: 'Gupta',
    rollNo: '12',
    classId: classX.id,
    sectionId: secXA.id,
    gender: 'male' as const,
    dateOfBirth: '2010-04-15',
    bloodGroup: 'O+',
    address: '12 Jubilee Hills, Hyderabad',
    photoUrl: 'https://i.pravatar.cc/150?u=aarav',
    status: 'active' as const,
    admissionDate: '2018-06-12',
    primaryParentId: demoParent.id,
  };
  const insertedStudents = await db.insert(s.students).values(studentValues).returning();
  // Add a few alumni & transferred for the archive/TC screens
  await db.insert(s.students).values([
    { schoolId, admissionNo: 'GRW-2020-0102', firstName: 'Karthik', lastName: 'Menon', classId: classX.id, sectionId: secXA.id, gender: 'male', status: 'alumni', admissionDate: '2015-06-01' },
    { schoolId, admissionNo: 'GRW-2021-0210', firstName: 'Sneha', lastName: 'Pillai', classId: classX.id, sectionId: secXA.id, gender: 'female', status: 'transferred', admissionDate: '2016-06-01' },
  ]);
  console.log(`  ✓ students (${insertedStudents.length})`);

  /* --- student_parents links --- */
  await db.insert(s.studentParents).values(
    insertedStudents.map((st) => ({
      studentId: st.id,
      parentId: st.primaryParentId!,
      relation: 'Father',
    }))
  );

  /* --- Attendance (last 14 school days) --- */
  const attRows: (typeof s.attendance.$inferInsert)[] = [];
  for (let d = 0; d < 14; d++) {
    const day = daysAgo(d);
    if (day.getDay() === 0) continue; // skip Sundays
    for (const st of insertedStudents) {
      const r = Math.random();
      const status =
        r < 0.9 ? 'present' : r < 0.95 ? 'absent' : r < 0.98 ? 'late' : 'half_day';
      attRows.push({
        studentId: st.id,
        schoolId,
        date: isoDate(day),
        status: status as any,
        markedBy: adminUser.id,
      });
    }
  }
  // chunk inserts
  for (let i = 0; i < attRows.length; i += 500) {
    await db.insert(s.attendance).values(attRows.slice(i, i + 500));
  }
  console.log(`  ✓ attendance (${attRows.length} rows)`);

  /* --- Fee invoices + payments --- */
  const invoiceRows: (typeof s.feeInvoices.$inferInsert)[] = [];
  for (const st of insertedStudents) {
    const amount = rand(20, 60) * 1000;
    const r = Math.random();
    const status = r < 0.55 ? 'paid' : r < 0.75 ? 'partial' : r < 0.9 ? 'pending' : 'overdue';
    const paid =
      status === 'paid' ? amount : status === 'partial' ? Math.round(amount / 2) : 0;
    invoiceRows.push({
      studentId: st.id,
      schoolId,
      title: 'Term 2 Tuition Fee',
      term: 'Term 2 · 2025-26',
      amount: String(amount),
      paidAmount: String(paid),
      dueDate: isoDate(daysAgo(status === 'overdue' ? 35 : -15)),
      status: status as any,
    });
  }
  const insertedInvoices = await db.insert(s.feeInvoices).values(invoiceRows).returning();
  const paymentRows: (typeof s.feePayments.$inferInsert)[] = [];
  insertedInvoices.forEach((inv, i) => {
    if (Number(inv.paidAmount) > 0) {
      paymentRows.push({
        invoiceId: inv.id,
        studentId: inv.studentId,
        schoolId,
        amount: inv.paidAmount!,
        method: pick(['upi', 'card', 'cash', 'razorpay', 'netbanking']) as any,
        receiptNo: `RCPT-${pad(i + 1, 5)}`,
        collectedBy: adminUser.id,
        paidAt: daysAgo(rand(1, 40)),
      });
    }
  });
  await db.insert(s.feePayments).values(paymentRows);
  console.log(`  ✓ fees (${insertedInvoices.length} invoices, ${paymentRows.length} payments)`);

  /* --- Admissions leads --- */
  const stages = ['inquiry', 'application', 'interview', 'accepted', 'enrolled'] as const;
  const leadRows = Array.from({ length: 24 }).map((_, i) => {
    const stage = stages[Math.min(stages.length - 1, Math.floor(i / 5))];
    return {
      schoolId,
      studentName: `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
      parentName: `${pick(['Rajesh', 'Meena', 'Vinod', 'Sangeeta'])} ${pick(LAST_NAMES)}`,
      phone: `+91 9${rand(700000000, 999999999)}`,
      email: `lead${i}@example.com`,
      gradeApplying: pick(['Class I', 'Class V', 'Class VI', 'Class IX', 'Class XI']),
      stage,
      priority: pick(['low', 'medium', 'high']) as any,
      source: pick(SOURCES),
      assignedTo: counselorUser.id,
      notes: 'Parent interested in CBSE curriculum and transport facility.',
      interviewAt: stage === 'interview' ? daysAgo(-rand(1, 7)) : null,
      nextFollowUp: isoDate(daysAgo(-rand(1, 10))),
    };
  });
  const insertedLeads = await db.insert(s.leads).values(leadRows).returning();
  await db.insert(s.leadActivities).values(
    insertedLeads.flatMap((l) => [
      { leadId: l.id, type: 'call', summary: 'Initial inquiry call — shared brochure.', createdBy: counselorUser.id, createdAt: daysAgo(rand(5, 20)) },
      { leadId: l.id, type: 'whatsapp', summary: 'Sent fee structure on WhatsApp.', createdBy: counselorUser.id, createdAt: daysAgo(rand(1, 5)) },
    ])
  );
  console.log(`  ✓ admissions (${insertedLeads.length} leads)`);

  /* --- Exams + results --- */
  const [exam] = await db
    .insert(s.exams)
    .values({
      schoolId,
      name: 'Mid-Term Examination',
      term: 'Term 2 · 2025-26',
      startDate: isoDate(daysAgo(20)),
      endDate: isoDate(daysAgo(10)),
    })
    .returning();
  const coreSubjects = insertedSubjects.slice(0, 5);
  const resultRows: (typeof s.examResults.$inferInsert)[] = [];
  for (const st of insertedStudents.slice(0, 30)) {
    for (const subj of coreSubjects) {
      const marks = rand(45, 98);
      resultRows.push({
        examId: exam.id,
        studentId: st.id,
        subjectId: subj.id,
        marks: String(marks),
        maxMarks: '100',
        grade: marks >= 90 ? 'A+' : marks >= 80 ? 'A' : marks >= 70 ? 'B' : marks >= 60 ? 'C' : 'D',
      });
    }
  }
  await db.insert(s.examResults).values(resultRows);
  console.log(`  ✓ exams (${resultRows.length} results)`);

  /* --- Homework --- */
  await db.insert(s.homework).values(
    Array.from({ length: 12 }).map((_, i) => {
      const subj = pick(insertedSubjects);
      const sec = pick(insertedSections);
      return {
        schoolId,
        classId: sec.classId,
        sectionId: sec.id,
        subjectId: subj.id,
        teacherId: pick(insertedTeachers).id,
        title: `${subj.name}: ${pick(['Chapter Exercise', 'Worksheet', 'Project', 'Revision'])} ${rand(1, 12)}`,
        description: 'Complete all questions and submit by the due date.',
        dueDate: isoDate(daysAgo(-rand(1, 7))),
      };
    })
  );
  console.log('  ✓ homework');

  /* --- Announcements --- */
  await db.insert(s.announcements).values([
    { schoolId, title: 'Annual Sports Day 2026', body: 'The Annual Sports Day will be held on 5th July. All students must report by 8 AM in sports uniform.', audience: 'school', createdBy: adminUser.id },
    { schoolId, title: 'PTM — Class X', body: 'Parent-Teacher Meeting for Class X is scheduled this Saturday from 10 AM to 1 PM.', audience: 'grade', createdBy: adminUser.id },
    { schoolId, title: 'Fee Reminder', body: '15 students from Class X-A have fees pending for over 30 days.', audience: 'grade', createdBy: adminUser.id },
  ]);

  /* --- Notifications (for admin + parent) --- */
  const parentUser = insertedUsers.find((u) => u.role === 'parent')!;
  await db.insert(s.notifications).values([
    { schoolId, userId: adminUser.id, type: 'fee', title: 'Fee collected', body: '₹45,000 collected from Aarav Gupta (X-A).', isRead: false },
    { schoolId, userId: adminUser.id, type: 'admission', title: 'New inquiry', body: 'A new admission inquiry was received for Class VI.', isRead: false },
    { schoolId, userId: adminUser.id, type: 'attendance', title: 'Low attendance alert', body: 'Class VIII-B attendance dropped below 85% today.', isRead: true },
    { schoolId, userId: parentUser.id, type: 'exam', title: 'Results published', body: 'Mid-Term results for Aarav are now available.', isRead: false },
    { schoolId, userId: parentUser.id, type: 'announcement', title: 'Annual Sports Day', body: 'Sports Day on 5th July. Report by 8 AM.', isRead: false },
  ]);
  console.log('  ✓ announcements & notifications');

  /* --- Leave requests --- */
  await db.insert(s.leaveRequests).values([
    { schoolId, requestedBy: parentUser.id, studentId: insertedStudents[0].id, fromDate: isoDate(daysAgo(-2)), toDate: isoDate(daysAgo(-3)), reason: 'Family function out of town.', status: 'pending' },
    { schoolId, requestedBy: parentUser.id, studentId: insertedStudents[0].id, fromDate: isoDate(daysAgo(20)), toDate: isoDate(daysAgo(19)), reason: 'Fever and rest advised by doctor.', status: 'approved' },
  ]);

  /* --- Medical + documents for demo student --- */
  await db.insert(s.medicalRecords).values({
    studentId: insertedStudents[0].id,
    bloodGroup: 'O+',
    allergies: 'Peanuts',
    conditions: 'Mild asthma',
    emergencyContact: '+91 98480 66666',
    lastCheckup: isoDate(daysAgo(60)),
    notes: 'Carries inhaler. Inform parent in case of breathing difficulty.',
  });
  await db.insert(s.studentDocuments).values([
    { studentId: insertedStudents[0].id, name: 'Birth Certificate', type: 'Birth Certificate', url: 'https://example.com/docs/birth.pdf' },
    { studentId: insertedStudents[0].id, name: 'Aadhaar Card', type: 'ID Proof', url: 'https://example.com/docs/aadhaar.pdf' },
    { studentId: insertedStudents[0].id, name: 'Previous Report Card', type: 'Academic', url: 'https://example.com/docs/report.pdf' },
  ]);
  console.log('  ✓ medical & documents');

  /* --- Link demo parent & student users to their records --- */
  const studentUser = insertedUsers.find((u) => u.role === 'student')!;
  await db.update(s.parents).set({ userId: parentUser.id }).where(eq(s.parents.id, demoParent.id));
  await db.update(s.students).set({ userId: studentUser.id }).where(eq(s.students.id, insertedStudents[0].id));
  // demo teacher user -> first teacher record
  const teacherUser = insertedUsers.find((u) => u.role === 'teacher')!;
  await db.update(s.teachers).set({ userId: teacherUser.id }).where(eq(s.teachers.id, insertedTeachers[0].id));
  console.log('  ✓ linked demo accounts');

  /* --- Login accounts for the whole community (so anyone can message anyone) --- */
  const principalUser = insertedUsers.find((u) => u.role === 'principal')!;
  const accountantUser = insertedUsers.find((u) => u.role === 'accountant')!;

  const restTeachers = insertedTeachers.slice(1);
  if (restTeachers.length) {
    await db.insert(s.users).values(
      restTeachers.map((t) => ({
        schoolId, name: t.name, email: t.email!, phone: t.phone, passwordHash: hash, role: 'teacher' as const, avatarUrl: t.photoUrl,
      }))
    );
    await pool.query(`UPDATE teachers t SET user_id = u.id FROM users u WHERE u.email = t.email AND t.user_id IS NULL AND u.school_id = $1`, [schoolId]);
  }
  const restParents = insertedParents.slice(1);
  if (restParents.length) {
    await db.insert(s.users).values(
      restParents.map((p) => ({
        schoolId, name: p.name, email: p.email!, phone: p.phone, passwordHash: hash, role: 'parent' as const, avatarUrl: p.photoUrl,
      }))
    );
    await pool.query(`UPDATE parents p SET user_id = u.id FROM users u WHERE u.email = p.email AND p.user_id IS NULL AND u.school_id = $1`, [schoolId]);
  }
  const restStudents = insertedStudents.slice(1);
  if (restStudents.length) {
    const stUsers = await db
      .insert(s.users)
      .values(
        restStudents.map((st, i) => ({
          schoolId,
          name: `${st.firstName} ${st.lastName ?? ''}`.trim(),
          email: `student${i + 1}@jkis.edu.in`,
          passwordHash: hash,
          role: 'student' as const,
          avatarUrl: st.photoUrl,
        }))
      )
      .returning({ id: s.users.id });
    await Promise.all(restStudents.map((st, i) => db.update(s.students).set({ userId: stUsers[i].id }).where(eq(s.students.id, st.id))));
  }
  console.log('  ✓ community login accounts (all password123)');

  /* --- Starter DM conversations --- */
  async function dm(aId: string, bId: string, lines: { from: string; body: string }[]) {
    const [conv] = await db.insert(s.conversations).values({ schoolId, isGroup: false, createdBy: aId }).returning();
    await db.insert(s.conversationParticipants).values([
      { conversationId: conv.id, userId: aId },
      { conversationId: conv.id, userId: bId },
    ]);
    for (const ln of lines) {
      await db.insert(s.messages).values({ conversationId: conv.id, senderId: ln.from, body: ln.body });
    }
    await db.update(s.conversations).set({ lastMessageAt: new Date() }).where(eq(s.conversations.id, conv.id));
  }
  await dm(parentUser.id, teacherUser.id, [
    { from: parentUser.id, body: 'Good morning! Did Aarav submit his maths homework?' },
    { from: teacherUser.id, body: 'Yes, received it today. Neatly done 👍' },
    { from: parentUser.id, body: 'Wonderful, thank you for the update!' },
  ]);
  await dm(parentUser.id, principalUser.id, [
    { from: principalUser.id, body: 'Reminder: PTM for Class X is this Saturday, 10 AM.' },
    { from: parentUser.id, body: 'Noted, we will be there.' },
  ]);
  await dm(adminUser.id, accountantUser.id, [
    { from: adminUser.id, body: 'Can you share the term-2 fee collection report?' },
    { from: accountantUser.id, body: 'Sharing it by EOD today.' },
  ]);
  await dm(teacherUser.id, studentUser.id, [
    { from: teacherUser.id, body: 'Aarav, please revise chapters 4–5 for the unit test.' },
  ]);
  console.log('  ✓ starter conversations');

  /* --- Second school (for multi-tenant isolation tests) --- */
  const [schoolB] = await db
    .insert(s.schools)
    .values({ name: 'Beta Public School', shortName: 'Beta', city: 'Pune', academicYear: '2025-2026' })
    .returning();
  const [ownerB] = await db
    .insert(s.users)
    .values({ schoolId: schoolB.id, name: 'Beta Owner', email: 'owner-b@beta.edu', phone: '+91 90000 12345', passwordHash: hash, role: 'owner' })
    .returning();
  const [clsB] = await db.insert(s.classes).values({ schoolId: schoolB.id, name: 'Class I', grade: 3 }).returning();
  const [secB] = await db.insert(s.sections).values({ classId: clsB.id, name: 'A', room: 'B1' }).returning();
  const [subjB] = await db.insert(s.subjects).values({ schoolId: schoolB.id, name: 'English', code: 'ENG' }).returning();
  const studentsB = await db
    .insert(s.students)
    .values([
      { schoolId: schoolB.id, admissionNo: 'BETA-0001', firstName: 'Beta', lastName: 'StudentOne', classId: clsB.id, sectionId: secB.id, status: 'active', rollNo: '1' },
      { schoolId: schoolB.id, admissionNo: 'BETA-0002', firstName: 'Beta', lastName: 'StudentTwo', classId: clsB.id, sectionId: secB.id, status: 'active', rollNo: '2' },
    ])
    .returning();
  await db.insert(s.feeInvoices).values({ schoolId: schoolB.id, studentId: studentsB[0].id, title: 'Term 2', term: 'Term 2', amount: '10000', paidAmount: '0', status: 'pending', dueDate: isoDate(daysAgo(-10)) });
  await db.insert(s.leads).values({ schoolId: schoolB.id, studentName: 'Beta Lead', stage: 'inquiry', assignedTo: ownerB.id });
  await db.insert(s.announcements).values({ schoolId: schoolB.id, title: 'Beta-only notice', body: 'Visible to Beta school only.', audience: 'school', createdBy: ownerB.id });
  console.log('  ✓ second school (Beta) for isolation tests');

  console.log('\n✅ Seed complete!');
  console.log('Login: admin@jkis.edu.in / password123 (and principal@, teacher@, parent@, student@, counselor@, accountant@)');
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
