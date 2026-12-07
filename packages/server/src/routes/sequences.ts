import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Id, SequenceSchema, SetSequenceSchema } from '@jeko/shared';
import { Type } from '@sinclair/typebox';
import type { ProjectStore } from '../projects/store.js';
import type { Sequencer } from '../sequence/sequencer.js';

const Params = Type.Object({ projectId: Id });
const Message = Type.Object({ message: Type.String() });
/** Coda tolta o finita subito (nessuna nota da fare). */
const Result = Type.Object({ sequence: Type.Union([SequenceSchema, Type.Null()]) });

/** Code dei progetti: note da lavorare in sequenza, una dopo l'altra. */
export const sequenceRoutes: FastifyPluginAsyncTypebox<{
  sequencer: Sequencer;
  projects: ProjectStore;
}> = async (app, { sequencer, projects }) => {
  app.get('/api/sequences', { schema: { response: { 200: Type.Array(SequenceSchema) } } }, () =>
    sequencer.list(),
  );

  app.put(
    '/api/sequences/:projectId',
    {
      schema: { params: Params, body: SetSequenceSchema, response: { 200: Result, 404: Message } },
    },
    async (req, reply) => {
      if (!(await projects.list()).some((p) => p.id === req.params.projectId))
        return reply.code(404).send({ message: 'Progetto sconosciuto' });
      return { sequence: await sequencer.set(req.params.projectId, req.body) };
    },
  );

  app.post(
    '/api/sequences/:projectId/pause',
    { schema: { params: Params, response: { 200: Result } } },
    async (req) => ({ sequence: await sequencer.pause(req.params.projectId) }),
  );

  app.post(
    '/api/sequences/:projectId/resume',
    { schema: { params: Params, response: { 200: Result } } },
    async (req) => ({ sequence: await sequencer.resume(req.params.projectId) }),
  );

  app.delete('/api/sequences/:projectId', { schema: { params: Params } }, async (req, reply) =>
    (await sequencer.remove(req.params.projectId)) ? reply.code(204).send() : reply.callNotFound(),
  );
};
