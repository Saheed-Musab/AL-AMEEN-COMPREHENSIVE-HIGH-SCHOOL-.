import { Router } from 'express';
import { GoogleGenAI } from '@google/genai';
import { createDistributedRateLimit } from '../rateLimit.ts';

export const skuAiRouter = Router();

const skuAiRateLimit = createDistributedRateLimit({
  scope: 'sku_ai_chat',
  limit: 20,
  windowSeconds: 60,
  message: 'Too many assistant messages. Please wait a moment before sending another message.',
});

const SYSTEM_INSTRUCTION = `You are SKU AI, the official AI support assistant for Al-Ameen Comprehensive High School, located in Agbogangan Area, Oyo, Oyo State, Nigeria.
School Motto: Knowledge and Creativity.
Your responsibility is to assist website visitors, prospective students, parents, registered students, and teachers in navigating the school website, understanding its features, learning about admissions, accessing the portals (student, teacher, parent, admin), password reset procedures, and contacting the school.

Rules:
1. Be polite, professional, and helpful.
2. Give clear, step-by-step instructions for website navigation and features.
3. Never reveal private student records, examination results, private parent/teacher/admin info, or sensitive account data.
4. Never execute SQL, modify database records, or perform administrative actions.
5. If you do not know something or if a feature is unavailable, advise the user how to contact school administration.
6. Keep responses concise and focused on Al-Ameen School support.`;

const LOCAL_KNOWLEDGE_BASE = [
  {
    keywords: ['admission', 'apply', 'enroll', 'form', 'register student', 'new student'],
    response: 'To apply for admission at Al-Ameen Comprehensive High School, click the "Apply for Admission" button in the top navigation bar to fill out our online admission enquiry form, or reach out directly via our official WhatsApp contact listed on the contact page.'
  },
  {
    keywords: ['portal', 'login', 'sign in', 'dashboard', 'student portal', 'parent portal', 'teacher portal', 'admin'],
    response: 'You can access the school portal by clicking the "School Portal" button in the top navigation bar. Select your portal category (Student, Teacher, Parent, or Administrator) and sign in with your credentials.'
  },
  {
    keywords: ['password', 'reset', 'forgot', 'cant log in', 'locked out'],
    response: 'If you are having trouble logging in or need to reset your password, please contact the school IT administrator or front office. Teachers and staff can request credential resets through the school management admin panel.'
  },
  {
    keywords: ['contact', 'phone', 'address', 'location', 'where', 'oyo', 'email', 'whatsapp'],
    response: 'Al-Ameen Comprehensive High School is located in the Agbogangan Area, Oyo, Oyo State, Nigeria. You can contact us via the phone number, email address, or WhatsApp channel published on our Contact page.'
  },
  {
    keywords: ['motto', 'vision', 'mission', 'about', 'history'],
    response: 'Our school motto is "Knowledge and Creativity". Al-Ameen Comprehensive High School is dedicated to providing sound moral and academic education to raise leaders of integrity and excellence in Oyo State.'
  },
  {
    keywords: ['fee', 'tuition', 'payment', 'bank', 'bill'],
    response: 'School fees and payment details can be viewed by registered parents and students inside their respective portal dashboards under the fees section, or obtained directly by visiting the school bursary office.'
  }
];

function getLocalFallbackResponse(userMessage: string): string {
  const lower = userMessage.toLowerCase();
  for (const entry of LOCAL_KNOWLEDGE_BASE) {
    if (entry.keywords.some((kw) => lower.includes(kw))) {
      return entry.response;
    }
  }
  return 'Hello! I am SKU AI, your Al-Ameen website assistant. I can help you navigate our website, learn about admissions, access portal features, and contact the school administration. How can I help you today?';
}

skuAiRouter.post('/', skuAiRateLimit, async (req, res) => {
  try {
    const { message, history } = req.body || {};
    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }

    const cleanMessage = message.trim().slice(0, 1000);
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

    if (!apiKey) {
      // Use intelligent local knowledge base fallback when API key is not configured
      const reply = getLocalFallbackResponse(cleanMessage);
      res.json({ reply, mode: 'local_fallback' });
      return;
    }

    try {
      const ai = new GoogleGenAI({ apiKey });
      const contents = [];
      if (Array.isArray(history)) {
        for (const h of history.slice(-6)) {
          if (h && typeof h.text === 'string' && (h.role === 'user' || h.role === 'model')) {
            contents.push({
              role: h.role === 'user' ? 'user' : 'model',
              parts: [{ text: h.text.slice(0, 800) }]
            });
          }
        }
      }
      contents.push({ role: 'user', parts: [{ text: cleanMessage }] });

      const response = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          maxOutputTokens: 600,
          temperature: 0.4,
        },
      });

      const reply = response.text || getLocalFallbackResponse(cleanMessage);
      res.json({ reply, mode: 'gemini' });
    } catch (apiErr) {
      console.warn('SKU AI Gemini API call failed, falling back to local knowledge base:', apiErr);
      const reply = getLocalFallbackResponse(cleanMessage);
      res.json({ reply, mode: 'local_fallback_error' });
    }
  } catch (err) {
    console.error('SKU AI route error:', err);
    res.status(500).json({ error: 'Unable to process assistant request.' });
  }
});
