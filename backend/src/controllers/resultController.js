import { ok } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { getResult, listClubResults, listUniversityResults } from '../services/resultsService.js';
import { listCompetitionsForUser } from '../services/competitionService.js';

export const university = asyncHandler(async (_req, res) => ok(res, await listUniversityResults()));
export const clubs = asyncHandler(async (req, res) => ok(res, await listClubResults(req.user)));
export const competitions = asyncHandler(async (req, res) => {
  const all = await listCompetitionsForUser(req.user);
  ok(res, all.filter((c) => c.resultsPublished));
});
export const get = asyncHandler(async (req, res) => ok(res, await getResult(req.user, req.params.eventId)));
