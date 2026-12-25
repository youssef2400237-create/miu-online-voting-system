import fs from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { app, createAdminClient, registerAndLogin, request, resetDb } from './helpers.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const upload = (client, url, buf, filename, type) =>
  client.agent.post(url).set('X-CSRF-Token', client.csrf).attach('file', buf, { filename, contentType: type });

beforeEach(resetDb);

describe('profile picture upload', () => {
  it('stores a valid image under a random name and serves it back', async () => {
    const { client } = await registerAndLogin();
    const res = await upload(client, '/api/v1/users/me/avatar', PNG, '../../evil name.png', 'image/png');
    expect(res.status).toBe(200);
    const path = res.body.data.avatarPath;
    expect(path).toMatch(/^\/uploads\/avatars\/[a-f0-9]{32}\.png$/);
    expect(path).not.toContain('evil');
    const file = await request(app).get(path);
    expect(file.status).toBe(200);
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    // survives signing out and in again
    await client.post('/api/v1/auth/logout');
    const again = await client.login(client.user.username, 'Passw0rdOK');
    expect(again.body.data.user.avatarPath).toBe(path);
  });

  it('replaces the previous image and removes the old file', async () => {
    const { client } = await registerAndLogin();
    const first = (await upload(client, '/api/v1/users/me/avatar', PNG, 'a.png', 'image/png')).body.data.avatarPath;
    const second = (await upload(client, '/api/v1/users/me/avatar', JPG, 'b.jpg', 'image/jpeg')).body.data.avatarPath;
    expect(second).toMatch(/\.jpg$/);
    expect((await request(app).get(first)).status).toBe(404);
    expect((await request(app).get(second)).status).toBe(200);
  });

  it('judges the real content, not the filename or declared MIME type', async () => {
    const { client } = await registerAndLogin();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200)]);
    const php = Buffer.from('<?php system($_GET["c"]); ?>' + ' '.repeat(40));
    for (const [buf, name, type] of [[svg, 'x.png', 'image/png'], [exe, 'x.png', 'image/png'], [php, 'shell.php', 'image/jpeg'], [svg, 'x.svg', 'image/svg+xml']]) {
      const res = await upload(client, '/api/v1/users/me/avatar', buf, name, type);
      expect(res.status, name).toBe(400);
      expect(res.body.error.code).toBe('invalid_image');
    }
  });

  it('enforces the size limit and requires a file and the CSRF token', async () => {
    const { client } = await registerAndLogin();
    const big = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
    expect((await upload(client, '/api/v1/users/me/avatar', big, 'big.png', 'image/png')).status).toBe(413);
    expect((await client.agent.post('/api/v1/users/me/avatar').set('X-CSRF-Token', client.csrf)).status).toBe(400);
    expect((await client.agent.post('/api/v1/users/me/avatar').attach('file', PNG, 'a.png')).status).toBe(403);
    expect((await request(app).post('/api/v1/users/me/avatar').attach('file', PNG, 'a.png')).status).toBe(401);
  });

  it('does not serve directory listings or traversal paths', async () => {
    expect((await request(app).get('/uploads/')).status).toBeGreaterThanOrEqual(400);
    expect((await request(app).get('/uploads/..%2f..%2fpackage.json')).status).toBeGreaterThanOrEqual(400);
  });
});

describe('admin and manager uploads', () => {
  it('admins can upload club, option, event and competition images', async () => {
    const admin = await createAdminClient();
    for (const kind of ['clubs', 'options', 'events', 'competitions']) {
      const res = await upload(admin, `/api/v1/admin/uploads/${kind}`, PNG, 'x.png', 'image/png');
      expect(res.status, kind).toBe(201);
      expect(res.body.data.path).toMatch(new RegExp(`^/uploads/${kind}/[a-f0-9]{32}\\.png$`));
      expect(fs.existsSync(`${process.env.UPLOAD_DIR}/${kind}`)).toBe(true);
    }
    expect((await upload(admin, '/api/v1/admin/uploads/avatars', PNG, 'x.png', 'image/png')).status).toBe(400);
  });

  it('students cannot use the admin upload endpoint', async () => {
    const { client } = await registerAndLogin();
    expect((await upload(client, '/api/v1/admin/uploads/clubs', PNG, 'x.png', 'image/png')).status).toBe(403);
  });
});
