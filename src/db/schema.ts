import {
  pgTable,
  uuid,
  text,
  varchar,
  integer,
  numeric,
  boolean,
  timestamp,
  date,
  pgEnum,
  jsonb,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

/* ------------------------------------------------------------------ */
/* Enums                                                              */
/* ------------------------------------------------------------------ */

export const roleEnum = pgEnum('role', [
  'owner',
  'principal',
  'vice_principal',
  'teacher',
  'receptionist',
  'admission_counselor',
  'accountant',
  'librarian',
  'transport_manager',
  'parent',
  'student',
]);

export const genderEnum = pgEnum('gender', ['male', 'female', 'other']);

export const studentStatusEnum = pgEnum('student_status', [
  'active',
  'inactive',
  'alumni',
  'transferred',
]);

export const attendanceStatusEnum = pgEnum('attendance_status', [
  'present',
  'absent',
  'late',
  'half_day',
]);

export const leadStageEnum = pgEnum('lead_stage', [
  'inquiry',
  'application',
  'interview',
  'accepted',
  'enrolled',
]);

export const leadPriorityEnum = pgEnum('lead_priority', ['low', 'medium', 'high']);

export const feeStatusEnum = pgEnum('fee_status', [
  'paid',
  'partial',
  'pending',
  'overdue',
]);

export const paymentMethodEnum = pgEnum('payment_method', [
  'upi',
  'card',
  'cash',
  'netbanking',
  'razorpay',
  'cheque',
]);

export const notificationTypeEnum = pgEnum('notification_type', [
  'fee',
  'attendance',
  'admission',
  'exam',
  'announcement',
  'general',
  'transport',
]);

export const leaveStatusEnum = pgEnum('leave_status', [
  'pending',
  'approved',
  'rejected',
]);

/* ------------------------------------------------------------------ */
/* Schools & Users                                                    */
/* ------------------------------------------------------------------ */

export const schools = pgTable('schools', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 200 }).notNull(),
  shortName: varchar('short_name', { length: 60 }),
  address: text('address'),
  city: varchar('city', { length: 100 }),
  phone: varchar('phone', { length: 30 }),
  email: varchar('email', { length: 160 }),
  logoUrl: text('logo_url'),
  academicYear: varchar('academic_year', { length: 20 }).default('2025-2026'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schoolId: uuid('school_id').references(() => schools.id),
    name: varchar('name', { length: 160 }).notNull(),
    email: varchar('email', { length: 160 }).notNull().unique(),
    phone: varchar('phone', { length: 30 }),
    passwordHash: text('password_hash').notNull(),
    role: roleEnum('role').notNull(),
    avatarUrl: text('avatar_url'),
    isActive: boolean('is_active').default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    schoolIdx: index('users_school_idx').on(t.schoolId),
    roleIdx: index('users_role_idx').on(t.role),
  })
);

/* ------------------------------------------------------------------ */
/* Academic structure                                                 */
/* ------------------------------------------------------------------ */

export const classes = pgTable('classes', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  name: varchar('name', { length: 60 }).notNull(), // "Class X"
  grade: integer('grade'), // numeric order for sorting
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const sections = pgTable('sections', {
  id: uuid('id').primaryKey().defaultRandom(),
  classId: uuid('class_id').references(() => classes.id).notNull(),
  name: varchar('name', { length: 20 }).notNull(), // "A"
  classTeacherId: uuid('class_teacher_id'),
  room: varchar('room', { length: 40 }),
});

export const subjects = pgTable('subjects', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  name: varchar('name', { length: 80 }).notNull(),
  code: varchar('code', { length: 20 }),
});

/* ------------------------------------------------------------------ */
/* People: teachers, parents, students                                */
/* ------------------------------------------------------------------ */

export const teachers = pgTable('teachers', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  userId: uuid('user_id').references(() => users.id),
  employeeNo: varchar('employee_no', { length: 40 }),
  name: varchar('name', { length: 160 }).notNull(),
  email: varchar('email', { length: 160 }),
  phone: varchar('phone', { length: 30 }),
  gender: genderEnum('gender'),
  qualification: varchar('qualification', { length: 120 }),
  specialization: varchar('specialization', { length: 120 }),
  dateOfJoining: date('date_of_joining'),
  photoUrl: text('photo_url'),
  rating: numeric('rating', { precision: 3, scale: 2 }),
  salary: numeric('salary', { precision: 12, scale: 2 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (t) => ({
  employeeUq: uniqueIndex('teachers_employee_uq').on(t.schoolId, t.employeeNo),
}));

export const parents = pgTable('parents', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  userId: uuid('user_id').references(() => users.id),
  name: varchar('name', { length: 160 }).notNull(),
  email: varchar('email', { length: 160 }),
  phone: varchar('phone', { length: 30 }),
  relation: varchar('relation', { length: 30 }), // Father/Mother/Guardian
  occupation: varchar('occupation', { length: 120 }),
  address: text('address'),
  photoUrl: text('photo_url'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const students = pgTable(
  'students',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schoolId: uuid('school_id').references(() => schools.id).notNull(),
    userId: uuid('user_id').references(() => users.id),
    admissionNo: varchar('admission_no', { length: 40 }),
    firstName: varchar('first_name', { length: 80 }).notNull(),
    lastName: varchar('last_name', { length: 80 }),
    rollNo: varchar('roll_no', { length: 20 }),
    classId: uuid('class_id').references(() => classes.id),
    sectionId: uuid('section_id').references(() => sections.id),
    gender: genderEnum('gender'),
    dateOfBirth: date('date_of_birth'),
    bloodGroup: varchar('blood_group', { length: 6 }),
    address: text('address'),
    photoUrl: text('photo_url'),
    status: studentStatusEnum('status').default('active'),
    admissionDate: date('admission_date'),
    primaryParentId: uuid('primary_parent_id').references(() => parents.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    schoolIdx: index('students_school_idx').on(t.schoolId),
    classIdx: index('students_class_idx').on(t.classId),
    statusIdx: index('students_status_idx').on(t.status),
    admissionUq: uniqueIndex('students_admission_uq').on(t.schoolId, t.admissionNo),
  })
);

export const studentParents = pgTable('student_parents', {
  id: uuid('id').primaryKey().defaultRandom(),
  studentId: uuid('student_id').references(() => students.id).notNull(),
  parentId: uuid('parent_id').references(() => parents.id).notNull(),
  relation: varchar('relation', { length: 30 }),
});

/* ------------------------------------------------------------------ */
/* Attendance                                                         */
/* ------------------------------------------------------------------ */

export const attendance = pgTable(
  'attendance',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    studentId: uuid('student_id').references(() => students.id).notNull(),
    schoolId: uuid('school_id').references(() => schools.id).notNull(),
    date: date('date').notNull(),
    status: attendanceStatusEnum('status').notNull(),
    markedBy: uuid('marked_by').references(() => users.id),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    studentDateIdx: uniqueIndex('attendance_student_date_uq').on(t.studentId, t.date),
    dateIdx: index('attendance_date_idx').on(t.date),
  })
);

/* ------------------------------------------------------------------ */
/* Fees                                                               */
/* ------------------------------------------------------------------ */

export const feeInvoices = pgTable(
  'fee_invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    studentId: uuid('student_id').references(() => students.id).notNull(),
    schoolId: uuid('school_id').references(() => schools.id).notNull(),
    title: varchar('title', { length: 120 }).notNull(), // "Term 2 Tuition"
    term: varchar('term', { length: 40 }),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    paidAmount: numeric('paid_amount', { precision: 12, scale: 2 }).default('0'),
    dueDate: date('due_date'),
    status: feeStatusEnum('status').default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    studentIdx: index('fee_invoices_student_idx').on(t.studentId),
    statusIdx: index('fee_invoices_status_idx').on(t.status),
  })
);

export const feePayments = pgTable('fee_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').references(() => feeInvoices.id).notNull(),
  studentId: uuid('student_id').references(() => students.id).notNull(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  method: paymentMethodEnum('method').notNull(),
  receiptNo: varchar('receipt_no', { length: 40 }),
  paidAt: timestamp('paid_at', { withTimezone: true }).defaultNow(),
  collectedBy: uuid('collected_by').references(() => users.id),
}, (t) => ({
  receiptUq: uniqueIndex('fee_payments_receipt_uq').on(t.receiptNo),
  invoiceIdx: index('fee_payments_invoice_idx').on(t.invoiceId),
}));

/* ------------------------------------------------------------------ */
/* Admissions CRM                                                     */
/* ------------------------------------------------------------------ */

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schoolId: uuid('school_id').references(() => schools.id).notNull(),
    studentName: varchar('student_name', { length: 160 }).notNull(),
    parentName: varchar('parent_name', { length: 160 }),
    phone: varchar('phone', { length: 30 }),
    email: varchar('email', { length: 160 }),
    gradeApplying: varchar('grade_applying', { length: 40 }),
    stage: leadStageEnum('stage').default('inquiry'),
    priority: leadPriorityEnum('priority').default('medium'),
    source: varchar('source', { length: 60 }), // Walk-in / Website / Referral
    assignedTo: uuid('assigned_to').references(() => users.id),
    notes: text('notes'),
    interviewAt: timestamp('interview_at', { withTimezone: true }),
    nextFollowUp: date('next_follow_up'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    stageIdx: index('leads_stage_idx').on(t.stage),
    schoolIdx: index('leads_school_idx').on(t.schoolId),
  })
);

export const leadActivities = pgTable('lead_activities', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: uuid('lead_id').references(() => leads.id).notNull(),
  type: varchar('type', { length: 40 }), // call / whatsapp / email / note / stage_change
  summary: text('summary'),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Exams & marks                                                      */
/* ------------------------------------------------------------------ */

export const exams = pgTable('exams', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  name: varchar('name', { length: 120 }).notNull(), // "Mid-Term 2026"
  term: varchar('term', { length: 40 }),
  startDate: date('start_date'),
  endDate: date('end_date'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const examResults = pgTable('exam_results', {
  id: uuid('id').primaryKey().defaultRandom(),
  examId: uuid('exam_id').references(() => exams.id).notNull(),
  studentId: uuid('student_id').references(() => students.id).notNull(),
  subjectId: uuid('subject_id').references(() => subjects.id).notNull(),
  marks: numeric('marks', { precision: 6, scale: 2 }),
  maxMarks: numeric('max_marks', { precision: 6, scale: 2 }).default('100'),
  grade: varchar('grade', { length: 4 }),
}, (t) => ({
  resultUq: uniqueIndex('exam_results_uq').on(t.examId, t.studentId, t.subjectId),
}));

/* ------------------------------------------------------------------ */
/* Homework / assignments                                             */
/* ------------------------------------------------------------------ */

export const homework = pgTable('homework', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  classId: uuid('class_id').references(() => classes.id),
  sectionId: uuid('section_id').references(() => sections.id),
  subjectId: uuid('subject_id').references(() => subjects.id),
  teacherId: uuid('teacher_id').references(() => teachers.id),
  title: varchar('title', { length: 160 }).notNull(),
  description: text('description'),
  dueDate: date('due_date'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Communication & notifications                                      */
/* ------------------------------------------------------------------ */

export const announcements = pgTable('announcements', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  title: varchar('title', { length: 200 }).notNull(),
  body: text('body'),
  audience: varchar('audience', { length: 60 }), // school / grade / section
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schoolId: uuid('school_id').references(() => schools.id).notNull(),
    userId: uuid('user_id').references(() => users.id),
    type: notificationTypeEnum('type').default('general'),
    title: varchar('title', { length: 200 }).notNull(),
    body: text('body'),
    isRead: boolean('is_read').default(false),
    meta: jsonb('meta'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    userIdx: index('notifications_user_idx').on(t.userId),
  })
);

/* ------------------------------------------------------------------ */
/* Leave requests (parent/teacher)                                    */
/* ------------------------------------------------------------------ */

export const leaveRequests = pgTable('leave_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  requestedBy: uuid('requested_by').references(() => users.id),
  studentId: uuid('student_id').references(() => students.id),
  fromDate: date('from_date').notNull(),
  toDate: date('to_date').notNull(),
  reason: text('reason'),
  status: leaveStatusEnum('status').default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Misc student records                                               */
/* ------------------------------------------------------------------ */

export const medicalRecords = pgTable('medical_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  studentId: uuid('student_id').references(() => students.id).notNull(),
  bloodGroup: varchar('blood_group', { length: 6 }),
  allergies: text('allergies'),
  conditions: text('conditions'),
  emergencyContact: varchar('emergency_contact', { length: 60 }),
  lastCheckup: date('last_checkup'),
  notes: text('notes'),
});

export const studentDocuments = pgTable('student_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  studentId: uuid('student_id').references(() => students.id).notNull(),
  name: varchar('name', { length: 160 }).notNull(),
  type: varchar('type', { length: 60 }), // Birth Certificate / Aadhaar / Report
  url: text('url'),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Direct messaging (DMs)                                             */
/* ------------------------------------------------------------------ */

export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  schoolId: uuid('school_id').references(() => schools.id).notNull(),
  isGroup: boolean('is_group').default(false),
  title: varchar('title', { length: 160 }),
  createdBy: uuid('created_by').references(() => users.id),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }).defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const conversationParticipants = pgTable(
  'conversation_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id').references(() => conversations.id).notNull(),
    userId: uuid('user_id').references(() => users.id).notNull(),
    lastReadAt: timestamp('last_read_at', { withTimezone: true }),
  },
  (t) => ({
    convUserUq: uniqueIndex('cp_conv_user_uq').on(t.conversationId, t.userId),
    userIdx: index('cp_user_idx').on(t.userId),
  })
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id').references(() => conversations.id).notNull(),
    senderId: uuid('sender_id').references(() => users.id).notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    convIdx: index('messages_conv_idx').on(t.conversationId, t.createdAt),
  })
);

/* ------------------------------------------------------------------ */
/* Relations                                                          */
/* ------------------------------------------------------------------ */

export const studentRelations = relations(students, ({ one, many }) => ({
  school: one(schools, { fields: [students.schoolId], references: [schools.id] }),
  class: one(classes, { fields: [students.classId], references: [classes.id] }),
  section: one(sections, { fields: [students.sectionId], references: [sections.id] }),
  primaryParent: one(parents, {
    fields: [students.primaryParentId],
    references: [parents.id],
  }),
  attendance: many(attendance),
  feeInvoices: many(feeInvoices),
}));

export const classRelations = relations(classes, ({ many }) => ({
  sections: many(sections),
  students: many(students),
}));

export const sectionRelations = relations(sections, ({ one, many }) => ({
  class: one(classes, { fields: [sections.classId], references: [classes.id] }),
  students: many(students),
}));
