import { Injectable } from '@nestjs/common';
import { OpenRouterService } from './openrouter.service';
import { SupabaseService } from '../../supabase/supabase.service';

export interface EligibilityCheckDto {
  age: number;
  credit: number;
  income: number;
  loan: number;
  employment: 'employed' | 'self' | 'student' | 'unemployed';
  study: 'undergrad' | 'masters' | 'doctoral' | 'diploma';
  coApplicant: 'yes' | 'no';
  collateral: 'yes' | 'no';
}

export interface EligibilityResult {
  score: number;
  status: 'eligible' | 'borderline' | 'unlikely';
  ratio: number;
  rateRange: string;
  coverage: string;
  summary: string;
  recommendations: string[];
}

@Injectable()
export class EligibilityService {
  constructor(
    private readonly openRouter: OpenRouterService,
    private readonly supabase: SupabaseService,
  ) {}

  async calculateEligibilityScore(raw: EligibilityCheckDto): Promise<EligibilityResult> {
    const age = Number(raw?.age) || 0;
    const credit = Number(raw?.credit) || 0;
    const income = Number(raw?.income) || 0;
    const loan = Number(raw?.loan) || 0;
    const employment = raw?.employment || 'student';
    const study = raw?.study || 'masters';
    const coApplicant = raw?.coApplicant === 'yes' ? 'yes' : 'no';
    const collateral = raw?.collateral === 'yes' ? 'yes' : 'no';

    // Strict rule: CIBIL / Credit score below 700 is NOT eligible
    if (credit < 700) {
      return {
        score: Math.max(15, Math.round((credit / 700) * 40)),
        status: 'unlikely',
        ratio: income > 0 ? Number((loan / income).toFixed(2)) : 0,
        rateRange: 'N/A',
        coverage: '0%',
        summary: `CIBIL score below 700 (${credit}) is not eligible for loan approval. A minimum CIBIL score of 700 is required by financial institutions.`,
        recommendations: [
          'Improve your CIBIL score to 700+ by clearing active credit dues',
          'Add a financial co-applicant with a CIBIL score of 750+',
          'Provide high-value collateral to offset credit score deficit'
        ],
      };
    }

    const ratio = income > 0 ? Number((loan / income).toFixed(2)) : 0;

    const prompt = `
    Evaluate the loan eligibility for the following applicant:
    - Age: ${age}
    - Credit Score: ${credit}
    - Annual Income: ${income} (in INR)
    - Loan Amount Requested: ${loan} (in INR)
    - Income-to-Loan Ratio (Loan / Annual Income): ${ratio}
    - Employment: ${employment}
    - Study Level: ${study}
    - Co-Applicant: ${coApplicant}
    - Collateral: ${collateral}

    Perform a strict risk assessment.
    1. Calculate a risk score (0-100), where 100 is perfectly safe and 0 is high risk.
    2. Determine status (eligible, borderline, unlikely). Note: Credit score below 700 is NOT eligible.
    3. Calculate Loan-to-Income Ratio.
    4. Estimate Rate Range and Coverage based on risk.
    5. Provide a professional summary explaining the decision.
    6. Provide 3 actionable recommendations to improve eligibility (e.g. "Increase credit score", "Add co-applicant").

    Return JSON format:
    {
      "score": number,
      "status": "eligible" | "borderline" | "unlikely",
      "ratio": number,
      "rateRange": "string",
      "coverage": "string",
      "summary": "string",
      "recommendations": ["string"]
    }
    `;

    try {
      const aiRes = await this.openRouter.getJson<EligibilityResult>(prompt);
      return {
        score: Math.max(0, Math.min(100, Math.round(Number(aiRes?.score) || 70))),
        status: aiRes?.status === 'eligible' || aiRes?.status === 'borderline' || aiRes?.status === 'unlikely' ? aiRes.status : 'borderline',
        ratio: Number(aiRes?.ratio) || ratio,
        rateRange: aiRes?.rateRange || (collateral === 'yes' ? '8.5% - 10.5%' : '10.5% - 12.5%'),
        coverage: aiRes?.coverage || (collateral === 'yes' ? 'Up to 100%' : 'Up to 85%'),
        summary: aiRes?.summary || 'Eligibility evaluated based on your credit, income, and loan profile.',
        recommendations: Array.isArray(aiRes?.recommendations) ? aiRes.recommendations : [],
      };
    } catch (error) {
      console.error('Eligibility check AI failed, computing deterministic fallback:', error);
      let score = 60;
      if (credit >= 780) score += 15;
      else if (credit >= 740) score += 10;
      else score += 5;

      if (coApplicant === 'yes') score += 10;
      if (collateral === 'yes') score += 12;
      if (ratio > 0 && ratio <= 3) score += 8;
      else if (ratio > 6) score -= 12;

      score = Math.max(25, Math.min(96, score));
      const status: 'eligible' | 'borderline' | 'unlikely' =
        score >= 70 ? 'eligible' : score >= 50 ? 'borderline' : 'unlikely';

      return {
        score,
        status,
        ratio,
        rateRange: collateral === 'yes' ? '8.5% - 10.25%' : '10.5% - 12.75%',
        coverage: collateral === 'yes' ? 'Up to 100%' : 'Up to 85%',
        summary: `Based on a credit score of ${credit}, requested loan of ₹${loan.toLocaleString('en-IN')}, and annual income of ₹${income.toLocaleString('en-IN')}, your profile is rated ${status.toUpperCase()} (${score}/100).`,
        recommendations: [
          coApplicant === 'no' ? 'Adding an earning co-applicant improves sanction odds' : 'Co-applicant strengthens repayment capacity',
          collateral === 'no' ? 'Providing collateral can reduce interest rate by 1.5%–2%' : 'Secured collateral improves coverage up to 100%',
          'Maintain credit utilization below 30% for best lender terms',
        ],
      };
    }
  }

  async saveLog(data: any): Promise<void> {
    try {
      await this.supabase.getClient().from('LoanEligibilityCheck').insert({
        age: data.age,
        credit: data.credit,
        income: data.income,
        loan: data.loan,
        employment: data.employment,
        study: data.study,
        coApplicant: data.coApplicant,
        collateral: data.collateral,
        score: data.score,
        status: data.status,
        rateRange: data.rateRange,
        coverage: data.coverage,
        recommendations: data.recommendations,
        userId: data.userId || null,
      });
    } catch (e) {
      console.error('Failed to save eligibility log:', e);
    }
  }
}

