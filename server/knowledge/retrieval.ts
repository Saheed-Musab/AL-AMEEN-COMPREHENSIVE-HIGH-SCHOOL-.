import type {
  AudienceVisibility,
  KnowledgeCategory,
  KnowledgeRecord,
  RetrievalQuery,
  RetrievalResult,
  ScoredKnowledgeRecord,
} from './types.ts';
import { schoolKnowledgeRepository, SchoolKnowledgeRepository } from './repository.ts';

// Common Nigerian English & Pidgin expression mappings for school inquiries
const NIGERIAN_EXPRESSION_EXPANSIONS: Record<string, string[]> = {
  pikin: ['child', 'student', 'admission', 'enrolment'],
  'my pikin': ['child', 'student', 'admission'],
  'how much be': ['fee', 'tuition', 'cost', 'payment'],
  'how much is': ['fee', 'tuition', 'cost', 'payment'],
  'where una dey': ['location', 'address', 'oyo', 'agbogangan'],
  'no fit login': ['login', 'password', 'portal', 'account'],
  'cannot login': ['login', 'password', 'portal', 'account'],
  'wetin be': ['what is', 'explain'],
  'una get': ['do you have', 'is there', 'facility'],
};

const COMMON_MISSPELLINGS: Record<string, string> = {
  addmission: 'admission',
  admisson: 'admission',
  admision: 'admission',
  subjets: 'subjects',
  subjet: 'subject',
  tutition: 'tuition',
  tution: 'tuition',
  prinicipal: 'principal',
  principale: 'principal',
  proprietar: 'proprietor',
  propriter: 'proprietor',
  acount: 'account',
  academiks: 'academics',
  facilty: 'facility',
  facilties: 'facilities',
  librari: 'library',
  laboratry: 'laboratory',
  labrotary: 'laboratory',
  documnts: 'documents',
  requirments: 'requirements',
  scool: 'school',
  pasword: 'password',
};

/**
 * Intelligent Knowledge Retrieval Engine for Al-Ameen Comprehensive High School.
 * Performs multi-factor semantic and lexical matching, audience access filtering,
 * conversation context evaluation, and Nigerian English normalization.
 */
export class KnowledgeRetrievalEngine {
  private repository: SchoolKnowledgeRepository;

  constructor(repository: SchoolKnowledgeRepository = schoolKnowledgeRepository) {
    this.repository = repository;
  }

  /**
   * Normalizes raw user input, corrects common misspellings, and expands localized terms.
   */
  public normalizeQuery(raw: string): { normalized: string; tokens: string[]; expandedKeywords: string[] } {
    let lower = (raw || '').toLowerCase().trim();

    const expandedKeywords: string[] = [];
    for (const [expr, expansions] of Object.entries(NIGERIAN_EXPRESSION_EXPANSIONS)) {
      if (lower.includes(expr)) {
        expandedKeywords.push(...expansions);
      }
    }

    const clean = lower.replace(/[^a-z0-9\s]/g, ' ');
    const rawTokens = clean
      .split(/\s+/)
      .filter((t) => t.length > 2 && !STOP_WORDS.has(t));

    const tokens: string[] = [];
    for (const token of rawTokens) {
      if (COMMON_MISSPELLINGS[token]) {
        tokens.push(COMMON_MISSPELLINGS[token]);
        expandedKeywords.push(COMMON_MISSPELLINGS[token]);
      } else {
        tokens.push(token);
      }
    }

    return { normalized: lower, tokens, expandedKeywords };
  }

  /**
   * Evaluates previous conversation context to infer active categories or topic switches.
   */
  private inferContextCategories(
    history?: Array<{ role: 'user' | 'assistant'; content: string }>
  ): KnowledgeCategory[] {
    if (!history || history.length === 0) return [];

    const categories = new Set<KnowledgeCategory>();
    const recent = history.slice(-4); // Inspect last 2 exchanges

    for (const msg of recent) {
      const text = msg.content.toLowerCase();
      if (text.includes('admission') || text.includes('apply') || text.includes('jss1') || text.includes('ss1')) {
        categories.add('B_ADMISSIONS');
      }
      if (text.includes('portal') || text.includes('login') || text.includes('result') || text.includes('report card')) {
        categories.add('N_PORTAL_GUIDANCE');
        categories.add('O_ACCOUNT_ACCESS');
      }
      if (text.includes('fee') || text.includes('tuition') || text.includes('bursary') || text.includes('payment')) {
        categories.add('J_FEES');
      }
      if (text.includes('subject') || text.includes('science') || text.includes('commercial') || text.includes('arts') || text.includes('department')) {
        categories.add('D_CLASSES_SUBJECTS');
      }
      if (text.includes('ca1') || text.includes('ca2') || text.includes('grading') || text.includes('exam')) {
        categories.add('E_EXAMINATIONS');
      }
      if (text.includes('location') || text.includes('address') || text.includes('phone') || text.includes('contact')) {
        categories.add('P_CONTACT');
      }
    }

    return Array.from(categories);
  }

  /**
   * Retrieves relevant knowledge records matching the user inquiry.
   */
  public retrieve(queryInput: {
    message: string;
    conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
    audience?: AudienceVisibility;
    limit?: number;
  }): RetrievalResult {
    const audience = queryInput.audience || 'public';
    const limit = queryInput.limit || 3;
    const { normalized, tokens, expandedKeywords } = this.normalizeQuery(queryInput.message);
    const allQueryTokens = Array.from(new Set([...tokens, ...expandedKeywords]));

    const contextCategories = this.inferContextCategories(queryInput.conversationHistory);

    // Identify candidate records
    const candidateIds = new Set<string>();
    for (const token of allQueryTokens) {
      const ids = this.repository.getRecordIdsForToken(token);
      ids.forEach((id) => candidateIds.add(id));
    }

    // Also consider candidate records from context categories if query is brief/follow-up
    if (allQueryTokens.length <= 4 && contextCategories.length > 0) {
      for (const cat of contextCategories) {
        const catIds = this.repository.getRecordIdsForCategory(cat);
        catIds.forEach((id) => candidateIds.add(id));
      }
    }

    // Score candidates
    const scoredList: ScoredKnowledgeRecord[] = [];
    const allCandidates = candidateIds.size > 0
      ? Array.from(candidateIds).map((id) => this.repository.getRecord(id)).filter(Boolean) as KnowledgeRecord[]
      : this.repository.listRecords({ audience, status: 'verified' });

    for (const record of allCandidates) {
      // Security Filter: Strictly enforce audience boundaries
      if (audience === 'public' && record.audience !== 'public' && record.audience !== 'all') {
        continue;
      }

      // Verification Filter: Public assistant never uses unverified/archived info
      if (record.verificationStatus !== 'verified') {
        continue;
      }

      let score = 0;
      const matchReasons: string[] = [];

      // 1. Exact query match in title
      if (record.title.toLowerCase().includes(normalized)) {
        score += 25;
        matchReasons.push('Exact title match');
      }

      // 2. Alternative question similarity
      for (const altQ of record.alternativeQuestions) {
        const altLower = altQ.toLowerCase();
        if (altLower.includes(normalized) || normalized.includes(altLower)) {
          score += 30;
          matchReasons.push('Alternative question match');
          break;
        }
        // Token overlap with alternative question
        const altTokens = altLower.split(/\s+/).filter((t) => t.length > 2);
        const overlap = allQueryTokens.filter((t) => altTokens.includes(t)).length;
        if (overlap >= 2) {
          const boost = overlap * 6;
          score += boost;
          matchReasons.push(`Alternative question token overlap (${overlap})`);
        }
      }

      // 3. Keyword matches
      for (const kw of record.keywords) {
        const kwLower = kw.toLowerCase();
        if (normalized.includes(kwLower)) {
          score += 15;
          matchReasons.push(`Keyword match: ${kw}`);
        } else if (allQueryTokens.includes(kwLower)) {
          score += 10;
          matchReasons.push(`Token keyword: ${kw}`);
        }
      }

      // 4. Content token frequency
      const contentLower = record.content.toLowerCase();
      let contentMatches = 0;
      for (const token of allQueryTokens) {
        if (contentLower.includes(token)) {
          contentMatches++;
        }
      }
      if (contentMatches > 0) {
        score += Math.min(contentMatches * 2, 12);
        matchReasons.push(`Content term matches (${contentMatches})`);
      }

      // 5. Context Category Alignment
      if (contextCategories.includes(record.category)) {
        // Boost if query seems like a follow-up ("documents", "what about", "how", "requirements")
        const isFollowUp =
          normalized.startsWith('what') ||
          normalized.startsWith('how') ||
          normalized.includes('document') ||
          normalized.includes('requirement') ||
          normalized.includes('about') ||
          normalized.length < 30;

        if (isFollowUp) {
          score += 15;
          matchReasons.push('Conversational context alignment');
        }
      }

      // 6. Special Topic Specificity Boosts
      if (
        (normalized.includes('fee') || normalized.includes('tuition') || normalized.includes('how much')) &&
        record.category === 'J_FEES'
      ) {
        score += 25;
      }
      if (
        (normalized.includes('jss3') || normalized.includes('ss3') || normalized.includes('bece') || normalized.includes('waec')) &&
        record.id === 'rec-b-admission-classes'
      ) {
        score += 25;
      }
      if (
        (normalized.includes('document') || normalized.includes('credential') || normalized.includes('birth certificate')) &&
        record.id === 'rec-b-required-documents'
      ) {
        score += 25;
      }
      if (
        (normalized.includes('where') || normalized.includes('location') || normalized.includes('address') || normalized.includes('phone') || normalized.includes('direction')) &&
        (record.category === 'P_CONTACT' || record.id === 'rec-a-identity-overview')
      ) {
        score += 20;
      }

      if (score > 12) {
        scoredList.push({ record, score, matchReasons });
      }
    }

    // Sort by score descending
    scoredList.sort((a, b) => b.score - a.score);

    const topRecords = scoredList.slice(0, limit).map((s) => s.record);
    const topCategories = Array.from(new Set(topRecords.map((r) => r.category)));
    const primaryRecord = topRecords[0];
    const topScore = scoredList[0]?.score || 0;

    const relevanceConfidence = topScore >= 40 ? 0.95 : topScore >= 25 ? 0.8 : topScore >= 12 ? 0.6 : 0.2;
    const hasDirectMatch = topScore >= 25;
    const isInformationAvailable = topRecords.length > 0 && topScore >= 14;

    return {
      records: topRecords,
      topCategories,
      primaryRecord,
      relevanceConfidence,
      hasDirectMatch,
      isInformationAvailable,
      suggestedAction: primaryRecord?.route
        ? {
            label: primaryRecord.actionLabel || 'Learn More',
            route: primaryRecord.route,
          }
        : undefined,
    };
  }
}

const STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'and', 'a', 'an', 'in', 'to', 'for', 'of', 'or', 'by',
  'with', 'can', 'you', 'me', 'tell', 'about', 'school', 'please', 'i', 'my', 'we', 'our',
  'al-ameen', 'ameen', 'chs', 'are', 'do', 'does', 'it', 'be', 'this', 'that',
]);

export const knowledgeRetrievalEngine = new KnowledgeRetrievalEngine();
