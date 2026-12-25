import { ok, created } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { forbidden } from '../utils/errors.js';
import { saveImage } from '../services/uploadService.js';

/** POST /admin/uploads/:kind and /manager/uploads/:kind - returns the stored public path. */
export const uploadImage = asyncHandler(async (req, res) => {
  const { kind } = req.params;
  if (req.user.role === 'club_manager' && kind !== 'options') throw forbidden('forbidden_scope', 'Club managers can only upload option images.');
  const path = await saveImage(req.file, kind);
  created(res, { path });
});

export { ok };
