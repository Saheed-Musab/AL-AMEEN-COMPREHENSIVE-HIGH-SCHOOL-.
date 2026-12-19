import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'al-ameen-remediation-'));
const testDbPath = path.join(tmpDir, 'test.db');

// Isolate test environment from live Supabase & private env settings BEFORE importing server modules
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
const { db, consumeSqliteRateLimit, initDatabase } = await import('../server/db.ts');
const { buildEnquiryEmailPayload, getPrivateEnquiryRecipient } = await import('../server/enquiryEmail.ts');
const {
  HttpError,
  MAX_DIRECT_JSON_IMAGE_BYTES,
  MAX_IMAGE_BYTES,
  validateImageBuffer,
  validateImagePayload,
} = await import('../server/media.ts');
const { consumeDistributedRateLimit } = await import('../server/rateLimit.ts');
const { SqliteStore } = await import('../server/store/sqliteStore.ts');
const {
  NEW_LAB_FACILITY_GALLERY_ITEMS,
  enrichFacilitiesContent,
  mergeGalleryCatalog,
} = await import('../server/schoolMedia.ts');
const {
  escapePostgrestLike,
  timingSafeEqualStrings,
  validateGradingScales,
  validatePublicEnquiryPayload,
  validateSubjectInput,
} = await import('../server/validation.ts');

const PNG_1X1_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const JPEG_VALID_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const WEBP_VALID_BUFFER = Buffer.from('524946461800000057454250565038200c0000003001009d012a010001000200', 'hex');

const createdUploadFiles: string[] = [];

let server: http.Server;
let baseUrl = '';
let store: InstanceType<typeof SqliteStore>;
let superAdminToken = '';
let regularAdminToken = '';
let teacherToken = '';

async function httpJson(
  urlPath: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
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
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json };
}

before(async () => {
  initDatabase();
  store = new SqliteStore();
  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  assert(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const filePath of createdUploadFiles) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe('Al-Ameen Production Readiness Remediation Tests', () => {
  test('1. Timing-safe comparison & Super Admin bootstrap concurrency + passcode enforcement', async () => {
    assert.equal(timingSafeEqualStrings('SecretPass123!', 'SecretPass123!'), true);
    assert.equal(timingSafeEqualStrings('SecretPass123!', 'SecretPass123?'), false);
    assert.equal(timingSafeEqualStrings('short', 'much-longer-string'), false);

    process.env.ADMIN_BOOTSTRAP_PASSCODE = 'AlAmeen-Bootstrap-Test-2026';
    try {
      const statusBefore = await store.getAuthStatus();
      assert.equal(statusBefore.needsAdminSetup, true);
      assert.equal(statusBefore.requiresBootstrapPasscode, true);
      assert.equal(statusBefore.mode, 'sqlite');

      await assert.rejects(
        () =>
          store.bootstrapAdmin({
            full_name: 'Wrong Passcode Admin',
            email: 'wrongpass@alameen.test',
            password: 'StrongPassword123!',
            bootstrap_passcode: 'invalid-passcode',
          }),
        (err: unknown) => err instanceof HttpError && err.status === 403
      );

      // Simultaneous concurrent bootstrap attempts: strictly ONE must succeed
      const attempts = Array.from({ length: 5 }, (_, idx) =>
        store.bootstrapAdmin({
          full_name: `Super Admin ${idx}`,
          email: `super${idx}@alameen.test`,
          phone: '08012345678',
          password: 'StrongPassword123!',
          bootstrap_passcode: 'AlAmeen-Bootstrap-Test-2026',
        })
      );
      const settled = await Promise.allSettled(attempts);
      const successes = settled.filter((r) => r.status === 'fulfilled');
      const failures = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

      assert.equal(successes.length, 1, 'Exactly one concurrent bootstrap call must succeed');
      assert.equal(failures.length, 4, 'All competing concurrent bootstrap calls must fail');
      for (const fail of failures) {
        assert(fail.reason instanceof HttpError && fail.reason.status === 403);
      }

      const winner = (successes[0] as PromiseFulfilledResult<{ token: string; user: { role: string } }>).value;
      assert.equal(winner.user.role, 'super_admin');
      superAdminToken = winner.token;

      // Subsequent HTTP bootstrap attempt must return 403
      const secondHttp = await httpJson('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: {
          full_name: 'Second Admin',
          email: 'second@alameen.test',
          password: 'StrongPassword123!',
          bootstrap_passcode: 'AlAmeen-Bootstrap-Test-2026',
        },
      });
      assert.equal(secondHttp.status, 403);
    } finally {
      delete process.env.ADMIN_BOOTSTRAP_PASSCODE;
    }
  });

  test('2. RBAC privilege boundaries: admin cannot create, modify, or promote admin/super_admin', async () => {
    // Super Admin creates a regular admin, a principal, and an active teacher
    const createAdminRes = await httpJson('/api/portal/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        full_name: 'School Admin User',
        email: 'admin1@alameen.test',
        phone: '08022223333',
        role: 'admin',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(createAdminRes.status, 201);
    const adminUserId = String(createAdminRes.json.id);

    const createTeacherRes = await httpJson('/api/portal/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: {
        full_name: 'Teacher One',
        email: 'teacher1@alameen.test',
        phone: '08044445555',
        role: 'teacher',
        password: 'TeacherPassword123!',
      },
    });
    assert.equal(createTeacherRes.status, 201);
    const teacherId = String(createTeacherRes.json.id);

    const adminLogin = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin1@alameen.test', password: 'AdminPassword123!' },
    });
    assert.equal(adminLogin.status, 200);
    regularAdminToken = String(adminLogin.json.token);

    const teacherLogin = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'teacher1@alameen.test', password: 'TeacherPassword123!' },
    });
    assert.equal(teacherLogin.status, 200);
    teacherToken = String(teacherLogin.json.token);

    // Ordinary admin CANNOT create another admin
    const adminCreatesAdmin = await httpJson('/api/portal/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: {
        full_name: 'Escalated Admin',
        email: 'admin2@alameen.test',
        role: 'admin',
        password: 'AdminPassword123!',
      },
    });
    assert.equal(adminCreatesAdmin.status, 403);

    // Ordinary admin CANNOT promote a teacher to admin
    const adminPromotesTeacher = await httpJson(`/api/portal/users/${teacherId}/role`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { role: 'admin' },
    });
    assert.equal(adminPromotesTeacher.status, 403);

    // Ordinary admin CAN promote a teacher to principal
    const adminPromotesPrincipal = await httpJson(`/api/portal/users/${teacherId}/role`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { role: 'principal' },
    });
    assert.equal(adminPromotesPrincipal.status, 200);

    // Restore teacher role via super_admin for later upload tests
    const restoreTeacher = await httpJson(`/api/portal/users/${teacherId}/role`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${superAdminToken}` },
      body: { role: 'teacher' },
    });
    assert.equal(restoreTeacher.status, 200);

    // Ordinary admin CANNOT suspend super_admin or another admin
    const superAdminRow = db.prepare("SELECT id FROM users WHERE role = 'super_admin' LIMIT 1").get() as { id: string };
    const suspendSuper = await httpJson(`/api/portal/users/${superAdminRow.id}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { status: 'suspended' },
    });
    assert.equal(suspendSuper.status, 403);

    const suspendSelfAdmin = await httpJson(`/api/portal/users/${adminUserId}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { status: 'suspended' },
    });
    assert.equal(suspendSelfAdmin.status, 403);
  });

  test('3. Enquiry strict allowlist, honeypot trap, WhatsApp empty phone & no anon fallback', async () => {
    const webOk = validatePublicEnquiryPayload({
      parent_name: 'Mrs. Adebayo',
      phone: '09150669306',
      class_of_interest: 'JSS1',
      message: 'Kindly share JSS1 resumption requirements.',
      channel: 'web',
      website: '',
    });
    assert.equal(webOk.phone, '09150669306');
    assert.equal(webOk.channel, 'web');

    const whatsappOk = validatePublicEnquiryPayload({
      parent_name: 'Mr. Yusuf',
      phone: '',
      class_of_interest: 'SS1',
      message: 'WhatsApp admission enquiry for SS1 Science.',
      channel: 'whatsapp',
    });
    assert.equal(whatsappOk.phone, 'Not provided');
    assert.equal(whatsappOk.channel, 'whatsapp');

    assert.throws(
      () =>
        validatePublicEnquiryPayload({
          parent_name: 'Spam Bot',
          phone: '08011112222',
          class_of_interest: 'JSS1',
          message: 'Buy cheap links now.',
          website: 'https://spam.example',
        }),
      (err: unknown) => err instanceof HttpError && err.status === 400
    );

    assert.throws(
      () =>
        validatePublicEnquiryPayload({
          parent_name: 'Attacker',
          phone: '08011112222',
          class_of_interest: 'JSS1',
          message: 'Attempt to set status directly.',
          status: 'enrolled',
        }),
      (err: unknown) => err instanceof HttpError && err.status === 400
    );

    // Ensure SupabaseStore.createPublicEnquiry has zero anon/public fallback
    const supabaseStoreSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/store/supabaseStore.ts'), 'utf8');
    const createEnqStart = supabaseStoreSrc.indexOf('async createPublicEnquiry(');
    const createEnqEnd = supabaseStoreSrc.indexOf('async getAuthStatus(');
    assert(createEnqStart > 0 && createEnqEnd > createEnqStart);
    const createEnqBody = supabaseStoreSrc.slice(createEnqStart, createEnqEnd);
    assert.equal(createEnqBody.includes('getSupabasePublic'), false);
    assert.equal(createEnqBody.includes('anon'), true); // comment says "never anonymous public fallback"
    assert.equal(/getSupabasePublic\s*\(/.test(createEnqBody), false);
  });

  test('4. Distributed rate limiting: SQLite concurrency, window reset, Express 429 & RPC fail-open', async () => {
    const scope = 'test_unit_rl';
    const id1 = `user-${Date.now()}`;

    const r1 = await consumeDistributedRateLimit({ scope, identifier: id1, limit: 3, windowSeconds: 60, mode: 'sqlite' });
    const r2 = await consumeDistributedRateLimit({ scope, identifier: id1, limit: 3, windowSeconds: 60, mode: 'sqlite' });
    const r3 = await consumeDistributedRateLimit({ scope, identifier: id1, limit: 3, windowSeconds: 60, mode: 'sqlite' });
    const r4 = await consumeDistributedRateLimit({ scope, identifier: id1, limit: 3, windowSeconds: 60, mode: 'sqlite' });

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 2);
    assert.equal(r3.allowed, true);
    assert.equal(r3.remaining, 0);
    assert.equal(r4.allowed, false);
    assert(r4.retryAfterSeconds >= 1);

    // Window expiry reset check
    const expiryKey = `expiry-test-${Date.now()}`;
    const t0 = 1_700_000_000_000;
    const beforeExpiry = consumeSqliteRateLimit(expiryKey, 1, 10, t0);
    const blockedInWindow = consumeSqliteRateLimit(expiryKey, 1, 10, t0 + 2_000);
    const afterExpiry = consumeSqliteRateLimit(expiryKey, 1, 10, t0 + 11_000);
    assert.equal(beforeExpiry.allowed, true);
    assert.equal(blockedInWindow.allowed, false);
    assert.equal(afterExpiry.allowed, true);

    // Concurrent burst accuracy
    const burstId = `burst-${Date.now()}`;
    const burstResults = await Promise.all(
      Array.from({ length: 8 }, () =>
        consumeDistributedRateLimit({ scope: 'burst_scope', identifier: burstId, limit: 5, windowSeconds: 60, mode: 'sqlite' })
      )
    );
    assert.equal(burstResults.filter((r) => r.allowed).length, 5);
    assert.equal(burstResults.filter((r) => !r.allowed).length, 3);

    // Express endpoint HTTP 429 + Retry-After header after 8 enquiries from same IP
    const ipHeader = { 'X-Forwarded-For': '203.0.113.55' };
    for (let i = 0; i < 8; i++) {
      const okRes = await httpJson('/api/public/enquiries', {
        method: 'POST',
        headers: ipHeader,
        body: {
          parent_name: `Parent ${i}`,
          phone: '08090001111',
          class_of_interest: 'JSS1',
          message: 'Enquiry for admission schedule and requirements.',
          channel: 'web',
        },
      });
      assert.equal(okRes.status, 201);
      assert.equal(okRes.headers.get('x-ratelimit-limit'), '8');
    }
    const blockedRes = await httpJson('/api/public/enquiries', {
      method: 'POST',
      headers: ipHeader,
      body: {
        parent_name: 'Parent 9',
        phone: '08090001111',
        class_of_interest: 'JSS1',
        message: 'Ninth request should trigger 429 rate limit.',
        channel: 'web',
      },
    });
    assert.equal(blockedRes.status, 429);
    assert(Number(blockedRes.headers.get('retry-after')) >= 1);

    // Simulated missing RPC / Supabase error fails open cleanly without crashing
    const fallbackRes = await consumeDistributedRateLimit({
      scope: 'rpc_fail_open',
      identifier: 'ip-1',
      limit: 5,
      windowSeconds: 60,
      mode: 'supabase',
    });
    assert.equal(fallbackRes.allowed, true);
  });

  test('5. Subject validation & PostgREST LIKE wildcards escaping', async () => {
    assert.equal(escapePostgrestLike('100%_test\\name'), '100\\%\\_test\\\\name');

    const validSub = validateSubjectInput('csc-1', 'Computer Studies / ICT');
    assert.equal(validSub.code, 'CSC-1');
    assert.equal(validSub.name, 'Computer Studies / ICT');

    const validParenSub = validateSubjectInput('irs-1', 'Islamic Studies (IRS)');
    assert.equal(validParenSub.name, 'Islamic Studies (IRS)');

    for (const badName of ['Math%100', 'English_1', 'Bio\\Chem', 'Art,Science', 'Geo*1', 'His.ory', 'Chem;1']) {
      assert.throws(
        () => validateSubjectInput('BAD1', badName),
        (err: unknown) => err instanceof HttpError && err.status === 400
      );
    }

    const created = await httpJson('/api/portal/subjects', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { code: 'CSC1', name: 'Robotics & Coding' },
    });
    assert.equal(created.status, 201);

    const updatedSub = await httpJson(`/api/portal/subjects/${created.json.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { name: 'Robotics & Coding (Lab)' },
    });
    assert.equal(updatedSub.status, 200);

    const dupCode = await httpJson('/api/portal/subjects', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { code: 'csc1', name: 'Robotics Two' },
    });
    assert.equal(dupCode.status, 409);

    const wildCreate = await httpJson('/api/portal/subjects', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { code: 'WLD1', name: 'Subject%Name' },
    });
    assert.equal(wildCreate.status, 400);
  });

  test('6. Grading scales validation & atomic replacement without data loss on error', async () => {
    const beforeScales = db.prepare('SELECT grade, min_score, max_score FROM grading_scales ORDER BY sort_order ASC').all();
    assert(beforeScales.length >= 1);

    // Overlapping ranges rejected
    assert.throws(
      () =>
        validateGradingScales([
          { grade: 'A1', min_score: 70, max_score: 100, remark: 'Excellent' },
          { grade: 'B2', min_score: 60, max_score: 70, remark: 'Very Good' },
        ]),
      (err: unknown) => err instanceof HttpError && err.status === 400
    );

    // Inverted bounds rejected
    assert.throws(
      () => validateGradingScales([{ grade: 'A1', min_score: 80, max_score: 70, remark: 'Bad' }]),
      (err: unknown) => err instanceof HttpError && err.status === 400
    );

    // Non-integers & duplicates rejected
    assert.throws(
      () => validateGradingScales([{ grade: 'A1', min_score: 70.5, max_score: 100, remark: 'Decimal' }]),
      (err: unknown) => err instanceof HttpError && err.status === 400
    );

    // Failed HTTP update must preserve existing rows completely
    const badUpdate = await httpJson('/api/portal/grading-scales', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: {
        scales: [
          { grade: 'A', min_score: 75, max_score: 100, remark: 'Distinction' },
          { grade: 'B', min_score: 50, max_score: 75, remark: 'Overlap' },
        ],
      },
    });
    assert.equal(badUpdate.status, 400);
    const afterFailedScales = db.prepare('SELECT grade, min_score, max_score FROM grading_scales ORDER BY sort_order ASC').all();
    assert.deepEqual(afterFailedScales, beforeScales);

    // Valid atomic replacement succeeds
    const goodUpdate = await httpJson('/api/portal/grading-scales', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: {
        scales: [
          { grade: 'A', min_score: 70, max_score: 100, remark: 'Distinction' },
          { grade: 'B', min_score: 50, max_score: 69, remark: 'Credit' },
          { grade: 'F', min_score: 0, max_score: 49, remark: 'Fail' },
        ],
      },
    });
    assert.equal(goodUpdate.status, 200);
    const updatedRows = db.prepare('SELECT grade FROM grading_scales ORDER BY sort_order ASC').all() as Array<{ grade: string }>;
    assert.deepEqual(
      updatedRows.map((r) => r.grade),
      ['A', 'B', 'F']
    );
  });

  test('7. Image magic-byte validation, size caps & signed/direct upload authorization', async () => {
    assert(validateImageBuffer(JPEG_VALID_BUFFER, 'image/jpeg') !== null);
    assert(validateImageBuffer(PNG_1X1_BUFFER, 'image/png') !== null);
    assert(validateImageBuffer(WEBP_VALID_BUFFER, 'image/webp') !== null);

    // Spoofed HTML masquerading as JPEG must fail
    const spoofedHtml = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');
    assert.equal(validateImageBuffer(spoofedHtml, 'image/jpeg'), null);
    assert.equal(
      validateImagePayload(`data:image/jpeg;base64,${spoofedHtml.toString('base64')}`),
      null
    );

    // PNG bytes declared as JPEG must fail
    assert.equal(
      validateImagePayload(`data:image/jpeg;base64,${PNG_1X1_BUFFER.toString('base64')}`),
      null
    );

    // Valid PNG data URL accepted
    const validPngDataUrl = `data:image/png;base64,${PNG_1X1_BUFFER.toString('base64')}`;
    assert(validateImagePayload(validPngDataUrl, MAX_DIRECT_JSON_IMAGE_BYTES) !== null);

    // Oversized buffer rejected
    const tooBig = Buffer.concat([JPEG_VALID_BUFFER, Buffer.alloc(MAX_IMAGE_BYTES)]);
    assert.equal(validateImageBuffer(tooBig, 'image/jpeg'), null);

    // Teacher blocked from uploading public school media
    const teacherInitPublic = await httpJson('/api/portal/upload-image/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherToken}` },
      body: { mime_type: 'image/png', size_bytes: PNG_1X1_BUFFER.length, scope: 'public' },
    });
    assert.equal(teacherInitPublic.status, 403);

    // Teacher allowed for student scope within size limit
    const teacherInitStudent = await httpJson('/api/portal/upload-image/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherToken}` },
      body: { mime_type: 'image/png', size_bytes: PNG_1X1_BUFFER.length, scope: 'student' },
    });
    assert.equal(teacherInitStudent.status, 200);
    assert.equal(teacherInitStudent.json.mode, 'direct');

    // Oversized init rejected
    const adminOversizedInit = await httpJson('/api/portal/upload-image/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { mime_type: 'image/jpeg', size_bytes: MAX_IMAGE_BYTES + 1, scope: 'public' },
    });
    assert.equal(adminOversizedInit.status, 400);

    // Direct upload succeeds & stored file is tracked for cleanup
    const uploadRes = await httpJson('/api/portal/upload-image', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: { data_url: validPngDataUrl, scope: 'public' },
    });
    assert.equal(uploadRes.status, 201);
    const filename = String(uploadRes.json.filename);
    createdUploadFiles.push(path.resolve(process.cwd(), 'data', 'uploads', 'public', filename));
  });

  test('8. Realtime SSE retired (410), polling /version increments & no private email fallback', async () => {
    const streamRes = await httpJson('/api/public/stream');
    assert.equal(streamRes.status, 410);

    const v1 = await httpJson('/api/public/version');
    assert.equal(v1.status, 200);
    assert.equal(v1.headers.get('cache-control'), 'no-store');
    assert.equal(typeof v1.json.version, 'string');

    // Mutate announcement and verify /api/public/version changes
    const annRes = await httpJson('/api/portal/announcements', {
      method: 'POST',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: {
        title: 'Midterm Resumption Notice',
        summary: 'All students resume promptly on Monday.',
        body: 'Morning assembly begins at 7:45 AM.',
        category: 'General',
        audience: 'public',
        status: 'published',
      },
    });
    assert.equal(annRes.status, 201);

    const v2 = await httpJson('/api/public/version');
    assert.equal(v2.status, 200);
    assert.notEqual(v2.json.version, v1.json.version);

    // Private enquiry email is strictly env-driven with no hardcoded fallback
    delete process.env.SCHOOL_ENQUIRY_EMAIL;
    assert.equal(getPrivateEnquiryRecipient(), '');
    const emptyPayload = buildEnquiryEmailPayload({
      id: 'enq-1',
      parent_name: 'Parent',
      phone: '08000000000',
      class_of_interest: 'JSS1',
      message: 'Test',
      channel: 'web',
    });
    assert.deepEqual(emptyPayload.to, []);
  });

  test('9. Lab & facility integration preserves existing 11 gallery photos & loads all 8 new photos cleanly', async () => {
    const pub = await httpJson('/api/public/bootstrap');
    assert.equal(pub.status, 200);
    const gallery = pub.json.gallery as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(gallery));
    assert.equal(gallery.length, 19);

    for (const item of NEW_LAB_FACILITY_GALLERY_ITEMS) {
      const found = gallery.find((g) => g.id === item.id);
      assert.ok(found, `Expected gallery item ${item.id} to be present`);
      const diskPath = path.resolve(process.cwd(), 'public', String(found.image_url).replace(/^\/+/, ''));
      assert.ok(fs.existsSync(diskPath), `Expected image file on disk: ${diskPath}`);
    }

    const content = pub.json.content as Record<string, unknown>;
    assert.equal(content.dismissed_gallery_ids, undefined);
    const facilities = content.facilities as Array<Record<string, unknown>>;
    const sciLab = facilities.find((f) => f.id === 'fac-science');
    assert.ok(sciLab);
    assert.equal(sciLab.category, 'Science Laboratory');
    assert.ok(String(sciLab.image_url).includes('09d3b10d'));

    // Non-destructive enrichment helper leaves already-customized facilities intact
    const customFacilities = [
      { id: 'fac-custom', title: 'Library', description: 'Books', image_url: '/assets/x.jpg', category: 'School Library' },
    ];
    assert.deepEqual(enrichFacilitiesContent(customFacilities), customFacilities);

    // mergeGalleryCatalog respects dismissed canonical IDs
    const merged = mergeGalleryCatalog(
      [{ id: 'existing-1', title: 'Existing', description: 'D', category: 'Administrative Block', image_url: '/assets/e.jpg', is_featured: 1 }],
      ['gal-sci-magazine-spread-39']
    );
    assert.equal(merged.some((g) => g.id === 'gal-sci-magazine-spread-39'), false);
    assert.equal(merged.length, 8);
  });

  test('10. Admin can edit gallery caption/category/image, update facilities, and non-admins are blocked', async () => {
    const blockedPatch = await httpJson('/api/portal/gallery/gal-sci-chem-titration-girls', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${teacherToken}` },
      body: { title: 'Hacked Title' },
    });
    assert.equal(blockedPatch.status, 403);

    const editRes = await httpJson('/api/portal/gallery/gal-sci-chem-titration-girls', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: {
        title: 'Chemistry Titration Practical — Updated Caption',
        category: 'Science Laboratory',
        description: 'Senior Secondary chemistry titration session.',
        is_featured: true,
      },
    });
    assert.equal(editRes.status, 200);

    const afterEdit = await httpJson('/api/public/bootstrap');
    const editedItem = (afterEdit.json.gallery as Array<Record<string, unknown>>).find(
      (g) => g.id === 'gal-sci-chem-titration-girls'
    );
    assert.equal(editedItem?.title, 'Chemistry Titration Practical — Updated Caption');

    // Deleting a canonical item persists as dismissed across re-initialization
    const delRes = await httpJson('/api/portal/gallery/gal-sci-magazine-spread-39', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
    });
    assert.equal(delRes.status, 200);
    initDatabase();
    const afterDelete = await httpJson('/api/public/bootstrap');
    const afterGallery = afterDelete.json.gallery as Array<Record<string, unknown>>;
    assert.equal(afterGallery.some((g) => g.id === 'gal-sci-magazine-spread-39'), false);
    assert.equal(afterGallery.length, 18);

    // Updating facilities content persists categories and items cleanly
    const currentFacilities = ((afterDelete.json.content as Record<string, unknown>).facilities || []) as Array<
      Record<string, unknown>
    >;
    const updatedFacilities = [
      ...currentFacilities,
      {
        id: 'fac-library-new',
        title: 'School Reference Library',
        description: 'Study room for student reading.',
        image_url: '',
        category: 'School Library',
      },
    ];
    const facPutRes = await httpJson('/api/portal/website-content/facilities', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
      body: updatedFacilities,
    });
    assert.equal(facPutRes.status, 200);

    const afterFac = await httpJson('/api/public/bootstrap');
    const facList = ((afterFac.json.content as Record<string, unknown>).facilities || []) as Array<
      Record<string, unknown>
    >;
    assert.ok(facList.some((f) => f.id === 'fac-library-new' && f.category === 'School Library'));
  });

  test('11. Production bootstrap passcode enforcement, bounded rate limiting & Migration 005/006 guards', async () => {
    const { hashRateLimitBucketKey } = await import('../server/rateLimit.ts');
    const prevNodeEnv = process.env.NODE_ENV;
    const prevPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ADMIN_BOOTSTRAP_PASSCODE;

      const prodStatus = await store.getAuthStatus();
      assert.equal(prodStatus.requiresBootstrapPasscode, true);

      await assert.rejects(
        () =>
          store.bootstrapAdmin({
            full_name: 'Unprotected Production Admin',
            email: 'nopass.prod@alameen.test',
            password: 'StrongPassword123!',
          }),
        (err: unknown) => err instanceof HttpError && err.status === 503
      );
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevPasscode === undefined) delete process.env.ADMIN_BOOTSTRAP_PASSCODE;
      else process.env.ADMIN_BOOTSTRAP_PASSCODE = prevPasscode;
    }

    // Bucket keys are fixed-length 64-char hex digests with zero PII
    const rawIp = '198.51.100.42';
    const bucketKey = hashRateLimitBucketKey('auth_login', rawIp);
    assert.match(bucketKey, /^[a-f0-9]{64}$/);
    assert.equal(bucketKey.includes(rawIp), false);

    // Supabase RPC fallback STILL enforces configured limits rather than silently disabling protection
    const fallbackScope = `rpc_fallback_enforced_${Date.now()}`;
    const f1 = await consumeDistributedRateLimit({
      scope: fallbackScope,
      identifier: '198.51.100.99',
      limit: 2,
      windowSeconds: 60,
      mode: 'supabase',
    });
    const f2 = await consumeDistributedRateLimit({
      scope: fallbackScope,
      identifier: '198.51.100.99',
      limit: 2,
      windowSeconds: 60,
      mode: 'supabase',
    });
    const f3 = await consumeDistributedRateLimit({
      scope: fallbackScope,
      identifier: '198.51.100.99',
      limit: 2,
      windowSeconds: 60,
      mode: 'supabase',
    });
    assert.equal(f1.allowed, true);
    assert.equal(f2.allowed, true);
    assert.equal(f3.allowed, false);
    assert(f3.retryAfterSeconds >= 1);

    // Migration 005 & 006 static SQL guard verification
    const mig005 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/005_admission_enquiry_security.sql'),
      'utf8'
    );
    assert.match(mig005, /GRANT USAGE ON SCHEMA public TO service_role;/);
    assert.match(mig005, /GRANT SELECT, INSERT, UPDATE ON public\.admission_enquiries TO service_role;/);
    assert.equal(/GRANT ALL ON public\.admission_enquiries TO service_role/i.test(mig005), false);

    const mig006 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/006_distributed_security_and_atomic_rpcs.sql'),
      'utf8'
    );
    assert.match(mig006, /FROM auth\.users u/);
    assert.match(mig006, /v_lock\.status IS DISTINCT FROM 'in_progress'/);
    assert.match(mig006, /v_auth_email IS DISTINCT FROM/);
    assert.match(mig006, /v_existing_role IS DISTINCT FROM 'student'::public\.user_role/);
    assert.match(mig006, /v_existing_status IS DISTINCT FROM 'pending'::public\.account_status/);
    assert.match(mig006, /p_limit < 1 OR p_limit > 1000/);
    assert.match(mig006, /p_window_seconds < 1 OR p_window_seconds > 86400/);
    assert.match(mig006, /claim_token_hash TEXT/);
    assert.match(mig006, /p_claim_token TEXT/);
    assert.match(mig006, /v_provided_hash := encode\(digest\(trim\(p_claim_token\), 'sha256'\), 'hex'\)/);
  });

  test('12. Bootstrap claim-token ownership, expiry, invalid/superseded tokens & safe release', async () => {
    const mig006Content = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/006_distributed_security_and_atomic_rpcs.sql'),
      'utf8'
    );
    assert.match(mig006Content, /claim_super_admin_bootstrap\(p_lease_seconds INTEGER DEFAULT 120\)\s+RETURNS TEXT/);
    assert.match(mig006Content, /complete_super_admin_bootstrap\(\s*p_user_id UUID,\s*p_email TEXT,\s*p_full_name TEXT,\s*p_claim_token TEXT/);
    assert.match(mig006Content, /release_super_admin_bootstrap\(\s*p_claim_token TEXT/);
    assert.match(mig006Content, /IF v_lock\.claim_token_hash IS DISTINCT FROM v_provided_hash THEN/);
    assert.match(mig006Content, /v_lease_secs := GREATEST\(10, COALESCE\(p_lease_seconds, 120\)\);/);
    assert.match(mig006Content, /v_lock\.claimed_at < NOW\(\) - make_interval\(secs => v_lease_secs\)/);

    // Verify all 5 CREATE OR REPLACE FUNCTION definitions match REVOKE/GRANT signatures verbatim
    const expectedSignatures: Array<{ name: string; types: string }> = [
      { name: 'claim_super_admin_bootstrap', types: 'INTEGER' },
      { name: 'complete_super_admin_bootstrap', types: 'UUID, TEXT, TEXT, TEXT, TEXT, INTEGER' },
      { name: 'release_super_admin_bootstrap', types: 'TEXT, INTEGER' },
      { name: 'consume_rate_limit', types: 'TEXT, INTEGER, INTEGER' },
      { name: 'replace_grading_scales', types: 'JSONB' },
    ];
    for (const { name, types } of expectedSignatures) {
      const defRegex = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(([\\s\\S]*?)\\)\\s*RETURNS`, 'i');
      const defMatch = defRegex.exec(mig006Content);
      assert.ok(defMatch, `Missing function definition for public.${name}`);
      const rawArgs = defMatch[1].trim();
      const parsedTypes = rawArgs
        ? rawArgs
            .split(',')
            .map((part) => part.trim().split(/\s+/)[1]?.toUpperCase() || '')
            .join(', ')
        : '';
      assert.equal(parsedTypes, types, `Definition signature mismatch for public.${name}`);

      const revokeLine = `REVOKE ALL ON FUNCTION public.${name}(${types}) FROM PUBLIC, anon, authenticated;`;
      const grantLine = `GRANT EXECUTE ON FUNCTION public.${name}(${types}) TO service_role;`;
      assert.ok(mig006Content.includes(revokeLine), `Missing exact REVOKE for public.${name}(${types})`);
      assert.ok(mig006Content.includes(grantLine), `Missing exact GRANT for public.${name}(${types})`);
    }
    // Ensure no broad grants to PUBLIC, anon, or authenticated exist in Migration 006
    assert.equal(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+[\s\S]*?\s+TO\s+(PUBLIC|anon|authenticated)\b/i.test(mig006Content),
      false
    );
  });

  test('13. Post-bootstrap auth flow, HttpOnly cookie session persistence, CSRF & protected routes', async () => {
    // 1. Bootstrap already completed: /api/auth/status reports completed and is non-cacheable
    const statusRes = await httpJson('/api/auth/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.needsAdminSetup, false);
    assert.equal(statusRes.json.bootstrapCompleted, true);
    assert.match(statusRes.headers.get('cache-control') || '', /no-store/i);

    // Repeating bootstrap returns 403 with structured completion details
    process.env.ADMIN_BOOTSTRAP_PASSCODE = 'AlAmeen-Bootstrap-Test-2026';
    try {
      const repeatRes = await httpJson('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: {
          full_name: 'Duplicate Admin',
          email: 'dup@alameen.test',
          password: 'StrongPassword123!',
          bootstrap_passcode: 'AlAmeen-Bootstrap-Test-2026',
        },
      });
      assert.equal(repeatRes.status, 403);
      assert.equal(repeatRes.json.error, 'Initial administrator has already been configured.');
      const details = repeatRes.json.details as Record<string, unknown>;
      assert.equal(details?.code, 'BOOTSTRAP_ALREADY_COMPLETED');
      assert.equal(details?.bootstrapCompleted, true);
    } finally {
      delete process.env.ADMIN_BOOTSTRAP_PASSCODE;
    }

    // 2. Unauthenticated visitors cannot access protected admin routes
    const unauthMe = await httpJson('/api/auth/me');
    assert.equal(unauthMe.status, 401);
    const unauthOverview = await httpJson('/api/portal/admin/overview');
    assert.equal(unauthOverview.status, 401);

    // 3. Invalid password returns clear 401 error
    const badLogin = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'super0@alameen.test', password: 'WrongPassword!' },
    });
    assert.equal(badLogin.status, 401);
    assert.match(String(badLogin.json.error || ''), /invalid/i);

    // Find the winning Super Admin email from test 1
    let winnerEmail = '';
    for (let idx = 0; idx < 5; idx++) {
      const candidate = `super${idx}@alameen.test`;
      const probe = await httpJson('/api/auth/login', {
        method: 'POST',
        body: { identifier: candidate, password: 'StrongPassword123!' },
      });
      if (probe.status === 200) {
        winnerEmail = candidate;
        break;
      }
    }
    assert.ok(winnerEmail, 'Expected one winning Super Admin account from Test 1');

    // 4. Existing Super Admin signs in and receives HttpOnly session cookie
    const loginRes = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: winnerEmail, password: 'StrongPassword123!' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal((loginRes.json.user as Record<string, unknown>).role, 'super_admin');
    const setCookieHeader = loginRes.headers.get('set-cookie') || '';
    assert.match(setCookieHeader, /al_ameen_session=/);
    assert.match(setCookieHeader, /HttpOnly/i);
    const cookiePair = setCookieHeader.split(';')[0];

    // 5. Session persists across page refresh via cookie-only /api/auth/me (no Bearer header)
    const meRes = await httpJson('/api/auth/me', {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meRes.status, 200);
    assert.equal((meRes.json.user as Record<string, unknown>).role, 'super_admin');
    assert.equal((meRes.json.user as Record<string, unknown>).email, winnerEmail);
    assert.match(meRes.headers.get('cache-control') || '', /no-store/i);

    // 6. Administrator dashboard loads successfully using persisted cookie
    const adminOverview = await httpJson('/api/portal/admin/overview', {
      headers: { Cookie: cookiePair },
    });
    assert.equal(adminOverview.status, 200);
    assert.ok(adminOverview.json.metrics);

    // 7. Cookie-authenticated mutating request without Origin or X-Requested-With is blocked (CSRF)
    const csrfBlocked = await httpJson('/api/portal/notifications/mark-read', {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(csrfBlocked.status, 403);

    // Cookie-authenticated mutating request WITH X-Requested-With succeeds
    const csrfAllowed = await httpJson('/api/portal/notifications/mark-read', {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.equal(csrfAllowed.status, 200);

    // 8. Logout revokes token AND clears HttpOnly cookie
    const logoutRes = await httpJson('/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get('set-cookie') || '', /Max-Age=0/i);

    const afterLogoutMe = await httpJson('/api/auth/me', {
      headers: { Cookie: cookiePair },
    });
    assert.equal(afterLogoutMe.status, 401);

    // 9. Frontend auth flow guarantees: no localStorage/sessionStorage token storage & clean setup exit
    const apiSource = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/api.ts'), 'utf8');
    assert.equal(/\b(localStorage|sessionStorage)\s*\./.test(apiSource), false);
    const portalAuthSource = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/PortalAuth.tsx'), 'utf8');
    assert.match(portalAuthSource, /isBootstrapAlreadyCompletedError/);
    assert.match(portalAuthSource, /Already configured\? Sign In to Portal/);
    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    assert.match(appSource, /\/api\/auth\/me/);
    assert.match(appSource, /setUnauthorizedHandler/);
    assert.match(appSource, /isPortalPathname/);
  });

  test('14. Serverless entrypoint (api/index.ts), HTTPS cookie attributes, Origin CSRF check, and expired-cookie logout clearing', async () => {
    const { default: serverlessApp } = await import('../api/index.ts');
    const srv = http.createServer(serverlessApp);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const addr = srv.address() as AddressInfo;
    const base = `http://127.0.0.1:${addr.port}`;

    const reqJson = async (
      route: string,
      opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {}
    ) => {
      const headers: Record<string, string> = { ...(opts.headers || {}) };
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(`${base}${route}`, {
        method: opts.method || 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = { raw: text };
      }
      return { status: res.status, headers: res.headers, json };
    };

    try {
      // Status endpoint through api/index.ts
      const statusRes = await reqJson('/api/auth/status');
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.json.bootstrapCompleted, true);
      assert.equal(statusRes.json.needsAdminSetup, false);
      assert.match(statusRes.headers.get('cache-control') || '', /no-store/i);

      // Re-bootstrap blocked through api/index.ts
      const dupBootstrap = await reqJson('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: {
          full_name: 'Duplicate Admin',
          email: 'dup-serverless@alameen.test',
          password: 'StrongPassword123!',
          bootstrap_passcode: process.env.ADMIN_BOOTSTRAP_PASSCODE,
        },
      });
      assert.equal(dupBootstrap.status, 403);
      assert.equal((dupBootstrap.json.details as Record<string, unknown>)?.code, 'BOOTSTRAP_ALREADY_COMPLETED');

      // Find winning Super Admin from Test 1
      let winnerEmail = '';
      for (let idx = 0; idx < 5; idx++) {
        const candidate = `super${idx}@alameen.test`;
        const probe = await reqJson('/api/auth/login', {
          method: 'POST',
          headers: { 'X-Forwarded-Proto': 'https' },
          body: { identifier: candidate, password: 'StrongPassword123!' },
        });
        if (probe.status === 200) {
          winnerEmail = candidate;
          const httpsCookie = probe.headers.get('set-cookie') || '';
          assert.match(httpsCookie, /al_ameen_session=/);
          assert.match(httpsCookie, /Path=\//i);
          assert.match(httpsCookie, /HttpOnly/i);
          assert.match(httpsCookie, /Max-Age=43200/i);
          assert.match(httpsCookie, /Secure/i);
          assert.match(httpsCookie, /SameSite=None/i);
          assert.match(httpsCookie, /Partitioned/i);

          const cookiePair = httpsCookie.split(';')[0];

          // Session restore through api/index.ts
          const meRes = await reqJson('/api/auth/me', {
            headers: { Cookie: cookiePair, 'X-Forwarded-Proto': 'https' },
          });
          assert.equal(meRes.status, 200);
          assert.equal((meRes.json.user as Record<string, unknown>).email, winnerEmail);

          // Cross-origin Origin header without X-Requested-With is blocked
          const crossOrigin = await reqJson('/api/portal/notifications/mark-read', {
            method: 'POST',
            headers: {
              Cookie: cookiePair,
              Origin: 'https://evil.example.com',
              'X-Forwarded-Host': 'alameen.vercel.app',
              'X-Forwarded-Proto': 'https',
            },
          });
          assert.equal(crossOrigin.status, 403);

          // Same-origin Origin matching X-Forwarded-Host is allowed
          const sameOrigin = await reqJson('/api/portal/notifications/mark-read', {
            method: 'POST',
            headers: {
              Cookie: cookiePair,
              Origin: 'https://alameen.vercel.app',
              'X-Forwarded-Host': 'alameen.vercel.app',
              'X-Forwarded-Proto': 'https',
            },
          });
          assert.equal(sameOrigin.status, 200);

          // Logout through api/index.ts clears HTTPS cookie with matching Secure/SameSite/Partitioned attrs
          const logoutRes = await reqJson('/api/auth/logout', {
            method: 'POST',
            headers: {
              Cookie: cookiePair,
              'X-Requested-With': 'XMLHttpRequest',
              'X-Forwarded-Proto': 'https',
            },
          });
          assert.equal(logoutRes.status, 200);
          const clearCookie = logoutRes.headers.get('set-cookie') || '';
          assert.match(clearCookie, /Max-Age=0/i);
          assert.match(clearCookie, /Secure/i);
          assert.match(clearCookie, /SameSite=None/i);
          assert.match(clearCookie, /Partitioned/i);
          break;
        }
      }
      assert.ok(winnerEmail, 'Expected Super Admin login via api/index.ts');

      // Expired/invalid cookie on logout returns 401 and still clears cookie
      const staleLogout = await reqJson('/api/auth/logout', {
        method: 'POST',
        headers: {
          Cookie: 'al_ameen_session=invalid.expired.token',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Forwarded-Proto': 'https',
        },
      });
      assert.equal(staleLogout.status, 401);
      assert.match(staleLogout.headers.get('set-cookie') || '', /Max-Age=0/i);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  test('15. Universal email support: Gmail, Outlook, Yahoo, custom domains, normalization & security checks', async () => {
    const { isValidEmailAddress, normalizeEmail } = await import('../server/validation.ts');

    // Normalization helper checks
    assert.equal(normalizeEmail('  User.Name+tag@Gmail.COM  '), 'user.name+tag@gmail.com');
    assert.equal(normalizeEmail(null), '');

    // Provider-agnostic valid emails
    for (const validEmail of [
      'educator@gmail.com',
      'user.name+portal@gmail.com',
      'first_last@outlook.com',
      'parent.member@yahoo.com',
      'family@icloud.com',
      'director@my-business.example.org',
      'owner@mail.school.academy',
    ]) {
      assert.equal(isValidEmailAddress(validEmail), true, `Expected valid email: ${validEmail}`);
    }

    // Invalid email syntax rejected
    for (const badEmail of [
      '',
      '@',
      '@gmail.com',
      'user@',
      'user@localhost',
      'a..b@gmail.com',
      '.leading@yahoo.com',
      'trailing.@outlook.com',
      'has space@gmail.com',
      'double@@gmail.com',
      'bad@-domain.com',
      'bad@domain.c',
    ]) {
      assert.equal(isValidEmailAddress(badEmail), false, `Expected invalid email: ${badEmail}`);
    }

    // Log in as winning Super Admin from Test 1
    let adminToken = '';
    for (let idx = 0; idx < 5; idx++) {
      const probe = await httpJson('/api/auth/login', {
        method: 'POST',
        body: { identifier: `super${idx}@alameen.test`, password: 'StrongPassword123!' },
      });
      if (probe.status === 200 && typeof probe.json.token === 'string') {
        adminToken = probe.json.token;
        break;
      }
    }
    assert.ok(adminToken, 'Expected winning Super Admin token');

    // Create active accounts across Gmail, Outlook, Yahoo, and a custom business domain
    const providers = [
      { name: 'Gmail Teacher', raw: '  AlAmeen.Teacher+1@Gmail.COM  ', normalized: 'alameen.teacher+1@gmail.com', role: 'teacher' },
      { name: 'Outlook Staff', raw: '  Staff_User@Outlook.COM ', normalized: 'staff_user@outlook.com', role: 'teacher' },
      { name: 'Yahoo Parent', raw: 'Parent.User@YAHOO.com', normalized: 'parent.user@yahoo.com', role: 'parent' },
      { name: 'Custom Principal', raw: 'Principal@alameen-partners.org', normalized: 'principal@alameen-partners.org', role: 'principal' },
    ];

    for (const acct of providers) {
      const created = await httpJson('/api/portal/users', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          full_name: acct.name,
          email: acct.raw,
          phone: '08012345678',
          role: acct.role,
          password: 'ValidPassword123!',
        },
      });
      assert.equal(created.status, 201, `Failed creating ${acct.name}`);

      // Sign in with mixed case + whitespace succeeds
      const loginOk = await httpJson('/api/auth/login', {
        method: 'POST',
        body: { identifier: `  ${acct.normalized.toUpperCase()}  `, password: 'ValidPassword123!' },
      });
      assert.equal(loginOk.status, 200, `Failed login for ${acct.normalized}`);
      assert.equal((loginOk.json.user as Record<string, unknown>).email, acct.normalized);
    }

    // Invalid email format rejected with 400 on login and teacher registration
    for (const invalid of ['bad@', '@gmail.com', 'user@nodot', 'space email@yahoo.com']) {
      const badLogin = await httpJson('/api/auth/login', {
        method: 'POST',
        body: { identifier: invalid, password: 'ValidPassword123!' },
      });
      assert.equal(badLogin.status, 400, `Expected 400 for invalid login email: ${invalid}`);

      const badReg = await httpJson('/api/auth/teacher-register', {
        method: 'POST',
        body: {
          full_name: 'Invalid Email User',
          email: invalid,
          phone: '08012345678',
          password: 'ValidPassword123!',
        },
      });
      assert.equal(badReg.status, 400, `Expected 400 for invalid registration email: ${invalid}`);
    }

    // Unknown valid email rejected with 401 (no auto-registration)
    const unknownLogin = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'nobody.here@icloud.com', password: 'ValidPassword123!' },
    });
    assert.equal(unknownLogin.status, 401);
    const autoCreated = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get('nobody.here@icloud.com');
    assert.equal(autoCreated, undefined);

    // Incorrect password rejected with 401
    const wrongPass = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'alameen.teacher+1@gmail.com', password: 'WrongPassword999!' },
    });
    assert.equal(wrongPass.status, 401);

    // Pending teacher account rejected with 403
    const pendingReg = await httpJson('/api/auth/teacher-register', {
      method: 'POST',
      body: {
        full_name: 'Pending Gmail Teacher',
        email: 'Pending.Teacher@Gmail.com',
        phone: '08098765432',
        password: 'ValidPassword123!',
      },
    });
    assert.equal(pendingReg.status, 201);
    const pendingLogin = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'pending.teacher@gmail.com', password: 'ValidPassword123!' },
    });
    assert.equal(pendingLogin.status, 403);

    // Suspended account rejected with 403
    db.prepare('UPDATE users SET status = ? WHERE LOWER(email) = ?').run('suspended', 'staff_user@outlook.com');
    const suspendedLogin = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'staff_user@outlook.com', password: 'ValidPassword123!' },
    });
    assert.equal(suspendedLogin.status, 403);

    // Confirm UI uses "Email Address" with provider-neutral placeholder (no "Official Email" or school domain hint)
    const portalAuthSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/PortalAuth.tsx'), 'utf8');
    assert.equal(portalAuthSrc.includes('Official Email'), false);
    assert.equal(portalAuthSrc.includes('alameenoyo.edu.ng'), false);
    assert.match(portalAuthSrc, />Email Address</);
  });

  test('16. Migration 007 forward-only bootstrap RPC reconciliation safety & app RPC parity', async () => {
    const mig007 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/007_reconcile_bootstrap_rpc_signatures.sql'),
      'utf8'
    );

    // Transactional & idempotent schema reconciliation
    assert.match(mig007, /^BEGIN;/m);
    assert.match(mig007, /^COMMIT;/m);
    assert.match(mig007, /ADD COLUMN IF NOT EXISTS claim_token_hash TEXT;/);
    assert.match(mig007, /ENABLE ROW LEVEL SECURITY;/);
    assert.match(mig007, /REVOKE ALL ON public\.system_bootstrap_lock FROM PUBLIC, anon, authenticated;/);
    assert.match(mig007, /GRANT ALL ON public\.system_bootstrap_lock TO service_role;/);

    // Dependency guard before dropping old/incompatible signatures, never using CASCADE
    assert.match(mig007, /FROM pg_depend d/);
    assert.match(mig007, /d\.refclassid = 'pg_proc'::regclass/);
    assert.match(mig007, /pg_describe_object\(d\.classid, d\.objid, d\.objsubid\)/);
    assert.match(mig007, /to_regprocedure\('public\.claim_super_admin_bootstrap\(integer\)'\)/);
    assert.match(mig007, /v_old_claim, v_old_complete, v_old_release/);
    assert.match(mig007, /DROP FUNCTION IF EXISTS public\.claim_super_admin_bootstrap\(INTEGER\);/);
    assert.match(mig007, /DROP FUNCTION IF EXISTS public\.complete_super_admin_bootstrap\(UUID, TEXT, TEXT, TEXT\);/);
    assert.match(mig007, /DROP FUNCTION IF EXISTS public\.release_super_admin_bootstrap\(\);/);
    assert.equal(/DROP\s+FUNCTION[\s\S]{0,120}CASCADE/i.test(mig007), false);

    const activeSql = mig007
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');

    // Verify 42P13 return-type replacement ordering: DROP before CREATE OR REPLACE ... RETURNS TEXT
    const depCheckIdx = activeSql.indexOf('v_old_claim, v_old_complete, v_old_release');
    const dropClaimIdx = activeSql.indexOf('DROP FUNCTION IF EXISTS public.claim_super_admin_bootstrap(INTEGER);');
    const createClaimIdx = activeSql.indexOf('CREATE OR REPLACE FUNCTION public.claim_super_admin_bootstrap(p_lease_seconds INTEGER DEFAULT 120)');
    assert.ok(depCheckIdx > -1 && dropClaimIdx > depCheckIdx, 'pg_depend check must precede DROP of claim_super_admin_bootstrap');
    assert.ok(createClaimIdx > dropClaimIdx, 'DROP of claim_super_admin_bootstrap must precede CREATE OR REPLACE ... RETURNS TEXT');
    assert.match(activeSql, /claim_super_admin_bootstrap\(p_lease_seconds INTEGER DEFAULT 120\)\s+RETURNS TEXT/);
    assert.match(mig007, /pg_get_function_result\(p\.oid\) AS return_type/);

    // Rollback block also drops claim_super_admin_bootstrap(INTEGER) before recreating old return type
    assert.match(mig007, /--\s+DROP FUNCTION IF EXISTS public\.claim_super_admin_bootstrap\(INTEGER\);/);

    // Fail-closed lease expiry check (missing claimed_at treated as expired)
    assert.equal((activeSql.match(/IF v_lock\.claimed_at IS NULL OR v_lock\.claimed_at </g) || []).length, 2);

    // Dynamic pgcrypto schema resolution with strict empty search_path
    assert.match(activeSql, /FROM pg_extension e/);
    assert.match(activeSql, /WHERE e\.extname = 'pgcrypto'/);
    assert.match(activeSql, /format\('%I\.gen_random_bytes\(32\)', v_pgcrypto_schema\)/);
    assert.match(activeSql, /format\('%I\.digest', v_pgcrypto_schema\)/);
    assert.equal((activeSql.match(/SET search_path = ''/g) || []).length, 3);
    assert.equal(activeSql.includes('public.profiles%%ROWTYPE;'), true);

    // Single-overload invariant check across all 5 RPC names
    assert.match(activeSql, /IF v_count <> 1 THEN/);
    assert.match(mig007, /p\.prosecdef AS security_definer/);
    assert.match(mig007, /p\.proconfig AS function_config/);

    // Verify all 3 EXECUTE format($fn$...$fn$, ...) blocks have balanced placeholder counts
    const formatBlocks = [...activeSql.matchAll(/EXECUTE format\(\$fn\$([\s\S]*?)\$fn\$,\s*([^;]+)\);/g)];
    assert.equal(formatBlocks.length, 3);
    for (const [, body, argList] of formatBlocks) {
      const args = argList.split(',').map((s) => s.trim()).filter(Boolean);
      const unescapedPlaceholders = (body.replace(/%%/g, '').match(/%s/g) || []).length;
      assert.equal(unescapedPlaceholders, args.length, `format() placeholder mismatch for args: ${argList}`);
    }

    // Exact REVOKE, GRANT, and OWNER statements for all 5 canonical signatures
    const canonicalSigs = [
      'public.claim_super_admin_bootstrap(INTEGER)',
      'public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER)',
      'public.release_super_admin_bootstrap(TEXT, INTEGER)',
      'public.consume_rate_limit(TEXT, INTEGER, INTEGER)',
      'public.replace_grading_scales(JSONB)',
    ];
    for (const sig of canonicalSigs) {
      assert.ok(activeSql.includes(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, anon, authenticated;`), `Missing REVOKE for ${sig}`);
      assert.ok(activeSql.includes(`GRANT EXECUTE ON FUNCTION ${sig} TO service_role;`), `Missing GRANT for ${sig}`);
      assert.ok(activeSql.includes(`ALTER FUNCTION ${sig} OWNER TO postgres;`), `Missing OWNER TO postgres for ${sig}`);
    }

    // Zero broad grants to PUBLIC, anon, or authenticated
    assert.equal(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+[\s\S]*?\s+TO\s+(PUBLIC|anon|authenticated)\b/i.test(activeSql),
      false
    );

    // PostgREST schema cache reload & rollback guidance present
    assert.match(activeSql, /NOTIFY pgrst, 'reload schema';/);
    assert.match(mig007, /ROLLBACK STRATEGY/);
    assert.match(mig007, /PRE-APPLICATION BACKUP/);

    // Parity check with SupabaseStore and rateLimit RPC invocations
    const supaStoreSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/store/supabaseStore.ts'), 'utf8');
    assert.match(supaStoreSrc, /rpc\('claim_super_admin_bootstrap',\s*\{\s*p_lease_seconds:\s*120/);
    assert.match(supaStoreSrc, /rpc\('complete_super_admin_bootstrap',\s*\{[\s\S]*?p_claim_token:/);
    assert.match(supaStoreSrc, /rpc\('release_super_admin_bootstrap',\s*\{\s*p_claim_token:/);
    assert.match(supaStoreSrc, /rpc\('replace_grading_scales',\s*\{\s*p_scales:/);
    const rateLimitSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/rateLimit.ts'), 'utf8');
    assert.match(rateLimitSrc, /rpc\('consume_rate_limit',\s*\{\s*p_bucket_key:/);
  });
});



