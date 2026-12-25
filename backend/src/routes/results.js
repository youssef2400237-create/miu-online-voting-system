import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import * as c from '../controllers/resultController.js';
import { eventIdParam } from '../validators/content.js';

const r = Router();
r.use(authenticate);
r.get('/university', c.university);
r.get('/clubs', c.clubs);
r.get('/competitions', c.competitions);
r.get('/:eventId', validate({ params: eventIdParam }), c.get);

export default r;
