import type {
  KnowledgeCategory,
  KnowledgeRecord,
  VerificationStatus,
  AudienceVisibility,
} from './types.ts';
import { CATEGORY_LABELS } from './types.ts';
import { VERIFIED_SCHOOL_KNOWLEDGE } from './seedData.ts';
import type { SchoolStore } from '../store/types.ts';

/**
 * Scalable Knowledge Repository for Al-Ameen Comprehensive High School.
 * Separates school knowledge from conversational logic, enables dynamic
 * synchronization from live database records (announcements, content, custom records),
 * and supports administrative additions without requiring website redeployment.
 */
export class SchoolKnowledgeRepository {
  private recordsById = new Map<string, KnowledgeRecord>();
  private recordsByCategory = new Map<KnowledgeCategory, Set<string>>();
  private tokenIndex = new Map<string, Set<string>>();
  private lastSyncedAt: number = 0;
  private lastCheckedAt: number = 0;
  private lastSyncedVersion: string = '';
  private syncPromise: Promise<void> | null = null;
  private readonly CACHE_TTL_MS = 10000; // 10 seconds TTL for version checks

  constructor() {
    this.loadCanonicalSeed();
  }

  /**
   * Initializes the repository with canonical verified seed data.
   */
  private loadCanonicalSeed(): void {
    this.recordsById.clear();
    this.recordsByCategory.clear();
    this.tokenIndex.clear();

    for (const record of VERIFIED_SCHOOL_KNOWLEDGE) {
      this.indexRecord(record);
    }
  }

  /**
   * Indexes a single record into the internal data structures.
   */
  private indexRecord(record: KnowledgeRecord): void {
    this.recordsById.set(record.id, record);

    // Index by category
    if (!this.recordsByCategory.has(record.category)) {
      this.recordsByCategory.set(record.category, new Set());
    }
    this.recordsByCategory.get(record.category)!.add(record.id);

    // Index by tokens and keywords
    const tokens = new Set<string>();
    const tokenize = (text: string) => {
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2)
        .forEach((w) => tokens.add(w));
    };

    tokenize(record.title);
    tokenize(record.content);
    record.keywords.forEach((kw) => tokenize(kw));
    record.alternativeQuestions.forEach((q) => tokenize(q));

    for (const token of tokens) {
      if (!this.tokenIndex.has(token)) {
        this.tokenIndex.set(token, new Set());
      }
      this.tokenIndex.get(token)!.add(record.id);
    }
  }

  /**
   * Dynamically synchronizes repository with live database records.
   * Utilizes database version hash for cross-instance cache invalidation.
   */
  public async syncWithStore(store: SchoolStore, force = false): Promise<void> {
    const now = Date.now();
    if (!force && this.lastCheckedAt > 0 && now - this.lastCheckedAt < this.CACHE_TTL_MS) {
      return;
    }
    this.lastCheckedAt = now;

    if (this.syncPromise) return this.syncPromise;

    this.syncPromise = (async () => {
      try {
        let versionHash = '';
        try {
          const v = await store.getPublicVersion();
          versionHash = v.version;
        } catch {
          // In case getPublicVersion fails, continue with sync
        }

        if (!force && this.lastSyncedVersion && versionHash && versionHash === this.lastSyncedVersion) {
          return;
        }

        // Clean re-index from canonical seed to reflect deletes/archives
        this.loadCanonicalSeed();

        const bootstrap = await store.getPublicBootstrap();

        // 1. Sync live announcements into Category M (News)
        const announcements = Array.isArray(bootstrap.announcements)
          ? (bootstrap.announcements as Array<Record<string, unknown>>)
          : [];

        for (const ann of announcements) {
          if (!ann.id || !ann.title) continue;
          const annId = `rec-dyn-ann-${String(ann.id)}`;
          const content = `${String(ann.summary || '')}\n${String(ann.body || '')}`.trim();
          const record: KnowledgeRecord = {
            id: annId,
            category: 'M_NEWS',
            categoryLabel: CATEGORY_LABELS.M_NEWS,
            subcategory: 'Announcements',
            title: String(ann.title),
            content,
            keywords: ['announcement', 'news', 'update', 'notice', ...String(ann.title).toLowerCase().split(/\s+/)],
            alternativeQuestions: [
              `What is the announcement about ${String(ann.title)}?`,
              `Tell me about ${String(ann.title)}`,
            ],
            sourceRef: 'Live School Announcements Database',
            verificationStatus: 'verified',
            audience: (String(ann.audience) as AudienceVisibility) || 'public',
            route: '/news',
            actionLabel: 'Read Notice',
            lastVerifiedDate: String(ann.publish_date || new Date().toISOString().slice(0, 10)),
            updatedAt: new Date().toISOString(),
            version: 1,
          };
          this.indexRecord(record);
        }

        // 2. Sync custom admin knowledge records from website_content (key: 'sku_ai_knowledge')
        const content = bootstrap.content as Record<string, unknown> | undefined;
        if (content && content.sku_ai_knowledge) {
          const customList = Array.isArray(content.sku_ai_knowledge)
            ? (content.sku_ai_knowledge as KnowledgeRecord[])
            : [];
          for (const customRec of customList) {
            if (customRec && customRec.id && customRec.category && customRec.title && customRec.content) {
              this.indexRecord({
                ...customRec,
                categoryLabel: CATEGORY_LABELS[customRec.category] || customRec.categoryLabel,
                sourceRef: customRec.sourceRef || 'Admin Published Knowledge Record',
                verificationStatus: customRec.verificationStatus || 'verified',
                audience: customRec.audience || 'public',
                version: customRec.version || 1,
                updatedAt: customRec.updatedAt || new Date().toISOString(),
              });
            }
          }
        }

        this.lastSyncedVersion = versionHash;
        this.lastSyncedAt = Date.now();
      } catch (err) {
        console.warn('[KnowledgeRepository] syncWithStore non-critical warning:', err);
      } finally {
        this.syncPromise = null;
      }
    })();

    return this.syncPromise;
  }

  /**
   * Retrieves all records filtered by visibility, category, or status.
   */
  public listRecords(options?: {
    category?: KnowledgeCategory;
    audience?: AudienceVisibility;
    status?: VerificationStatus;
    search?: string;
  }): KnowledgeRecord[] {
    let results = Array.from(this.recordsById.values());

    if (options?.category) {
      results = results.filter((r) => r.category === options.category);
    }
    if (options?.audience) {
      results = results.filter((r) => r.audience === options.audience || r.audience === 'all' || (options.audience === 'admin' && r.audience !== undefined));
    }
    if (options?.status) {
      results = results.filter((r) => r.verificationStatus === options.status);
    }
    if (options?.search) {
      const q = options.search.toLowerCase().trim();
      results = results.filter(
        (r) =>
          r.title.toLowerCase().includes(q) ||
          r.content.toLowerCase().includes(q) ||
          r.keywords.some((k) => k.toLowerCase().includes(q))
      );
    }

    return results;
  }

  /**
   * Retrieves a single record by its unique ID.
   */
  public getRecord(id: string): KnowledgeRecord | undefined {
    return this.recordsById.get(id);
  }

  /**
   * Upserts a record in the local repository.
   */
  public upsertRecord(record: Partial<KnowledgeRecord> & { id: string }, actorName?: string): KnowledgeRecord {
    const existing = this.recordsById.get(record.id);
    const updated: KnowledgeRecord = {
      id: record.id,
      category: record.category || existing?.category || 'T_SCHOOL_SPECIFIC',
      categoryLabel: CATEGORY_LABELS[record.category || existing?.category || 'T_SCHOOL_SPECIFIC'],
      subcategory: record.subcategory || existing?.subcategory,
      title: record.title || existing?.title || 'Untitled Record',
      content: record.content || existing?.content || '',
      keywords: record.keywords || existing?.keywords || [],
      alternativeQuestions: record.alternativeQuestions || existing?.alternativeQuestions || [],
      sourceRef: record.sourceRef || existing?.sourceRef || (actorName ? `Admin: ${actorName}` : 'Custom Entry'),
      verificationStatus: record.verificationStatus || existing?.verificationStatus || 'verified',
      audience: record.audience || existing?.audience || 'public',
      route: record.route || existing?.route,
      actionLabel: record.actionLabel || existing?.actionLabel,
      lastVerifiedDate: record.lastVerifiedDate || new Date().toISOString().slice(0, 10),
      updatedAt: new Date().toISOString(),
      version: (existing?.version || 0) + 1,
      metadata: { ...existing?.metadata, ...record.metadata },
    };

    this.indexRecord(updated);
    return updated;
  }

  /**
   * Soft-archives a record.
   */
  public archiveRecord(id: string): boolean {
    const record = this.recordsById.get(id);
    if (!record) return false;
    record.verificationStatus = 'archived';
    record.updatedAt = new Date().toISOString();
    return true;
  }

  /**
   * Restores an archived record back to verified status.
   */
  public restoreRecord(id: string): boolean {
    const record = this.recordsById.get(id);
    if (!record) return false;
    record.verificationStatus = 'verified';
    record.updatedAt = new Date().toISOString();
    return true;
  }

  /**
   * Returns token-matched record IDs for lexical retrieval.
   */
  public getRecordIdsForToken(token: string): Set<string> {
    return this.tokenIndex.get(token.toLowerCase()) || new Set();
  }

  /**
   * Returns all record IDs within a specific category.
   */
  public getRecordIdsForCategory(category: KnowledgeCategory): Set<string> {
    return this.recordsByCategory.get(category) || new Set();
  }

  /**
   * Resets and re-seeds the repository.
   */
  public invalidateCache(): void {
    this.loadCanonicalSeed();
    this.lastSyncedAt = 0;
  }

  public getLastSyncedAt(): number {
    return this.lastSyncedAt;
  }
}

// Global Singleton Repository
export const schoolKnowledgeRepository = new SchoolKnowledgeRepository();
