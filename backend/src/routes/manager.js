import { Router } from 'express';
import { authenticate, requireRoles } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { voteLimiter } from '../middleware/rateLimit.js';
import * as c from '../controllers/managerController.js';
import { imageUpload } from '../services/uploadService.js';
import { uploadImage } from '../controllers/uploadController.js';
import {
  clubIdParam,
  createEventBody,
  delegatedVoteBody,
  eventIdParam,
  managerEligibleQuery,
  updateEventBody,
  uploadKindParam
} from '../validators/content.js';
import { z } from 'zod';

const r = Router();
r.use(authenticate, requireRoles('club_manager'));

r.get('/clubs', c.myClubs);
r.get('/clubs/:clubId/stats', validate({ params: clubIdParam }), c.clubStats);
r.get('/clubs/:clubId/events', validate({ params: clubIdParam }), c.clubEvents);

r.post('/events', validate({ body: createEventBody }), c.createEvent);
r.get('/events/:eventId', validate({ params: eventIdParam }), c.getEvent);
r.patch('/events/:eventId', validate({ params: eventIdParam, body: updateEventBody }), c.updateEvent);
r.post('/events/:eventId/publish', validate({ params: eventIdParam }), c.publishEvent);
r.post('/events/:eventId/cancel', validate({ params: eventIdParam }), c.cancelEvent);
r.post('/events/:eventId/close', validate({ params: eventIdParam }), c.closeEvent);

r.get('/events/:eventId/eligible-voters', validate({ params: eventIdParam, query: z.object({ search: managerEligibleQuery.shape.search }) }), c.eligibleVoters);
r.post('/events/:eventId/delegated-votes', voteLimiter, validate({ params: eventIdParam, body: delegatedVoteBody }), c.delegatedVote);

r.post('/uploads/:kind', validate({ params: uploadKindParam }), imageUpload, uploadImage);

export default r;
