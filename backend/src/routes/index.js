import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/response.js';
import { pingDatabase } from '../config/db.js';
import { listFaculties } from '../services/adminService.js';
import adminRoutes from './admin.js';
import authRoutes from './auth.js';
import clubRoutes from './clubs.js';
import competitionRoutes from './competitions.js';
import eventRoutes from './events.js';
import managerRoutes from './manager.js';
import resultRoutes from './results.js';
import userRoutes from './users.js';

const api = Router();

api.get('/health', asyncHandler(async (_req, res) => {
  await pingDatabase();
  ok(res, { status: 'ok' });
}));

// Public (registration form needs it before sign-in). Active faculties only.
api.get('/faculties', asyncHandler(async (_req, res) => ok(res, await listFaculties())));

api.use('/auth', authRoutes);
api.use('/users', userRoutes);
api.use('/clubs', clubRoutes);
api.use('/events', eventRoutes);
api.use('/results', resultRoutes);
api.use('/competitions', competitionRoutes);
api.use('/manager', managerRoutes);
api.use('/admin', adminRoutes);

export default api;
