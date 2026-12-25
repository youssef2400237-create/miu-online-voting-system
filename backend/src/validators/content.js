import { z } from 'zod';
import {
  booleanQuery,
  emailSchema,
  idSchema,
  isoDateSchema,
  optionalText,
  otpCodeSchema,
  paginationQuery,
  passwordSchema,
  phoneSchema,
  requiredText,
  studentIdSchema,
  uploadPathSchema,
  usernameSchema,
  uuidSchema
} from './common.js';

export const idParam = z.object({ id: idSchema });
export const eventIdParam = z.object({ eventId: idSchema });
export const clubIdParam = z.object({ clubId: idSchema });
export const competitionIdParam = z.object({ competitionId: idSchema });
export const userIdParam = z.object({ userId: idSchema });
export const clubUserParams = z.object({ clubId: idSchema, userId: idSchema });
export const clubEventParams = z.object({ clubId: idSchema, eventId: idSchema });

// ---- profile ----
export const updateProfileBody = z
  .object({
    username: usernameSchema.optional(),
    email: emailSchema.optional(),
    facultyId: idSchema.optional()
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'validation.nothingToUpdate' });

// ---- events ----
export const optionInput = z
  .object({
    title: requiredText(1, 120),
    description: optionalText(500),
    imagePath: uploadPathSchema
  })
  .strict();

const eventFields = {
  eventType: z.enum(['university', 'club']),
  clubId: idSchema.nullish().transform((v) => v ?? null),
  category: requiredText(2, 60).default('general'),
  title: requiredText(3, 160),
  description: optionalText(4000),
  question: requiredText(5, 300),
  coverImagePath: uploadPathSchema,
  startTime: isoDateSchema,
  endTime: isoDateSchema,
  resultsPolicy: z.enum(['manual', 'auto_on_close']).default('manual'),
  eligibleFacultyId: idSchema.nullish().transform((v) => v ?? null),
  allowDelegatedVoting: z.boolean().default(false),
  options: z.array(optionInput).min(2, 'validation.optionsCount').max(4, 'validation.optionsCount')
};

export const createEventBody = z
  .object({ ...eventFields, publish: z.boolean().default(false) })
  .strict()
  .superRefine((v, ctx) => {
    if (v.endTime <= v.startTime) ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'validation.endAfterStart' });
    if (v.eventType === 'club' && !v.clubId) ctx.addIssue({ code: 'custom', path: ['clubId'], message: 'validation.clubRequired' });
    if (v.eventType === 'university' && v.clubId) ctx.addIssue({ code: 'custom', path: ['clubId'], message: 'validation.clubNotAllowed' });
    if (v.eventType === 'university' && v.allowDelegatedVoting) {
      ctx.addIssue({ code: 'custom', path: ['allowDelegatedVoting'], message: 'validation.delegatedClubOnly' });
    }
  });

export const updateEventBody = z
  .object({
    eventType: eventFields.eventType.optional(),
    clubId: eventFields.clubId.optional(),
    category: requiredText(2, 60).optional(),
    title: requiredText(3, 160).optional(),
    description: optionalText(4000).optional(),
    question: requiredText(5, 300).optional(),
    coverImagePath: uploadPathSchema.optional(),
    startTime: isoDateSchema.optional(),
    endTime: isoDateSchema.optional(),
    resultsPolicy: z.enum(['manual', 'auto_on_close']).optional(),
    eligibleFacultyId: eventFields.eligibleFacultyId.optional(),
    allowDelegatedVoting: z.boolean().optional(),
    options: eventFields.options.optional(),
    confirm: z.boolean().default(false)
  })
  .strict()
  .refine((v) => Object.keys(v).filter((k) => k !== 'confirm').length > 0, { message: 'validation.nothingToUpdate' });

export const listEventsQuery = z.object({
  status: z.enum(['all', 'active', 'upcoming', 'completed']).default('all'),
  search: z.string().trim().max(60).optional()
});

export const votingVerificationBody = z.object({}).strict();

export const castVoteBody = z
  .object({ optionId: idSchema, challengeId: uuidSchema, code: otpCodeSchema })
  .strict();

export const castCompetitionVoteBody = z
  .object({ clubId: idSchema, challengeId: uuidSchema, code: otpCodeSchema })
  .strict();

export const delegatedVoteBody = z.object({ voterUserId: idSchema, optionId: idSchema }).strict();

// ---- competitions ----
const competitionFields = {
  title: requiredText(3, 160),
  description: optionalText(4000),
  coverImagePath: uploadPathSchema,
  startTime: isoDateSchema,
  endTime: isoDateSchema,
  resultsPolicy: z.enum(['manual', 'auto_on_close']).default('manual'),
  liveResults: z.boolean().default(false),
  clubs: z
    .array(z.object({ clubId: idSchema, imagePath: uploadPathSchema }).strict())
    .min(2, 'validation.competitionClubs')
    .max(4, 'validation.competitionClubs')
    .refine((list) => new Set(list.map((c) => c.clubId)).size === list.length, 'validation.competitionClubsUnique')
};

export const createCompetitionBody = z
  .object({ ...competitionFields, publish: z.boolean().default(false) })
  .strict()
  .superRefine((v, ctx) => {
    if (v.endTime <= v.startTime) ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'validation.endAfterStart' });
  });

export const updateCompetitionBody = z
  .object({
    title: competitionFields.title.optional(),
    description: competitionFields.description.optional(),
    coverImagePath: competitionFields.coverImagePath.optional(),
    startTime: competitionFields.startTime.optional(),
    endTime: competitionFields.endTime.optional(),
    resultsPolicy: z.enum(['manual', 'auto_on_close']).optional(),
    liveResults: z.boolean().optional(),
    clubs: competitionFields.clubs.optional(),
    confirm: z.boolean().default(false)
  })
  .strict()
  .refine((v) => Object.keys(v).filter((k) => k !== 'confirm').length > 0, { message: 'validation.nothingToUpdate' });

// ---- admin ----
export const adminUsersQuery = paginationQuery.extend({
  facultyId: idSchema.optional(),
  role: z.enum(['admin', 'club_manager', 'student']).optional(),
  status: z.enum(['active', 'inactive']).optional()
});

export const adminCreateUserBody = z
  .object({
    username: usernameSchema,
    email: emailSchema,
    phone: phoneSchema,
    studentId: studentIdSchema.nullish().transform((v) => v ?? null),
    facultyId: idSchema.nullish().transform((v) => v ?? null),
    password: passwordSchema,
    role: z.enum(['admin', 'student']).default('student')
  })
  .strict();

export const adminUpdateUserBody = z
  .object({
    isActive: z.boolean().optional(),
    role: z.enum(['admin', 'student']).optional(),
    facultyId: idSchema.optional(),
    username: usernameSchema.optional(),
    email: emailSchema.optional()
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'validation.nothingToUpdate' });

export const facultyBody = z
  .object({
    nameEn: requiredText(3, 190),
    nameAr: optionalText(190),
    isActive: z.boolean().default(true),
    sortOrder: z.coerce.number().int().min(0).max(1000).default(0)
  })
  .strict();

export const facultyUpdateBody = z
  .object({
    nameEn: requiredText(3, 190).optional(),
    nameAr: optionalText(190).optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(1000).optional()
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'validation.nothingToUpdate' });

export const clubBody = z
  .object({
    name: requiredText(2, 120),
    description: optionalText(1000),
    logoPath: uploadPathSchema,
    isActive: z.boolean().default(true)
  })
  .strict();

export const clubUpdateBody = z
  .object({
    name: requiredText(2, 120).optional(),
    description: optionalText(1000).optional(),
    logoPath: uploadPathSchema.optional(),
    isActive: z.boolean().optional()
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'validation.nothingToUpdate' });

export const managerAssignBody = z
  .object({
    canCreateEvents: z.boolean().default(false),
    canDelegateVote: z.boolean().default(false)
  })
  .strict();

export const settingsBody = z.object({ delegatedVotingEnabled: z.boolean() }).strict();

export const auditQuery = paginationQuery.extend({
  action: z.string().trim().max(80).optional(),
  entityType: z.string().trim().max(40).optional()
});

export const uploadKindParam = z.object({ kind: z.enum(['options', 'clubs', 'events', 'competitions']) });

export const managerEligibleQuery = z.object({ eventId: idSchema, search: z.string().trim().max(60).optional() });

export { booleanQuery };
