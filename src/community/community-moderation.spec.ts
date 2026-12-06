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

  beforeAll(async () => {
    const mockSupabase = {
      getClient: () => ({
        from: () => ({
          insert: insertMock,
          upsert: upsertMock,
        }),
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [CommunityController],
      providers: [
        CommunityService,
        { provide: SupabaseService, useValue: mockSupabase },
        { provide: OpenRouterService, useValue: {} },
        { provide: JwtService, useValue: { verifyAsync: jest.fn() } },
        { provide: UsersService, useValue: {} },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  beforeEach(() => {
    insertMock.mockClear();
    upsertMock.mockClear();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('POST /api/community/report returns HTTP 400 for empty or incomplete body', async () => {
    await request(app.getHttpServer())
      .post('/api/community/report')
      .send({})
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .send({ contentId: 'post_1', contentType: 'POST' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .send({ contentId: 'post_1', reason: 'Spam' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .send({ contentType: 'POST', reason: 'Spam' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/report')
      .send({ contentId: '   ', contentType: 'POST', reason: 'Spam' })
      .expect(400);

    expect(insertMock).not.toHaveBeenCalled();
  });

  it('POST /api/community/report succeeds when contentId, contentType, and reason are provided', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/community/report')
      .send({
        contentId: 'post_123',
        contentType: 'post',
        reason: 'Spam, advertising, or scam',
      })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(res.body.report.contentId).toBe('post_123');
    expect(res.body.report.contentType).toBe('POST');
    expect(res.body.report.reason).toBe('Spam, advertising, or scam');
    expect(insertMock).toHaveBeenCalledTimes(1);
  });

  it('POST /api/community/block returns HTTP 400 when userId or blockedUserId is missing', async () => {
    await request(app.getHttpServer())
      .post('/api/community/block')
      .send({})
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/block')
      .send({ userId: 'user_1' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/block')
      .send({ blockedUserId: 'user_2' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/community/block')
      .send({ userId: 'user_1', blockedUserId: '   ' })
      .expect(400);

    expect(upsertMock).not.toHaveBeenCalled();
  });

  it('POST /api/community/block succeeds when both userId and blockedUserId are provided', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/community/block')
      .send({ userId: 'user_1', blockedUserId: 'user_2' })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(upsertMock).toHaveBeenCalledTimes(1);
  });
});
