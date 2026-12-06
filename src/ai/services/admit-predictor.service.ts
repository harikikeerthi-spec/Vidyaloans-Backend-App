import { Injectable } from '@nestjs/common';
import { OpenRouterService } from './openrouter.service';

export interface StudentProfile {
    targetUniversity: string;
    gpa: number;
    gpaScale: 4 | 10;
    testScoreType: 'GRE' | 'GMAT' | 'SAT' | 'ACT' | 'None';
    testScore: number;
    englishTestType: 'IELTS' | 'TOEFL' | 'PTE' | 'Duolingo' | 'MOI' | 'None';
    englishTestScore: number;
    experienceYears: number;
    researchPapers: number;
    programLevel: 'Undergraduate' | 'Masters' | 'PhD' | 'MBA';
    moiIntermediateMarks?: number;
    moiInstitution?: string;
}

interface UniversityParams {
    name: string;
    tier: 1 | 2 | 3; // 1 = Ivy/Top, 2 = Mid/Good, 3 = Safe/Regional
    minGpa: number; // 4.0 scale
    avgGre?: number;
    avgGmat?: number;
    avgSat?: number;
    minIelts?: number;
    minToefl?: number;
    acceptanceRate: number; // percent
}

@Injectable()
export class AdmitPredictorService {
    constructor(private readonly openRouter: OpenRouterService) { }

    private universities: UniversityParams[] = [
        { name: 'Stanford University', tier: 1, minGpa: 3.8, avgGre: 328, avgSat: 1520, minIelts: 7.5, minToefl: 100, acceptanceRate: 4 },
        { name: 'Massachusetts Institute of Technology (MIT)', tier: 1, minGpa: 3.9, avgGre: 330, avgSat: 1540, minIelts: 7.5, minToefl: 100, acceptanceRate: 4 },
        { name: 'Harvard University', tier: 1, minGpa: 3.9, avgGre: 326, avgSat: 1530, minIelts: 7.5, minToefl: 100, acceptanceRate: 3 },
        { name: 'University of Oxford', tier: 1, minGpa: 3.7, avgGre: 320, minIelts: 7.5, acceptanceRate: 17 },
        { name: 'University of Cambridge', tier: 1, minGpa: 3.8, minIelts: 7.5, acceptanceRate: 21 },
        { name: 'Imperial College London', tier: 1, minGpa: 3.6, minIelts: 7.0, acceptanceRate: 14 },
        { name: 'University of Toronto', tier: 2, minGpa: 3.5, minIelts: 6.5, acceptanceRate: 43 },
        { name: 'University of British Columbia', tier: 2, minGpa: 3.3, minIelts: 6.5, acceptanceRate: 52 },
        { name: 'National University of Singapore (NUS)', tier: 1, minGpa: 3.7, minIelts: 6.5, acceptanceRate: 5 },
        { name: 'University of Melbourne', tier: 2, minGpa: 3.2, minIelts: 6.5, acceptanceRate: 70 },
        { name: 'Arizona State University', tier: 3, minGpa: 3.0, avgGre: 300, minIelts: 6.0, acceptanceRate: 88 },
        { name: 'Northeastern University', tier: 2, minGpa: 3.5, avgGre: 310, minIelts: 7.0, acceptanceRate: 18 },
        { name: 'University of Texas at Dallas', tier: 2, minGpa: 3.2, avgGre: 310, minIelts: 6.5, acceptanceRate: 79 },
    ];

    private normalizeProfile(raw: any): StudentProfile {
        const nested = raw?.profile && typeof raw.profile === 'object' ? raw.profile : raw || {};
        const targetUniversity = String(
            nested.targetUniversity || raw?.targetUniversity || raw?.university || ''
        ).trim();
        const rawScale = Number(nested.gpaScale);
        const gpaScale: 4 | 10 = rawScale === 10 ? 10 : 4;
        const gpa = Number(nested.gpa) || 0;

        return {
            targetUniversity,
            gpa,
            gpaScale,
            testScoreType: nested.testScoreType || 'None',
            testScore: Number(nested.testScore) || 0,
            englishTestType: nested.englishTestType || 'None',
            englishTestScore: Number(nested.englishTestScore) || 0,
            experienceYears: Number(nested.experienceYears) || 0,
            researchPapers: Number(nested.researchPapers) || 0,
            programLevel: nested.programLevel || 'Masters',
            moiIntermediateMarks: nested.moiIntermediateMarks !== undefined ? Number(nested.moiIntermediateMarks) : undefined,
            moiInstitution: nested.moiInstitution ? String(nested.moiInstitution).trim() : undefined,
        };
    }

    private findBenchmark(universityName: string): UniversityParams | undefined {
        const lower = universityName.toLowerCase();
        if (!lower) return undefined;
        return this.universities.find((u) => {
            const uLower = u.name.toLowerCase();
            return uLower.includes(lower) || lower.includes(uLower) ||
                (lower === 'mit' && uLower.includes('massachusetts institute'));
        });
    }

    private computeDeterministicFallback(profile: StudentProfile, benchmark?: UniversityParams) {
        const gpa4 = profile.gpaScale === 10 ? (profile.gpa / 10) * 4 : profile.gpa;
        let prob = benchmark ? Math.min(85, Math.max(15, benchmark.acceptanceRate + 10)) : 55;

        const minGpa = benchmark?.minGpa ?? 3.3;
        prob += (gpa4 - minGpa) * 28;

        if (profile.testScoreType === 'GRE' && profile.testScore > 0) {
            const targetGre = benchmark?.avgGre ?? 315;
            prob += (profile.testScore - targetGre) * 0.6;
        } else if (profile.testScoreType === 'GMAT' && profile.testScore > 0) {
            const targetGmat = benchmark?.avgGmat ?? 660;
            prob += (profile.testScore - targetGmat) * 0.12;
        } else if (profile.testScoreType === 'SAT' && profile.testScore > 0) {
            const targetSat = benchmark?.avgSat ?? 1350;
            prob += (profile.testScore - targetSat) * 0.05;
        }

        prob += Math.min(12, profile.experienceYears * 3);
        prob += Math.min(15, profile.researchPapers * 5);

        const clampedProb = Math.round(Math.max(5, Math.min(95, prob)));
        const feedback: string[] = [
            `Normalized GPA is ${gpa4.toFixed(2)}/4.00 (${profile.gpa}/${profile.gpaScale}) for ${profile.programLevel} admission at ${profile.targetUniversity || 'your target university'}.`,
        ];
        if (profile.testScoreType === 'None' || profile.testScore <= 0) {
            feedback.push('Adding a strong standardized test score (GRE/GMAT/SAT) can strengthen your competitiveness.');
        } else {
            feedback.push(`${profile.testScoreType} score of ${profile.testScore} has been factored into your profile strength.`);
        }
        if (profile.researchPapers === 0 && (profile.programLevel === 'Masters' || profile.programLevel === 'PhD')) {
            feedback.push('Adding research publications or relevant project work can further improve your admit chances.');
        }

        return {
            university: profile.targetUniversity,
            probability: clampedProb,
            feedback,
            tier: benchmark?.tier ?? 2,
        };
    }

    async predict(rawInput: any) {
        const profile = this.normalizeProfile(rawInput);
        const gpa4 = profile.gpaScale === 10 ? (profile.gpa / 10) * 4 : profile.gpa;
        const benchmark = this.findBenchmark(profile.targetUniversity);

        const englishSummary = profile.englishTestType === 'MOI'
            ? `MOI (Medium of Instruction) — Intermediate English Marks: ${profile.moiIntermediateMarks ?? 'N/A'}/200, Previous Institution: ${profile.moiInstitution || 'N/A'}`
            : `${profile.englishTestType} ${profile.englishTestScore > 0 ? profile.englishTestScore : '(Not provided)'}`;

        const benchmarkContext = benchmark
            ? `\nReference Benchmark for ${benchmark.name}: Tier ${benchmark.tier}, Typical Acceptance Rate ~${benchmark.acceptanceRate}%, Min GPA ~${benchmark.minGpa}/4.0${benchmark.avgGre ? `, Avg GRE ~${benchmark.avgGre}` : ''}${benchmark.avgSat ? `, Avg SAT ~${benchmark.avgSat}` : ''}${benchmark.minIelts ? `, Min IELTS ~${benchmark.minIelts}` : ''}.`
            : '';

        const prompt = `
        You are an experienced international university admissions evaluator. Predict the realistic admission probability (1 to 99) for a student applying to "${profile.targetUniversity}".

        Student Profile:
        - Target University: ${profile.targetUniversity}
        - Program Level: ${profile.programLevel}
        - GPA: ${profile.gpa} / ${profile.gpaScale}.0 (Equivalent to ${gpa4.toFixed(2)} / 4.00)
        - Standardized Test: ${profile.testScoreType === 'None' || profile.testScore <= 0 ? 'Not submitted' : `${profile.testScoreType} ${profile.testScore}`}
        - English Proficiency: ${englishSummary}
        - Work Experience: ${profile.experienceYears} years
        - Research Papers: ${profile.researchPapers}
        ${benchmarkContext}

        Calibration Rules:
        - Ultra-selective universities (acceptance rate < 10%, e.g. MIT, Stanford, Harvard, Ivy League, NUS, Oxford, Cambridge): even strong profiles typically score 10%–35%; exceptional profiles with 3.85+ GPA, top test scores, and research papers reach 35%–55%; below-average GPAs (<3.5/4.0) should score <15%.
        - Selective Tier-2 universities (acceptance 15%–50%, e.g. Northeastern, Toronto, UBC): strong profiles score 55%–80%; average profiles score 35%–55%.
        - High-acceptance universities (>65%, e.g. ASU, UT Dallas, Melbourne): meeting minimum GPA & English criteria typically yields 70%–92%.
        - Always verify whether the English score meets typical minimums (e.g. IELTS >= 6.5, TOEFL >= 80, Duolingo >= 115, PTE >= 58). If MOI is used, note that some US/Canadian universities still require IELTS/TOEFL.
        - Give 3-4 specific, actionable feedback bullets referencing the applicant's actual numbers (GPA, test scores, experience, research).

        Return ONLY valid JSON:
        {
          "university": "${profile.targetUniversity}",
          "probability": number (integer 1-99),
          "feedback": ["string", "string", "string"],
          "tier": number (1, 2, or 3)
        }
        `;

        try {
            const res: any = await this.openRouter.getJson(prompt);
            const probability = Math.max(1, Math.min(99, Math.round(Number(res?.probability) || 50)));
            const tierNum = Number(res?.tier);
            const tier = tierNum === 1 || tierNum === 2 || tierNum === 3 ? tierNum : (benchmark?.tier ?? 2);
            const feedback = Array.isArray(res?.feedback) && res.feedback.length > 0
                ? res.feedback.map((f: any) => String(f))
                : this.computeDeterministicFallback(profile, benchmark).feedback;

            return {
                university: res?.university && String(res.university).trim() ? String(res.university).trim() : profile.targetUniversity,
                probability,
                feedback,
                tier,
            };
        } catch (error) {
            console.error('Admit Predictor failed, using deterministic fallback:', error);
            return this.computeDeterministicFallback(profile, benchmark);
        }
    }

    getUniversitiesList() {
        return this.universities.map(u => u.name);
    }
}
