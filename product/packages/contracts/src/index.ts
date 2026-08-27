import { z } from 'zod';

export const RoleSchema = z.enum(['owner', 'staff', 'reviewer']);
export const InquiryStatusSchema = z.enum(['new', 'scheduled', 'consulted', 'engagement_review', 'converted', 'not_engaged', 'closed']);
export const DiseaseIdSchema = z.enum(['msk', 'hl', 'cva', 'pneu', 'copd', 'ca', 'acc', 'mh']);
const KoreanMobileSchema = z.string().trim().transform((value) => value.replace(/\D/g, '')).pipe(z.string().regex(/^010\d{8}$/));
export const AgeBandSchema = z.enum(['20대 이하', '30대', '40대', '50대', '60대', '70대 이상', '미확인']);

export const CreateInquirySchema = z.object({
  displayName: z.string().trim().min(1).max(50),
  phone: KoreanMobileSchema,
  source: z.enum(['소개', '온라인', '네이버 검색', '광고', '현수막', '기타']),
  occupationHint: z.string().trim().max(80).optional(),
  diseaseHint: DiseaseIdSchema.optional(),
  consultationNote: z.string().trim().max(2000).optional(),
  nextContactAt: z.iso.datetime().optional()
}).strict();

export const UpdateInquirySchema = CreateInquirySchema.partial().extend({
  nextContactAt: z.union([z.iso.datetime(), z.null()]).optional()
}).refine(
  (value) => Object.keys(value).length > 0,
  { message: '수정할 문의 정보가 없습니다.' }
);

export const ConvertInquirySchema = z.object({
  contractConfirmed: z.literal(true),
  privacyNoticeConfirmed: z.literal(true),
  sensitiveDataBasisConfirmed: z.literal(true),
  legalName: z.string().trim().min(1).max(50),
  phone: KoreanMobileSchema.optional(),
  ageBand: AgeBandSchema.optional(),
  residenceRegion: z.string().trim().max(80).optional(),
  occupation: z.string().trim().max(120).optional(),
  workplace: z.string().trim().max(160).optional(),
  contractDate: z.iso.date().optional(),
  caseTitle: z.string().trim().min(1).max(120),
  diseaseId: DiseaseIdSchema,
  caseFacts: z.object({
    bodyPart: z.string().trim().max(80).optional(),
    workPeriod: z.string().trim().max(80).optional(),
    incidentOutline: z.string().trim().max(1000).optional()
  }).strict().optional(),
  existingCustomerId: z.uuid().optional()
}).strict();

export const UpdateCaseSchema = z.object({
  legalName: z.string().trim().min(1).max(50),
  phone: KoreanMobileSchema,
  ageBand: AgeBandSchema,
  residenceRegion: z.string().trim().max(80),
  occupation: z.string().trim().max(120),
  workplace: z.string().trim().max(160),
  title: z.string().trim().min(1).max(120),
  diseaseId: DiseaseIdSchema,
  stage: z.string().trim().min(1).max(80),
  nextAction: z.string().trim().max(240),
  dueAt: z.union([z.iso.datetime(), z.null()]),
  caseFacts: z.object({
    bodyPart: z.string().trim().max(80),
    workPeriod: z.string().trim().max(80),
    incidentOutline: z.string().trim().max(1000)
  }).strict()
}).strict();

export const DeleteRecordSchema = z.object({
  reason: z.string().trim().min(3).max(300)
}).strict();

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum(['VALIDATION_FAILED', 'AUTH_REQUIRED', 'DEVICE_PENDING', 'DEVICE_REVOKED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'PERSISTENCE_FAILED', 'DEPENDENCY_UNAVAILABLE', 'INTERNAL_ERROR']),
    message: z.string(), requestId: z.string(), retryable: z.boolean()
  })
});

export const FormFieldSchema = z.object({
  fieldKey: z.string().regex(/^[a-z][a-z0-9_.-]{2,127}$/),
  label: z.string().min(1).max(120),
  type: z.enum(['short_text', 'long_text', 'integer', 'money', 'date', 'datetime', 'boolean', 'code', 'multi_code', 'file']),
  requiredAt: z.enum(['never', 'draft_save', 'intake_complete', 'engagement', 'case_close', 'review']),
  sensitivityTier: z.enum(['A', 'B1', 'B2', 'C']),
  llmAllowed: z.boolean(),
  retentionPolicy: z.string().min(3).max(64),
  group: z.string().trim().min(1).max(80).optional(),
  sourceHeader: z.string().trim().min(1).max(160).optional(),
  placeholder: z.string().trim().max(160).optional(),
  description: z.string().trim().max(300).optional(),
  options: z.array(z.string().trim().min(1).max(100)).max(40).optional(),
  analysisAllowed: z.boolean().default(false),
  legalTags: z.array(z.enum(['personal_data','sensitive_data','unique_identifier','financial_data','health_context'])).default([])
}).superRefine((field, ctx) => {
  if ((field.sensitivityTier === 'B1' || field.sensitivityTier === 'B2') && field.llmAllowed) {
    ctx.addIssue({ code: 'custom', path: ['llmAllowed'], message: 'B layer fields cannot be sent to LLM' });
  }
});

export const FormDefinitionSchema = z.object({
  schemaId: z.string().min(3), version: z.number().int().positive(), title: z.string().min(1),
  status: z.enum(['draft', 'published', 'retired']),
  templateKind: z.enum(['inquiry','disease_case','case_update','custom']).default('custom'),
  diseaseId: DiseaseIdSchema.optional(),
  sourceSheet: z.string().trim().max(80).optional(),
  fields: z.array(FormFieldSchema).min(1)
}).superRefine((form, ctx) => {
  const keys = form.fields.map((field) => field.fieldKey);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: 'duplicate fieldKey' });
});

export type Role = z.infer<typeof RoleSchema>;
export type CreateInquiry = z.infer<typeof CreateInquirySchema>;
export type ConvertInquiry = z.infer<typeof ConvertInquirySchema>;
export type UpdateInquiry = z.infer<typeof UpdateInquirySchema>;
export type UpdateCase = z.infer<typeof UpdateCaseSchema>;

export const SealedEnvelopeSchema = z.object({
  v: z.literal(1), alg: z.literal('xchacha20poly1305+sealedbox'), kid: z.string().min(1).max(100),
  nonce: z.string().min(16), ct: z.string().min(16), wrappedKey: z.string().min(16),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().positive().max(2_000_000)
}).strict();

export const StoreVaultRecordSchema = z.object({
  subjectType: z.enum(['customer','case','import_row']), subjectId: z.uuid(),
  schemaId: z.string().min(3).max(120), schemaVersion: z.number().int().positive().default(1),
  envelope: SealedEnvelopeSchema
}).strict();

export const SaveFormSubmissionSchema = z.object({
  schemaId: z.string().min(3).max(120), schemaVersion: z.number().int().positive(),
  values: z.record(z.string(), z.union([z.string(),z.number(),z.boolean(),z.array(z.string()),z.null()]))
}).strict();
