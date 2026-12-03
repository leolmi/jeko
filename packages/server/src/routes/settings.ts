import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { UsageLimitsSchema, UserSettingsSchema } from '@jeko/shared';
import type { RunnerHub } from '../runs/hub.js';
import type { UserSettingsStore } from '../settings/store.js';

/** Opzioni dell'utente, lette e salvate dalla web-app. */
export const settingsRoutes: FastifyPluginAsyncTypebox<{
  settings: UserSettingsStore;
  hub?: RunnerHub;
}> = async (app, { settings, hub }) => {
  app.get('/api/settings', { schema: { response: { 200: UserSettingsSchema } } }, () =>
    settings.get(),
  );

  app.put(
    '/api/settings',
    { schema: { body: UserSettingsSchema, response: { 200: UserSettingsSchema } } },
    async (req) => {
      const saved = await settings.set(req.body);
      await hub?.sendAgentsConfig();
      return saved;
    },
  );

  // Limiti d'uso letti ora, con un turno minimo dell'agente (anche senza task in corso).
  const Message = Type.Object({ message: Type.String() });
  app.post(
    '/api/limits/refresh',
    {
      schema: {
        response: {
          200: Type.Union([UsageLimitsSchema, Type.Null()]),
          409: Message,
          502: Message,
          504: Message,
        },
      },
    },
    async (_req, reply) => {
      if (!hub) return reply.code(409).send({ message: 'Runner non collegato' });
      try {
        return await hub.refreshLimits();
      } catch (e) {
        const r = e instanceof Error ? e.message : String(e);
        if (r === 'offline') return reply.code(409).send({ message: 'Runner non collegato' });
        if (r === 'timeout')
          return reply.code(504).send({ message: 'Nessuna risposta dal runner' });
        return reply.code(502).send({ message: r });
      }
    },
  );
};
