import { GoogleGenAI } from '@google/genai';
import type {
  AudienceVisibility,
  KnowledgeCategory,
  KnowledgeRecord,
  RetrievalResult,
} from './types.ts';
import { schoolKnowledgeRepository } from './repository.ts';
import { knowledgeRetrievalEngine } from './retrieval.ts';
import { getStore } from '../store/index.ts';
import type { AuthUser } from '../auth.ts';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';

/**
 * High-level School Knowledge & AI Service.
 * Coordinates dynamic synchronization, focused context retrieval,
 * Gemini prompt synthesis, and offline fallback generation.
 */
export class SchoolKnowledgeService {
  private genAiClient: GoogleGenAI | null = null;

  constructor() {
    this.initGeminiClient();
  }

  private initGeminiClient(): void {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey && apiKey.trim().length > 0) {
      try {
        this.genAiClient = new GoogleGenAI({ apiKey: apiKey.trim() });
      } catch (err) {
        console.warn('[KnowledgeService] Failed to initialize GoogleGenAI client:', err);
        this.genAiClient = null;
      }
    } else {
      this.genAiClient = null;
    }
  }

  /**
   * Generates a conversational reply using retrieved school knowledge.
   */
  public async generateAnswer(input: {
    message: string;
    conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
    audience?: AudienceVisibility;
  }): Promise<{ reply: string; mode: 'gemini' | 'knowledge_retrieval'; retrievedRecordIds: string[] }> {
    const store = getStore();
    // Synchronize dynamic store records lazily in background
    schoolKnowledgeRepository.syncWithStore(store).catch((err) => {
      console.warn('[KnowledgeService] Background sync warning:', err);
    });

    const retrieval = knowledgeRetrievalEngine.retrieve({
      message: input.message,
      conversationHistory: input.conversationHistory,
      audience: input.audience || 'public',
      limit: 3,
    });

    const retrievedRecordIds = retrieval.records.map((r) => r.id);
    const hasHistory = Array.isArray(input.conversationHistory) && input.conversationHistory.length > 0;

    // Check if Gemini is available
    if (this.genAiClient) {
      try {
        const geminiReply = await this.generateGeminiResponse(input.message, input.conversationHistory, retrieval);
        if (geminiReply && geminiReply.trim().length > 0) {
          return {
            reply: geminiReply.trim(),
            mode: 'gemini',
            retrievedRecordIds,
          };
        }
      } catch (err) {
        console.warn('[KnowledgeService] Gemini completion error, falling back to knowledge synthesis:', err);
      }
    }

    // High-quality deterministic local synthesis from retrieved records
    const synthesizedReply = this.synthesizeLocalResponse(input.message, retrieval, hasHistory);
    return {
      reply: synthesizedReply,
      mode: 'knowledge_retrieval',
      retrievedRecordIds,
    };
  }

  /**
   * Builds focused context and prompts Gemini with only relevant knowledge records.
   */
  private async generateGeminiResponse(
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }> | undefined,
    retrieval: RetrievalResult
  ): Promise<string> {
    if (!this.genAiClient) throw new Error('Gemini client not configured');

    const contextSnippet = retrieval.records.length > 0
      ? retrieval.records
          .map(
            (r, idx) =>
              `--- RECORD ${idx + 1}: ${r.title} (${r.categoryLabel}) ---\n${r.content}\nSource: ${r.sourceRef}${r.route ? `\nRelated Route: ${r.route}` : ''}`
          )
          .join('\n\n')
      : 'NO DIRECT MATCHING SCHOOL RECORD FOUND. Please guide the visitor to contact the Administrative Block at 09150669306.';

    const systemInstruction = `You are SKU AI, the official verified school digital information assistant for Al-Ameen Comprehensive High School (Agbogangan Area, Oyo, Oyo State, Nigeria. Motto: "Knowledge and Creativity").

CRITICAL OPERATIONAL RULES:
1. ONLY answer based on the verified school records provided below. Never invent fees, staff identities, admission quotas, or policies.
2. If the user asks a follow-up or has previous conversation history, DO NOT welcome them again. Jump straight into the direct, polite answer.
3. If information is not in the provided records, clearly state that the specific details are not published online and advise contacting the School Administrative Block or front office at 09150669306.
4. Support Nigerian English expressions naturally (e.g., "pikin" = child/applicant, "how much be school fee" = tuition enquiry, "where una dey" = location in Agbogangan Area, Oyo).
5. Always highlight that JSS3 and SS3 are terminal external examination classes and NOT open for direct entry.
6. When relevant, format clickable markdown action links:
   - [Apply for Admission](/contact)
   - [School Portal](/portal)
   - [View Academics](/academics)
   - [Contact Us](/contact)

VERIFIED SCHOOL KNOWLEDGE CONTEXT:
${contextSnippet}`;

    const formattedContents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    if (Array.isArray(history)) {
      for (const turn of history.slice(-6)) {
        formattedContents.push({
          role: turn.role === 'user' ? 'user' : 'model',
          parts: [{ text: turn.content }],
        });
      }
    }

    formattedContents.push({
      role: 'user',
      parts: [{ text: message }],
    });

    const response = await this.genAiClient.models.generateContent({
      model: GEMINI_MODEL,
      contents: formattedContents,
      config: {
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        temperature: 0.2,
        maxOutputTokens: 1000,
      },
    });

    return response.text || '';
  }

  /**
   * Synthesizes a structured response from retrieved records without Gemini.
   */
  private synthesizeLocalResponse(
    message: string,
    retrieval: RetrievalResult,
    hasHistory: boolean
  ): string {
    const lower = message.toLowerCase().trim();

    // 1. Direct greeting if visitor is just saying hello on turn 1
    if (!hasHistory && (lower === 'hello' || lower === 'hi' || lower === 'good day' || lower === 'good morning' || lower === 'good afternoon')) {
      return (
        'Hello and welcome to **Al-Ameen Comprehensive High School**, Agbogangan Area, Oyo!\n\n' +
        'I am **SKU AI**, your school information assistant. How may I assist you today?\n\n' +
        '• Ask about **Admissions** for JSS1, JSS2, SS1, or SS2\n' +
        '• Learn about our **Academic Departments** (Science, Commercial, Arts)\n' +
        '• Find out about our **ICT Laboratory & CBT Testing** facilities\n' +
        '• Get help with **School Portal Login** or report cards\n' +
        '• Inquire about tuition and **School Fees** guidance\n\n' +
        '[Apply for Admission](/contact) | [School Portal](/portal) | [Contact Us](/contact)'
      );
    }

    // 2. If records were retrieved with good confidence
    if (retrieval.records.length > 0 && retrieval.isInformationAvailable) {
      const primary = retrieval.primaryRecord!;
      let out = '';

      // Format title and main content
      out += `### ${primary.title}\n`;
      out += `${primary.content}\n`;

      // If additional relevant record exists, add brief excerpt
      if (retrieval.records.length > 1) {
        const secondary = retrieval.records[1];
        if (secondary.category !== primary.category) {
          out += `\n**Related Information (${secondary.categoryLabel}):**\n${secondary.content}\n`;
        }
      }

      // Append verified navigation links
      const links: string[] = [];
      for (const r of retrieval.records) {
        if (r.route) {
          const label = r.actionLabel || (r.route === '/contact' ? 'Contact Us' : r.route === '/portal' ? 'School Portal' : 'Learn More');
          const linkStr = `[${label}](${r.route})`;
          if (!links.includes(linkStr)) links.push(linkStr);
        }
      }

      if (links.length > 0) {
        out += `\n${links.join(' | ')}`;
      }

      return out;
    }

    // 3. Fallback when inquiry cannot be answered by verified school knowledge
    return (
      'Thank you for your enquiry. The specific details you requested are not published in our public school records.\n\n' +
      'For official verification and detailed assistance, please contact the **Al-Ameen School Administrative Block** directly:\n' +
      '• **Phone:** 09150669306\n' +
      '• **Location:** Agbogangan Area, Oyo, Oyo State, Nigeria\n' +
      '• **Hours:** Monday to Friday, 8:00 AM – 3:30 PM\n\n' +
      '[Contact Us](/contact) | [School Portal](/portal)'
    );
  }

  // --- Administrative Knowledge Management ---

  public listRecords(options?: {
    category?: KnowledgeCategory;
    audience?: AudienceVisibility;
    search?: string;
  }): KnowledgeRecord[] {
    return schoolKnowledgeRepository.listRecords(options);
  }

  public getRecord(id: string): KnowledgeRecord | undefined {
    return schoolKnowledgeRepository.getRecord(id);
  }

  /**
   * Adds or updates a knowledge record and persists it to website_content in the database.
   */
  public async addOrUpdateRecord(
    recordData: Partial<KnowledgeRecord> & { id: string },
    actor: AuthUser
  ): Promise<KnowledgeRecord> {
    const updated = schoolKnowledgeRepository.upsertRecord(recordData, actor.full_name);

    // Persist all custom records to website_content (key: sku_ai_knowledge)
    const store = getStore();
    try {
      const allRecords = schoolKnowledgeRepository.listRecords();
      // Only persist modified/custom records (to keep DB payload compact)
      const customRecords = allRecords.filter(
        (r) => !r.id.startsWith('rec-dyn-ann-') // Don't duplicate dynamic announcement projections
      );
      await store.updateWebsiteContent(actor, 'sku_ai_knowledge', customRecords);
    } catch (err) {
      console.warn('[KnowledgeService] Failed to persist custom knowledge to store:', err);
    }

    return updated;
  }

  /**
   * Archives a knowledge record.
   */
  public async archiveRecord(id: string, actor: AuthUser): Promise<boolean> {
    const success = schoolKnowledgeRepository.archiveRecord(id);
    if (success) {
      const store = getStore();
      try {
        const customRecords = schoolKnowledgeRepository
          .listRecords()
          .filter((r) => !r.id.startsWith('rec-dyn-ann-'));
        await store.updateWebsiteContent(actor, 'sku_ai_knowledge', customRecords);
      } catch (err) {
        console.warn('[KnowledgeService] Failed to persist archived record to store:', err);
      }
    }
    return success;
  }

  /**
   * Restores an archived knowledge record to verified status.
   */
  public async restoreRecord(id: string, actor: AuthUser): Promise<boolean> {
    const success = schoolKnowledgeRepository.restoreRecord(id);
    if (success) {
      const store = getStore();
      try {
        const customRecords = schoolKnowledgeRepository
          .listRecords()
          .filter((r) => !r.id.startsWith('rec-dyn-ann-'));
        await store.updateWebsiteContent(actor, 'sku_ai_knowledge', customRecords);
      } catch (err) {
        console.warn('[KnowledgeService] Failed to persist restored record to store:', err);
      }
    }
    return success;
  }
}

export const schoolKnowledgeService = new SchoolKnowledgeService();
