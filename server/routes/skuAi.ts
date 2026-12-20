import { Router } from 'express';
import { createDistributedRateLimit } from '../rateLimit.ts';
import { schoolKnowledgeService } from '../knowledge/service.ts';
import { schoolKnowledgeRepository } from '../knowledge/repository.ts';
import { CATEGORY_LABELS } from '../knowledge/types.ts';

export const skuAiRouter = Router();

const skuAiRateLimit = createDistributedRateLimit({
  scope: 'sku_ai_chat',
  limit: 25,
  windowSeconds: 60,
  message: 'Too many messages sent. Please wait a moment before sending another message.',
});

/**
 * Public Knowledge Base Status & Discovery Endpoint.
 * Informs clients about available categories, record counts, and synchronization status.
 */
skuAiRouter.get('/status', (_req, res) => {
  const allRecords = schoolKnowledgeRepository.listRecords({ audience: 'public', status: 'verified' });
  const categoriesPresent = Array.from(new Set(allRecords.map((r) => r.category)));

  res.json({
    status: 'online',
    assistant: 'SKU AI',
    school: 'Al-Ameen Comprehensive High School',
    totalVerifiedRecords: allRecords.length,
    activeCategories: categoriesPresent.map((c) => ({
      code: c,
      label: CATEGORY_LABELS[c] || c,
    })),
    lastSyncedAt: schoolKnowledgeRepository.getLastSyncedAt(),
  });
});

/**
 * Main SKU AI Chat Endpoint.
 * Uses dynamic knowledge retrieval and contextual Gemini / local knowledge synthesis.
 */
skuAiRouter.post('/', skuAiRateLimit, async (req, res) => {
  try {
    const { message, history } = req.body || {};

    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }

    const cleanMessage = message.trim().slice(0, 1000);
    const sanitizedHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    if (Array.isArray(history)) {
      for (const h of history.slice(-8)) {
        if (!h) continue;
        const role = h.role === 'model' || h.role === 'assistant' ? 'assistant' : 'user';
        const content = typeof h.content === 'string' ? h.content : typeof h.text === 'string' ? h.text : '';
        if (content.trim().length > 0) {
          sanitizedHistory.push({
            role,
            content: content.slice(0, 800),
          });
        }
      }
    }

    const result = await schoolKnowledgeService.generateAnswer({
      message: cleanMessage,
      conversationHistory: sanitizedHistory,
      audience: 'public',
    });

    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    const mode =
      result.mode === 'gemini'
        ? 'gemini'
        : apiKey
        ? 'fallback_knowledge_base'
        : 'local_knowledge_base';

    res.json({
      reply: result.reply,
      mode,
      retrievedRecordIds: result.retrievedRecordIds,
    });
  } catch (err) {
    console.error('SKU AI route error:', err);
    res.status(500).json({ error: 'Unable to process assistant request.' });
  }
});
