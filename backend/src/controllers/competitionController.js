import { ok, created } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  castCompetitionVote,
  getCompetitionForUser,
  listCompetitionsForUser,
  requestCompetitionVerification
} from '../services/competitionService.js';
import { ctx } from './helpers.js';

export const list = asyncHandler(async (req, res) => ok(res, await listCompetitionsForUser(req.user)));
export const get = asyncHandler(async (req, res) => ok(res, await getCompetitionForUser(req.user, req.params.competitionId)));
export const votingVerification = asyncHandler(async (req, res) =>
  ok(res, await requestCompetitionVerification(req.user, req.params.competitionId, ctx(req)))
);
export const vote = asyncHandler(async (req, res) => created(res, await castCompetitionVote(req.user, req.params.competitionId, req.body)));
