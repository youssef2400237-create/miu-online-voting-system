import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import * as c from '../controllers/clubController.js';
import { clubIdParam } from '../validators/content.js';

const r = Router();
r.use(authenticate);
r.get('/', c.list);
r.get('/:clubId', validate({ params: clubIdParam }), c.get);
r.post('/:clubId/subscribe', validate({ params: clubIdParam }), c.subscribeToClub);
r.delete('/:clubId/subscribe', validate({ params: clubIdParam }), c.unsubscribeFromClub);

export default r;
