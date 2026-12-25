import { ok } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { getUserProfile, setAvatar, updateUserProfile } from '../services/userService.js';
import { saveImage } from '../services/uploadService.js';
import { listClubsForUser } from '../services/clubService.js';
import { listFaculties } from '../services/adminService.js';

export const getMe = asyncHandler(async (req, res) => ok(res, await getUserProfile(req.user.id)));

export const patchMe = asyncHandler(async (req, res) => ok(res, await updateUserProfile(req.user.id, req.body)));

export const uploadAvatar = asyncHandler(async (req, res) => {
  const path = await saveImage(req.file, 'avatars');
  ok(res, await setAvatar(req.user.id, path));
});

export const myClubs = asyncHandler(async (req, res) => ok(res, await listClubsForUser(req.user.id)));

export const faculties = asyncHandler(async (_req, res) => ok(res, await listFaculties()));
