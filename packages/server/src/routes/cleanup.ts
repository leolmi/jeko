import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import {
  CleanupDays,
  CleanupRemoveSchema,
  CleanupReportSchema,
  CleanupResultSchema,
} from '@jeko/shared';
import { Type } from '@sinclair/typebox';
import type { Cleanup } from '../cleanup/cleanup.js';

/** Pulizia: cosa si può eliminare (analisi su richiesta) e l'eliminazione, voce per voce. */
export const cleanupRoutes: FastifyPluginAsyncTypebox<{ cleanup: Cleanup }> = async (
  app,
  { cleanup },
) => {
  app.get(
    '/api/cleanup',
    {
      schema: {
        querystring: Type.Object({ days: Type.Optional(CleanupDays) }),
        response: { 200: CleanupReportSchema },
      },
    },
    (req) => cleanup.scan(req.query.days ?? 30),
  );

  app.post(
    '/api/cleanup/remove',
    { schema: { body: CleanupRemoveSchema, response: { 200: CleanupResultSchema } } },
    (req) => cleanup.remove(req.body.ids, req.body.days),
  );
};
