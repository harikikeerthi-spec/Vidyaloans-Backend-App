import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { CommunityController } from './community.controller';
import { CommunityService } from './community.service';
import { SupabaseService } from '../supabase/supabase.service';
import { OpenRouterService } from '../ai/services/openrouter.service';
import { UsersService } from '../users/users.service';

describe('CommunityController Moderation Validation', () => {
  let app: INestApplication;
  const insertMock = jest.fn().mockResolvedValue({ data: [], error: null });
  const upsertMock = jest.fn().mockResolvedValue({ data: [], error: null });
  const usersByEmail: Record<string, any> = {
    'alice@example.com': { id: 'user_1', email: 'alice@example.com', role: 'student' },
    'victim@example.com': { id: 'VL-STU-2026-00057', email: 'victim@example.com', role: 'student' },
  };
  const blockedRows: Array<{ id: string; userId: string; blockedUserId: string }> = [
    { id: 'blk_1', userId: 'vl-stu-2026-00057', blockedUserId: 'spam_user' },
  ];

  beforeAll(async () => {
    const mockSupabase = {
      getClient: () => ({
        from: (table: string) => {
          const filters: Array<(row: any) => boolean> = [];
          const chain: any = {
            select: jest.fn(() => chain),
            in: jest.fn((col: string, vals: any[]) => {
              const set = new Set((vals || []).map((v) => String(v).toLowerCase()));
              filters.push((r) => set.has(String(r[col] ?? '').toLowerCase()));
              return chain;
            }),
            eq: jest.fn((col: string, val: any) => {
              filters.push((r) => String(r[col] ?? '').toLowerCase() === String(val ?? '').toLowerCase());
              return chain;
            }),
            insert: insertMock,
            upsert: upsertMock,
            then: (resolve: any) => {
              const rows = table === 'BlockedUser' ? blockedRows.filter((r) => filters.every((fn) => fn(r))) : [];
              return Promise.resolve({ data: rows, error: null }).then(resolve);
            },
          };
          return chain;
        },
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [CommunityController],
      providers: [
        CommunityService,
        { provide: SupabaseService, useValue: mockSupabase },
        { provide: OpenRouterService, useValue: {} },
        {
          provide: JwtService,
          useValue: {
            verifyAsync: jest.fn(async (token: string) => {
              if (token === 'token-alice') return { email: 'alice@example.com' };
              if (token === 'token-victim') return { email: 'victim@example.com' };
              throw new Error('Invalid token');
            }),
          },
        },
        {
          provide: UsersService,
          useValue: {
            findOne: jest.fn(async (email: string) => usersByEmail[email] || null),
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  beforeEach(() => {
    insertMock.mockClear();
    upsertMock.mockClear();
    (CommunityService as any).blockedUsersMap?.clear();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('requires authentication on all community endpoints (returns HTTP 401 without token)', async () => {
    await request(app.getHttpServer()).get('/api/community/blocked/VL-STU-2026-00057').expect(401);
    await request(app.getHttpServer()).get('/api/community/blocked').expect(401);
    await request(app.getHttpServer())
      .post('/api/community/block')
      .send({ userId: 'VL-STU-2026-00057', blockedUserId: 'user_2' })
      .expect(401);
    await request(app.getHttpServer()).post('/api/community/unblock').send({}).expect(401);
    await request(app.getHttpServer()).get('/api/community/block-status').expect(401);
    await request(app.getHttpServer()).post('/api/community/report').send({}).expect(401);
    await request(app.getHttpServer()).get('/api/community/direct-chats').expect(401);
    await request(app.getHttpServer()).post('/api/community/direct-chats/send').send({}).expect(401);
    await request(app.getHttpServer()).get('/api/community/forum/posts').expect(401);
    await request(app.getHttpServer()).get('/api/community/groups').expect(401);
    await request(app.getHttpServer()).get('/api/community/polls').expect(401);
    await request(app.getHttpServer()).get('/api/community/mentors').expect(401);
  });

  it('POST /api/community/report returns HTTP 400 for empty or incomplete body', async () => {
    await request(app.getHttpServer())
      .post('/api/community/report')
      .set('Authorization', 'Bearer token-alice')
      .send({})
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .set('Authorization', 'Bearer token-alice')
      .send({ contentId: 'post_1', contentType: 'POST' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .set('Authorization', 'Bearer token-alice')
      .send({ contentId: 'post_1', reason: 'Spam' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .set('Authorization', 'Bearer token-alice')
      .send({ contentType: 'POST', reason: 'Spam' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .set('Authorization', 'Bearer token-alice')
      .send({ contentId: '   ', contentType: 'POST', reason: 'Spam' })
      .expect(400);

    expect(insertMock).not.toHaveBeenCalled();
  });

  it('POST /api/community/report succeeds and attributes reporter from login token', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/community/report')
      .set('Authorization', 'Bearer token-alice')
      .send({
        contentId: 'post_123',
        contentType: 'post',
        reason: 'Spam, advertising, or scam',
        reporterEmail: 'spoofed@example.com',
      })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(res.body.report.contentId).toBe('post_123');
    expect(res.body.report.contentType).toBe('POST');
    expect(res.body.report.reason).toBe('Spam, advertising, or scam');
    expect(res.body.report.reporterEmail).toBe('alice@example.com');
    expect(insertMock).toHaveBeenCalledTimes(1);
  });

  it('POST /api/community/block returns HTTP 400 when blockedUserId is missing', async () => {
    await request(app.getHttpServer())
      .post('/api/community/block')
      .set('Authorization', 'Bearer token-alice')
      .send({})
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/block')
      .set('Authorization', 'Bearer token-alice')
      .send({ userId: 'user_1' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/block')
      .set('Authorization', 'Bearer token-alice')
      .send({ userId: 'user_1', blockedUserId: '   ' })
      .expect(400);

    expect(upsertMock).not.toHaveBeenCalled();
  });

  it('POST /api/community/block takes userId from login token instead of request body', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/community/block')
      .set('Authorization', 'Bearer token-alice')
      .send({ userId: 'spoofed_user', blockedUserId: 'user_2' })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(upsertMock).toHaveBeenCalledTimes(1);
    const insertedRows = upsertMock.mock.calls[0][0];
    expect(insertedRows.some((r: any) => r.userId === 'user_1' && r.blockedUserId === 'user_2')).toBe(true);
    expect(insertedRows.some((r: any) => r.userId === 'spoofed_user')).toBe(false);
  });

  it('GET /api/community/blocked rejects unauthenticated & cross-user queries and returns own list via token', async () => {
    await request(app.getHttpServer())
      .get('/api/community/blocked/VL-STU-2026-00057')
      .set('Authorization', 'Bearer token-alice')
      .expect(403);

    const ownByPath = await request(app.getHttpServer())
      .get('/api/community/blocked/VL-STU-2026-00057')
      .set('Authorization', 'Bearer token-victim')
      .expect(200);
    expect(ownByPath.body).toContain('spam_user');

    const ownNoParam = await request(app.getHttpServer())
      .get('/api/community/blocked')
      .set('Authorization', 'Bearer token-victim')
      .expect(200);
    expect(ownNoParam.body).toContain('spam_user');
  });
});
