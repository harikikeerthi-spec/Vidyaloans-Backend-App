import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { CommunityController } from './community.controller';
import { CommunityService } from './community.service';
import { SupabaseService } from '../supabase/supabase.service';
import { OpenRouterService } from '../ai/services/openrouter.service';
import { UsersService } from '../users/users.service';

describe('CommunityController WhatsApp-Style Direct Chat Block', () => {
  let app: INestApplication;
  const blockedRows: Array<{ id: string; userId: string; blockedUserId: string }> = [];
  const directMessages: any[] = [];
  const usersTable = [
    { id: 'user-a', email: 'alice@example.com', phone: '9000000001' },
    { id: 'user-b', email: 'bob@example.com', phone: '9000000002' },
  ];

  const makeQueryChain = (table: string) => {
    let filters: Array<(row: any) => boolean> = [];

    const runSelect = () => {
      let rows: any[] = [];
      if (table === 'User') rows = [...usersTable];
      if (table === 'BlockedUser') rows = [...blockedRows];
      if (table === 'DirectMessage') rows = [...directMessages];
      return rows.filter((r) => filters.every((fn) => fn(r)));
    };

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
      or: jest.fn(() => chain),
      order: jest.fn(() => Promise.resolve({ data: runSelect(), error: null })),
      delete: jest.fn(() => {
        const delChain: any = {
          _conds: [] as Array<(r: any) => boolean>,
          eq: jest.fn((col: string, val: any) => {
            delChain._conds.push((r: any) => String(r[col] ?? '').toLowerCase() === String(val ?? '').toLowerCase());
            return delChain;
          }),
          in: jest.fn((col: string, vals: any[]) => {
            const set = new Set((vals || []).map((v) => String(v).toLowerCase()));
            delChain._conds.push((r: any) => set.has(String(r[col] ?? '').toLowerCase()));
            return delChain;
          }),
          then: (resolve: any) => {
            if (table === 'BlockedUser') {
              for (let i = blockedRows.length - 1; i >= 0; i--) {
                if (delChain._conds.every((fn: any) => fn(blockedRows[i]))) {
                  blockedRows.splice(i, 1);
                }
              }
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return delChain;
      }),
      upsert: jest.fn((rows: any[]) => {
        if (table === 'BlockedUser') {
          for (const row of rows) {
            const idx = blockedRows.findIndex(
              (r) => r.userId === row.userId && r.blockedUserId === row.blockedUserId,
            );
            if (idx >= 0) blockedRows[idx] = row;
            else blockedRows.push(row);
          }
        } else if (table === 'DirectMessage') {
          directMessages.push(...rows);
        }
        return Promise.resolve({ data: rows, error: null });
      }),
      insert: jest.fn((rows: any[]) => Promise.resolve({ data: rows, error: null })),
      then: (resolve: any) => Promise.resolve({ data: runSelect(), error: null }).then(resolve),
    };
    return chain;
  };

  beforeAll(async () => {
    const mockSupabase = {
      getClient: () => ({
        from: (table: string) => makeQueryChain(table),
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [CommunityController],
      providers: [
        CommunityService,
        { provide: SupabaseService, useValue: mockSupabase },
        { provide: OpenRouterService, useValue: {} },
        { provide: JwtService, useValue: { verifyAsync: jest.fn(), decode: jest.fn() } },
        { provide: UsersService, useValue: {} },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  beforeEach(() => {
    blockedRows.length = 0;
    directMessages.length = 0;
    (CommunityService as any).blockedUsersMap?.clear();
    (CommunityService as any).inMemoryDirectMessages?.clear();
    (CommunityService as any).inMemoryDirectConversations?.clear();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('blocks direct messaging in both directions until unblocked (WhatsApp-style)', async () => {
    // 1. User A blocks User B by email while User A uses userId
    await request(app.getHttpServer())
      .post('/api/community/block')
      .send({
        userId: 'user-a',
        userEmail: 'alice@example.com',
        blockedUserId: 'bob@example.com',
        blockedUserEmail: 'bob@example.com',
      })
      .expect(201);

    // 2. Blocked user (User B) cannot send message to User A (even targeting userId or email)
    const blockedResB = await request(app.getHttpServer())
      .post('/api/community/direct-chats/send')
      .send({
        senderId: 'user-b',
        senderEmail: 'bob@example.com',
        senderName: 'Bob',
        peerId: 'user-a',
        peerEmail: 'alice@example.com',
        text: 'Hello Alice, are you there?',
      })
      .expect(403);

    expect(blockedResB.body.code).toBe('BLOCKED_BY_USER');
    expect(directMessages.length).toBe(0);

    // 3. Blocker (User A) also cannot send message while User B is blocked
    const blockedResA = await request(app.getHttpServer())
      .post('/api/community/direct-chats/send')
      .send({
        senderId: 'user-a',
        senderEmail: 'alice@example.com',
        senderName: 'Alice',
        peerId: 'user-b',
        peerEmail: 'bob@example.com',
        text: 'Testing while blocked',
      })
      .expect(403);

    expect(blockedResA.body.code).toBe('YOU_BLOCKED_USER');
    expect(directMessages.length).toBe(0);

    // 4. Both users see accurate block status in messages endpoint and block-status endpoint
    const statusForA = await request(app.getHttpServer())
      .get('/api/community/direct-chats/conv_alice_example_com__bob_example_com/messages')
      .query({ userId: 'user-a', email: 'alice@example.com', peerId: 'user-b', peerEmail: 'bob@example.com' })
      .expect(200);
    expect(statusForA.body.blockedByMe).toBe(true);
    expect(statusForA.body.blockedByPeer).toBe(false);
    expect(statusForA.body.isBlocked).toBe(true);

    const statusForB = await request(app.getHttpServer())
      .get('/api/community/block-status')
      .query({ userId: 'user-b', userEmail: 'bob@example.com', peerId: 'user-a', peerEmail: 'alice@example.com' })
      .expect(200);
    expect(statusForB.body.blockedByMe).toBe(false);
    expect(statusForB.body.blockedByPeer).toBe(true);
    expect(statusForB.body.isBlocked).toBe(true);

    // 5. User A unblocks User B
    await request(app.getHttpServer())
      .post('/api/community/unblock')
      .send({
        userId: 'user-a',
        userEmail: 'alice@example.com',
        blockedUserId: 'user-b',
        blockedUserEmail: 'bob@example.com',
      })
      .expect(201);

    // 6. Both User B -> A and User A -> B can message again
    await request(app.getHttpServer())
      .post('/api/community/direct-chats/send')
      .send({
        senderId: 'user-b',
        senderEmail: 'bob@example.com',
        senderName: 'Bob',
        peerId: 'user-a',
        peerEmail: 'alice@example.com',
        text: 'Glad we can chat again!',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/community/direct-chats/send')
      .send({
        senderId: 'user-a',
        senderEmail: 'alice@example.com',
        senderName: 'Alice',
        peerId: 'user-b',
        peerEmail: 'bob@example.com',
        text: 'Yes, welcome back!',
      })
      .expect(201);

    expect(directMessages.length).toBe(2);
  });
});
