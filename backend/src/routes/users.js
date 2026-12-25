import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import * as c from '../controllers/userController.js';
import { imageUpload } from '../services/uploadService.js';
import { updateProfileBody } from '../validators/content.js';

const r = Router();
r.use(authenticate);
r.get('/me', c.getMe);
r.patch('/me', validate({ body: updateProfileBody }), c.patchMe);
r.post('/me/avatar', imageUpload, c.uploadAvatar);
r.get('/me/clubs', c.myClubs);

export default r;
