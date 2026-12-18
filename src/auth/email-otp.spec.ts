import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EmailService } from './email.service';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { UsersService } from '../users/users.service';
import { ReferralService } from '../referral/referral.service';
import { FirebaseAuthService } from './firebase-auth.service';
import { SupabaseService } from '../supabase/supabase.service';

describe('Email OTP fixes', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it('EmailService throws instead of silently succeeding when no mail credentials exist', async () => {
    delete process.env.EMAIL_USER;
    delete process.env.EMAIL_PASS;
    delete process.env.EMAIL_FROM;
    delete process.env.RESEND_API_KEY;

    const emailService = new EmailService();
    await expect(emailService.sendOtp('sai@gmail.com', '123456')).rejects.toThrow(
      /not configured/i,
    );
  });

  it('EmailService uses EMAIL_USER as valid From fallback instead of [EMAIL_ADDRESS]', async () => {
    process.env.EMAIL_USER = 'support@vidyaloans.in';
    process.env.EMAIL_PASS = 'test-pass';
    delete process.env.EMAIL_FROM;
    delete process.env.RESEND_API_KEY;

    const emailService = new EmailService();
    const sendMailSpy = jest
      .spyOn((emailService as any).transporter, 'sendMail')
      .mockResolvedValue({ messageId: 'ok' });

    await emailService.sendOtp('sai@gmail.com', '654321');
    expect(sendMailSpy).toHaveBeenCalledTimes(1);
    const mailArgs = sendMailSpy.mock.calls[0][0] as any;
    expect(mailArgs.from).toContain('support@vidyaloans.in');
    expect(mailArgs.from).not.toContain('[EMAIL_ADDRESS]');
    expect(mailArgs.text).toContain('5 minutes');
  });

  it('EmailService retries with EMAIL_USER when custom EMAIL_FROM is rejected as unowned sender', async () => {
    process.env.EMAIL_USER = 'support@vidyaloans.in';
    process.env.EMAIL_PASS = 'test-pass';
    process.env.EMAIL_FROM = '"VidyaLoan" <noreply@vidyaloan.com>';
    delete process.env.RESEND_API_KEY;

    const emailService = new EmailService();
    const sendMailSpy = jest
      .spyOn((emailService as any).transporter, 'sendMail')
      .mockRejectedValueOnce(
        Object.assign(new Error('553 Sender address rejected: not owned by user'), {
          responseCode: 553,
        }),
      )
      .mockResolvedValueOnce({ messageId: 'ok-fallback' });

    await emailService.sendOtp('sai@gmail.com', '654321');
    expect(sendMailSpy).toHaveBeenCalledTimes(2);
    expect((sendMailSpy.mock.calls[1][0] as any).from).toContain('support@vidyaloans.in');
  });

  it('EmailService handles non-email IAM SMTP username (AWS SES) and classifies 554 unverified identity', async () => {
    process.env.SMTP_HOST = 'email-smtp.ap-south-1.amazonaws.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'IAM_SMTP_USERNAME';
    process.env.SMTP_PASS = 'smtp-secret';
    process.env.MAIL_FROM = '"VidyaLoans <support@vidyaloans.in>"';
    delete process.env.EMAIL_HOST;
    delete process.env.EMAIL_USER;
    delete process.env.EMAIL_PASS;
    delete process.env.EMAIL_FROM;

    const emailService = new EmailService();
    const sendMailSpy = jest
      .spyOn((emailService as any).transporter, 'sendMail')
      .mockRejectedValueOnce(
        Object.assign(
          new Error('554 Message rejected: Email address is not verified.'),
          { responseCode: 554 },
        ),
      );

    await expect(emailService.sendOtp('sai@gmail.com', '654321')).rejects.toThrow(/not verified/);
    expect(sendMailSpy).toHaveBeenCalledTimes(1);
    expect((sendMailSpy.mock.calls[0][0] as any).from).toBe('VidyaLoans <support@vidyaloans.in>');
    expect(
      EmailService.classifyError(
        Object.assign(new Error('554 Message rejected: Email address is not verified.'), {
          responseCode: 554,
        }),
      ),
    ).toBe('SES_IDENTITY_NOT_VERIFIED');
  });

  it('AuthService.sendOtpUnified accepts <8 char usernames, suppresses raw otp leak, and returns failure when email fails', async () => {
    const usersService = {
      findOne: jest.fn().mockResolvedValue(null),
      updateRefreshToken: jest.fn().mockResolvedValue(undefined),
    } as any;
    const emailService = {
      sendOtp: jest.fn().mockRejectedValue(new Error('SMTP down')),
    } as any;
    const jwtService = { sign: jest.fn().mockReturnValue('tok') } as any;
    const configService = { get: jest.fn().mockReturnValue('30d') } as any;
    const eventEmitter = { emit: jest.fn() } as any;
    const firebaseAuthService = {} as any;

    const authService = new AuthService(
      usersService,
      emailService,
      jwtService,
      configService,
      eventEmitter,
      firebaseAuthService,
    );

    const failRes = await authService.sendOtpUnified('Sai@Gmail.com');
    expect(failRes.success).toBe(false);
    expect(emailService.sendOtp).toHaveBeenCalledWith(
      'sai@gmail.com',
      expect.stringMatching(/^\d{6}$/),
    );
    expect((failRes as any).otp).toBeUndefined();

    // Now test successful email delivery + OTP verification
    emailService.sendOtp.mockResolvedValueOnce(undefined);
    const okRes = await authService.sendOtpUnified('Sai@Gmail.com');
    expect(okRes.success).toBe(true);
    expect((okRes as any).otp).toBeUndefined();
    const issuedOtp = emailService.sendOtp.mock.calls[1][1];

    // Stored OTP can verify with mixed-case email
    usersService.create = jest.fn().mockResolvedValue({
      id: 'u1',
      email: 'sai@gmail.com',
      firstName: null,
      lastName: null,
      phoneNumber: null,
      dateOfBirth: null,
      role: 'user',
    });
    emailService.sendWelcomeEmail = jest.fn().mockResolvedValue(undefined);
    const verifyRes = await authService.verifyOtpUnified('SAI@gmail.com', issuedOtp);
    expect(verifyRes.success).toBe(true);
  });
});

describe('AuthController OTP rate limiting, lockout & anti-enumeration', () => {
  let app: INestApplication;
  let emailServiceMock: { sendOtp: jest.Mock; sendWelcomeEmail: jest.Mock };
  let usersServiceMock: {
    findOne: jest.Mock;
    create: jest.Mock;
    updateRefreshToken: jest.Mock;
    ensureReviewerProfileAndData: jest.Mock;
  };

  beforeEach(async () => {
    emailServiceMock = {
      sendOtp: jest.fn().mockResolvedValue(undefined),
      sendWelcomeEmail: jest.fn().mockResolvedValue(undefined),
    };
    usersServiceMock = {
      findOne: jest.fn(async (email: string) => {
        if (email === 'registered@example.com') {
          return {
            id: 'u-reg',
            email: 'registered@example.com',
            firstName: 'Reg',
            lastName: 'User',
            phoneNumber: '9876543211',
            dateOfBirth: '1999-01-01',
            role: 'user',
          };
        }
        if (email === 'reviewer@vidyaloans.in') {
          return {
            id: 'VL-STU-2026-00057',
            email: 'reviewer@vidyaloans.in',
            firstName: 'Google',
            lastName: 'Reviewer',
            phoneNumber: '9876543210',
            dateOfBirth: '1998-05-15',
            role: 'user',
          };
        }
        return null;
      }),
      create: jest.fn(async ({ email }: { email: string }) => ({
        id: 'u-new',
        email,
        firstName: null,
        lastName: null,
        phoneNumber: null,
        dateOfBirth: null,
        role: 'user',
      })),
      updateRefreshToken: jest.fn().mockResolvedValue(undefined),
      ensureReviewerProfileAndData: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        AuthService,
        { provide: UsersService, useValue: usersServiceMock },
        { provide: EmailService, useValue: emailServiceMock },
        { provide: JwtService, useValue: { sign: jest.fn().mockReturnValue('jwt-token') } },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('30d') } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: FirebaseAuthService, useValue: {} },
        { provide: ReferralService, useValue: { recordReferral: jest.fn() } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  it('gives the exact same /auth/send-otp answer for registered and unregistered emails without userExists', async () => {
    const regRes = await request(app.getHttpServer())
      .post('/api/auth/send-otp')
      .set('x-forwarded-for', '198.51.100.10')
      .send({ email: 'registered@example.com' })
      .expect(201);

    const unregRes = await request(app.getHttpServer())
      .post('/api/auth/send-otp')
      .set('x-forwarded-for', '198.51.100.11')
      .send({ email: 'unregistered@example.com' })
      .expect(201);

    expect(regRes.body).toEqual(unregRes.body);
    expect(regRes.body.userExists).toBeUndefined();
    expect(regRes.body.success).toBe(true);
  });

  it('locks sign-in after 5 wrong OTP attempts to /auth/verify-otp and rejects subsequent guesses with 429', async () => {
    await request(app.getHttpServer())
      .post('/api/auth/send-otp')
      .set('x-forwarded-for', '198.51.100.20')
      .send({ email: 'qa-ratelimit-30104@example.com' })
      .expect(201);

    const realOtp = emailServiceMock.sendOtp.mock.calls[0][1];

    for (let i = 1; i <= 4; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/verify-otp')
        .send({ email: 'qa-ratelimit-30104@example.com', otp: `00000${i}` })
        .expect(400);
    }

    // 5th wrong OTP locks the account with HTTP 429
    await request(app.getHttpServer())
      .post('/api/auth/verify-otp')
      .send({ email: 'qa-ratelimit-30104@example.com', otp: '000005' })
      .expect(429);

    // Even retries 6..12 (and even the real OTP while locked) are rejected with 429
    for (let i = 6; i <= 12; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/verify-otp')
        .send({ email: 'qa-ratelimit-30104@example.com', otp: realOtp })
        .expect(429);
    }
  });

  it('expires OTPs after 5 minutes', async () => {
    const baseNow = 1_750_000_000_000;
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);

    await request(app.getHttpServer())
      .post('/api/auth/send-otp')
      .set('x-forwarded-for', '198.51.100.25')
      .send({ email: 'expiry-test@example.com' })
      .expect(201);

    const realOtp = emailServiceMock.sendOtp.mock.calls[0][1];

    // Advance 5 minutes + 1 second
    nowSpy.mockReturnValue(baseNow + 5 * 60 * 1000 + 1000);

    const res = await request(app.getHttpServer())
      .post('/api/auth/verify-otp')
      .send({ email: 'expiry-test@example.com', otp: realOtp })
      .expect(400);

    expect(res.body.message).toMatch(/expired/i);
    nowSpy.mockRestore();
  });

  it('limits /auth/send-otp per email and per IP/device within an hour', async () => {
    // 1. Per-email limit (max 3/hour)
    for (let i = 1; i <= 3; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/send-otp')
        .set('x-forwarded-for', `198.51.100.3${i}`)
        .send({ email: 'qa-ratelimit-30104@example.com' })
        .expect(201);
    }
    await request(app.getHttpServer())
      .post('/api/auth/send-otp')
      .set('x-forwarded-for', '198.51.100.39')
      .send({ email: 'qa-ratelimit-30104@example.com' })
      .expect(429);
    expect(emailServiceMock.sendOtp).toHaveBeenCalledTimes(3);

    // 2. Per-IP limit across multiple distinct emails (max 5/hour)
    for (let i = 1; i <= 5; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/send-otp')
        .set('x-forwarded-for', '203.0.113.99')
        .send({ email: `flood-${i}@example.com` })
        .expect(201);
    }
    await request(app.getHttpServer())
      .post('/api/auth/send-otp')
      .set('x-forwarded-for', '203.0.113.99')
      .send({ email: 'flood-6@example.com' })
      .expect(429);

    // 3. Per-device header limit across rotating IPs (max 5/hour)
    for (let i = 1; i <= 5; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/send-otp')
        .set('x-forwarded-for', `203.0.113.1${i}`)
        .set('x-device-id', 'dev-attacker-1')
        .send({ email: `devflood-${i}@example.com` })
        .expect(201);
    }
    await request(app.getHttpServer())
      .post('/api/auth/send-otp')
      .set('x-forwarded-for', '203.0.113.199')
      .set('x-device-id', 'dev-attacker-1')
      .send({ email: 'devflood-6@example.com' })
      .expect(429);
  });

  it('keeps reviewer@vidyaloans.in out of send-otp rate limits and verify-otp lockouts', async () => {
    for (let i = 0; i < 8; i++) {
      const sendRes = await request(app.getHttpServer())
        .post('/api/auth/send-otp')
        .set('x-forwarded-for', '198.51.100.77')
        .send({ email: 'reviewer@vidyaloans.in' })
        .expect(201);
      expect(sendRes.body).toEqual({
        success: true,
        message: 'OTP sent successfully',
      });
    }

    for (let i = 0; i < 8; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/verify-otp')
        .send({ email: 'reviewer@vidyaloans.in', otp: '999999' })
        .expect(400);
    }

    const okRes = await request(app.getHttpServer())
      .post('/api/auth/verify-otp')
      .send({ email: 'reviewer@vidyaloans.in', otp: '123456' })
      .expect(201);

    expect(okRes.body.success).toBe(true);
    expect(okRes.body.access_token).toBe('jwt-token');
  });

  it('UsersService.create uses top-1 studentId lookup + cached sequence and skips referralCode pre-scan', async () => {
    const queryLog: string[] = [];
    let limitCalledWith: number | null = null;
    const mockDb: any = {
      from: (table: string) => {
        const chain: any = {
          _cols: '',
          select: jest.fn((cols: string) => {
            chain._cols = cols;
            queryLog.push(`select:${table}:${cols}`);
            return chain;
          }),
          like: jest.fn(() => chain),
          order: jest.fn(() => chain),
          limit: jest.fn((n: number) => {
            limitCalledWith = n;
            return Promise.resolve({
              data: [{ id: `VL-STU-${new Date().getFullYear()}-00024` }],
              error: null,
            });
          }),
          eq: jest.fn(() => chain),
          insert: jest.fn((payload: any) => {
            queryLog.push(`insert:${table}:${payload.id}`);
            return {
              select: () => ({
                single: () => Promise.resolve({ data: { ...payload }, error: null }),
              }),
            };
          }),
        };
        return chain;
      },
    };

    const usersService = new UsersService(
      { getClient: () => mockDb } as unknown as SupabaseService,
      { emit: jest.fn() } as any,
    );

    const year = new Date().getFullYear();
    const u1 = await usersService.create({ email: 'fast1@example.com' });
    const u2 = await usersService.create({ email: 'fast2@example.com' });

    expect(u1.id).toBe(`VL-STU-${year}-00025`);
    expect(u2.id).toBe(`VL-STU-${year}-00026`);
    expect(limitCalledWith).toBe(1);
    expect(queryLog.filter((q) => q === 'select:User:id').length).toBe(1);
  });

  it('UsersService.ensureReviewerProfileAndData caches verified reviewer profile across repeat logins', async () => {
    let userQueries = 0;
    const mockDb: any = {
      from: (table: string) => {
        const chain: any = {
          select: jest.fn(() => {
            if (table === 'User') userQueries++;
            return chain;
          }),
          eq: jest.fn(() => chain),
          single: jest.fn(() =>
            Promise.resolve({
              data: {
                id: 'VL-STU-2026-00057',
                email: 'reviewer@vidyaloans.in',
                firstName: 'Google',
                lastName: 'Reviewer',
                phoneNumber: '9876543210',
                dateOfBirth: '1998-05-15',
                goal: 'Master of Science in Computer Science',
                studyDestination: 'United States',
                targetUniversity: 'Rochester Institute of Technology (RIT)',
              },
              error: null,
            }),
          ),
          then: (resolve: any) =>
            Promise.resolve({ data: [{ id: 'rev-app-1' }], error: null }).then(resolve),
        };
        return chain;
      },
    };

    const usersService = new UsersService(
      { getClient: () => mockDb } as unknown as SupabaseService,
      { emit: jest.fn() } as any,
    );

    const first = await usersService.ensureReviewerProfileAndData('reviewer@vidyaloans.in');
    const second = await usersService.ensureReviewerProfileAndData('reviewer@vidyaloans.in');

    expect(first?.id).toBe('VL-STU-2026-00057');
    expect(second?.id).toBe('VL-STU-2026-00057');
    expect(userQueries).toBe(1);
  });
});
