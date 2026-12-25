import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { otpRequestLimiter, voteLimiter } from '../middleware/rateLimit.js';
import * as c from '../controllers/eventController.js';
import { castVoteBody, eventIdParam, listEventsQuery, votingVerificationBody } from '../validators/content.js';

const r = Router();
r.use(authenticate);
r.get('/university', validate({ query: listEventsQuery }), c.listUniversity);
r.get('/clubs', validate({ query: listEventsQuery }), c.listClub);
r.get('/:eventId', validate({ params: eventIdParam }), c.get);
r.post('/:eventId/voting-verification', voteLimiter, otpRequestLimiter, validate({ params: eventIdParam, body: votingVerificationBody }), c.votingVerification);
r.post('/:eventId/votes', voteLimiter, validate({ params: eventIdParam, body: castVoteBody }), c.vote);

export default r;
