import express from 'express';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import path from 'path';
import request from 'supertest';
import { vi } from 'vitest';

type Doc = { fileId: string; name: string; folder: string; mimetype: string; size: number };
const { docs, temp } = vi.hoisted(() => {
 const temp = `node_modules/.cache/upload-folder-test-${process.pid}`;
 process.env.LOCAL_STORAGE_DIR = `${temp}/storage`;
 return { docs: [] as Doc[], temp };
});

vi.mock('@/common/utils/envConfig', () => ({ env: {} }));
vi.mock('@/server', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
// An in-memory stand-in for the MongoDB collection; the files themselves go to a real folder.
vi.mock('@/models/localFile.model', () => {
 const matching = (filter: Partial<Doc>) =>
  docs.filter((doc) => Object.entries(filter).every(([key, value]) => doc[key as keyof Doc] === value));
 const remove = (filter: Partial<Doc>) => matching(filter).forEach((doc) => docs.splice(docs.indexOf(doc), 1));
 return {
  LocalFileModel: {
   create: async (doc: Doc) => docs.push(doc),
   findOne: (filter: Partial<Doc>) => ({ lean: async () => matching(filter)[0] ?? null }),
   find: (filter: Partial<Doc>) => ({ lean: async () => matching(filter) }),
   deleteOne: async (filter: Partial<Doc>) => remove(filter),
   deleteMany: async (filter: Partial<Doc>) => remove(filter),
  },
 };
});

import '@/api/minio/minioModel';

import { localStorageRouter } from '@/api/localStorage/localStorageRouter';
import { localStorageService } from '@/api/localStorage/localStorageService';

const app = express().use(localStorageRouter);
const storage = path.resolve(temp, 'storage');
const upload = (folder?: string, name = 'note.txt') => {
 const call = request(app).post('/upload').attach('file', Buffer.from('hello'), name);
 return folder === undefined ? call : call.field('folder', folder);
};

beforeEach(() => {
 docs.length = 0;
 rmSync(temp, { recursive: true, force: true });
 mkdirSync(storage, { recursive: true });
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('upload folders', () => {
 it.each([undefined, '', 'rag-files', 'uploads', 'team_1/2026.12/notes'])(
  'stores and returns a file in %j',
  async (folder) => {
   const response = await upload(folder);
   expect(response.status).toBe(200);
   const { id, name, url } = response.body.responseObject;
   expect(url).toBe(`/v1/localStorage/${id}`);
   expect(readFileSync(path.join(storage, folder || 'uploads', name), 'utf8')).toBe('hello');

   const download = await request(app).get(`/${id}`);
   expect(download.status).toBe(200);
   expect(download.text).toBe('hello');

   expect((await request(app).delete(`/${id}`)).status).toBe(200);
   expect(existsSync(path.join(storage, folder || 'uploads', name))).toBe(false);
  }
 );

 it.each([
  '..',
  '../other',
  'a/../../other',
  '/absolute',
  'a//b',
  'a/',
  '.hidden',
  'a\\b',
  'a b',
  'naïve',
  'a'.repeat(101),
 ])('rejects the folder name %j with a clear 400', async (folder) => {
  const single = await upload(folder);
  const many = await request(app)
   .post('/upload/multiple')
   .attach('files', Buffer.from('hello'), 'note.txt')
   .field('folder', folder);
  const remove = await request(app).delete('/all').query({ folder });
  for (const response of [single, many, remove]) {
   expect(response.status).toBe(400);
   expect(response.body).toMatchObject({
    success: false,
    message: expect.stringMatching(/^Invalid folder name: use letters/),
   });
  }
  expect(docs).toEqual([]);
  expect(readdirSync(temp)).toEqual(['storage']);
  expect(readdirSync(storage)).toEqual([]);
 });

 it('rejects a folder that is not a single value', async () => {
  const repeated = await upload('uploads').field('folder', 'uploads');
  expect(repeated.status).toBe(400);
  await upload();
  expect((await request(app).delete('/all?folder[$ne]=x')).status).toBe(400);
  expect(docs).toHaveLength(1);
 });

 it('deletes only the named folder', async () => {
  await upload('rag-files');
  await upload('uploads');
  expect((await request(app).delete('/all?folder=rag-files')).body.responseObject).toBe(1);
  expect(docs.map((doc) => doc.folder)).toEqual(['uploads']);
 });

 it('does not read or delete outside the upload folder for an older record', async () => {
  const outside = path.join(path.resolve(temp), 'outside.txt');
  writeFileSync(outside, 'keep');
  docs.push({ fileId: 'old', name: 'outside.txt', folder: '..', mimetype: 'text/plain', size: 4 });
  expect((await request(app).get('/old')).status).toBe(404);
  expect(await localStorageService.getFileBuffer('old')).toBeNull();
  expect((await request(app).delete('/old')).status).toBe(200);
  expect(docs).toEqual([]);
  docs.push({ fileId: 'old', name: 'outside.txt', folder: '..', mimetype: 'text/plain', size: 4 });
  expect((await request(app).delete('/all')).status).toBe(200);
  expect(readFileSync(outside, 'utf8')).toBe('keep');
 });
});
