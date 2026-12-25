import { ok, created } from '../utils/response.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as admin from '../services/adminService.js';
import * as events from '../services/eventService.js';
import * as competitions from '../services/competitionService.js';
import { verifyAuditChain } from '../services/auditService.js';
import { ctx } from './helpers.js';

export const dashboard = asyncHandler(async (_req, res) => ok(res, await admin.getDashboard()));

// users
export const listUsers = asyncHandler(async (req, res) => {
  const { users, meta } = await admin.listUsers(req.query);
  ok(res, users, meta);
});
export const getUser = asyncHandler(async (req, res) => ok(res, await admin.getUserDetail(req.params.userId)));
export const createUser = asyncHandler(async (req, res) => {
  const id = await admin.createUser(req.user, req.body, ctx(req));
  created(res, await admin.getUserDetail(id));
});
export const updateUser = asyncHandler(async (req, res) => {
  await admin.updateUser(req.user, req.params.userId, req.body, ctx(req));
  ok(res, await admin.getUserDetail(req.params.userId));
});
export const removeUser = asyncHandler(async (req, res) => {
  await admin.removeUser(req.user, req.params.userId, ctx(req));
  ok(res, { removed: true });
});

// faculties
export const listFaculties = asyncHandler(async (_req, res) => ok(res, await admin.listFaculties({ includeInactive: true })));
export const createFaculty = asyncHandler(async (req, res) => {
  const id = await admin.createFaculty(req.user, req.body, ctx(req));
  created(res, { id });
});
export const updateFaculty = asyncHandler(async (req, res) => {
  await admin.updateFaculty(req.user, req.params.id, req.body, ctx(req));
  ok(res, { updated: true });
});
export const deleteFaculty = asyncHandler(async (req, res) => {
  await admin.deleteFaculty(req.user, req.params.id, ctx(req));
  ok(res, { deleted: true });
});

// clubs
export const listClubs = asyncHandler(async (_req, res) => ok(res, await admin.listClubsAdmin()));
export const createClub = asyncHandler(async (req, res) => {
  const id = await admin.createClub(req.user, req.body, ctx(req));
  created(res, { id });
});
export const updateClub = asyncHandler(async (req, res) => {
  await admin.updateClub(req.user, req.params.clubId, req.body, ctx(req));
  ok(res, { updated: true });
});
export const assignManager = asyncHandler(async (req, res) => {
  await admin.assignManager(req.user, req.params.clubId, req.params.userId, req.body, ctx(req));
  ok(res, { assigned: true });
});
export const revokeManager = asyncHandler(async (req, res) => {
  await admin.revokeManager(req.user, req.params.clubId, req.params.userId, ctx(req));
  ok(res, { revoked: true });
});

// events
export const listEvents = asyncHandler(async (req, res) => ok(res, await events.listEventsAdmin(req.query)));
export const getEvent = asyncHandler(async (req, res) => ok(res, await events.getEventAdminDetail(req.params.eventId)));
export const createEvent = asyncHandler(async (req, res) => {
  const id = await events.createEvent(req.user, req.body, ctx(req));
  created(res, await events.getEventAdminDetail(id));
});
export const updateEvent = asyncHandler(async (req, res) => {
  await events.updateEvent(req.user, req.params.eventId, req.body, ctx(req));
  ok(res, await events.getEventAdminDetail(req.params.eventId));
});
export const publishEvent = asyncHandler(async (req, res) => {
  await events.publishEvent(req.user, req.params.eventId, ctx(req));
  ok(res, await events.getEventAdminDetail(req.params.eventId));
});
export const cancelEvent = asyncHandler(async (req, res) => {
  await events.cancelEvent(req.user, req.params.eventId, ctx(req));
  ok(res, await events.getEventAdminDetail(req.params.eventId));
});
export const closeEvent = asyncHandler(async (req, res) => {
  await events.closeEvent(req.user, req.params.eventId, ctx(req));
  ok(res, await events.getEventAdminDetail(req.params.eventId));
});
export const publishEventResults = asyncHandler(async (req, res) => {
  await events.publishResults(req.user, req.params.eventId, ctx(req));
  ok(res, await events.getEventAdminDetail(req.params.eventId));
});
export const withholdEventResults = asyncHandler(async (req, res) => {
  await events.withholdResults(req.user, req.params.eventId, ctx(req));
  ok(res, await events.getEventAdminDetail(req.params.eventId));
});
export const deleteEvent = asyncHandler(async (req, res) => {
  await events.deleteDraftEvent(req.user, req.params.eventId, ctx(req));
  ok(res, { deleted: true });
});

// competitions
export const listCompetitions = asyncHandler(async (_req, res) => ok(res, await competitions.listCompetitionsAdmin()));
export const getCompetition = asyncHandler(async (req, res) => ok(res, await competitions.getCompetitionAdminDetail(req.params.competitionId)));
export const createCompetition = asyncHandler(async (req, res) => {
  const id = await competitions.createCompetition(req.user, req.body, ctx(req));
  created(res, await competitions.getCompetitionAdminDetail(id));
});
export const updateCompetition = asyncHandler(async (req, res) => {
  await competitions.updateCompetition(req.user, req.params.competitionId, req.body, ctx(req));
  ok(res, await competitions.getCompetitionAdminDetail(req.params.competitionId));
});
export const publishCompetition = asyncHandler(async (req, res) => {
  await competitions.publishCompetition(req.user, req.params.competitionId, ctx(req));
  ok(res, await competitions.getCompetitionAdminDetail(req.params.competitionId));
});
export const cancelCompetition = asyncHandler(async (req, res) => {
  await competitions.cancelCompetition(req.user, req.params.competitionId, ctx(req));
  ok(res, await competitions.getCompetitionAdminDetail(req.params.competitionId));
});
export const closeCompetition = asyncHandler(async (req, res) => {
  await competitions.closeCompetition(req.user, req.params.competitionId, ctx(req));
  ok(res, await competitions.getCompetitionAdminDetail(req.params.competitionId));
});
export const publishCompetitionResults = asyncHandler(async (req, res) => {
  await competitions.publishCompetitionResults(req.user, req.params.competitionId, ctx(req));
  ok(res, await competitions.getCompetitionAdminDetail(req.params.competitionId));
});
export const withholdCompetitionResults = asyncHandler(async (req, res) => {
  await competitions.withholdCompetitionResults(req.user, req.params.competitionId, ctx(req));
  ok(res, await competitions.getCompetitionAdminDetail(req.params.competitionId));
});
export const deleteCompetition = asyncHandler(async (req, res) => {
  await competitions.deleteDraftCompetition(req.user, req.params.competitionId, ctx(req));
  ok(res, { deleted: true });
});

// settings + audit
export const getSettings = asyncHandler(async (_req, res) => ok(res, await admin.getSettings()));
export const updateSettings = asyncHandler(async (req, res) => {
  await admin.updateSettings(req.user, req.body, ctx(req));
  ok(res, await admin.getSettings());
});
export const auditLogs = asyncHandler(async (req, res) => {
  const { logs, meta } = await admin.listAuditLogs(req.query);
  ok(res, logs, meta);
});
export const auditVerify = asyncHandler(async (_req, res) => ok(res, await verifyAuditChain()));
