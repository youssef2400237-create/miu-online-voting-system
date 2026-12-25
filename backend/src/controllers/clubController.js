import { ok } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { getClubForUser, listClubsForUser, subscribe, unsubscribe } from '../services/clubService.js';

export const list = asyncHandler(async (req, res) => ok(res, await listClubsForUser(req.user.id)));
export const get = asyncHandler(async (req, res) => ok(res, await getClubForUser(req.user.id, req.params.clubId)));
export const subscribeToClub = asyncHandler(async (req, res) => ok(res, await subscribe(req.user, req.params.clubId)));
export const unsubscribeFromClub = asyncHandler(async (req, res) => ok(res, await unsubscribe(req.user, req.params.clubId)));
