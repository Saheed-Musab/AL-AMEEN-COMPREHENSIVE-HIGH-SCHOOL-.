import { Router } from 'express';
import type { AuthenticatedRequest } from '../auth.ts';
import { createDistributedRateLimit } from '../rateLimit.ts';
import { getStore, handleRouteError, requireStoreAuth } from '../store/index.ts';

export const authRouter = Router();

const bootstrapRateLimit = createDistributedRateLimit({
  scope: 'auth_bootstrap_admin',
  limit: 10,
  windowSeconds: 60,
  message: 'Too many administrator setup attempts. Please wait a minute and try again.',
});

const loginRateLimit = createDistributedRateLimit({
  scope: 'auth_login',
  limit: 25,
  windowSeconds: 60,
  message: 'Too many login attempts. Please wait a minute and try again.',
});

const teacherRegisterRateLimit = createDistributedRateLimit({
  scope: 'auth_teacher_register',
  limit: 15,
  windowSeconds: 60,
  message: 'Too many registration requests. Please wait a minute and try again.',
});

authRouter.get('/status', async (_req, res) => {
  try {
    const status = await getStore().getAuthStatus();
    res.json(status);
  } catch (err) {
    handleRouteError(res, err);
  }
});

authRouter.post('/bootstrap-admin', bootstrapRateLimit, async (req, res) => {
  try {
    const result = await getStore().bootstrapAdmin(req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

authRouter.post('/login', loginRateLimit, async (req, res) => {
  try {
    const { identifier, password } = req.body || {};
    const cleanId = typeof identifier === 'string' ? identifier.trim() : '';
    const rawPassword = typeof password === 'string' ? password : '';
    const result = await getStore().login(cleanId, rawPassword);
    res.json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

authRouter.post('/teacher-register', teacherRegisterRateLimit, async (req, res) => {
  try {
    const result = await getStore().registerTeacherRequest(req.body || {});
    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err);
  }
});

authRouter.post('/logout', requireStoreAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const token = (req.headers.authorization || '').slice(7).trim();
    await getStore().logout(token, req.tokenJti, req.tokenExp);
    res.json({ message: 'Signed out cleanly.' });
  } catch (err) {
    handleRouteError(res, err);
  }
});

authRouter.get('/me', requireStoreAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const user = req.user!;
    const extra = await getStore().getCurrentUserExtras(user);
    res.json({ user, ...extra });
  } catch (err) {
    handleRouteError(res, err);
  }
});

authRouter.post('/change-password', requireStoreAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { current_password, new_password } = req.body || {};
    await getStore().changePassword(
      req.user!,
      typeof current_password === 'string' ? current_password : '',
      typeof new_password === 'string' ? new_password : ''
    );
    res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    handleRouteError(res, err);
  }
});
