import { ok, created } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { getEventForUser, listEventsForUser } from '../services/eventService.js';
import { castVote, requestVotingVerification } from '../services/voteService.js';
import { ctx } from './helpers.js';

export const listUniversity = asyncHandler(async (req, res) => ok(res, await listEventsForUser(req.user, 'university', req.query)));
export const listClub = asyncHandler(async (req, res) => ok(res, await listEventsForUser(req.user, 'club', req.query)));
export const get = asyncHandler(async (req, res) => ok(res, await getEventForUser(req.user, req.params.eventId)));
export const votingVerification = asyncHandler(async (req, res) =>
  ok(res, await requestVotingVerification(req.user, req.params.eventId, ctx(req)))
);
export const vote = asyncHandler(async (req, res) => created(res, await castVote(req.user, req.params.eventId, req.body)));
