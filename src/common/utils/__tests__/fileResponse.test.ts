// Adds .openapi() to zod, which the routers need at import time.
import '@/api/minio/minioModel';

import express, { Router } from 'express';
import { Readable } from 'stream';
import request from 'supertest';
import { vi } from 'vitest';

vi.mock('@/common/utils/envConfig', () => ({ env: { PORT: 1 } }));
vi.mock('@/server', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@/models/localFile.model', () => ({ LocalFileModel: {} }));
vi.mock('@/services/minio', () => ({ minioClient: {}, MINIO_BUCKET: 'uploads', publicReadPolicy: vi.fn() }));
vi.mock('@/config/redisStore', () => ({ redisClient: {} }));

import { fileStorageRouter } from '@/api/fileStorage/fileStorageRouter';
import { fileStorageService } from '@/api/fileStorage/fileStorageService';
import { localStorageRouter } from '@/api/localStorage/localStorageRouter';
import { localStorageService } from '@/api/localStorage/localStorageService';
import { minioRouter } from '@/api/minio/minioRouter';
import { minioService } from '@/api/minio/minioService';

const body = Buffer.from('file bytes');
type Serve = (mimetype: string) => Promise<request.Response>;

const get = (router: Router) =>
 request(express().use(router))
  .get('/some-id')
  .buffer(true)
  .parse((res, done) => {
   const chunks: Buffer[] = [];
   res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
   res.on('end', () => done(null, Buffer.concat(chunks)));
  });

const localStorage: Serve = (mimetype) => {
 vi.spyOn(localStorageService, 'getFile').mockResolvedValue({
  stream: Readable.from([body]) as never,
  reference: { id: 'some-id', name: 'id-报告.bin', folder: 'uploads', size: 10, mimetype, createdAt: new Date() },
 });
 return get(localStorageRouter);
};
const fileStorage: Serve = (contentType) => {
 vi.spyOn(fileStorageService, 'getFile').mockResolvedValue({
  stream: Readable.from([body]),
  contentType,
  disposition: 'attachment; filename="original.bin"',
 } as never);
 return get(fileStorageRouter);
};
const minio: Serve = () => {
 vi.spyOn(minioService, 'getFile').mockResolvedValue(Readable.from([body]) as never);
 return get(minioRouter);
};

describe.each([
 ['localStorage', localStorage],
 ['fs-util', fileStorage],
 ['minio', minio],
])('%s file responses', (_name, serve) => {
 it.each([
  'text/html',
  'TEXT/HTML; charset=utf-8',
  'application/xhtml+xml',
  'text/xml',
  'text/javascript',
  'application/javascript',
  'text/css',
  'image/png, text/html',
  'multipart/x-mixed-replace',
  '',
 ])('serves %j as an inert download', async (mimetype) => {
  const response = await serve(mimetype);
  expect(response.status).toBe(200);
  expect(response.headers['content-type']).toBe('application/octet-stream');
  expect(response.headers['content-disposition']).toMatch(/^attachment/);
  expect(response.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  expect(response.body).toEqual(body);
 });
});

describe.each([
 ['localStorage', localStorage],
 ['fs-util', fileStorage],
])('%s previews', (_name, serve) => {
 it.each(['image/png', 'image/jpeg', 'image/webp', 'text/plain', 'text/markdown', 'application/json'])(
  'still opens %s in the browser',
  async (mimetype) => {
   const response = await serve(mimetype);
   expect(response.headers['content-type']).toContain(mimetype);
   expect(response.headers['content-disposition']).toMatch(/^inline/);
   expect(response.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
   expect(response.headers['x-content-type-options']).toBe('nosniff');
   expect(response.body).toEqual(body);
  }
 );

 it('opens PDFs without the sandbox that stops browser PDF viewers', async () => {
  const response = await serve('application/pdf');
  expect(response.headers['content-type']).toBe('application/pdf');
  expect(response.headers['content-disposition']).toMatch(/^inline/);
  expect(response.headers['content-security-policy']).not.toContain('sandbox');
  expect(response.headers['x-content-type-options']).toBe('nosniff');
 });

 it('keeps SVG usable in <img> but never opens it as a document', async () => {
  const response = await serve('image/svg+xml');
  expect(response.headers['content-type']).toContain('image/svg+xml');
  expect(response.headers['content-disposition']).toMatch(/^attachment/);
  expect(response.headers['content-security-policy']).toContain('sandbox');
 });
});

it('keeps the original name on downloads', async () => {
 const local = await localStorage('text/html');
 expect(local.headers['content-disposition']).toContain("filename*=UTF-8''id-%E6%8A%A5%E5%91%8A.bin");
 const wrapped = await fileStorage('application/octet-stream');
 expect(wrapped.headers['content-disposition']).toBe('attachment; filename="original.bin"');
});
