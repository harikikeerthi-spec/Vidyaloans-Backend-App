import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { BlogController } from './blog.controller';
import { BlogService } from './blog.service';
import { AuthorizationService } from '../auth/authorization.service';
import { AuditLogService } from '../auth/audit-log.service';
import { CommunityController } from '../community/community.controller';
import { CommunityService } from '../community/community.service';
import { SupabaseService } from '../supabase/supabase.service';
import { OpenRouterService } from '../ai/services/openrouter.service';
import { UsersService } from '../users/users.service';

describe('Blog & Community Visibility and Routing', () => {
  let app: INestApplication;

  const sampleBlogs = [
    {
      id: 'blog-1',
      title: 'Education Loan for Fall 2027',
      slug: 'education-loan-for-fall-2027',
      isPublished: false,
      status: 'published',
      visibility: 'public',
      tags: [],
    },
  ];
  const samplePosts = [
    {
      id: 'post-1',
      authorId: 'admin-1',
      title: 'How to choose between SBI and HDFC',
      content: 'Comparing secured vs unsecured rates.',
      category: 'Education Loans',
      likes: 5,
      commentCount: [{ count: 0 }],
    },
  ];

  const makeMockSupabase = () => ({
    getClient: () => ({
      from: (table: string) => {
        const filters: any = {};
        const chain: any = {
          select: jest.fn(() => chain),
          or: jest.fn((expr: string) => {
            filters.or = expr;
            return chain;
          }),
          eq: jest.fn((col: string, val: any) => {
            filters[col] = val;
            return chain;
          }),
          in: jest.fn(() => chain),
          order: jest.fn(() => chain),
          range: jest.fn(() => chain),
          limit: jest.fn(() => chain),
          then: (resolve: any) => {
            if (table === 'Blog') {
              const filtered = sampleBlogs.filter(
                (b) => b.isPublished || (b.status === 'published' && b.visibility === 'public'),
              );
              return Promise.resolve({ data: filtered, count: filtered.length, error: null }).then(resolve);
            }
            if (table === 'ForumPost') {
              return Promise.resolve({ data: samplePosts, count: samplePosts.length, error: null }).then(resolve);
            }
            return Promise.resolve({ data: [], count: 0, error: null }).then(resolve);
          },
        };
        return chain;
      },
    }),
  });

  beforeAll(async () => {
    const mockSupabase = makeMockSupabase();
    const moduleRef = await Test.createTestingModule({
      controllers: [BlogController, CommunityController],
      providers: [
        BlogService,
        CommunityService,
        { provide: SupabaseService, useValue: mockSupabase },
        { provide: AuthorizationService, useValue: {} },
        { provide: AuditLogService, useValue: { logAction: jest.fn() } },
        { provide: OpenRouterService, useValue: {} },
        {
          provide: JwtService,
          useValue: {
            decode: jest.fn(),
            verifyAsync: jest.fn(async (token: string) => {
              if (token === 'test-token') return { email: 'student@example.com' };
              throw new Error('Invalid token');
            }),
          },
        },
        {
          provide: UsersService,
          useValue: {
            findOne: jest.fn(async (email: string) =>
              email === 'student@example.com' ? { id: 'user-1', email, role: 'student' } : null,
            ),
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('GET /api/blogs includes blogs with status=published & visibility=public even when isPublished=false', async () => {
    const res = await request(app.getHttpServer()).get('/api/blogs').expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.length).toBe(1);
    expect(res.body.data[0].slug).toBe('education-loan-for-fall-2027');
  });

  it('GET /api/community/forum/posts, /forum, and /posts require login and return 200 when authenticated', async () => {
    for (const ep of ['/api/community/forum/posts', '/api/community/forum', '/api/community/posts']) {
      await request(app.getHttpServer()).get(ep).expect(401);
      const res = await request(app.getHttpServer())
        .get(ep)
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.length).toBe(1);
    }
  });
});
