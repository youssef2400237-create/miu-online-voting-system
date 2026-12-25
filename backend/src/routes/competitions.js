import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { otpRequestLimiter, voteLimiter } from '../middleware/rateLimit.js';
import * as c from '../controllers/competitionController.js';
import { castCompetitionVoteBody, competitionIdParam, votingVerificationBody } from '../validators/content.js';

const r = Router();
r.use(authenticate);
r.get('/', c.list);
r.get('/:competitionId', validate({ params: competitionIdParam }), c.get);
r.post('/:competitionId/voting-verification', voteLimiter, otpRequestLimiter, validate({ params: competitionIdParam, body: votingVerificationBody }), c.votingVerification);
r.post('/:competitionId/votes', voteLimiter, validate({ params: competitionIdParam, body: castCompetitionVoteBody }), c.vote);

export default r;
