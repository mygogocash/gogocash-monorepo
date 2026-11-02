import { z as z3 } from 'zod/v3';
import { toolFieldDescriptions } from './toolSchemas.js';

// Since #5161 the hoisted MCP SDK resolves the single root zod 4.6.7. These
// advertised schemas still use its legacy zod/v3 API, which the SDK converts to
// JSON Schema with zod-to-json-schema, keeping descriptions and object
// strictness; it converts zod/v4 schemas with toJSONSchema instead. Moving them
// to zod/v4 is a follow-up on #5161. Every handler parses again with the Zod 4
// schema.
export const advertisedSearchMerchantsSchema = z3.object({
  query: z3.string().optional().describe(toolFieldDescriptions.searchQuery),
});

export const advertisedMatchMerchantSchema = z3.object({
  merchantHint: z3
    .string()
    .optional()
    .describe(toolFieldDescriptions.merchantHint),
  url: z3.string().optional().describe(toolFieldDescriptions.merchantUrl),
  packageName: z3
    .string()
    .optional()
    .describe(toolFieldDescriptions.packageName),
  platform: z3
    .enum(['android', 'ios', 'web', 'line'])
    .optional()
    .describe(toolFieldDescriptions.platform),
  conversationId: z3
    .string()
    .optional()
    .describe(toolFieldDescriptions.conversationId),
});

export const advertisedActivateCashbackSchema = z3.object({
  detectionEventId: z3
    .string()
    .describe(toolFieldDescriptions.detectionEventId),
  merchantId: z3.string(),
  offerId: z3.number(),
  networkMerchantId: z3.number(),
  merchantName: z3.string().optional(),
  packageName: z3.string().optional(),
  conversationId: z3.string().optional(),
});

export const advertisedEmptyInputSchema = z3.object({});
