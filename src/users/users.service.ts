import { Injectable, BadRequestException } from '@nestjs/common';
import { randomInt, randomUUID } from 'crypto';
import { extractFullNameFromOcrRaw } from '../ai/utils/ocr-fields.util';
import { SupabaseService } from '../supabase/supabase.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

@Injectable()
export class UsersService {
  private static readonly REVIEWER_CACHE_TTL_MS = 10 * 60 * 1000;
  private reviewerEnsureCache: { user: any; verifiedAt: number } | null = null;
  private lastStudentSeqByPrefix = new Map<string, number>();

  private get db() {
    return this.supabase.getClient();
  }

  constructor(
    private supabase: SupabaseService,
    private eventEmitter: EventEmitter2,
  ) { }

  private parseDate(dateStr: string | null | undefined): string | null {
    if (!dateStr) return null;

    // Try native parsing first (e.g., ISO, YYYY-MM-DD)
    let d = new Date(dateStr);
    if (!isNaN(d.getTime())) return d.toISOString();

    // Try DD-MM-YYYY or DD/MM/YYYY
    const parts = dateStr.split(/[-/]/);
    if (parts.length === 3) {
      const day = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const year = parseInt(parts[2], 10);

      // Simple validation for numbers
      if (!isNaN(day) && !isNaN(month) && !isNaN(year)) {
        d = new Date(year, month, day);
        if (!isNaN(d.getTime())) return d.toISOString();
      }
    }

    return null;
  }

  private safeISO(dateSource: any): string {
    if (!dateSource) return new Date().toISOString();
    const d = dateSource instanceof Date ? dateSource : new Date(dateSource);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }

  /**
   * Converts a UTC date/time to India Standard Time (IST) format
   * IST is UTC+5:30
   * Returns format: YYYY-MM-DD HH:MM:SS IST
   */
  private convertToIndiaTime(utcDate: string | Date | null | undefined): string | null {
    if (!utcDate) return null;
    
    try {
      const date = utcDate instanceof Date ? utcDate : new Date(utcDate);
      if (isNaN(date.getTime())) return null;

      // Convert to IST (UTC+5:30)
      const istDate = new Date(date.getTime() + (5.5 * 60 * 60 * 1000));
      
      const year = istDate.getUTCFullYear();
      const month = String(istDate.getUTCMonth() + 1).padStart(2, '0');
      const day = String(istDate.getUTCDate()).padStart(2, '0');
      const hours = String(istDate.getUTCHours()).padStart(2, '0');
      const minutes = String(istDate.getUTCMinutes()).padStart(2, '0');
      const seconds = String(istDate.getUTCSeconds()).padStart(2, '0');

      return `${year}-${month}-${day} ${hours}:${minutes}:${seconds} IST`;
    } catch (e) {
      console.error('[UsersService.convertToIndiaTime] Error:', e);
      return null;
    }
  }

  async findOne(email: string) {
    try {
      const { data, error } = await this.db.from('User').select('*').eq('email', email).single();
      if (error && error.code !== 'PGRST116') { // PGRST116 is "no rows returned"
        console.error(`[UsersService.findOne] Supabase error for ${email}:`, error);
      }
      return data;
    } catch (e) {
      console.error(`[UsersService.findOne] Fatal error for ${email}:`, e);
      throw e;
    }
  }

  async findById(id: string) {
    const { data } = await this.db.from('User').select('*').eq('id', id).single();
    return data;
  }

  private async ensureReviewerSampleApplication(userId: string) {
    const { data: existingApps } = await this.db.from('LoanApplication').select('id').eq('userId', userId);
    if (existingApps && existingApps.length > 0) {
      return;
    }

    const nowIso = new Date().toISOString();
    const submittedIso = new Date(Date.now() - 3 * 86400000).toISOString();
    const appId = randomUUID();
    const appNumber = `APP-${Date.now().toString().slice(-6)}`;

    const { error: appInsertError } = await this.db.from('LoanApplication').insert({
      id: appId,
      applicationNumber: appNumber,
      userId,
      bank: 'Avanse Financial Services',
      loanType: 'Unsecured Education Loan',
      amount: 3500000,
      tenure: 120,
      purpose: 'Higher Education Tuition and Living Expenses',
      firstName: 'Google',
      lastName: 'Reviewer',
      email: 'reviewer@vidyaloans.in',
      phone: '+919876543210',
      dateOfBirth: '1998-05-15',
      gender: 'Male',
      nationality: 'Indian',
      address: '42 Knowledge Park',
      city: 'Hyderabad',
      state: 'Telangana',
      pincode: '500081',
      country: 'United States',
      employmentType: 'Salaried',
      universityName: 'Rochester Institute of Technology (RIT)',
      courseName: 'MS in Computer Science',
      courseDuration: 24,
      admissionStatus: 'Admitted',
      hasCoApplicant: true,
      coApplicantName: 'Ramesh Sharma',
      coApplicantRelation: 'Father',
      coApplicantPhone: '+919876543211',
      coApplicantIncome: 1200000,
      status: 'in_review',
      stage: 'document_verification',
      progress: 45,
      submittedAt: submittedIso,
      updatedAt: nowIso,
    });

    if (appInsertError) {
      console.warn('[UsersService.ensureReviewerProfileAndData] Full LoanApplication insert failed, retrying minimal insert:', appInsertError);
      const { error: minimalError } = await this.db.from('LoanApplication').insert({
        id: appId,
        applicationNumber: appNumber,
        userId,
        bank: 'Avanse Financial Services',
        loanType: 'Unsecured Education Loan',
        amount: 3500000,
        tenure: 120,
        purpose: 'Higher Education Tuition and Living Expenses',
        firstName: 'Google',
        lastName: 'Reviewer',
        email: 'reviewer@vidyaloans.in',
        phone: '+919876543210',
        country: 'United States',
        universityName: 'Rochester Institute of Technology (RIT)',
        courseName: 'MS in Computer Science',
        status: 'in_review',
        stage: 'document_verification',
        progress: 45,
        submittedAt: submittedIso,
        updatedAt: nowIso,
      });
      if (minimalError) {
        console.error('[UsersService.ensureReviewerProfileAndData] Minimal LoanApplication insert also failed:', minimalError);
      }
    }
  }

  async ensureReviewerProfileAndData(email: string) {
    if (email.toLowerCase().trim() !== 'reviewer@vidyaloans.in') return null;

    const now = Date.now();
    if (
      this.reviewerEnsureCache &&
      now - this.reviewerEnsureCache.verifiedAt < UsersService.REVIEWER_CACHE_TTL_MS
    ) {
      return this.reviewerEnsureCache.user;
    }

    try {
      let existing = await this.findOne(email);

      if (!existing) {
        existing = await this.create({
          email: 'reviewer@vidyaloans.in',
          firstName: 'Google',
          lastName: 'Reviewer',
          phoneNumber: '9876543210',
          role: 'user',
        });
      }
      const userId = existing.id;

      const needsCoreUpdate =
        existing.firstName !== 'Google' ||
        existing.lastName !== 'Reviewer' ||
        existing.phoneNumber !== '9876543210' ||
        !existing.dateOfBirth;

      const needsProfileUpdate =
        existing.goal !== 'Master of Science in Computer Science' ||
        existing.studyDestination !== 'United States' ||
        existing.targetUniversity !== 'Rochester Institute of Technology (RIT)';

      const parallelOps: Array<Promise<any>> = [];

      if (needsCoreUpdate) {
        parallelOps.push(
          Promise.resolve(
            this.db
              .from('User')
              .update({
                firstName: 'Google',
                lastName: 'Reviewer',
                phoneNumber: '9876543210',
                mobile: '9876543210',
                dateOfBirth: '1998-05-15',
                updatedAt: new Date().toISOString(),
              })
              .eq('id', userId),
          ).then(({ error }) => {
            if (error) {
              console.warn('[UsersService.ensureReviewerProfileAndData] Core user update warning:', error);
            }
          }),
        );
      }

      if (needsProfileUpdate) {
        parallelOps.push(
          Promise.resolve(
            this.db
              .from('User')
              .update({
                goal: 'Master of Science in Computer Science',
                studyDestination: 'United States',
                targetUniversity: 'Rochester Institute of Technology (RIT)',
                courseName: 'MS in Computer Science',
                intakeSeason: 'Fall 2026',
                bachelorsDegree: 'B.Tech in Computer Science',
                gpa: 3.8,
                workExp: 2,
                entranceTest: 'GRE',
                entranceScore: '320',
              })
              .eq('id', userId),
          ).then(({ error }) => {
            if (error) {
              console.warn('[UsersService.ensureReviewerProfileAndData] Optional profile update warning:', error);
            }
          }),
        );
      }

      parallelOps.push(this.ensureReviewerSampleApplication(userId));
      await Promise.all(parallelOps);

      const resolvedUser = {
        ...existing,
        firstName: 'Google',
        lastName: 'Reviewer',
        phoneNumber: '9876543210',
        mobile: '9876543210',
        dateOfBirth: existing.dateOfBirth || '1998-05-15',
      };
      this.reviewerEnsureCache = { user: resolvedUser, verifiedAt: Date.now() };
      return resolvedUser;
    } catch (err) {
      console.error('[UsersService.ensureReviewerProfileAndData] Error:', err);
      return null;
    }
  }

  async findByMobile(mobile: string) {
    const cleanDigits = (mobile || '').replace(/\D/g, '');
    const clean10 =
      cleanDigits.length > 10 && cleanDigits.startsWith('91')
        ? cleanDigits.slice(-10)
        : cleanDigits.length >= 10
        ? cleanDigits.slice(-10)
        : cleanDigits;

    if (!clean10 || clean10.length < 6) {
      return null;
    }

    // Build PostgREST-safe query parameters.
    // In PostgREST .or() URL parameters:
    // - '+' must be URL-encoded as '%2B'
    // - Spaces must be URL-encoded as '%20'
    // - '%' wildcard for ILIKE must be URL-encoded as '%25'
    const orFilter = [
      `mobile.eq.${clean10}`,
      `phoneNumber.eq.${clean10}`,
      `mobile.eq.91${clean10}`,
      `phoneNumber.eq.91${clean10}`,
      `mobile.eq.%2B91${clean10}`,
      `phoneNumber.eq.%2B91${clean10}`,
      `mobile.eq.%2B91%20${clean10}`,
      `phoneNumber.eq.%2B91%20${clean10}`,
      `mobile.ilike.%25${clean10}`,
      `phoneNumber.ilike.%25${clean10}`,
    ].join(',');

    const { data, error } = await this.db
      .from('User')
      .select('*')
      .or(orFilter)
      .order('createdAt', { ascending: false })
      .limit(10);

    if (error) {
      console.error('[UsersService.findByMobile] Query error:', error);
    }

    if (!data || data.length === 0) return null;

    // 1. Highest priority: User who has completed profile with real email, names, and DOB
    const completed = data.find(
      (u) =>
        u.firstName &&
        u.lastName &&
        u.dateOfBirth &&
        u.email &&
        !String(u.email).includes('@phone.vidyaloans.in'),
    );
    if (completed) return completed;

    // 2. User with real email (not a phone placeholder)
    const withRealEmail = data.find(
      (u) => u.email && !String(u.email).includes('@phone.vidyaloans.in'),
    );
    if (withRealEmail) return withRealEmail;

    // 3. User with names or DOB
    const withDetails = data.find((u) => u.firstName || u.lastName || u.dateOfBirth);
    if (withDetails) return withDetails;

    return data[0];
  }

  /**
   * Generate the next sequential student/user ID
   * Returns format: VL-STU-{YEAR}-{5-digit sequential}
   * Properly handles numeric sorting to find the highest sequential number
   */
  private async generateSequentialStudentId(): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `VL-STU-${year}-`;

    const cachedSeq = this.lastStudentSeqByPrefix.get(prefix);
    if (cachedSeq !== undefined) {
      const nextSeq = cachedSeq + 1;
      this.lastStudentSeqByPrefix.set(prefix, nextSeq);
      return `${prefix}${String(nextSeq).padStart(5, '0')}`;
    }

    try {
      const { data: topRows, error } = await this.db
        .from('User')
        .select('id')
        .like('id', `${prefix}%`)
        .order('id', { ascending: false })
        .limit(1);

      if (error) {
        console.error('[UsersService] Error fetching student IDs:', error);
      }

      let nextSeq = 1;

      if (topRows && topRows.length > 0 && topRows[0]?.id) {
        const suffix = String(topRows[0].id).substring(prefix.length);
        const parsed = parseInt(suffix, 10);
        if (!isNaN(parsed) && parsed > 0) {
          nextSeq = parsed + 1;
        }
      }

      this.lastStudentSeqByPrefix.set(prefix, nextSeq);
      return `${prefix}${String(nextSeq).padStart(5, '0')}`;
    } catch (err) {
      console.error('[UsersService] Failed to generate sequential student ID, falling back to random:', err);
      const seq = String(randomInt(1, 100_000)).padStart(5, '0');
      return `${prefix}${seq}`;
    }
  }

  /**
   * Generate sequential staff ID with format VL-STF-{3-digit}
   * Fetches the highest existing staff ID and increments by 1
   */
  private async generateSequentialStaffId(): Promise<string> {
    const prefix = 'VL-STF-';

    try {
      // Fetch all staff IDs — if staffId column doesn't exist in schema cache
      // (PGRST204), fall through to the catch block and use a random ID
      const { data: allIds, error } = await this.db
        .from('User')
        .select('staffId')
        .not('staffId', 'is', null)
        .like('staffId', `${prefix}%`);

      if (error) {
        if (error.code === 'PGRST204') {
          console.warn('[UsersService] staffId column not in schema cache — using random staff ID fallback');
          const seq = String(Math.floor(Math.random() * 1_000)).padStart(3, '0');
          return `${prefix}${seq}`;
        }
        console.error('[UsersService] Error fetching staff IDs:', error);
      }

      let nextSeq = 1;

      if (allIds && allIds.length > 0) {
        // Extract numeric suffixes and find the maximum
        const numericIds = allIds
          .map(u => {
            if (!u.staffId) return 0;
            const suffix = u.staffId.substring(prefix.length);
            const num = parseInt(suffix, 10);
            return isNaN(num) ? 0 : num;
          })
          .filter(n => n > 0);

        if (numericIds.length > 0) {
          nextSeq = Math.max(...numericIds) + 1;
        }
      }

      return `${prefix}${String(nextSeq).padStart(3, '0')}`;
    } catch (err) {
      console.error('[UsersService] Failed to generate sequential staff ID, falling back to random:', err);
      const seq = String(Math.floor(Math.random() * 1_000)).padStart(3, '0');
      return `${prefix}${seq}`;
    }
  }

  /**
   * djb2 hash of an email → stable fixed-width numeric suffix.
   * Same email always produces the same number.
   * Used for agents and banks.
   */
  private emailToNum(email: string, digits: number): string {
    let hash = 5381;
    const lower = email.toLowerCase().trim();
    for (let i = 0; i < lower.length; i++) {
      hash = ((hash << 5) + hash + lower.charCodeAt(i)) >>> 0; // unsigned 32-bit
    }
    const max = Math.pow(10, digits);
    return String(hash % max).padStart(digits, '0');
  }

  /**
   * Generate a role-based user ID:
   *  - student / user  →  VL-STU-{YEAR}-{5-digit sequential}
   *  - staff           →  VL-STF-{3-digit sequential}
   *  - agent           →  VL-AGT-{5-digit from email}
   *  - bank            →  VL-BNK-{3-digit from email}
   *
   * Students/users get sequential IDs. Staff get sequential staff IDs. Agents/banks use email-derived hash.
   */
  private generateNonStudentUserId(role?: string, email?: string): string {
    if (email) {
      if (role === 'agent') return `VL-AGT-${this.emailToNum(email, 5)}`;
      if (role === 'bank')  return `VL-BNK-${this.emailToNum(email, 3)}`;
    }

    // Fallback: random (no email supplied)
    const seq5 = String(randomInt(0, 100_000)).padStart(5, '0');
    if (role === 'agent') return `VL-AGT-${seq5}`;
    if (role === 'bank')  return `VL-BNK-${String(randomInt(0, 1_000)).padStart(3, '0')}`;
    return `VL-AGT-${seq5}`; // default fallback
  }

  private async createUniqueUserId(role?: string, email?: string): Promise<string> {
    const effectiveRole = role || 'user';

    // Students/users get sequential IDs
    if (effectiveRole === 'user' || effectiveRole === 'student') {
      return await this.generateSequentialStudentId();
    }

    // Staff get sequential staff IDs
    if (effectiveRole === 'staff') {
      return await this.generateSequentialStaffId();
    }

    // Agents and banks use email-derived approach
    if (email) {
      const id = this.generateNonStudentUserId(effectiveRole, email);
      const existing = await this.findById(id);
      if (!existing) return id;
      // Hash collision – fall through to random
      console.warn(`[UsersService] Hash collision for email ${email}, falling back to random ID`);
    }

    // Fallback: random IDs for agents/banks
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = this.generateNonStudentUserId(effectiveRole);
      const existing = await this.findById(id);
      if (!existing) return id;
    }
    throw new Error('Unable to generate a unique user ID');
  }

  private generateReferralCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = 'VL-';
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(randomInt(0, chars.length));
    }
    return code;
  }

  async create(data: {
    email: string;
    firstName?: string;
    lastName?: string;
    phoneNumber?: string;
    dateOfBirth?: string;
    mobile?: string;
    password?: string;
    role?: string;
  }) {
    const dobDate = this.parseDate(data.dateOfBirth);
    const now = new Date();
    const registeredAtIndia = this.convertToIndiaTime(now);

    const effectiveRole = data.role || 'user';
    const staffIdPromise =
      effectiveRole === 'staff' ? this.generateSequentialStaffId() : Promise.resolve(null);

    let lastError: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const [id, staffId] = await Promise.all([
        this.createUniqueUserId(data.role, data.email),
        staffIdPromise,
      ]);
      const referralCode = this.generateReferralCode();

      const insertPayload: any = {
        id,
        email: data.email,
        firstName: data.firstName || null,
        lastName: data.lastName || null,
        phoneNumber: data.phoneNumber || null,
        dateOfBirth: dobDate,
        mobile: data.mobile || '',
        password: data.password || '',
        role: effectiveRole,
        registeredAtIndia: registeredAtIndia,
        referralCode,
      };

      if (effectiveRole === 'staff' && staffId) {
        insertPayload.staffId = staffId;
      }

      const { data: user, error } = await this.db
        .from('User')
        .insert(insertPayload)
        .select()
        .single();

      if (!error) {
        console.log('User created in DB:', { user, keys: Object.keys(user || {}), hasId: !!user?.id, staffId: user?.staffId });
        return user;
      }

      lastError = error;
      if (error.code === '23505') {
        const yearPrefix = `VL-STU-${new Date().getFullYear()}-`;
        this.lastStudentSeqByPrefix.delete(yearPrefix);
        continue;
      }

      console.error('Supabase insert error:', error);
      throw error;
    }

    console.error('Supabase insert error after retries:', lastError);
    throw lastError;
  }

  async findAll(limit?: number, offset?: number, search?: string, role?: string) {
    let query = this.db.from('User').select('*', { count: 'exact' });
    
    if (search) {
      query = query.or(`firstName.ilike.%${search}%,lastName.ilike.%${search}%,email.ilike.%${search}%`);
    }

    if (role && role !== 'all') {
      query = query.eq('role', role);
    }

    query = query.order('createdAt', { ascending: false });

    if (limit !== undefined) {
      const from = offset || 0;
      const to = from + limit - 1;
      query = query.range(from, to);
    }
    
    const { data, count, error } = await query;
    if (error) throw error;
    
    return {
      data: data || [],
      total: count || 0
    };
  }

  async getUserStats() {
    const { count: total } = await this.db.from('User').select('*', { count: 'exact', head: true });
    const { count: student } = await this.db.from('User').select('*', { count: 'exact', head: true }).eq('role', 'student');
    const { count: bank } = await this.db.from('User').select('*', { count: 'exact', head: true }).eq('role', 'bank');
    const { count: staff } = await this.db.from('User').select('*', { count: 'exact', head: true }).eq('role', 'staff');
    
    return {
      total: total || 0,
      student: student || 0,
      bank: bank || 0,
      staff: staff || 0,
      other: (total || 0) - (student || 0) - (bank || 0) - (staff || 0)
    };
  }

  async updateUserDetails(
    email: string,
    firstName: string,
    lastName: string,
    phoneNumber: string,
    dateOfBirth: string,
    profileImage?: string,
    userId?: string,
  ) {
    const normalizedEmail = (email || '').trim().toLowerCase();
    const digitsPhone = (phoneNumber || '').replace(/\D/g, '');
    const normalizedPhone =
      digitsPhone.length > 10 && digitsPhone.startsWith('91')
        ? digitsPhone.slice(-10)
        : digitsPhone || phoneNumber;

    let existing = userId ? await this.findById(userId) : null;
    if (!existing && normalizedEmail) {
      existing = await this.findOne(normalizedEmail);
    }
    if (!existing && normalizedPhone) {
      existing = await this.findByMobile(normalizedPhone);
    }
    if (!existing) {
      throw new BadRequestException('User not found with the provided details');
    }

    // If an obsolete un-onboarded shell account exists holding this phone number, clean it up
    if (existing && normalizedPhone) {
      try {
        const shellAccount = await this.findByMobile(normalizedPhone);
        if (
          shellAccount &&
          shellAccount.id !== existing.id &&
          shellAccount.email &&
          String(shellAccount.email).includes('@phone.vidyaloans.in')
        ) {
          console.log(`[UsersService.updateUserDetails] Cleaning obsolete phone shell account ${shellAccount.id} for user ${existing.id}`);
          await this.db.from('User').delete().eq('id', shellAccount.id);
        }
      } catch (cleanErr) {
        console.warn('[UsersService.updateUserDetails] Non-fatal error cleaning shell account:', cleanErr);
      }
    }

    const parsedDob = dateOfBirth ? this.parseDate(dateOfBirth) : null;
    const finalDob = (existing && existing.dateOfBirth) ? existing.dateOfBirth : parsedDob;
    const finalPhone = normalizedPhone || (existing && existing.phoneNumber) || '';

    if (finalDob) {
      const dobDateObj = new Date(finalDob);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      let age = today.getFullYear() - dobDateObj.getFullYear();
      const m = today.getMonth() - dobDateObj.getMonth();
      if (m < 0 || (m === 0 && today.getDate() < dobDateObj.getDate())) {
        age--;
      }
      if (age < 18 || age > 40) {
        throw new BadRequestException('Age eligibility is 18 to 40 years only. More than 40 or less than 18 are not eligible to register or login.');
      }
    }

    const updatePayload: any = {
      firstName,
      lastName,
      phoneNumber: finalPhone,
      mobile: finalPhone,
      dateOfBirth: finalDob,
    };
    if (profileImage !== undefined) {
      updatePayload.profileImage = profileImage;
    }

    if (
      normalizedEmail &&
      (String(existing.email || '').toLowerCase() !== normalizedEmail ||
        String(existing.email || '').includes('@phone.vidyaloans.in'))
    ) {
      const emailOwner = await this.findOne(normalizedEmail);
      if (emailOwner && emailOwner.id !== existing.id) {
        // If current account is a phone-authenticated shell account (@phone.vidyaloans.in)
        // and the user supplies an email that belongs to an existing account, AUTO-MERGE:
        // Update the real emailOwner account with the verified phone number and user details,
        // and delete the temporary phone shell account.
        if (String(existing.email || '').includes('@phone.vidyaloans.in')) {
          console.log(`[UsersService.updateUserDetails] Auto-merging phone shell ${existing.id} into existing email account ${emailOwner.id} (${normalizedEmail})`);
          const mergePayload: any = {
            phoneNumber: finalPhone,
            mobile: finalPhone,
          };
          if (firstName && firstName.trim().toLowerCase() !== 'student' && firstName.trim().toLowerCase() !== 'user') {
            mergePayload.firstName = firstName.trim();
          }
          if (lastName && lastName.trim() !== '') {
            mergePayload.lastName = lastName.trim();
          }
          if (finalDob) {
            mergePayload.dateOfBirth = finalDob;
          }
          if (profileImage !== undefined) {
            mergePayload.profileImage = profileImage;
          }

          const { data: mergedUser, error: mergeError } = await this.db
            .from('User')
            .update(mergePayload)
            .eq('id', emailOwner.id)
            .select()
            .single();

          if (mergeError) {
            console.error('[UsersService.updateUserDetails] Merge error:', mergeError);
            throw mergeError;
          }

          // Clean up the temporary shell account
          try {
            await this.db.from('User').delete().eq('id', existing.id);
          } catch (delErr) {
            console.warn('[UsersService.updateUserDetails] Non-fatal error deleting phone shell:', delErr);
          }

          return mergedUser;
        }

        const ownerHasDetails = !!(
          emailOwner.firstName ||
          emailOwner.lastName ||
          emailOwner.dateOfBirth ||
          emailOwner.phoneNumber
        );
        if (ownerHasDetails) {
          throw new BadRequestException(
            'This email address is already registered to another account. Please use a different email or log in using email.',
          );
        }
        // Remove empty un-onboarded shell account so this verified user can claim the email cleanly
        const { error: deleteErr } = await this.db
          .from('User')
          .delete()
          .eq('id', emailOwner.id);
        if (deleteErr) {
          throw new BadRequestException(
            'This email address is already registered to another account. Please use a different email.',
          );
        }
      }
      updatePayload.email = normalizedEmail;
    }

    const { data, error } = await this.db
      .from('User')
      .update(updatePayload)
      .eq('id', existing.id)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async updateExtractedDetails(userId: string, details: any, docType?: string) {
    try {
      console.log(`[UsersService.updateExtractedDetails] Updating details for user: ${userId}`);
      
      const currentUser = await this.findById(userId);
      if (!currentUser) {
        console.warn(`[UsersService.updateExtractedDetails] User not found: ${userId}`);
        return { success: false, error: 'User not found' };
      }

      const payload: any = {};
      
      const compareAndSet = (currentVal: any, newVal: any, key: string) => {
        if (newVal === undefined || newVal === null) return;
        const cleanCurrent = String(currentVal || '').trim().toLowerCase();
        const cleanNew = String(newVal).trim().toLowerCase();
        if (!currentVal || cleanCurrent !== cleanNew) {
          payload[key] = newVal;
        }
      };
      
      if (details.documentVerified !== undefined) {
        if (currentUser.documentVerified !== details.documentVerified) {
          payload.documentVerified = details.documentVerified;
        }
      }

      // We no longer automatically fill firstName, lastName, dob, phone, aadhaar, pan, etc.,
      // directly on document upload. The Staff Dashboard manually handles autofill
      // by sending a PUT request after reviewing the OCR data.

      if (Object.keys(payload).length === 0) {
        console.log('[UsersService.updateExtractedDetails] No fields to update.');
        return { success: true };
      }

      const { data, error } = await this.db
        .from('User')
        .update(payload)
        .eq('id', userId)
        .select()
        .single();

      if (error) {
        // If it's a "column does not exist" error (PGRST204), log it but don't fail
        if (error.code === 'PGRST204' || error.message.includes('column')) {
          console.warn(`[UsersService.updateExtractedDetails] Could not update some fields because columns are missing in DB: ${error.message}`);
          
          // Try updating ONLY the verified columns we know exist
          const safePayload: any = {};
          if (payload.firstName) safePayload.firstName = payload.firstName;
          if (payload.lastName) safePayload.lastName = payload.lastName;
          if (payload.dateOfBirth) safePayload.dateOfBirth = payload.dateOfBirth;
          if (payload.gender) safePayload.gender = payload.gender;
          
          if (Object.keys(safePayload).length > 0) {
            await this.db.from('User').update(safePayload).eq('id', userId);
          }
          
          return { success: true, warning: 'Some fields skipped due to missing columns' };
        }
        throw error;
      }

      return { success: true, data };
    } catch (e: any) {
      console.error(`[UsersService.updateExtractedDetails] Failed to update user details: ${e.message}`);
      // Return success anyway so the document upload isn't considered a failure
      return { success: false, error: e.message };
    }
  }

  async updateRefreshToken(email: string, refreshToken: string | null) {
    const { error } = await this.db
      .from('User')
      .update({ refreshToken })
      .eq('email', email);

    if (error) throw error;
    if (
      this.reviewerEnsureCache &&
      email.toLowerCase().trim() === 'reviewer@vidyaloans.in'
    ) {
      this.reviewerEnsureCache.user.refreshToken = refreshToken;
    }
  }

  async updateUserRole(email: string, role: 'admin' | 'user' | 'staff' | 'super_admin' | 'agent' | 'bank' | 'student') {
    // If changing to staff role, generate a staff ID if not already present
    let updatePayload: any = { role };
    
    if (role === 'staff') {
      // Check if user already has a staff ID
      const existingUser = await this.findOne(email);
      if (existingUser && !existingUser.staffId) {
        // Generate new staff ID only if they don't have one
        updatePayload.staffId = await this.generateSequentialStaffId();
        console.log(`[UsersService.updateUserRole] Generated staff ID for ${email}: ${updatePayload.staffId}`);
      }
    }

    const { data, error } = await this.db
      .from('User')
      .update(updatePayload)
      .eq('email', email)
      .select()
      .single();

    if (error) {
      // If staffId column isn't in schema cache, retry without it
      if (error.code === 'PGRST204' && updatePayload.staffId) {
        console.warn(`[UsersService.updateUserRole] staffId column not in schema cache — retrying without staffId`);
        const { staffId: _removed, ...payloadWithoutStaffId } = updatePayload;
        const { data: retryData, error: retryError } = await this.db
          .from('User')
          .update(payloadWithoutStaffId)
          .eq('email', email)
          .select()
          .single();
        if (retryError) throw retryError;
        return retryData;
      }
      throw error;
    }
    return data;
  }

  private async validateApplicationConstraints(userId: string, bank: string | null | undefined, country: string | null | undefined, universityName: string | null | undefined) {
    const { data: existingApps, error } = await this.db
      .from('LoanApplication')
      .select('id, bank, country, universityName, status')
      .eq('userId', userId)
      .neq('status', 'cancelled');

    if (error) throw error;

    // 1. Limit to 5 applications
    if (existingApps && existingApps.length >= 5) {
      throw new BadRequestException('You cannot have more than 5 active/pending loan applications.');
    }

    // 2. Check duplicate details for the same bank
    if (bank && country && universityName) {
      const duplicate = existingApps?.find(app => {
        const matchBank = app.bank && bank && app.bank.toLowerCase().trim() === bank.toLowerCase().trim();
        const matchCountry = app.country && country && app.country.toLowerCase().trim() === country.toLowerCase().trim();
        const matchUniversity = app.universityName && universityName && app.universityName.toLowerCase().trim() === universityName.toLowerCase().trim();
        return matchBank && matchCountry && matchUniversity;
      });

      if (duplicate) {
        throw new BadRequestException(`An active application to ${bank} for ${universityName} in ${country} already exists. To apply to the same bank, please use different details (e.g., country or university).`);
      }
    }
  }

  private async generateApplicationNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `VL-APP-${year}-`;
    
    try {
      const { data, error } = await this.db
        .from('LoanApplication')
        .select('applicationNumber')
        .like('applicationNumber', `${prefix}%`)
        .order('applicationNumber', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        console.error('[UsersService] Error fetching max application number:', error);
      }

      let nextSeq = 1;
      if (data && data.applicationNumber) {
        const parts = data.applicationNumber.split('-');
        if (parts.length === 4) {
          const currentSeq = parseInt(parts[3], 10);
          if (!isNaN(currentSeq)) {
            nextSeq = currentSeq + 1;
          }
        }
      }
      return `${prefix}${String(nextSeq).padStart(5, '0')}`;
    } catch (err) {
      console.error('[UsersService] Failed to generate sequential application number, falling back to random:', err);
      const seq = String(Math.floor(Math.random() * 100_000)).padStart(5, '0');
      return `${prefix}${seq}`;
    }
  }

  // Loan Application Methods
  async createLoanApplication(
    userId: string,
    data: {
      bank: string;
      loanType: string;
      amount: number;
      purpose?: string;
      courseType?: string;
      courseName?: string;
      program?: string;
      programFocus?: string;
      country?: string;
      targetCountry?: string;
      university?: string;
      universityName?: string;
      targetUniversity?: string;
      annualFee?: string;
      livingCost?: string;
      coApplicant?: string;
      income?: string;
      collateral?: string;
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
      dateOfBirth?: string;
      address?: string;
      notes?: string;
    },
  ) {
    const universityName = data.universityName || data.targetUniversity || data.university || null;
    const country = data.targetCountry || data.country || null;
    const bank = data.bank || null;

    await this.validateApplicationConstraints(userId, bank, country, universityName);

    const now = new Date().toISOString();
    
    // Generate application number: VL-APP-{YEAR}-{5-digit}
    const applicationNumber = await this.generateApplicationNumber();
    
    // Calculate estimated completion (14 days from now)
    const estimatedCompletionAt = new Date();
    estimatedCompletionAt.setDate(estimatedCompletionAt.getDate() + 14);
    
    const courseName = data.courseName || data.programFocus || data.program || data.courseType || null;

    const { data: application, error } = await this.db
      .from('LoanApplication')
      .insert({
        id: randomUUID(),
        applicationNumber,
        userId,
        bank: data.bank,
        loanType: data.loanType,
        amount: data.amount,
        purpose: data.purpose || null,
        universityName,
        country: data.country || null,
        courseName,
        firstName: data.firstName || null,
        lastName: data.lastName || null,
        email: data.email || null,
        phone: data.phone || null,
        dateOfBirth: this.parseDate(data.dateOfBirth),

        address: data.address || null,
        hasCoApplicant: !!data.coApplicant && data.coApplicant !== 'none',
        coApplicantRelation: data.coApplicant !== 'none' ? data.coApplicant : null,
        coApplicantIncome: data.income ? parseFloat(data.income) : null,
        hasCollateral: !!data.collateral && data.collateral !== 'no',
        collateralType: data.collateral !== 'no' ? data.collateral : null,
        remarks: data.notes || null,
        status: 'submitted',
        stage: 'application_submitted',
        progress: 10,
        submittedAt: now,
        estimatedCompletionAt: estimatedCompletionAt.toISOString(),
        updatedAt: now,
      })
      .select()
      .single();

    if (error) throw error;

    // Emit application created event for staff notifications
    try {
      const name = `${application.firstName || ''} ${application.lastName || ''}`.trim() || application.email || 'Student';
      this.eventEmitter.emit('application.created', {
        applicationId: application.id,
        applicationNumber: application.applicationNumber,
        userId: application.userId,
        candidateName: name,
        candidateEmail: application.email,
        bank: application.bank,
        loanAmount: application.amount,
        loanType: data.loanType,
        createdAt: new Date().toISOString()
      });
    } catch (e) {
      console.error('Failed to emit application.created event in UsersService:', e);
    }

    // Emit live dashboard activity event for new application creation!
    try {
      const name = `${application.firstName || ''} ${application.lastName || ''}`.trim() || application.email || 'Student';
      const targetUni = application.universityName || 'Target University';
      this.eventEmitter.emit('dashboard.activity', {
        type: 'application',
        msg: `Student ${name} submitted a new Loan Application #${application.applicationNumber} for ${targetUni}.`,
        icon: 'assignment',
        color: 'bg-indigo-50 text-indigo-700 border-indigo-100',
        actorName: name,
        actorEmail: application.email,
        createdAt: new Date().toISOString()
      });
    } catch (e) {
      console.error('Failed to emit activity event for application creation in UsersService:', e);
    }

    return application;
  }

  async getUserApplications(userId: string) {
    // Also try to find applications by email as a fallback
    const user = await this.findById(userId);
    const email = user?.email;

    let query = this.db
      .from('LoanApplication')
      .select('*')
      .order('id', { ascending: false });

    if (email) {
      query = query.or(`userId.eq.${userId},email.eq.${email}`);
    } else {
      query = query.eq('userId', userId);
    }

    const { data } = await query;
    return data || [];
  }

  async updateLoanApplicationStatus(applicationId: string, status: string) {
    const { data, error } = await this.db
      .from('LoanApplication')
      .update({ status })
      .eq('id', applicationId)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async deleteLoanApplication(applicationId: string) {
    const { error } = await this.db
      .from('LoanApplication')
      .delete()
      .eq('id', applicationId);
    if (error) throw error;
    return { success: true };
  }

  // Document Methods
  async upsertUserDocument(
    userId: string,
    docType: string,
    data: {
      uploaded: boolean;
      status?: string;
      filePath?: string;
      digilockerTxId?: string;
      verifiedAt?: Date;
      verificationMetadata?: any;
    },
  ) {
    const existing = await this.db
      .from('UserDocument')
      .select('id, filePath, uploadedAt, verificationMetadata')
      .eq('userId', userId)
      .eq('docType', docType)
      .single();

    if (existing.error && existing.error.code !== 'PGRST116') {
      console.error(`[UsersService.upsertUserDocument] Lookup error for ${userId}/${docType}:`, existing.error);
      throw existing.error;
    }

    const existingMetadata = existing.data?.verificationMetadata || {};
    const incomingMetadata = data.verificationMetadata;
    const mergedMetadata = incomingMetadata !== undefined
      ? {
          ...(typeof incomingMetadata === 'object' && incomingMetadata !== null ? incomingMetadata : {}),
          ...((existingMetadata as any)?.docName && !(incomingMetadata as any)?.docName
            ? { docName: (existingMetadata as any).docName }
            : {}),
        }
      : undefined;

    const payload: any = {
      uploaded: data.uploaded,
      status: data.status || 'pending',
      filePath: data.filePath !== undefined ? data.filePath : (existing.data?.filePath || null),
      uploadedAt: data.uploaded ? new Date().toISOString() : null,
      updatedAt: new Date().toISOString(),
    };
    if (data.digilockerTxId !== undefined) payload.digilockerTxId = data.digilockerTxId;
    if (data.verifiedAt !== undefined) payload.verifiedAt = data.verifiedAt?.toISOString();
    if (mergedMetadata !== undefined) payload.verificationMetadata = mergedMetadata;

    if (existing.data) {
      const { data: updated, error } = await this.db
        .from('UserDocument')
        .update(payload)
        .eq('id', existing.data.id)
        .select()
        .single();
      if (error) {
        console.error(`[UsersService.upsertUserDocument] Update error for ${userId}/${docType}:`, error);
        throw error;
      }
      return updated;
    } else {
      // For new records, we need an ID since it doesn't have a default in DB
      const id = `${userId}_${docType}_${Date.now()}`;
      const { data: created, error } = await this.db
        .from('UserDocument')
        .insert({ id, userId, docType, ...payload })
        .select()
        .single();
      if (error) {
        console.error(`[UsersService.upsertUserDocument] Insert error for ${userId}/${docType}:`, error);
        throw error;
      }
      return created;
    }
  }

  async getUserDocuments(userId: string) {
    const { data } = await this.db
      .from('UserDocument')
      .select('*')
      .eq('userId', userId)
      .order('docType', { ascending: true });
    return data || [];
  }

  async deleteUserDocument(userId: string, docType: string) {
    const { error } = await this.db
      .from('UserDocument')
      .delete()
      .eq('userId', userId)
      .eq('docType', docType);
    if (error) throw error;
    return { success: true };
  }
  async updateDocumentStatus(docId: string, status: string, rejectionReason?: string) {
    const payload: any = {
      status,
      updatedAt: new Date().toISOString(),
    };
    
    if (status === 'verified') {
      payload.verifiedAt = new Date().toISOString();
      // Clear any previous rejection data
      payload.verificationMetadata = {
        status: 'verified',
        verifiedAt: new Date().toISOString(),
        message: 'Document manually verified by staff',
      };
    }
    
    if (status === 'rejected' && rejectionReason) {
      payload.verifiedAt = null;
      // Store rejection reason inside the existing verificationMetadata JSON column
      payload.verificationMetadata = {
        status: 'rejected',
        rejectedAt: new Date().toISOString(),
        rejectionReason: rejectionReason,
        message: `Document rejected by staff: ${rejectionReason}`,
      };
    }

    const { data, error } = await this.db
      .from('UserDocument')
      .update(payload)
      .eq('id', docId)
      .select()
      .single();

    if (error) {
      console.error(`[UsersService.updateDocumentStatus] Error updating document ${docId}:`, error);
      throw error;
    }

    // Emit events for real-time student notifications
    if (data) {
      const docName = data.verificationMetadata?.docName || data.docType;
      if (status === 'rejected') {
        this.eventEmitter.emit('document.rejected', {
          userId: data.userId,
          documentId: data.id,
          documentType: data.docType,
          documentName: docName,
          rejectionReason: rejectionReason,
          rejectedAt: payload.verificationMetadata.rejectedAt,
        });
      } else if (status === 'verified') {
        this.eventEmitter.emit('document.verified', {
          userId: data.userId,
          documentId: data.id,
          documentType: data.docType,
          documentName: docName,
          verifiedAt: payload.verifiedAt,
        });
      }
    }

    return data;
  }
  // Get user dashboard data with all applications, documents and full activity feed
  async getUserDashboardData(userId: string) {
    try {
      const applications = await this.getUserApplications(userId) || [];
      const documents = await this.getUserDocuments(userId) || [];

      const { data: userWithActivity } = await this.db
        .from('User')
        .select(
          `*, eligibilityChecks:LoanEligibilityCheck(*), visaMockInterviews:VisaMockInterviewResult(*), forumPosts:ForumPost(*), forumComments:ForumComment(*), universityInquiries:UniversityInquiry(*)`,
        )
        .eq('id', userId)
        .single();

      const inquiries = userWithActivity?.universityInquiries || [];

      const activity: Array<{
        type: string;
        title: string;
        description: string;
        timestamp: string;
        link?: string;
      }> = [];

      for (const app of applications) {
        const ts = app.submittedAt || app.date;
        activity.push({
          type: 'application',
          title: `Loan Application — ${app.bank}`,
          description: `₹${(app.amount || 0).toLocaleString('en-IN')} ${app.loanType || ''}${app.universityName ? ` for ${app.universityName}` : ''}. Status: ${app.status || 'pending'}`,
          timestamp: this.safeISO(ts),
          link: '/dashboard',
        });
      }

      for (const doc of documents) {
        if (doc.uploaded) {
          const ts = doc.uploadedAt || doc.createdAt;
          activity.push({
            type: 'upload',
            title: `Document Uploaded`,
            description: `${(doc.docType || '').replace('_', ' ')} uploaded successfully`,
            timestamp: this.safeISO(ts),
            link: '/document-vault',
          });
        }
      }

      for (const inq of inquiries) {
        activity.push({
          type: inq.type === 'callback' ? 'callback' : 'inquiry',
          title: inq.type === 'callback' ? 'Callback Requested' : 'Fasttrack Application',
          description: `University: ${inq.universityName || 'N/A'}. Status: ${inq.status || 'pending'}`,
          timestamp: this.safeISO(inq.createdAt),
          link: '/explore',
        });
      }

      if (userWithActivity?.eligibilityChecks) {
        for (const check of userWithActivity.eligibilityChecks) {
          activity.push({
            type: 'eligibility',
            title: `Eligibility Result: ${check.status || 'Success'}`,
            description: `Score: ${check.score || 0}% for loan of ₹${(check.loan || 0).toLocaleString('en-IN')}`,
            timestamp: this.safeISO(check.createdAt),
            link: '/loan-eligibility',
          });
        }
      }

      if (userWithActivity?.visaMockInterviews) {
        for (const interview of userWithActivity.visaMockInterviews) {
          activity.push({
            type: 'visa_mock',
            title: `Visa Mock Interview — ${interview.visaType || 'F1'}`,
            description: `Likelihood: ${interview.approvalLikelihood || 'High'}. Risk: ${interview.overallRisk || 'Low'}. Score: ${interview.overallScore || 0}/10`,
            timestamp: this.safeISO(interview.createdAt),
            link: '/visa-mock',
          });
        }
      }

      if (userWithActivity?.forumPosts) {
        for (const post of userWithActivity.forumPosts) {
          activity.push({
            type: 'forum_post',
            title: `Forum Post: ${post.title || 'Untitled'}`,
            description: (post.content || '').substring(0, 100) + '...',
            timestamp: this.safeISO(post.createdAt),
            link: `/community/forum/${post.id}`,
          });
        }
      }

      if (userWithActivity?.forumComments) {
        for (const comment of userWithActivity.forumComments) {
          activity.push({
            type: 'forum_comment',
            title: `Commented on Forum`,
            description: (comment.content || '').substring(0, 100) + '...',
            timestamp: this.safeISO(comment.createdAt),
            link: `/community/forum/${comment.postId}`,
          });
        }
      }


      activity.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

      const sanitizedUser = userWithActivity ? { ...userWithActivity } : null;
      if (sanitizedUser) {
        delete sanitizedUser.password;
        delete sanitizedUser.refreshToken;
      }

      return {
        applications,
        documents,
        activity: activity.slice(0, 15),
        applicationCount: applications.length,
        user: sanitizedUser,
      };
    } catch (error) {
      console.error('Error in getUserDashboardData:', error);
      throw error;
    }
  }

  async deleteUser(userId: string) {
    try {
      // 1. Delete user documents & loan applications
      await this.db.from('UserDocument').delete().eq('userId', userId);
      await this.db.from('LoanApplication').delete().eq('userId', userId);
      await this.db.from('OnboardingApplication').delete().eq('userId', userId);
      await this.db.from('Notification').delete().eq('userId', userId);
      await this.db.from('UserAcademicProfile').delete().eq('userId', userId);
      await this.db.from('UserFinancialProfile').delete().eq('userId', userId);
      await this.db.from('UserStudyPreference').delete().eq('userId', userId);
      await this.db.from('AiEligibilityCheck').delete().eq('userId', userId);
      await this.db.from('AiLoanRecommendation').delete().eq('userId', userId);
      await this.db.from('AiSopAnalysis').delete().eq('userId', userId);
      await this.db.from('AiGradeConversion').delete().eq('userId', userId);
      await this.db.from('AiUniversityComparison').delete().eq('userId', userId);
      await this.db.from('AiAdmitPrediction').delete().eq('userId', userId);
      await this.db.from('AiVisaInterview').delete().eq('userId', userId);
    } catch (cleanupErr) {
      console.warn(`[UsersService.deleteUser] Non-fatal error cleaning related tables for ${userId}:`, cleanupErr);
    }

    const { error } = await this.db
      .from('User')
      .delete()
      .eq('id', userId);
    
    if (error) {
      console.error(`[UsersService.deleteUser] Error deleting user ${userId}:`, error);
      throw error;
    }
    
    return { success: true };
  }

  async updateUserStatus(userId: string, status: string, rejectionReason?: string) {
    const { data, error } = await this.db
      .from('User')
      .update({
        status,
        rejectionReason: status === 'rejected' ? (rejectionReason || null) : null,
        updatedAt: new Date().toISOString()
      })
      .eq('id', userId)
      .select()
      .single();

    if (error) {
      console.error(`[UsersService.updateUserStatus] Error updating status for user ${userId}:`, error);
      throw error;
    }

    return data;
  }
}
