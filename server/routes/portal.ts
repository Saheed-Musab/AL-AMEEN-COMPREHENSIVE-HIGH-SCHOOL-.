import { Router } from 'express';
import type { AuthenticatedRequest } from '../auth.ts';
import { getStore, handleRouteError, requireStoreAuth, requireStoreRoles } from '../store/index.ts';
import { schoolKnowledgeService, CATEGORY_LABELS } from '../knowledge/index.ts';
import { validateKnowledgeRecordPayload } from '../validation.ts';

export const portalRouter = Router();

// All portal endpoints require authentication
portalRouter.use(requireStoreAuth);

// --- IMAGE UPLOAD (2-step Signed Storage Upload + Direct Small Fallback) ---
portalRouter.post(
  '/upload-image/init',
  requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']),
  async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getStore().initUploadImage(req.user!, req.body || {});
      res.status(200).json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  }
);

portalRouter.post(
  '/upload-image/complete',
  requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']),
  async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getStore().completeUploadImage(req.user!, req.body || {});
      res.status(201).json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  }
);

portalRouter.post(
  '/upload-image',
  requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']),
  async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getStore().uploadImage(req.user!, req.body || {});
      res.status(201).json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  }
);

// Protected student photo delivery (raw image or refreshed signed URL)
portalRouter.get('/student-photo/:filename', async (req: AuthenticatedRequest, res) => {
  try {
    const store = getStore();
    if (req.query.format === 'signed-url' && store.getStudentPhotoSignedUrl) {
      const signed = await store.getStudentPhotoSignedUrl(req.user!, req.params.filename);
      res.setHeader('Cache-Control', 'no-store');
      res.json(signed);
      return;
    }
    const result = await store.getStudentPhoto(req.user!, req.params.filename);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(result.buffer);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- NOTIFICATIONS ---
portalRouter.get('/notifications', async (req: AuthenticatedRequest, res) => {
  try {
    const notifications = await getStore().getNotifications(req.user!);
    res.json({ notifications });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/notifications/mark-read', async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().markNotificationsRead(req.user!);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- SHARED ACADEMIC METADATA ---
portalRouter.get('/academics/meta', async (_req, res) => {
  try {
    const meta = await getStore().getAcademicsMeta();
    res.json(meta);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- ADMIN OVERVIEW ---
portalRouter.get('/admin/overview', requireStoreRoles(['super_admin', 'admin', 'principal']), async (_req, res) => {
  try {
    const overview = await getStore().getAdminOverview();
    res.json(overview);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- USER & TEACHER MANAGEMENT ---
portalRouter.get('/users', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req, res) => {
  try {
    const role = typeof req.query.role === 'string' ? req.query.role : '';
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const users = await getStore().listUsers({ role, status, q });
    res.json({ users });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/users', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createStaffUser(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/users/:id/status', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateUserStatus(req.user!, req.params.id, String(req.body?.status || ''));
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/users/:id/role', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateUserRole(req.user!, req.params.id, String(req.body?.role || ''));
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- PARENT-STUDENT LINKS ---
portalRouter.get('/parent-links', requireStoreRoles(['super_admin', 'admin', 'principal']), async (_req, res) => {
  try {
    const links = await getStore().listParentLinks();
    res.json({ links });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/parent-links', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createParentLink(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.delete('/parent-links/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().deleteParentLink(req.user!, req.params.id);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- TEACHER ASSIGNMENTS ---
portalRouter.get(
  '/teacher-assignments',
  requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']),
  async (req: AuthenticatedRequest, res) => {
    try {
      const assignments = await getStore().listTeacherAssignments(req.user!);
      res.json({ assignments });
    } catch (err) {
      handleRouteError(res, err);
    }
  }
);

portalRouter.post('/teacher-assignments', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createTeacherAssignment(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.delete('/teacher-assignments/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().deleteTeacherAssignment(req.user!, req.params.id);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- ACADEMIC SESSIONS & TERMS ---
portalRouter.post('/sessions', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createSession(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/sessions/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateSession(req.user!, req.params.id, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/terms/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateTerm(req.user!, req.params.id, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- SUBJECTS & CLASS-DEPARTMENT MAPPING ---
portalRouter.post('/subjects', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createSubject(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/subjects/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateSubject(req.user!, req.params.id, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/class-subjects/toggle', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().toggleClassSubject(req.user!, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- STUDENTS: PERMANENT PROFILE + SESSION ENROLLMENT + PROMOTION ---
portalRouter.get('/students', requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : '';
    const classId = typeof req.query.class_id === 'string' ? req.query.class_id : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const students = await getStore().listStudents(req.user!, { sessionId, classId, q });
    res.json({ students });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/students', requireStoreRoles(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createStudent(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/students/:id/promote', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().promoteStudent(req.user!, req.params.id, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- RESULTS ENTRY, SERVER-SIDE CALCULATION & APPROVAL WORKFLOW ---
portalRouter.get('/results/sheet', requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    const sessionId = String(req.query.session_id || '');
    const termId = String(req.query.term_id || '');
    const classId = String(req.query.class_id || '');
    const subjectId = String(req.query.subject_id || '');
    const rows = await getStore().getResultsSheet(req.user!, { sessionId, termId, classId, subjectId });
    res.json({ rows });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/results/save', requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().saveResults(req.user!, req.body || {});
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/results/bulk-csv', requireStoreRoles(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().bulkImportResultsCsv(req.user!, req.body || {});
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// Principal & Admin submission queue
portalRouter.get('/principal/submissions', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req, res) => {
  try {
    const termId = typeof req.query.term_id === 'string' ? req.query.term_id : '';
    const submissions = await getStore().getPrincipalSubmissions(termId);
    res.json({ submissions });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/results/review', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().reviewResults(req.user!, req.body || {});
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// Audited post-publication correction (Admin only)
portalRouter.post('/results/override', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().overrideResult(req.user!, req.body || {});
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// Term Remarks & Promotion Recommendations
portalRouter.post('/term-reports', requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().saveTermReport(req.user!, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- STUDENT PORTAL (Strictly own published results only) ---
portalRouter.get('/student/dashboard', requireStoreRoles(['student']), async (req: AuthenticatedRequest, res) => {
  try {
    const dashboard = await getStore().getStudentDashboard(req.user!);
    res.json(dashboard);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- PARENT PORTAL (Strictly linked children's published results, attendance & fees) ---
portalRouter.get('/parent/dashboard', requireStoreRoles(['parent']), async (req: AuthenticatedRequest, res) => {
  try {
    const dashboard = await getStore().getParentDashboard(req.user!);
    res.json(dashboard);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- ATTENDANCE ---
portalRouter.get('/attendance', requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    const sessionId = String(req.query.session_id || '');
    const termId = String(req.query.term_id || '');
    const classId = String(req.query.class_id || '');
    const date = String(req.query.date || new Date().toISOString().slice(0, 10));
    const result = await getStore().getAttendance(req.user!, { sessionId, termId, classId, date });
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/attendance', requireStoreRoles(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().saveAttendance(req.user!, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- SCHOOL FEES ---
portalRouter.get('/fees', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req, res) => {
  try {
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : '';
    const result = await getStore().getFees(sessionId);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/fees/categories', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createFeeCategory(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/fees/student/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().updateStudentFee(req.user!, req.params.id, req.body?.amount_paid);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- ANNOUNCEMENTS ---
portalRouter.get('/announcements', requireStoreRoles(['super_admin', 'admin', 'principal', 'teacher']), async (_req, res) => {
  try {
    const announcements = await getStore().listAllAnnouncements();
    res.json({ announcements });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/announcements', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().createAnnouncement(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/announcements/:id', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateAnnouncement(req.user!, req.params.id, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- GALLERY MANAGEMENT ---
portalRouter.post('/gallery', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await getStore().addGalleryImage(req.user!, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/gallery/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateGalleryImage(req.user!, req.params.id, req.body || {});
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.delete('/gallery/:id', requireStoreRoles(['super_admin', 'admin']), async (req, res) => {
  try {
    await getStore().deleteGalleryImage(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- WEBSITE CONTENT & GRADING SCALE SETTINGS ---
portalRouter.put('/website-content/:key', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateWebsiteContent(req.user!, req.params.key, req.body);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.put('/grading-scales', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    await getStore().updateGradingScales(req.user!, req.body?.scales);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- SKU AI KNOWLEDGE BASE MANAGEMENT ---
portalRouter.get('/knowledge-base', requireStoreRoles(['super_admin', 'admin']), async (_req: AuthenticatedRequest, res) => {
  try {
    const records = schoolKnowledgeService.listRecords();
    res.json({ records, categories: CATEGORY_LABELS });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/knowledge-base', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const validated = validateKnowledgeRecordPayload(req.body || {});
    const record = await schoolKnowledgeService.addOrUpdateRecord(
      validated as any,
      req.user!
    );
    res.status(201).json({ ok: true, record });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.post('/knowledge-base/:id/restore', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const restored = await schoolKnowledgeService.restoreRecord(req.params.id, req.user!);
    if (!restored) {
      res.status(404).json({ error: 'Knowledge record not found.' });
      return;
    }
    res.json({ ok: true, message: 'Record restored to verified status.' });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.delete('/knowledge-base/:id', requireStoreRoles(['super_admin', 'admin']), async (req: AuthenticatedRequest, res) => {
  try {
    const archived = await schoolKnowledgeService.archiveRecord(req.params.id, req.user!);
    if (!archived) {
      res.status(404).json({ error: 'Knowledge record not found.' });
      return;
    }
    res.json({ ok: true, message: 'Record archived successfully.' });
  } catch (err) {
    handleRouteError(res, err);
  }
});

// --- ADMISSION ENQUIRIES & AUDIT LOGS ---
portalRouter.get('/enquiries', requireStoreRoles(['super_admin', 'admin', 'principal']), async (_req, res) => {
  try {
    const enquiries = await getStore().listEnquiries();
    res.json({ enquiries });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.patch('/enquiries/:id', requireStoreRoles(['super_admin', 'admin']), async (req, res) => {
  try {
    await getStore().updateEnquiryStatus(req.params.id, String(req.body?.status || ''));
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err);
  }
});

portalRouter.get('/audit-logs', requireStoreRoles(['super_admin', 'admin', 'principal']), async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const logs = await getStore().listAuditLogs(q);
    res.json({ logs });
  } catch (err) {
    handleRouteError(res, err);
  }
});
