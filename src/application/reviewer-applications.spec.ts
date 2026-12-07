import { ApplicationService } from './application.service';
import { UsersService } from '../users/users.service';

describe('Reviewer Applications Gating and Seeding', () => {
  it('returns reviewer sample application when reviewer has 0 DB rows, and empty list for normal users', async () => {
    const usersById: Record<string, any> = {
      'VL-STU-2026-00057': { id: 'VL-STU-2026-00057', email: 'reviewer@vidyaloans.in' },
      'VL-STU-2026-00099': { id: 'VL-STU-2026-00099', email: 'student@example.com' },
    };

    const mockDb: any = {
      from: (table: string) => {
        let eqFilter: Record<string, any> = {};
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            eqFilter[col] = val;
            return chain;
          },
          order: () => Promise.resolve({ data: [], count: 0, error: null }),
          maybeSingle: () => {
            if (table === 'User') {
              return Promise.resolve({ data: usersById[eqFilter['id']] || null, error: null });
            }
            return Promise.resolve({ data: null, error: null });
          },
        };
        return chain;
      },
    };

    const appService = new ApplicationService(
      { getClient: () => mockDb } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { emit: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const reviewerApps = await appService.getUserApplications('VL-STU-2026-00057');
    expect(reviewerApps.data.length).toBe(1);
    expect(reviewerApps.data[0].id).toBe('rev_sample_app_1');

    const regularApps = await appService.getUserApplications('VL-STU-2026-00099');
    expect(regularApps.data.length).toBe(0);
  });

  it('ensureReviewerProfileAndData retries minimal LoanApplication insert if full insert returns a schema error', async () => {
    const insertedPayloads: any[] = [];
    const mockDb: any = {
      from: (table: string) => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          single: () => Promise.resolve({ data: { id: 'VL-STU-2026-00057', email: 'reviewer@vidyaloans.in' }, error: null }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) }),
          insert: (payload: any) => {
            insertedPayloads.push(payload);
            if (insertedPayloads.length === 1) {
              return Promise.resolve({ error: { code: 'PGRST204', message: 'Missing column' } });
            }
            return Promise.resolve({ error: null });
          },
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return chain;
      },
    };

    const usersService = new UsersService(
      { getClient: () => mockDb } as any,
      { emit: jest.fn() } as any,
    );

    await usersService.ensureReviewerProfileAndData('reviewer@vidyaloans.in');
    expect(insertedPayloads.length).toBe(2);
    expect(insertedPayloads[1].userId).toBe('VL-STU-2026-00057');
  });
});
