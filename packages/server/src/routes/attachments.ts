import { createReadStream } from 'node:fs';
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import {
  ATTACHMENT_MAX_BYTES,
  AttachmentSchema,
  Id,
  PickFolderSchema,
  type Attachment,
} from '@jeko/shared';
import type { FastifyReply } from 'fastify';
import { Type } from '@sinclair/typebox';
import type { AttachmentStore } from '../attachments/store.js';
import type { RunnerHub } from '../runs/hub.js';

const Params = Type.Object({ id: Id });
const Message = Type.Object({ message: Type.String() });
/** Tipo MIME ben formato (`tipo/sottotipo`), senza parametri. */
const MIME = /^[\w.+-]+\/[\w.+-]+$/;

/** Manda il file per l'anteprima, col suo tipo, isolato (un SVG non esegue script). */
export function sendAttachment(reply: FastifyReply, a: Attachment) {
  return reply
    .type(a.mime ?? 'application/octet-stream')
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-security-policy',
      "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:",
    )
    .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.name)}`)
    .send(createReadStream(a.path));
}

/**
 * Allegati: copie (incollate o trascinate nel composer) e collegamenti a file del PC.
 * Non ammessi da remoto (fuori dall'elenco).
 */
export const attachmentRoutes: FastifyPluginAsyncTypebox<{
  attachments: AttachmentStore;
  hub: RunnerHub;
}> = async (app, { attachments, hub }) => {
  // Collegamenti scelti col dialogo dei file del PC (dal runner).
  app.post(
    '/api/attachments/pick',
    {
      schema: {
        body: PickFolderSchema,
        response: { 200: Type.Array(AttachmentSchema), 409: Message, 502: Message, 504: Message },
      },
    },
    async (req, reply) => {
      try {
        const paths = await hub.pickFiles(req.body);
        return attachments.links(Array.isArray(paths) ? paths : []);
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (reason === 'offline') return reply.code(409).send({ message: 'Runner non collegato' });
        if (reason === 'timeout') return reply.code(504).send({ message: 'Nessuna scelta' });
        return reply.code(502).send({ message: reason });
      }
    },
  );

  // Percorsi incollati come testo: diventano collegamenti quelli che esistono.
  app.post(
    '/api/attachments/links',
    {
      schema: {
        body: Type.Object(
          { paths: Type.Array(Type.String({ minLength: 1, maxLength: 1000 }), { maxItems: 30 }) },
          { additionalProperties: false },
        ),
        response: { 200: Type.Array(AttachmentSchema) },
      },
    },
    async (req) => attachments.links(req.body.paths),
  );

  // Il corpo è il file così com'è, il nome nella query, il tipo nel `Content-Type`.
  await app.register(upload, { attachments });

  app.get('/api/attachments/:id', { schema: { params: Params } }, async (req, reply) => {
    const a = attachments.get(req.params.id);
    return a ? sendAttachment(reply, a) : reply.callNotFound();
  });

  app.get(
    '/api/attachments/:id/meta',
    { schema: { params: Params, response: { 200: AttachmentSchema } } },
    async (req, reply) => attachments.get(req.params.id) ?? reply.callNotFound(),
  );

  app.delete('/api/attachments/:id', { schema: { params: Params } }, async (req, reply) =>
    attachments.remove(req.params.id) ? reply.code(204).send() : reply.callNotFound(),
  );
};

/** Caricamento di una copia: qualsiasi tipo arriva come byte, anche un JSON (solo qui). */
const upload: FastifyPluginAsyncTypebox<{ attachments: AttachmentStore }> = async (
  app,
  { attachments },
) => {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    '*',
    { parseAs: 'buffer', bodyLimit: ATTACHMENT_MAX_BYTES },
    (_r, body, done) => done(null, body),
  );

  app.post(
    '/api/attachments',
    {
      bodyLimit: ATTACHMENT_MAX_BYTES,
      schema: {
        querystring: Type.Object({ name: Type.String({ minLength: 1, maxLength: 255 }) }),
        response: { 201: AttachmentSchema, 400: Message },
      },
    },
    async (req, reply) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0)
        return reply.code(400).send({ message: 'File vuoto' });
      const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
      const mime =
        type && MIME.test(type) && type !== 'application/octet-stream' ? type : undefined;
      return reply.code(201).send(attachments.add(req.query.name, body, mime));
    },
  );
};
