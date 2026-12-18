import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'al-ameen-completion-'));
const testDbPath = path.join(tmpDir, 'completion.db');

// Strictly isolate from live Supabase & env configuration BEFORE importing server modules
process.env.DATABASE_PATH = testDbPath;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SECRET_KEY;
delete process.env.SUPABASE_PUBLISHABLE_KEY;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.SUPABASE_ANON_KEY;
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
delete process.env.VITE_SUPABASE_URL;
delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
delete process.env.ADMIN_BOOTSTRAP_PASSCODE;
delete process.env.SCHOOL_ENQUIRY_EMAIL;
delete process.env.RESEND_API_KEY;

const { createApp } = await import('../server/app.ts');
const { initDatabase } = await import('../server/db.ts');
const { SqliteStore } = await import('../server/store/sqliteStore.ts');

let server: http.Server;
let baseUrl = '';
let store: InstanceType<typeof SqliteStore>;

async function httpReq(
  urlPath: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; headers: Headers; text: string; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method || 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, headers: res.headers, text, json };
}

before(async () => {
  initDatabase();
  store = new SqliteStore();
  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe('Al-Ameen Comprehensive High School — End-to-End Completion Verification', () => {
  let superAdminToken = '';
  let principalToken = '';
  let teacherAssignedToken = '';
  let teacherUnassignedToken = '';
  let student1Token = '';
  let student2Token = '';
  let parentToken = '';

  let session1Id = '';
  let session2Id = '';
  let term1Id = '';
  let jss1Id = 'cls-jss1';
  let jss2Id = 'cls-jss2';
  let mathSubjectId = '';
  let engSubjectId = '';

  let student1ProfileId = '';
  let student1RegNo = '';
  let student1Enrollment1Id = '';
  let student2Enrollment1Id = '';
  let student1MathResultId = '';

  test('1. Public SEO artifacts, static assets, sitemap.xml & health endpoint', async () => {
    assert.ok(fs.existsSync(path.resolve(process.cwd(), 'public', 'favicon.svg')));
    assert.ok(fs.existsSync(path.resolve(process.cwd(), 'public', 'robots.txt')));

    const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('rel="icon"'));
    assert.ok(indexHtml.includes('"@type": "School"'));
    assert.ok(indexHtml.includes('09150669306'));
    assert.ok(indexHtml.includes('https://maps.app.goo.gl/mL9on3KP9MDHkeBa6'));
    assert.ok(indexHtml.includes('https://www.facebook.com/profile.php?id=61567707095355'));

    const sitemap = await httpReq('/sitemap.xml');
    assert.equal(sitemap.status, 200);
    assert.ok(sitemap.headers.get('content-type')?.includes('application/xml'));
    assert.ok(sitemap.text.includes('<urlset'));
    assert.ok(sitemap.text.includes('/about</loc>'));
    assert.ok(sitemap.text.includes('/academics</loc>'));
    assert.ok(sitemap.text.includes('/gallery</loc>'));
    assert.ok(sitemap.text.includes('/news</loc>'));
    assert.ok(sitemap.text.includes('/contact</loc>'));

    const health = await httpReq('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const boot = await httpReq('/api/public/bootstrap');
    assert.equal(boot.status, 200);
    const content = boot.json.content as Record<string, unknown>;
    const contact = content.contact_info as Record<string, unknown>;
    assert.equal(contact.phone, '09150669306');
  });

  test('2. Bootstrap Super Admin, Teacher registration pending -> approval, and Principal creation', async () => {
    const boot = await store.bootstrapAdmin({
      full_name: 'Proprietor Admin',
      email: 'super@alameen.test',
      phone: '09150669306',
      password: 'SuperPassword123!',
    });
    superAdminToken = boot.token;

    // Public teacher self-registration stays pending and cannot sign in yet
    const regReq = await httpReq('/api/auth/teacher-register', {
      method: 'POST',
      body: {
        full_name: 'Mr. Assigned Teacher',
        email: 'teacher.assigned@alameen.test',
        phone: '08011111111',
        password: 'TeacherPass123!',
      },
    });
    assert.equal(regReq.status, 201);

    const pendingLogin = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'teacher.assigned@alameen.test', password: 'TeacherPass123!' },
    });
    assert.equal(pendingLogin.status, 403);

    // Super Admin approves the teacher account
    const usersRes = await httpReq('/api/portal/users', {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    assert.equal(usersRes.status, 200);
    const pendingTeacher = (usersRes.json.users as Array<Record<string, unknown>>).find(
      (u) => u.email === 'teacher.assigned@alameen.test'
    );
    assert.ok(pendingTeacher);
    assert.equal(pendingTeacher.status, 'pending');

    const approveRes = await httpReq(`/api/portal/users/${pendingTeacher.id}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: { status: 'active' },
    });
    assert.equal(approveRes.status, 200);

    const teacherLogin = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'teacher.assigned@alameen.test', password: 'TeacherPass123!' },
    });
    assert.equal(teacherLogin.status, 200);
    teacherAssignedToken = String(teacherLogin.json.token);

    // Create second unassigned teacher, principal, and parent accounts
    const t2 = await httpReq('/api/portal/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        full_name: 'Mrs. Other Teacher',
        email: 'teacher.other@alameen.test',
        role: 'teacher',
        password: 'TeacherPass123!',
      },
    });
    assert.equal(t2.status, 201);
    const t2Login = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'teacher.other@alameen.test', password: 'TeacherPass123!' },
    });
    teacherUnassignedToken = String(t2Login.json.token);

    const pRes = await httpReq('/api/portal/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        full_name: 'School Principal',
        email: 'principal@alameen.test',
        role: 'principal',
        password: 'PrincipalPass123!',
      },
    });
    assert.equal(pRes.status, 201);
    const pLogin = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'principal@alameen.test', password: 'PrincipalPass123!' },
    });
    principalToken = String(pLogin.json.token);

    const parRes = await httpReq('/api/portal/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        full_name: 'Alhaji Guardian',
        email: 'parent@alameen.test',
        phone: '08055556666',
        role: 'parent',
        password: 'ParentPass123!',
      },
    });
    assert.equal(parRes.status, 201);
    const parLogin = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'parent@alameen.test', password: 'ParentPass123!' },
    });
    parentToken = String(parLogin.json.token);
  });

  test('3. Academic setup, teacher assignments, student registration & parent linking', async () => {
    const metaRes = await httpReq('/api/portal/academics/meta', {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    assert.equal(metaRes.status, 200);
    const sessions = metaRes.json.sessions as Array<Record<string, unknown>>;
    const terms = metaRes.json.terms as Array<Record<string, unknown>>;
    const subjects = metaRes.json.subjects as Array<Record<string, unknown>>;
    session1Id = String(sessions.find((s) => s.is_current)?.id || sessions[0].id);
    term1Id = String(terms.find((t) => t.session_id === session1Id && t.is_current)?.id || terms[0].id);
    mathSubjectId = String(subjects.find((s) => String(s.code).toUpperCase().includes('MTH') || String(s.name).includes('Math'))?.id || subjects[0].id);
    engSubjectId = String(subjects.find((s) => String(s.code).toUpperCase().includes('ENG') || String(s.name).includes('English'))?.id || subjects[1].id);

    // Assign Mr. Assigned Teacher to JSS1 Math (subject teacher, NOT English)
    const usersRes = await httpReq('/api/portal/users', {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    const assignedTeacher = (usersRes.json.users as Array<Record<string, unknown>>).find(
      (u) => u.email === 'teacher.assigned@alameen.test'
    );
    assert.ok(assignedTeacher);

    const assignRes = await httpReq('/api/portal/teacher-assignments', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        teacher_user_id: assignedTeacher.id,
        class_id: jss1Id,
        subject_id: mathSubjectId,
        is_class_teacher: false,
      },
    });
    assert.equal(assignRes.status, 201);

    // Register two JSS1 students offering Math & English
    const st1 = await httpReq('/api/portal/students', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        full_name: 'Amina Bello',
        gender: 'Female',
        parent_name: 'Alhaji Guardian',
        parent_phone: '08055556666',
        session_id: session1Id,
        class_id: jss1Id,
        subject_ids: [mathSubjectId, engSubjectId],
        initial_password: 'StudentPass1!',
      },
    });
    assert.equal(st1.status, 201);
    student1ProfileId = String(st1.json.student_id);
    student1RegNo = String(st1.json.reg_number);
    student1Enrollment1Id = String(st1.json.enrollment_id);

    const st2 = await httpReq('/api/portal/students', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        full_name: 'Ibrahim Musa',
        gender: 'Male',
        parent_name: 'Mrs. Musa',
        parent_phone: '08077778888',
        session_id: session1Id,
        class_id: jss1Id,
        subject_ids: [mathSubjectId, engSubjectId],
        initial_password: 'StudentPass2!',
      },
    });
    assert.equal(st2.status, 201);
    student2Enrollment1Id = String(st2.json.enrollment_id);

    // Students sign in using Reg Number
    const st1Login = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: student1RegNo, password: 'StudentPass1!' },
    });
    assert.equal(st1Login.status, 200);
    student1Token = String(st1Login.json.token);

    const st2Login = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: String(st2.json.reg_number), password: 'StudentPass2!' },
    });
    assert.equal(st2Login.status, 200);
    student2Token = String(st2Login.json.token);

    // Link ONLY student 1 (Amina) to Parent account
    const parentRow = (usersRes.json.users as Array<Record<string, unknown>>).find(
      (u) => u.email === 'parent@alameen.test'
    );
    assert.ok(parentRow);
    const linkRes = await httpReq('/api/portal/parent-links', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        parent_user_id: parentRow.id,
        student_id: student1ProfileId,
        relationship: 'Father',
      },
    });
    assert.equal(linkRes.status, 201);
  });

  test('4. Teacher strict class/subject scoping & result approval -> publish -> privacy isolation', async () => {
    // Unassigned teacher CANNOT view or enter scores for JSS1 Math
    const unauthSheet = await httpReq(
      `/api/portal/results/sheet?session_id=${session1Id}&term_id=${term1Id}&class_id=${jss1Id}&subject_id=${mathSubjectId}`,
      { headers: { Authorization: `Bearer ${teacherUnassignedToken}` } }
    );
    assert.equal(unauthSheet.status, 403);

    // Assigned teacher CANNOT enter scores for unassigned subject (English)
    const unauthEng = await httpReq('/api/portal/results/save', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherAssignedToken}` },
      body: {
        session_id: session1Id,
        term_id: term1Id,
        class_id: jss1Id,
        subject_id: engSubjectId,
        action: 'submit',
        entries: [{ enrollment_id: student1Enrollment1Id, ca1: 12, ca2: 12, exam: 60 }],
      },
    });
    assert.equal(unauthEng.status, 403);

    // Assigned teacher saves DRAFT Math scores -> Student CANNOT see draft scores yet
    const draftSave = await httpReq('/api/portal/results/save', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherAssignedToken}` },
      body: {
        session_id: session1Id,
        term_id: term1Id,
        class_id: jss1Id,
        subject_id: mathSubjectId,
        action: 'draft',
        entries: [
          { enrollment_id: student1Enrollment1Id, ca1: 14, ca2: 13, exam: 60 }, // 87
          { enrollment_id: student2Enrollment1Id, ca1: 10, ca2: 10, exam: 45 }, // 65
        ],
      },
    });
    assert.equal(draftSave.status, 200);

    const studentDraftDash = await httpReq('/api/portal/student/dashboard', {
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    assert.equal(studentDraftDash.status, 200);
    assert.equal((studentDraftDash.json.publishedResults as unknown[]).length, 0);

    // Teacher submits -> STILL hidden from student/parent until Principal publishes
    const submitSave = await httpReq('/api/portal/results/save', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherAssignedToken}` },
      body: {
        session_id: session1Id,
        term_id: term1Id,
        class_id: jss1Id,
        subject_id: mathSubjectId,
        action: 'submit',
        entries: [
          { enrollment_id: student1Enrollment1Id, ca1: 14, ca2: 13, exam: 60 },
          { enrollment_id: student2Enrollment1Id, ca1: 10, ca2: 10, exam: 45 },
        ],
      },
    });
    assert.equal(submitSave.status, 200);

    // Teacher CANNOT approve/publish their own results
    const teacherApproveAttempt = await httpReq('/api/portal/results/review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherAssignedToken}` },
      body: { term_id: term1Id, class_id: jss1Id, subject_id: mathSubjectId, decision: 'publish' },
    });
    assert.equal(teacherApproveAttempt.status, 403);

    // Principal approves then publishes
    const approveRes = await httpReq('/api/portal/results/review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${principalToken}` },
      body: { term_id: term1Id, class_id: jss1Id, subject_id: mathSubjectId, decision: 'approve' },
    });
    assert.equal(approveRes.status, 200);

    const publishRes = await httpReq('/api/portal/results/review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${principalToken}` },
      body: { term_id: term1Id, class_id: jss1Id, subject_id: mathSubjectId, decision: 'publish' },
    });
    assert.equal(publishRes.status, 200);

    // Student 1 sees ONLY their own published result (87), never Student 2's (65)
    const st1Dash = await httpReq('/api/portal/student/dashboard', {
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    assert.equal(st1Dash.status, 200);
    const st1Results = st1Dash.json.publishedResults as Array<Record<string, unknown>>;
    assert.equal(st1Results.length, 1);
    assert.equal(st1Results[0].total, 87);

    const st2Dash = await httpReq('/api/portal/student/dashboard', {
      headers: { Authorization: `Bearer ${student2Token}` },
    });
    const st2Results = st2Dash.json.publishedResults as Array<Record<string, unknown>>;
    assert.equal(st2Results.length, 1);
    assert.equal(st2Results[0].total, 65);

    // Student cannot call admin/teacher/principal endpoints
    const studentAdminTry = await httpReq('/api/portal/students', {
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    assert.equal(studentAdminTry.status, 403);

    // Parent sees ONLY linked child (Amina) and NOT unlinked Ibrahim
    const parDash = await httpReq('/api/portal/parent/dashboard', {
      headers: { Authorization: `Bearer ${parentToken}` },
    });
    assert.equal(parDash.status, 200);
    const children = parDash.json.children as Array<Record<string, unknown>>;
    assert.equal(children.length, 1);
    assert.equal((children[0].profile as Record<string, unknown>).full_name, 'Amina Bello');
  });

  test('5. Audited post-publication score override, Principal remark, Fees, Attendance & Student Promotion history', async () => {
    // Retrieve result_id from Admin score sheet
    const sheetRes = await httpReq(
      `/api/portal/results/sheet?session_id=${session1Id}&term_id=${term1Id}&class_id=${jss1Id}&subject_id=${mathSubjectId}`,
      { headers: { Authorization: `Bearer ${superAdminToken}` } }
    );
    assert.equal(sheetRes.status, 200);
    const aminaRow = (sheetRes.json.rows as Array<Record<string, unknown>>).find(
      (r) => r.enrollment_id === student1Enrollment1Id
    );
    assert.ok(aminaRow?.result_id);
    student1MathResultId = String(aminaRow.result_id);

    // Teacher CANNOT override published scores
    const teacherOverride = await httpReq('/api/portal/results/override', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherAssignedToken}` },
      body: { result_id: student1MathResultId, ca1: 15, ca2: 15, exam: 65, reason: 'Attempt by teacher' },
    });
    assert.equal(teacherOverride.status, 403);

    // Admin overrides with audit reason
    const adminOverride = await httpReq('/api/portal/results/override', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        result_id: student1MathResultId,
        ca1: 15,
        ca2: 14,
        exam: 62,
        reason: 'Examination script re-addition verified by Principal',
      },
    });
    assert.equal(adminOverride.status, 200);
    assert.equal(adminOverride.json.total, 91);

    // Principal records term remark
    const remarkRes = await httpReq('/api/portal/term-reports', {
      method: 'POST',
      headers: { Authorization: `Bearer ${principalToken}` },
      body: {
        enrollment_id: student1Enrollment1Id,
        term_id: term1Id,
        principal_remark: 'Outstanding academic performance.',
        promotion_recommendation: 'Promoted to JSS2',
      },
    });
    assert.equal(remarkRes.status, 200);

    // Fee category creation + partial payment updates visible to Parent
    const feeCatRes = await httpReq('/api/portal/fees/categories', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        name: 'First Term Tuition',
        amount: 45000,
        class_id: jss1Id,
        session_id: session1Id,
      },
    });
    assert.equal(feeCatRes.status, 201);

    const feesList = await httpReq(`/api/portal/fees?session_id=${session1Id}`, {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    const aminaFee = (feesList.json.studentFees as Array<Record<string, unknown>>).find(
      (f) => f.enrollment_id === student1Enrollment1Id
    );
    assert.ok(aminaFee);
    const feePayRes = await httpReq(`/api/portal/fees/student/${aminaFee.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: { amount_paid: 25000 },
    });
    assert.equal(feePayRes.status, 200);
    assert.equal(feePayRes.json.status, 'partial');

    const parAfter = await httpReq('/api/portal/parent/dashboard', {
      headers: { Authorization: `Bearer ${parentToken}` },
    });
    const parChild = (parAfter.json.children as Array<Record<string, unknown>>)[0];
    const parFees = parChild.fees as Array<Record<string, unknown>>;
    assert.equal(parFees.length, 1);
    assert.equal(parFees[0].status, 'partial');
    assert.equal(parFees[0].amount_paid, 25000);

    // Create next session (2027/2028) and promote Amina to JSS2 while preserving JSS1 history
    const newSess = await httpReq('/api/portal/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: { name: '2027/2028', start_date: '2027-09-14', end_date: '2028-07-20' },
    });
    assert.equal(newSess.status, 201);
    session2Id = String(newSess.json.id);

    const promoteRes = await httpReq(`/api/portal/students/${student1ProfileId}/promote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        target_session_id: session2Id,
        target_class_id: jss2Id,
        outcome: 'promoted',
      },
    });
    assert.equal(promoteRes.status, 201);

    const stAfterPromote = await httpReq('/api/portal/student/dashboard', {
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    const enrollments = stAfterPromote.json.enrollments as Array<Record<string, unknown>>;
    assert.equal(enrollments.length, 2);
    const resultsAfterPromote = stAfterPromote.json.publishedResults as Array<Record<string, unknown>>;
    assert.equal(resultsAfterPromote.length, 1);
    assert.equal(resultsAfterPromote[0].total, 91);
  });

  test('6. Password change, token revocation on logout & audit log trail', async () => {
    // Student changes password and verifies old token works for logout then new password works
    const chPw = await httpReq('/api/auth/change-password', {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Token}` },
      body: { current_password: 'StudentPass1!', new_password: 'NewStudentPass99!' },
    });
    assert.equal(chPw.status, 200);

    const logoutRes = await httpReq('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    assert.equal(logoutRes.status, 200);

    const revokedCheck = await httpReq('/api/auth/me', {
      headers: { Authorization: `Bearer ${student1Token}` },
    });
    assert.equal(revokedCheck.status, 401);

    const relogin = await httpReq('/api/auth/login', {
      method: 'POST',
      body: { identifier: student1RegNo, password: 'NewStudentPass99!' },
    });
    assert.equal(relogin.status, 200);

    // Verify audit logs captured override & promotions
    const logsRes = await httpReq('/api/portal/audit-logs?q=POST_PUBLICATION_OVERRIDE', {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    assert.equal(logsRes.status, 200);
    assert.equal((logsRes.json.logs as unknown[]).length >= 1, true);
  });
});
