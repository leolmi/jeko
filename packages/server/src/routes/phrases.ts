import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { CreatePhraseSchema, Id, PhraseSchema, UpdatePhraseSchema } from '@jeko/shared';
import { Type } from '@sinclair/typebox';
import type { PhraseStore } from '../phrases/store.js';

/** Messaggi frequenti: si contano da soli inviando; qui si leggono, si fissano, si tolgono. */
export const phraseRoutes: FastifyPluginAsyncTypebox<{ phrases: PhraseStore }> = async (
  app,
  { phrases },
) => {
  const Message = Type.Object({ message: Type.String() });

  app.get('/api/phrases', { schema: { response: { 200: Type.Array(PhraseSchema) } } }, () =>
    phrases.list(),
  );

  app.post(
    '/api/phrases',
    { schema: { body: CreatePhraseSchema, response: { 201: PhraseSchema, 422: Message } } },
    async (req, reply) => {
      const p = phrases.pin(req.body.text);
      return p
        ? reply.code(201).send(p)
        : reply.code(422).send({ message: 'Solo messaggi brevi su una riga' });
    },
  );

  app.patch(
    '/api/phrases/:id',
    {
      schema: {
        params: Type.Object({ id: Id }),
        body: UpdatePhraseSchema,
        response: { 200: PhraseSchema },
      },
    },
    (req, reply) => phrases.update(req.params.id, req.body.pinned) ?? reply.callNotFound(),
  );

  app.delete('/api/phrases/:id', { schema: { params: Type.Object({ id: Id }) } }, (req, reply) =>
    phrases.remove(req.params.id) ? reply.code(204).send() : reply.callNotFound(),
  );
};
