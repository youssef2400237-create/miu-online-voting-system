import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { adminLimiter } from '../middleware/rateLimit.js';
import * as c from '../controllers/adminController.js';
import { imageUpload } from '../services/uploadService.js';
import { uploadImage } from '../controllers/uploadController.js';
import {
  adminCreateUserBody,
  adminUpdateUserBody,
  adminUsersQuery,
  auditQuery,
  clubBody,
  clubIdParam,
  clubUpdateBody,
  clubUserParams,
  competitionIdParam,
  createCompetitionBody,
  createEventBody,
  eventIdParam,
  facultyBody,
  facultyUpdateBody,
  idParam,
  managerAssignBody,
  settingsBody,
  updateCompetitionBody,
  updateEventBody,
  uploadKindParam,
  userIdParam
} from '../validators/content.js';

const r = Router();
r.use(authenticate, requireAdmin, adminLimiter);

r.get('/dashboard', c.dashboard);

r.get('/users', validate({ query: adminUsersQuery }), c.listUsers);
r.post('/users', validate({ body: adminCreateUserBody }), c.createUser);
r.get('/users/:userId', validate({ params: userIdParam }), c.getUser);
r.patch('/users/:userId', validate({ params: userIdParam, body: adminUpdateUserBody }), c.updateUser);
r.delete('/users/:userId', validate({ params: userIdParam }), c.removeUser);

r.get('/faculties', c.listFaculties);
r.post('/faculties', validate({ body: facultyBody }), c.createFaculty);
r.patch('/faculties/:id', validate({ params: idParam, body: facultyUpdateBody }), c.updateFaculty);
r.delete('/faculties/:id', validate({ params: idParam }), c.deleteFaculty);

r.get('/clubs', c.listClubs);
r.post('/clubs', validate({ body: clubBody }), c.createClub);
r.patch('/clubs/:clubId', validate({ params: clubIdParam, body: clubUpdateBody }), c.updateClub);
r.put('/clubs/:clubId/managers/:userId', validate({ params: clubUserParams, body: managerAssignBody }), c.assignManager);
r.delete('/clubs/:clubId/managers/:userId', validate({ params: clubUserParams }), c.revokeManager);

const eventsQuery = z.object({
  type: z.enum(['university', 'club']).optional(),
  status: z.enum(['draft', 'published', 'cancelled', 'closed', 'results_published']).optional(),
  clubId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().max(60).optional()
});
r.get('/events', validate({ query: eventsQuery }), c.listEvents);
r.post('/events', validate({ body: createEventBody }), c.createEvent);
r.get('/events/:eventId', validate({ params: eventIdParam }), c.getEvent);
r.patch('/events/:eventId', validate({ params: eventIdParam, body: updateEventBody }), c.updateEvent);
r.delete('/events/:eventId', validate({ params: eventIdParam }), c.deleteEvent);
r.post('/events/:eventId/publish', validate({ params: eventIdParam }), c.publishEvent);
r.post('/events/:eventId/cancel', validate({ params: eventIdParam }), c.cancelEvent);
r.post('/events/:eventId/close', validate({ params: eventIdParam }), c.closeEvent);
r.post('/events/:eventId/publish-results', validate({ params: eventIdParam }), c.publishEventResults);
r.post('/events/:eventId/withhold-results', validate({ params: eventIdParam }), c.withholdEventResults);

r.get('/competitions', c.listCompetitions);
r.post('/competitions', validate({ body: createCompetitionBody }), c.createCompetition);
r.get('/competitions/:competitionId', validate({ params: competitionIdParam }), c.getCompetition);
r.patch('/competitions/:competitionId', validate({ params: competitionIdParam, body: updateCompetitionBody }), c.updateCompetition);
r.delete('/competitions/:competitionId', validate({ params: competitionIdParam }), c.deleteCompetition);
r.post('/competitions/:competitionId/publish', validate({ params: competitionIdParam }), c.publishCompetition);
r.post('/competitions/:competitionId/cancel', validate({ params: competitionIdParam }), c.cancelCompetition);
r.post('/competitions/:competitionId/close', validate({ params: competitionIdParam }), c.closeCompetition);
r.post('/competitions/:competitionId/publish-results', validate({ params: competitionIdParam }), c.publishCompetitionResults);
r.post('/competitions/:competitionId/withhold-results', validate({ params: competitionIdParam }), c.withholdCompetitionResults);

r.get('/settings', c.getSettings);
r.patch('/settings', validate({ body: settingsBody }), c.updateSettings);

r.get('/audit-logs', validate({ query: auditQuery }), c.auditLogs);
r.get('/audit-logs/verify', c.auditVerify);

r.post('/uploads/:kind', validate({ params: uploadKindParam }), imageUpload, uploadImage);

export default r;
