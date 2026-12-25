import { ok, created } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as manager from '../services/managerService.js';
import * as events from '../services/eventService.js';
import { castDelegatedVote } from '../services/voteService.js';
import { ctx } from './helpers.js';

export const myClubs = asyncHandler(async (req, res) => ok(res, await manager.listMyManagedClubs(req.user)));
export const clubStats = asyncHandler(async (req, res) => ok(res, await manager.getClubStats(req.user, req.params.clubId)));
export const clubEvents = asyncHandler(async (req, res) => ok(res, await manager.listClubEvents(req.user, req.params.clubId)));
export const getEvent = asyncHandler(async (req, res) => ok(res, await manager.getEventForManager(req.user, req.params.eventId)));

export const createEvent = asyncHandler(async (req, res) => {
  const id = await events.createEvent(req.user, { ...req.body, eventType: 'club' }, ctx(req));
  created(res, await manager.getEventForManager(req.user, id));
});
export const updateEvent = asyncHandler(async (req, res) => {
  await events.updateEvent(req.user, req.params.eventId, req.body, ctx(req));
  ok(res, await manager.getEventForManager(req.user, req.params.eventId));
});
export const publishEvent = asyncHandler(async (req, res) => {
  await events.publishEvent(req.user, req.params.eventId, ctx(req));
  ok(res, await manager.getEventForManager(req.user, req.params.eventId));
});
export const cancelEvent = asyncHandler(async (req, res) => {
  await events.cancelEvent(req.user, req.params.eventId, ctx(req));
  ok(res, await manager.getEventForManager(req.user, req.params.eventId));
});
export const closeEvent = asyncHandler(async (req, res) => {
  await events.closeEvent(req.user, req.params.eventId, ctx(req));
  ok(res, await manager.getEventForManager(req.user, req.params.eventId));
});

export const eligibleVoters = asyncHandler(async (req, res) =>
  ok(res, await manager.listDelegableVoters(req.user, req.params.eventId, req.query))
);
export const delegatedVote = asyncHandler(async (req, res) =>
  created(res, await castDelegatedVote(req.user, req.params.eventId, req.body, ctx(req)))
);
