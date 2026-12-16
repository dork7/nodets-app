import express from 'express';
import path from 'path';
import request from 'supertest';

import { renderPage } from '@/common/utils/renderPage';

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.resolve('src/public'));
app.get('/:view', (req, res) => renderPage(res, req.params.view, ["default-src 'self'"]));

describe.each(['chatAI', 'goals', 'monitor', 'taskPlanner', 'owner'])('%s page', (view) => {
 const load = async () => {
  const response = await request(app).get(`/${view}`);
  expect(response.status).toBe(200);
  const nonce = /^script-src 'nonce-([\w-]{22,})'; /.exec(response.headers['content-security-policy'])?.[1];
  return { nonce, html: response.text, headers: response.headers };
 };

 it('gives every script the nonce of its own response', async () => {
  const { nonce, html, headers } = await load();
  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['cache-control']).toBe('no-store');
 });

 it('uses a different nonce each time', async () => {
  const [first, second] = [await load(), await load()];
  expect(first.nonce).toBeTruthy();
  expect(first.nonce).not.toBe(second.nonce);
 });
});
