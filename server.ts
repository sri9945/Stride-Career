import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, ThinkingLevel, Type } from '@google/genai';
import type { LiveServerMessage } from '@google/genai';
import {
  enrichTopJobsWithEmails,
  fetchKeylessCourses,
  fetchKeylessHiringHubs,
  fetchLiveKeylessJobs,
  isValidPublicRecruiterEmail,
  resolveRecruiterEmailLive,
  verifyEmailDomainHasMx,
  type KeylessJobItem,
} from './serverKeyless.ts';
import type { LearningSignalsPayload, RawResearchJob } from './src/lib/matchingEngine.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// 15-minute in-memory TTL response cache (prevents duplicate Gemini calls and preserves free-tier quota)
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const responseCache = new Map<string, { expiresAt: number; payload: unknown }>();

function makeCacheKey(namespace: string, data: unknown): string {
  const hash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return `${namespace}:${hash}`;
}

function getCachedResponse<T>(key: string): T | null {
  const hit = responseCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return hit.payload as T;
}

function setCachedResponse(key: string, payload: unknown): void {
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
}

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('AI service configuration is currently unavailable. Please try again shortly.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getV1BetaAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('AI service configuration is currently unavailable. Please try again shortly.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isQuotaOrRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('quota') ||
    msg.toLowerCase().includes('rate limit') ||
    msg.toLowerCase().includes('too many requests')
  );
}

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    isQuotaOrRateLimitError(err) ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('500') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.toLowerCase().includes('fetch failed')
  );
}

function formatFriendlyError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unexpected server error');
  const lower = raw.toLowerCase();

  if (isQuotaOrRateLimitError(err)) {
    return {
      status: 429,
      message:
        'SRII AI Friend is momentarily catching up on high demand. Live job discovery, hiring hubs, and courses remain available immediately — please retry this AI action in a few seconds.',
    };
  }

  if (raw.includes('403') || raw.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      message: 'This action is temporarily unavailable right now. Please try again shortly.',
    };
  }

  if (raw.includes('400') || lower.includes('invalid argument')) {
    return {
      status: 400,
      message: 'Please double-check your input and try again.',
    };
  }

  // Strip raw JSON payloads so Google SDK error blobs never reach the UI
  if (raw.trim().startsWith('{') || raw.includes('"status":') || raw.includes('ai.dev/rate-limit')) {
    return {
      status: 503,
      message: 'SRII AI Friend is briefly busy. Please try again in a few moments.',
    };
  }

  return {
    status: 500,
    message: raw.slice(0, 240),
  };
}

function sendApiError(res: express.Response, err: unknown) {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const { status, message } = formatFriendlyError(err);
  console.error('[Stride API Error]', status, raw.slice(0, 400));
  res.status(status).json({ error: message });
}

type GenerateContentParams = Parameters<ReturnType<typeof getAiClient>['models']['generateContent']>[0];
type GenerateContentResult = Awaited<ReturnType<ReturnType<typeof getAiClient>['models']['generateContent']>>;

/**
 * Cycles across free-tier Gemini models (`gemini-3.1-flash-lite` primary for high quota,
 * failover to `gemini-4-hydrogen`) with smart exponential backoff on transient errors.
 * Automatically adapts `thinkingConfig` per model capability.
 */
async function generateWithModelPool(
  ai: ReturnType<typeof getAiClient>,
  params: Omit<GenerateContentParams, 'model'>,
  preferredModels: string[] = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
  thinkingLevelForHydrogen?: ThinkingLevel
): Promise<GenerateContentResult> {
  let lastErr: unknown;

  for (const model of preferredModels) {
    const baseConfig = (params.config ?? {}) as Record<string, unknown>;
    const adaptedConfig: Record<string, unknown> = { ...baseConfig };

    // Strip thinkingConfig on gemini-3.1-flash-lite (defaults to fast minimal thinking)
    // Apply requested thinking level only on gemini-4-hydrogen (never ThinkingLevel.MINIMAL)
    if (model === 'gemini-4-hydrogen' && thinkingLevelForHydrogen) {
      adaptedConfig.thinkingConfig = { thinkingLevel: thinkingLevelForHydrogen };
    } else {
      delete adaptedConfig.thinkingConfig;
    }

    const maxRetriesForModel = 1;
    for (let attempt = 0; attempt <= maxRetriesForModel; attempt++) {
      try {
        return await ai.models.generateContent({
          ...params,
          model,
          config: adaptedConfig as GenerateContentParams['config'],
        });
      } catch (err: unknown) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err ?? '');

        // Permanent client/schema errors should not retry
        if (msg.includes('400') || msg.includes('403') || msg.includes('404')) {
          throw err;
        }

        // If quota-exhausted on this model, wait briefly once or immediately switch to next model bucket
        if (isQuotaOrRateLimitError(err)) {
          if (attempt < maxRetriesForModel) {
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }
          break; // Switch to next model in pool
        }

        if (isTransientError(err) && attempt < maxRetriesForModel) {
          await new Promise((r) => setTimeout(r, 1400 * (attempt + 1)));
          continue;
        }
        break;
      }
    }
  }

  throw lastErr ?? new Error('AI request could not be completed.');
}

function extractTextFromDocxBuffer(buf: Buffer): string {
  // Minimal ZIP local-header scan for word/document.xml
  const target = 'word/document.xml';
  let offset = 0;
  while (offset + 30 < buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) {
      offset++;
      continue;
    }
    const compressionMethod = buf.readUInt16LE(offset + 8);
    const compressedSize = buf.readUInt32LE(offset + 18);
    const fileNameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const fileName = buf.toString('utf8', nameStart, nameStart + fileNameLen);
    const dataStart = nameStart + fileNameLen + extraLen;

    if (fileName === target) {
      let dataEnd = dataStart + compressedSize;
      if (compressedSize === 0) {
        const nextSig = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), dataStart);
        const centralSig = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), dataStart);
        const candidates = [nextSig, centralSig].filter((idx) => idx > dataStart);
        dataEnd = candidates.length > 0 ? Math.min(...candidates) : buf.length;
      }
      const rawSlice = buf.subarray(dataStart, dataEnd);
      const xmlBuf = compressionMethod === 8 ? zlib.inflateRawSync(rawSlice) : rawSlice;
      const xml = xmlBuf.toString('utf8');
      return xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<\/w:tr>/g, '\n')
        .replace(/<w:tab\/>/g, '  ')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    offset = dataStart + Math.max(compressedSize, 1);
  }
  return '';
}

const app = express();
app.use(express.json({ limit: '15mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'stride-career-companion', keylessDiscovery: true });
});

// 1. Build / Polish Structured Resume (gemini-3.1-flash-lite primary -> gemini-4-hydrogen failover)
app.post('/api/ai/resume-build', async (req, res) => {
  try {
    const { fullName, targetRole, experienceLevel, skills, backgroundNotes, existingResume } = req.body ?? {};
    const ai = getAiClient();

    const prompt = `You are SRII AI Friend, an expert ATS resume writer and warm career mentor helping a candidate build a crisp, high-impact resume for "${targetRole || 'Software & Product Roles'}" (${experienceLevel || 'Student / Fresher'}).
Candidate Name: ${fullName || 'Candidate'}
Core Skills: ${Array.isArray(skills) ? skills.join(', ') : String(skills || '')}
Background / Notes: ${String(backgroundNotes || '').slice(0, 6000)}
Existing Draft (if any): ${existingResume ? JSON.stringify(existingResume).slice(0, 5000) : 'None'}

Produce a complete, ATS-friendly, quantifiable resume in clean structured fields. Use action verbs and realistic placeholder metrics marked with [X%] ONLY where the user has not supplied numbers, keeping everything authentic to their notes.`;

    const response = await generateWithModelPool(
      ai,
      {
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headline: { type: Type.STRING, description: 'Concise professional headline (max 140 chars)' },
              summary: { type: Type.STRING, description: '3-sentence warm yet sharp career summary' },
              skills: { type: Type.ARRAY, items: { type: Type.STRING }, description: '10 to 20 prioritized ATS skills' },
              experienceText: { type: Type.STRING, description: 'Formatted bullet points for internships/work experience' },
              projectsText: { type: Type.STRING, description: 'Formatted bullet points for key projects with tech stack & impact' },
              educationText: { type: Type.STRING, description: 'Formatted education & relevant coursework' },
              coachTip: { type: Type.STRING, description: 'Friendly one-line encouragement and next improvement tip' },
            },
            required: ['headline', 'summary', 'skills', 'experienceText', 'projectsText', 'educationText', 'coachTip'],
          },
        },
      },
      ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']
    );

    const parsed = JSON.parse((response.text ?? '{}').trim());
    res.json(parsed);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 2. Resume ATS Analysis (cached, gemini-3.1-flash-lite primary -> gemini-4-hydrogen failover)
app.post('/api/ai/resume-analyze', async (req, res) => {
  try {
    const { resume, targetRole, jobDescription } = req.body ?? {};
    if (!resume) {
      res.status(400).json({ error: 'Resume content is required for analysis.' });
      return;
    }

    const cacheKey = makeCacheKey('resume-analyze', { resume, targetRole, jobDescription });
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const ai = getAiClient();

    const prompt = `Analyze this candidate's resume deeply for the target role: "${targetRole || 'Target Role'}".
${jobDescription ? `Specific Job Description:\n${String(jobDescription).slice(0, 4000)}\n` : ''}
Resume Data:
Headline: ${resume.headline || ''}
Summary: ${resume.summary || ''}
Skills: ${Array.isArray(resume.skills) ? resume.skills.join(', ') : ''}
Experience:
${resume.experienceText || ''}
Projects:
${resume.projectsText || ''}
Education:
${resume.educationText || ''}

Return a JSON audit containing:
- atsScore (0-100 integer based on keyword density, clarity, measurable impact, and structure)
- friendlyVerdict (warm, encouraging 2-sentence overview from SRII AI Friend)
- strengths (array of 3-5 concrete strengths)
- gaps (array of 3-5 missing skills or weak spots)
- bulletRewrites (array of up to 4 objects: { before, after, why })
- recommendedRoles (array of 4-6 matching job/internship titles they should apply for)
- detailedMarkdown (concise markdown action plan)`;

    const response = await generateWithModelPool(
      ai,
      {
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              atsScore: { type: Type.INTEGER },
              friendlyVerdict: { type: Type.STRING },
              strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
              gaps: { type: Type.ARRAY, items: { type: Type.STRING } },
              bulletRewrites: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    before: { type: Type.STRING },
                    after: { type: Type.STRING },
                    why: { type: Type.STRING },
                  },
                  required: ['before', 'after', 'why'],
                },
              },
              recommendedRoles: { type: Type.ARRAY, items: { type: Type.STRING } },
              detailedMarkdown: { type: Type.STRING },
            },
            required: ['atsScore', 'friendlyVerdict', 'strengths', 'gaps', 'bulletRewrites', 'recommendedRoles', 'detailedMarkdown'],
          },
        },
      },
      ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
      ThinkingLevel.LOW
    );

    const parsed = JSON.parse((response.text ?? '{}').trim());
    setCachedResponse(cacheKey, parsed);
    res.json(parsed);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 2b. Upload Existing Resume (PDF / DOCX / TXT / Image) -> Extract + ATS Score
app.post('/api/ai/resume-upload', async (req, res) => {
  try {
    const { fileName, mimeType, fileBase64, plainText, targetRole, jobDescription } = req.body ?? {};
    if (!fileBase64 && !plainText) {
      res.status(400).json({ error: 'Please upload a resume file (PDF, DOCX, TXT, or image).' });
      return;
    }

    const ai = getAiClient();
    const safeName = String(fileName || 'Uploaded Resume').slice(0, 120);
    const lowerName = safeName.toLowerCase();
    const safeMime = String(mimeType || '').toLowerCase();

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

    if (plainText && typeof plainText === 'string' && plainText.trim()) {
      parts.push({ text: `Uploaded Resume Text (${safeName}):\n${plainText.slice(0, 20000)}` });
    } else if (safeMime.includes('wordprocessingml') || lowerName.endsWith('.docx')) {
      const buf = Buffer.from(String(fileBase64), 'base64');
      const extractedDocx = extractTextFromDocxBuffer(buf);
      if (!extractedDocx) {
        res.status(400).json({
          error: 'Could not read text from this DOCX file. Try exporting it as PDF or TXT and uploading again.',
        });
        return;
      }
      parts.push({ text: `Uploaded DOCX Resume (${safeName}):\n${extractedDocx.slice(0, 20000)}` });
    } else if (
      safeMime === 'application/pdf' ||
      safeMime.startsWith('image/') ||
      lowerName.endsWith('.pdf') ||
      lowerName.endsWith('.png') ||
      lowerName.endsWith('.jpg') ||
      lowerName.endsWith('.jpeg') ||
      lowerName.endsWith('.webp')
    ) {
      const resolvedMime =
        safeMime && (safeMime === 'application/pdf' || safeMime.startsWith('image/'))
          ? safeMime
          : lowerName.endsWith('.pdf')
            ? 'application/pdf'
            : lowerName.endsWith('.png')
              ? 'image/png'
              : lowerName.endsWith('.webp')
                ? 'image/webp'
                : 'image/jpeg';

      parts.push({
        inlineData: {
          mimeType: resolvedMime,
          data: String(fileBase64),
        },
      });
    } else {
      const decoded = Buffer.from(String(fileBase64), 'base64').toString('utf8').slice(0, 20000);
      parts.push({ text: `Uploaded Resume (${safeName}):\n${decoded}` });
    }

    const instruction = `You are SRII AI Friend, a warm, encouraging, expert ATS resume reviewer and career mentor.
Read the uploaded resume carefully and perform TWO tasks in one structured JSON response:
1. Extract the candidate's existing resume accurately into structured fields (do not invent experience they do not have).
2. Perform a thorough ATS audit for the target role: "${targetRole || 'Target Role / Internship'}".
${jobDescription ? `Specific Job Description to match against:\n${String(jobDescription).slice(0, 4000)}\n` : ''}

Return strictly valid JSON with:
- extractedResume: { fullName, headline, phone, location, links, summary, skills (array of strings), experienceText, projectsText, educationText }
- analysis: { atsScore (0-100 integer), friendlyVerdict (warm 2-sentence overview from SRII AI Friend), strengths (3-5 items), gaps (3-5 items), bulletRewrites (up to 4 { before, after, why }), recommendedRoles (4-6 items), detailedMarkdown (concise markdown action plan) }`;

    parts.push({ text: instruction });

    const response = await generateWithModelPool(
      ai,
      {
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              extractedResume: {
                type: Type.OBJECT,
                properties: {
                  fullName: { type: Type.STRING },
                  headline: { type: Type.STRING },
                  phone: { type: Type.STRING },
                  location: { type: Type.STRING },
                  links: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  skills: { type: Type.ARRAY, items: { type: Type.STRING } },
                  experienceText: { type: Type.STRING },
                  projectsText: { type: Type.STRING },
                  educationText: { type: Type.STRING },
                },
                required: [
                  'fullName',
                  'headline',
                  'phone',
                  'location',
                  'links',
                  'summary',
                  'skills',
                  'experienceText',
                  'projectsText',
                  'educationText',
                ],
              },
              analysis: {
                type: Type.OBJECT,
                properties: {
                  atsScore: { type: Type.INTEGER },
                  friendlyVerdict: { type: Type.STRING },
                  strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
                  gaps: { type: Type.ARRAY, items: { type: Type.STRING } },
                  bulletRewrites: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        before: { type: Type.STRING },
                        after: { type: Type.STRING },
                        why: { type: Type.STRING },
                      },
                      required: ['before', 'after', 'why'],
                    },
                  },
                  recommendedRoles: { type: Type.ARRAY, items: { type: Type.STRING } },
                  detailedMarkdown: { type: Type.STRING },
                },
                required: [
                  'atsScore',
                  'friendlyVerdict',
                  'strengths',
                  'gaps',
                  'bulletRewrites',
                  'recommendedRoles',
                  'detailedMarkdown',
                ],
              },
            },
            required: ['extractedResume', 'analysis'],
          },
        },
      },
      ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
      ThinkingLevel.LOW
    );

    const parsed = JSON.parse((response.text ?? '{}').trim());
    res.json(parsed);
  } catch (err) {
    sendApiError(res, err);
  }
});

function vectorCosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function extractJsonArrayFromGroundedText(text: string): Array<Record<string, unknown>> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function extractJsonObjectFromGroundedText(text: string): Record<string, unknown> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function discoverGroundedJobsWithGemini(params: {
  query: string;
  roleType: string;
  location: string;
  skills: string[];
  portals: string[];
  experienceLevel: string;
  includeCollegeInternships: boolean;
  includeFresherRoles: boolean;
}): Promise<RawResearchJob[]> {
  if (!process.env.GEMINI_API_KEY) return [];
  try {
    const ai = getAiClient();
    const portalSample = (params.portals || []).slice(0, 8).join(', ') || 'Internshala, Unstop, Naukri, LinkedIn, Wellfound, AICTE';
    const prompt = `Search the web for 6 real, currently active job or internship openings matching this candidate:
- Target Role / Stack: ${params.query || 'Software Engineering'}
- Preferred Location: ${params.location || 'India / Remote'}
- Experience Stage: ${params.experienceLevel || 'Student / Intern'}
- Include College Internships: ${params.includeCollegeInternships ? 'Yes' : 'No'}
- Include Fresher (0-1 yr) Jobs: ${params.includeFresherRoles ? 'Yes' : 'No'}
- Role Filter: ${params.roleType || 'Internships & Fresher Jobs'}
- Core Skills: ${(params.skills || []).slice(0, 10).join(', ')}
- Preferred Portals: ${portalSample}

STRICT RULES:
1. Return ONLY real, currently active roles strictly matching the candidate's domain and experience level (NO senior/director/5+ yr roles, NO unrelated sales/accounting roles).
2. Prefer openings in ${params.location || 'India / Remote'} (or truly global remote open to India).
3. Include the exact official listing URL (applyUrl) and ONLY include applyEmail if a genuine public recruiting/careers email is publicly listed for that company or posting (otherwise empty string "").
4. Output ONLY a valid JSON array inside a \`\`\`json code fence with objects having keys:
roleTitle, company, portalName, roleType, location, stipendOrSalary, applyUrl, applyEmail, descriptionText, tags (string array), deadlineIso.`;

    const response = await Promise.race([
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('grounded_search_timeout')), 14500)),
    ]);

    const rawList = extractJsonArrayFromGroundedText(response.text || '');
    const groundingChunks =
      (
        response.candidates?.[0]?.groundingMetadata?.groundingChunks as
          | Array<{ web?: { uri?: string; title?: string } }>
          | undefined
      ) ?? [];
    const fallbackChunk = groundingChunks.find((c) => c.web?.uri);

    const out: RawResearchJob[] = [];
    for (const item of rawList.slice(0, 8)) {
      const roleTitle = String(item.roleTitle || '').trim();
      const company = String(item.company || '').trim();
      const applyUrl = String(item.applyUrl || '').trim();
      if (!roleTitle || !company || !/^https?:\/\//i.test(applyUrl)) continue;
      const rawEmail = String(item.applyEmail || '').trim().toLowerCase();
      const cleanEmail = isValidPublicRecruiterEmail(rawEmail) ? rawEmail : '';
      out.push({
        roleTitle: roleTitle.slice(0, 140),
        company: company.slice(0, 100),
        portalName: String(item.portalName || 'Web Research').trim().slice(0, 60),
        rawType: String(item.roleType || params.roleType || '').trim(),
        rawSeniority: params.experienceLevel || '',
        location: String(item.location || params.location || 'Remote').trim().slice(0, 90),
        stipendOrSalary: String(item.stipendOrSalary || 'Not disclosed').trim().slice(0, 70),
        applyUrl,
        applyEmail: cleanEmail,
        descriptionText: String(item.descriptionText || `${roleTitle} at ${company}`).slice(0, 1600),
        tags: Array.isArray(item.tags) ? item.tags.map((t) => String(t)).slice(0, 8) : [],
        deadlineIso: String(item.deadlineIso || '').slice(0, 20),
        sourceUri: fallbackChunk?.web?.uri || applyUrl,
        sourceTitle: fallbackChunk?.web?.title || `Live Web Search — ${company}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function enhanceJobsWithEmbeddingsAndResearchAI(params: {
  jobs: KeylessJobItem[];
  query: string;
  location: string;
  experienceLevel: string;
  includeCollegeInternships?: boolean;
  includeFresherRoles?: boolean;
  skills: string[];
  resume?: Record<string, unknown>;
  learningSignals?: LearningSignalsPayload;
}): Promise<{ jobs: KeylessJobItem[]; embeddingsUsed: boolean; aiReranked: boolean }> {
  if (!process.env.GEMINI_API_KEY || params.jobs.length === 0) {
    return { jobs: params.jobs, embeddingsUsed: false, aiReranked: false };
  }

  const ai = getAiClient();
  const topCandidates = params.jobs.slice(0, 16);
  let embeddingsUsed = false;
  let aiReranked = false;

  const topLikedSkills = Object.entries(params.learningSignals?.skillWeights ?? {})
    .filter(([, w]) => w >= 0.4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k]) => k);

  const avoidedTokens = Object.entries(params.learningSignals?.titleTokenWeights ?? {})
    .filter(([, w]) => w <= -0.4)
    .sort((a, b) => a[1] - b[1])
    .slice(0, 6)
    .map(([k]) => k);

  const candidateProfileDoc = [
    `Target Role: ${params.query || String(params.resume?.headline || '')}`,
    `Experience Stage: ${params.experienceLevel || 'Student / Intern'}`,
    `Open to College Internships: ${params.includeCollegeInternships !== false ? 'Yes' : 'No'}`,
    `Open to Fresher / Entry-Level / Junior Full-Time Roles: ${params.includeFresherRoles !== false ? 'Yes' : 'No'}`,
    `Preferred Location: ${params.location || 'India / Remote'}`,
    `Core Skills: ${params.skills.join(', ')}`,
    params.resume?.summary ? `Summary: ${String(params.resume.summary).slice(0, 450)}` : '',
    params.resume?.projectsText ? `Projects: ${String(params.resume.projectsText).slice(0, 500)}` : '',
    params.resume?.experienceText ? `Experience: ${String(params.resume.experienceText).slice(0, 500)}` : '',
    topLikedSkills.length > 0 ? `User Preferred Topics (Learned): ${topLikedSkills.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // Stage 2A: Dense semantic vector matching via gemini-embedding-2
  const semanticScores = new Map<number, number>();
  try {
    const jobDocs = topCandidates.map(
      (j) =>
        `${j.roleTitle} at ${j.company} (${j.roleType}, ${j.location}). Track: ${j.matchDomain}. Skills: ${j.requiredSkills.join(', ')}. ${j.eligibilitySummary} ${j.matchReason}`
    );
    const embedRes = await Promise.race([
      ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: [candidateProfileDoc, ...jobDocs],
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('embed_timeout')), 9000)),
    ]);

    const vectors = embedRes.embeddings ?? [];
    const candidateVec = vectors[0]?.values ?? [];
    if (candidateVec.length > 0 && vectors.length === topCandidates.length + 1) {
      embeddingsUsed = true;
      for (let i = 0; i < topCandidates.length; i++) {
        const jVec = vectors[i + 1]?.values ?? [];
        const cos = vectorCosineSimilarity(candidateVec, jVec);
        // Typical cosine range for gemini-embedding-2 text pairs is 0.45–0.85 -> map cleanly to 35–98
        const scaled = Math.max(35, Math.min(98, Math.round(((cos - 0.36) / 0.48) * 63 + 35)));
        semanticScores.set(i, scaled);
      }
    }
  } catch {
    embeddingsUsed = false;
  }

  // Stage 2B: Structured Research AI Reranker & Balanced Aptness Filter
  let workingJobs: KeylessJobItem[] = topCandidates.map((j, idx) => ({
    ...j,
    semanticScore: semanticScores.get(idx),
  }));

  try {
    const compactListings = workingJobs.map((j, idx) => ({
      idx,
      roleTitle: j.roleTitle,
      company: j.company,
      roleType: j.roleType,
      location: j.location,
      portal: j.portalName,
      domain: j.matchDomain,
      skills: j.requiredSkills.slice(0, 6),
      hasDirectEmail: Boolean(j.applyEmail),
      ontologyScore: j.eligibilityScore,
      semanticScore: j.semanticScore ?? null,
    }));

    const rerankPrompt = `You are a research-grade career matching model evaluating job aptness for a candidate.

CANDIDATE PROFILE:
${candidateProfileDoc}
${avoidedTokens.length > 0 ? `User Previously Dismissed / Avoids: ${avoidedTokens.join(', ')}` : ''}

CANDIDATE JOB LISTINGS (JSON):
${JSON.stringify(compactListings)}

TASK:
Evaluate EVERY listing for role aptness, domain alignment, experience suitability, and location feasibility:
- KEEP (keep=true) all genuinely domain-aligned openings (including Remote / Worldwide / Global / APAC / India roles AND both Internships and early-career/fresher/junior/general engineering roles if Open to Fresher Roles is Yes).
- Set keep=false ONLY for clear mismatches: wrong career domain (e.g., Sales/HR/Accounting for a software engineer), strict Senior/Staff/Principal/Director/5+ yr roles, or strict US/EU-only geo-locked roles when candidate is in India.
- Score aiMatchScore honestly from 0 to 100 (85+ for strong direct skill & track fits, 68-84 for solid adjacent/remote fits).
- Write a sharp, specific 1-sentence matchReason citing concrete skill/project overlap from the candidate profile.
- Return exact matchedSkills (from candidate's skills) and missingSkills (top 2 concrete skills to mention).`;

    const aiRes = await Promise.race([
      generateWithModelPool(
        ai,
        {
          contents: rerankPrompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                evaluations: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      idx: { type: Type.INTEGER },
                      keep: { type: Type.BOOLEAN },
                      aiMatchScore: { type: Type.INTEGER },
                      matchReason: { type: Type.STRING },
                      matchedSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
                      missingSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['idx', 'keep', 'aiMatchScore', 'matchReason'],
                  },
                },
              },
              required: ['evaluations'],
            },
          },
        },
        ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
        ThinkingLevel.LOW
      ),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('rerank_timeout')), 8500)),
    ]);

    const parsed = JSON.parse((aiRes.text ?? '{}').trim()) as {
      evaluations?: Array<{
        idx: number;
        keep: boolean;
        aiMatchScore: number;
        matchReason: string;
        matchedSkills?: string[];
        missingSkills?: string[];
      }>;
    };

    if (Array.isArray(parsed.evaluations) && parsed.evaluations.length > 0) {
      aiReranked = true;
      const evalMap = new Map(parsed.evaluations.map((e) => [e.idx, e]));
      const reranked: KeylessJobItem[] = [];
      const softBackfill: KeylessJobItem[] = [];

      for (let i = 0; i < workingJobs.length; i++) {
        const job = workingJobs[i];
        const ev = evalMap.get(i);
        const aiScore = ev ? Math.max(0, Math.min(100, Number(ev.aiMatchScore) || job.eligibilityScore)) : job.eligibilityScore;
        const semScore = job.semanticScore ?? aiScore;
        const blended = Math.max(
          45,
          Math.min(
            98,
            Math.round(aiScore * 0.42 + semScore * 0.28 + job.eligibilityScore * 0.3 + (job.learningBoost || 0) * 0.4)
          )
        );

        const enrichedItem: KeylessJobItem = {
          ...job,
          eligibilityScore: blended,
          matchReason: ev?.matchReason?.trim() || job.matchReason,
          matchedSkills:
            Array.isArray(ev?.matchedSkills) && ev!.matchedSkills.length > 0
              ? ev!.matchedSkills.slice(0, 6)
              : job.matchedSkills,
          missingSkills:
            Array.isArray(ev?.missingSkills) && ev!.missingSkills.length > 0
              ? ev!.missingSkills.slice(0, 3)
              : job.missingSkills,
        };

        if (ev && !ev.keep) {
          // Only retain as soft backfill if it actually had strong ontology skill overlap & isn't a zero-fit rejection
          if (aiScore >= 52 && job.eligibilityScore >= 64 && job.matchedSkills.length > 0) {
            softBackfill.push(enrichedItem);
          }
          continue;
        }

        if (blended < 52) continue;
        reranked.push(enrichedItem);
      }

      // Ensure a well-populated, apt shortlist if strict pass kept very few
      if (reranked.length < 6 && softBackfill.length > 0) {
        softBackfill.sort((a, b) => b.eligibilityScore - a.eligibilityScore);
        for (const item of softBackfill) {
          if (reranked.length >= 8) break;
          reranked.push(item);
        }
      }

      if (reranked.length > 0) {
        reranked.sort((a, b) => {
          const emailBonusA = a.applyEmail ? 2 : 0;
          const emailBonusB = b.applyEmail ? 2 : 0;
          return b.eligibilityScore + emailBonusB - (a.eligibilityScore + emailBonusA);
        });
        workingJobs = reranked;
      }
    }
  } catch {
    // If reranker fails or times out, still apply embedding blend if available
    if (embeddingsUsed) {
      workingJobs = workingJobs
        .map((j) => ({
          ...j,
          eligibilityScore:
            typeof j.semanticScore === 'number'
              ? Math.max(45, Math.min(98, Math.round(j.eligibilityScore * 0.6 + j.semanticScore * 0.4)))
              : j.eligibilityScore,
        }))
        .sort((a, b) => b.eligibilityScore - a.eligibilityScore);
    }
  }

  return { jobs: workingJobs.slice(0, 12), embeddingsUsed, aiReranked };
}

// 3. Research-Grade Hybrid Job Discovery (Targeted Live Feeds + Google Search Grounding +
//    Gemini Embedding-2 + AI Reranker + Adaptive Learning + Live Recruiter Email Enrichment)
app.post('/api/ai/discover-jobs', async (req, res) => {
  try {
    const {
      query,
      roleType,
      location,
      skills,
      portals,
      resume,
      experienceLevel,
      includeCollegeInternships = true,
      includeFresherRoles = true,
      learningSignals,
    } = req.body ?? {};

    const cleanSkills = Array.isArray(skills) ? skills.map((s) => String(s)) : [];
    const cleanPortals = Array.isArray(portals) ? portals.map((p) => String(p)) : [];

    // Run Google Search grounded live discovery in parallel with keyless multi-board retrieval
    const [groundedRaw, keylessBase] = await Promise.all([
      discoverGroundedJobsWithGemini({
        query: String(query || ''),
        roleType: String(roleType || ''),
        location: String(location || ''),
        skills: cleanSkills,
        portals: cleanPortals,
        experienceLevel: String(experienceLevel || 'Student / Intern'),
        includeCollegeInternships: Boolean(includeCollegeInternships),
        includeFresherRoles: Boolean(includeFresherRoles),
      }),
      fetchLiveKeylessJobs({
        query: String(query || ''),
        roleType: String(roleType || ''),
        location: String(location || ''),
        skills: cleanSkills,
        resume,
        experienceLevel: String(experienceLevel || ''),
        includeCollegeInternships: Boolean(includeCollegeInternships),
        includeFresherRoles: Boolean(includeFresherRoles),
        learningSignals: learningSignals as LearningSignalsPayload | undefined,
        limit: 18,
      }),
    ]);

    // If grounded web search returned real openings, merge & rank everything through the same strict research engine
    const stage1 =
      groundedRaw.length > 0
        ? await fetchLiveKeylessJobs({
            query: String(query || ''),
            roleType: String(roleType || ''),
            location: String(location || ''),
            skills: cleanSkills,
            resume,
            experienceLevel: String(experienceLevel || ''),
            includeCollegeInternships: Boolean(includeCollegeInternships),
            includeFresherRoles: Boolean(includeFresherRoles),
            learningSignals: learningSignals as LearningSignalsPayload | undefined,
            extraRawJobs: groundedRaw,
            limit: 18,
          })
        : keylessBase;

    // Stage 2: Gemini Embedding-2 semantic matching + Research AI aptness reranker
    const enhanced = await enhanceJobsWithEmbeddingsAndResearchAI({
      jobs: stage1.jobs,
      query: String(query || ''),
      location: String(location || ''),
      experienceLevel: String(experienceLevel || 'Student / Intern'),
      includeCollegeInternships: Boolean(includeCollegeInternships),
      includeFresherRoles: Boolean(includeFresherRoles),
      skills: cleanSkills,
      resume,
      learningSignals: learningSignals as LearningSignalsPayload | undefined,
    });

    // Stage 3: Enrich top matches in parallel with verified recruiter/careers emails
    const enrichedJobs = await enrichTopJobsWithEmails(enhanced.jobs, 8);
    const directEmailCount = enrichedJobs.filter((j) => Boolean(j.applyEmail)).length;

    const engineLabel =
      enhanced.embeddingsUsed && enhanced.aiReranked
        ? 'Gemini Embedding-2 + Research AI Reranker + Adaptive Learner'
        : enhanced.aiReranked
          ? 'Research AI Reranker + Career Ontology + Adaptive Learner'
          : enhanced.embeddingsUsed
            ? 'Gemini Embedding-2 + Career Ontology + Adaptive Learner'
            : 'Research Career Ontology + Adaptive Learner';

    const internCount = enrichedJobs.filter((j) => j.roleType === 'Internship').length;
    const fresherCount = enrichedJobs.length - internCount;

    const summaryNote =
      enrichedJobs.length > 0
        ? `**${engineLabel} (${stage1.candidatePrimaryDomain}):** Screened **${stage1.rawCount} live openings**, filtered out **${stage1.filteredOutCount} mismatches**, and verified **${enrichedJobs.length} apt roles** (${internCount} internship${internCount === 1 ? '' : 's'}, ${fresherCount} fresher/entry-level, **${directEmailCount} with verified recruiter email**).`
        : stage1.summaryNote;

    res.json({
      jobs: enrichedJobs,
      summaryNote,
      rawMarkdown: summaryNote,
      sources: stage1.sources,
      matchingMeta: {
        engine: engineLabel,
        primaryDomain: stage1.candidatePrimaryDomain,
        filteredOutCount: stage1.filteredOutCount,
        learningActive: stage1.learningActive,
        embeddingsUsed: enhanced.embeddingsUsed,
        aiReranked: enhanced.aiReranked,
        directEmailCount,
      },
    });
  } catch (err) {
    sendApiError(res, err);
  }
});

// 3b. Live Recruiter / Careers Email Research & MX Verification Endpoint
app.post('/api/ai/resolve-recruiter-email', async (req, res) => {
  try {
    const { company, roleTitle, applyUrl, portalName, existingEmail } = req.body ?? {};
    const safeCompany = String(company || '').trim();
    const safeRole = String(roleTitle || '').trim();
    const safeUrl = String(applyUrl || '').trim();

    if (!safeCompany && !safeUrl) {
      res.status(400).json({ error: 'Company name or job URL is required to fetch recruiter email.' });
      return;
    }

    // Step 1: Direct live crawl of job listing + company /careers /jobs /contact + DNS MX verification
    const crawled = await resolveRecruiterEmailLive({
      company: safeCompany,
      roleTitle: safeRole,
      applyUrl: safeUrl,
      portalName: String(portalName || ''),
      existingEmail: String(existingEmail || ''),
    });

    if (crawled.email) {
      res.json(crawled);
      return;
    }

    // Step 2: Gemini Google Search Grounding to find publicly listed official careers / HR / recruiting email
    if (process.env.GEMINI_API_KEY && safeCompany) {
      try {
        const ai = getAiClient();
        const searchPrompt = `Find the official publicly listed recruiting, careers, or HR contact email address for "${safeCompany}"${safeRole ? ` (for "${safeRole}")` : ''}.
Official listing URL (if helpful): ${safeUrl || 'N/A'}

STRICT RULES:
1. ONLY return an email address that actually appears publicly on ${safeCompany}'s official website, careers page, LinkedIn/AngelList/YC listing, or verified press/contact page.
2. NEVER guess or fabricate an email if none is publicly published — if ${safeCompany} only uses an online ATS form, return empty string "" for email and provide their official careersPageUrl.
3. Prefer careers@, jobs@, hr@, recruiting@, talent@, hiring@, internships@, or founders@ over support/billing addresses.
4. Return ONLY a valid JSON object inside a \`\`\`json fence with keys:
{ "email": "", "candidateEmails": [], "sourceUrl": "", "careersPageUrl": "", "note": "" }`;

        const aiRes = await Promise.race([
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: searchPrompt,
            config: {
              tools: [{ googleSearch: {} }],
            },
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('email_search_timeout')), 13500)),
        ]);

        const rawText = aiRes.text || '';
        const obj = extractJsonObjectFromGroundedText(rawText);
        const regexEmails = rawText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,14}/g) ?? [];
        const rawCandidates = [
          String(obj?.email || '').trim().toLowerCase(),
          ...(Array.isArray(obj?.candidateEmails)
            ? obj!.candidateEmails.map((e) => String(e || '').trim().toLowerCase())
            : []),
          ...regexEmails.map((e) => e.trim().toLowerCase()),
        ].filter((e) => isValidPublicRecruiterEmail(e));

        const uniqueValid = Array.from(new Set(rawCandidates));
        for (const candidate of uniqueValid.slice(0, 4)) {
          if (await verifyEmailDomainHasMx(candidate)) {
            const chunks =
              (
                aiRes.candidates?.[0]?.groundingMetadata?.groundingChunks as
                  | Array<{ web?: { uri?: string } }>
                  | undefined
              ) ?? [];
            const verifiedSource =
              String(obj?.sourceUrl || '').trim() ||
              chunks.find((c) => c.web?.uri)?.web?.uri ||
              crawled.careersPageUrl;
            res.json({
              email: candidate,
              candidateEmails: uniqueValid.slice(0, 4),
              verifiedDomain: true,
              confidence: 'verified_web_search',
              sourceUrl: verifiedSource,
              careersPageUrl: String(obj?.careersPageUrl || '').trim() || crawled.careersPageUrl || safeUrl,
              note:
                String(obj?.note || '').trim() ||
                `Verified public recruiting email (${candidate}) via web research & MX domain check.`,
            });
            return;
          }
        }

        if (obj?.careersPageUrl && typeof obj.careersPageUrl === 'string') {
          res.json({
            ...crawled,
            careersPageUrl: obj.careersPageUrl.trim() || crawled.careersPageUrl,
            note:
              String(obj.note || '').trim() ||
              `${safeCompany} accepts applications exclusively through their official careers portal (no public HR email listed).`,
          });
          return;
        }
      } catch {
        // Fall through cleanly to crawled result
      }
    }

    res.json(crawled);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 3c. Executive Job Description Formatter (AI-enhanced with deterministic fallback)
app.post('/api/ai/format-jd', async (req, res) => {
  try {
    const { job, resume } = req.body ?? {};
    if (!job || !job.roleTitle) {
      res.status(400).json({ error: 'Job details are required to format a job description.' });
      return;
    }

    const cacheKey = makeCacheKey('format-jd', {
      roleTitle: job.roleTitle,
      company: job.company,
      portalName: job.portalName,
      descPrefix: String(job.descriptionText || '').slice(0, 600),
      resumeSkills: Array.isArray(resume?.skills) ? resume.skills.slice(0, 6) : [],
    });
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const matchedSkills = Array.isArray(job.matchedSkills) ? job.matchedSkills.slice(0, 8) : [];
    const missingSkills = Array.isArray(job.missingSkills) ? job.missingSkills.slice(0, 5) : [];
    const requiredSkills = Array.isArray(job.requiredSkills) ? job.requiredSkills.slice(0, 8) : [];
    const rawDesc = String(job.descriptionText || '').trim();

    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = getAiClient();
        const prompt = `Format the following job listing into a crisp, publication-grade executive Job Description for a candidate.
Role: ${job.roleTitle}
Company: ${job.company || 'Employer'}
Portal: ${job.portalName || 'Job Board'}
Type: ${job.roleType || 'Full-Time'}
Location: ${job.location || 'Remote / Flexible'}
Compensation: ${job.stipendOrSalary || 'Not disclosed'}
Listing Skills: ${requiredSkills.join(', ')}
Candidate Matched Skills: ${matchedSkills.join(', ')}
Candidate Missing/Bonus Skills: ${missingSkills.join(', ')}
Candidate Resume Headline: ${resume?.headline || ''}

Raw Job Description Text:
${rawDesc.slice(0, 2400) || `Role opening for ${job.roleTitle} at ${job.company}. ${job.matchReason || ''}`}

RULES:
- Do NOT invent fake perks, salaries, or requirements not implied by the role/description.
- Write clean, readable, concise bullet points suitable for an executive A4 PDF brief.
- Return JSON with keys: overview, responsibilities (4-6 bullets), requirements (4-6 bullets), niceToHave (2-4 bullets), benefitsAndPerks (2-4 bullets), eligibilityNotes, applicationTips (3 tailored tips referencing the candidate's matched/missing skills).`;

        const response = await generateWithModelPool(
          ai,
          {
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  overview: { type: Type.STRING },
                  responsibilities: { type: Type.ARRAY, items: { type: Type.STRING } },
                  requirements: { type: Type.ARRAY, items: { type: Type.STRING } },
                  niceToHave: { type: Type.ARRAY, items: { type: Type.STRING } },
                  benefitsAndPerks: { type: Type.ARRAY, items: { type: Type.STRING } },
                  eligibilityNotes: { type: Type.STRING },
                  applicationTips: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: [
                  'overview',
                  'responsibilities',
                  'requirements',
                  'niceToHave',
                  'benefitsAndPerks',
                  'eligibilityNotes',
                  'applicationTips',
                ],
              },
            },
          },
          ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']
        );

        const parsed = JSON.parse((response.text ?? '{}').trim());
        const formatted = {
          roleTitle: String(job.roleTitle),
          company: String(job.company || 'Employer'),
          portalName: String(job.portalName || 'Job Board'),
          location: String(job.location || 'Remote / Flexible'),
          roleType: String(job.roleType || 'Full-Time'),
          stipendOrSalary: String(job.stipendOrSalary || 'Not disclosed'),
          deadlineIso: String(job.deadlineIso || ''),
          applyUrl: String(job.applyUrl || ''),
          sourceUrl: String(job.sourceUri || job.careersPageUrl || job.applyUrl || ''),
          applyEmail: String(job.applyEmail || ''),
          overview: String(parsed.overview || ''),
          responsibilities: Array.isArray(parsed.responsibilities) ? parsed.responsibilities.slice(0, 6) : [],
          requirements: Array.isArray(parsed.requirements) ? parsed.requirements.slice(0, 6) : [],
          niceToHave: Array.isArray(parsed.niceToHave) ? parsed.niceToHave.slice(0, 4) : [],
          benefitsAndPerks: Array.isArray(parsed.benefitsAndPerks) ? parsed.benefitsAndPerks.slice(0, 4) : [],
          eligibilityNotes: String(parsed.eligibilityNotes || job.eligibilitySummary || ''),
          applicationTips: Array.isArray(parsed.applicationTips) ? parsed.applicationTips.slice(0, 4) : [],
          matchedSkills,
          missingSkills,
          matchScore: typeof job.eligibilityScore === 'number' ? job.eligibilityScore : 78,
          generatedBy: 'ai' as const,
        };
        setCachedResponse(cacheKey, formatted);
        res.json(formatted);
        return;
      } catch {
        // Fall through cleanly to deterministic formatter below
      }
    }

    // Deterministic structured JD parser fallback when AI key is unavailable
    const sentences = rawDesc
      .replace(/\s+/g, ' ')
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 18 && s.length <= 260);

    const overview =
      sentences.slice(0, 2).join(' ') ||
      `${job.company || 'Employer'} is hiring for ${job.roleTitle} (${job.roleType || 'Full-Time'}) in ${job.location || 'Remote / Flexible'} via ${job.portalName || 'verified board'}.`;

    const responsibilities =
      sentences.slice(2, 6).length >= 2
        ? sentences.slice(2, 6)
        : [
            `Build, test, and deliver features for the ${job.roleTitle} track at ${job.company || 'the team'}.`,
            `Collaborate across engineering and product using ${requiredSkills.slice(0, 4).join(', ') || 'modern workflows'}.`,
            `Maintain clear documentation, code quality, and measurable sprint outcomes.`,
          ];

    const requirements = [
      `Hands-on experience with ${requiredSkills.slice(0, 5).join(', ') || 'core domain tools'}.`,
      job.eligibilitySummary || `Aligned with ${job.eligibilityTier || 'early-career / skill-matched'} eligibility.`,
      `Clear written and verbal collaboration in ${job.location || 'remote or hybrid teams'}.`,
    ];

    const formattedFallback = {
      roleTitle: String(job.roleTitle),
      company: String(job.company || 'Employer'),
      portalName: String(job.portalName || 'Job Board'),
      location: String(job.location || 'Remote / Flexible'),
      roleType: String(job.roleType || 'Full-Time'),
      stipendOrSalary: String(job.stipendOrSalary || 'Not disclosed'),
      deadlineIso: String(job.deadlineIso || ''),
      applyUrl: String(job.applyUrl || ''),
      sourceUrl: String(job.sourceUri || job.careersPageUrl || job.applyUrl || ''),
      applyEmail: String(job.applyEmail || ''),
      overview,
      responsibilities,
      requirements,
      niceToHave: [
        missingSkills.length > 0
          ? `Bonus familiarity with ${missingSkills.join(', ')} is a strong plus.`
          : `Public portfolio, GitHub projects, or prior internship experience.`,
      ],
      benefitsAndPerks: [
        `Compensation: ${job.stipendOrSalary || 'Competitive / Industry standard'}.`,
        `Work Mode: ${job.location || 'Remote / Flexible'} (${job.roleType || 'Full-Time'}).`,
      ],
      eligibilityNotes: String(job.eligibilitySummary || `${job.eligibilityTier || 'Eligible Role'}`),
      applicationTips: [
        matchedSkills.length > 0
          ? `Emphasize your direct experience with ${matchedSkills.slice(0, 4).join(', ')} in your cover letter.`
          : `Highlight measurable projects aligned with ${job.roleTitle}.`,
        job.applyEmail
          ? `Send your cover letter + Resume PDF directly to ${job.applyEmail}.`
          : `Submit through the verified ${job.portalName || 'portal'} listing link.`,
      ],
      matchedSkills,
      missingSkills,
      matchScore: typeof job.eligibilityScore === 'number' ? job.eligibilityScore : 78,
      generatedBy: 'structured' as const,
    };

    res.json(formattedFallback);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 4. Keyless-First Nearby Hiring Hubs & Tech Parks (OpenStreetMap Nominatim live geospatial API)
// Zero API keys needed, zero Gemini Maps Grounding quota consumed.
app.post('/api/ai/nearby-hubs', async (req, res) => {
  try {
    const { city, targetRole } = req.body ?? {};
    const result = await fetchKeylessHiringHubs(
      String(city || 'Bengaluru'),
      String(targetRole || 'software engineering and internship')
    );
    res.json(result);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 5. Automated Personalized Email Cover Letter (cached, gemini-3.1-flash-lite primary -> gemini-4-hydrogen failover)
app.post('/api/ai/cover-letter', async (req, res) => {
  try {
    const { roleTitle, company, portalName, tone, resume, candidateName } = req.body ?? {};
    const cacheKey = makeCacheKey('cover-letter', {
      roleTitle,
      company,
      portalName,
      tone,
      candidateName,
      headline: resume?.headline,
      skills: resume?.skills,
    });
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const ai = getAiClient();

    const prompt = `Write a crisp, authentic, personalized job/internship application email from ${candidateName || 'the candidate'} applying for "${roleTitle || 'the open role'}" at "${company || 'the company'}" (discovered via ${portalName || 'job portal'}).
Tone: ${tone || 'Warm, direct, and confident'}.
Candidate Resume Summary:
Headline: ${resume?.headline || ''}
Skills: ${Array.isArray(resume?.skills) ? resume.skills.join(', ') : ''}
Summary: ${resume?.summary || ''}
Experience/Projects: ${String(resume?.experienceText || '').slice(0, 1200)} ${String(resume?.projectsText || '').slice(0, 1200)}
Links: ${resume?.links || ''}

Keep the email under 190 words so busy recruiters actually read it. Include a compelling subject line, 1 specific project/skill hook tailored to ${company || 'the team'}, and a polite call to action.`;

    const response = await generateWithModelPool(
      ai,
      {
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              subject: { type: Type.STRING },
              body: { type: Type.STRING },
              followUpNote: { type: Type.STRING, description: 'Suggested follow-up timing tip' },
            },
            required: ['subject', 'body', 'followUpNote'],
          },
        },
      },
      ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']
    );

    const parsed = JSON.parse((response.text ?? '{}').trim());
    setCachedResponse(cacheKey, parsed);
    res.json(parsed);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 6. Tailored Interview Practice, 4-Dimension Rubric Coaching & Live Follow-Up Probing
app.post('/api/ai/interview-prep', async (req, res) => {
  try {
    const {
      mode,
      roleTitle,
      company,
      resume,
      question,
      candidateAnswer,
      roundType = 'Mixed Panel',
      difficulty = 'Intern / Fresher',
      followUpQuestion,
      followUpAnswer,
    } = req.body ?? {};

    const safeRole = String(roleTitle || 'Software Engineering Intern');
    const safeCompany = String(company || 'Top Tech Company');
    const safeRound = String(roundType || 'Mixed Panel');
    const safeDifficulty = String(difficulty || 'Intern / Fresher');

    if (mode === 'followup') {
      const fAns = String(followUpAnswer || '').trim();
      if (!fAns) {
        res.status(400).json({ error: 'Follow-up answer is required.' });
        return;
      }
      if (process.env.GEMINI_API_KEY) {
        try {
          const ai = getAiClient();
          const fPrompt = `You are SRII AI Friend, a sharp technical & behavioral interviewer for "${safeRole}" at "${safeCompany}".
Original Question: "${question || ''}"
Follow-Up Probe Asked: "${followUpQuestion || ''}"
Candidate's Follow-Up Answer: "${fAns}"

Evaluate how well the candidate handled the deeper probe. Return JSON:
- score (0-100 integer)
- feedback (2 concise sentences on depth, honesty, and structure)
- improvedResponse (a crisp 2-3 sentence model follow-up answer)`;

          const response = await generateWithModelPool(
            ai,
            {
              contents: fPrompt,
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    score: { type: Type.INTEGER },
                    feedback: { type: Type.STRING },
                    improvedResponse: { type: Type.STRING },
                  },
                  required: ['score', 'feedback', 'improvedResponse'],
                },
              },
            },
            ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
            ThinkingLevel.LOW
          );
          const parsedFollowup = JSON.parse((response.text ?? '{}').trim()) as {
            score?: number;
            feedback?: string;
            improvedResponse?: string;
          };
          res.json({
            score: Math.max(0, Math.min(100, Math.round(Number(parsedFollowup.score) || 72))),
            feedback: String(parsedFollowup.feedback || '').trim() || 'Solid follow-up answer with clear reasoning.',
            improvedResponse: String(parsedFollowup.improvedResponse || '').trim() || fAns,
          });
          return;
        } catch {
          // Fall through cleanly
        }
      }

      const words = fAns.split(/\s+/).filter(Boolean).length;
      const hasMetrics = /\d/.test(fAns);
      const fScore = Math.min(96, Math.max(60, 62 + Math.min(24, Math.floor(words / 3)) + (hasMetrics ? 8 : 0)));
      res.json({
        score: fScore,
        feedback: `Solid follow-up handling (${words} words). ${hasMetrics ? 'Great job grounding your trade-off with concrete numbers.' : 'Try citing one specific trade-off metric or constraint to make this answer unforgettable.'}`,
        improvedResponse: `To go deeper on that point: ${fAns.slice(0, 180)} — we explicitly weighed latency versus implementation complexity, validated the decision with benchmarks, and documented the fallback path for the team.`,
      });
      return;
    }

    if (mode === 'evaluate') {
      const ans = String(candidateAnswer || '').trim();
      if (process.env.GEMINI_API_KEY) {
        try {
          const ai = getAiClient();
          const evalPrompt = `You are SRII AI Friend, a warm and sharp technical & behavioral interview coach.
Role: "${safeRole}" at "${safeCompany}" (${safeRound} · ${safeDifficulty})
Question asked: "${question}"
Candidate's Answer: "${ans}"

Evaluate their answer thoroughly and kindly across 4 dimensions (0-100 each). Return JSON with:
- score (0-100 integer overall weighted score)
- rubric: { technicalDepth (0-100), starStructure (0-100), clarity (0-100), roleAlignment (0-100) }
- encouragement (warm 1-sentence friend-like note)
- whatWorked (array of 2-3 specific positives)
- howToLevelUp (array of 2-3 concrete fixes)
- upgradedAnswer (a crisp STAR/technical rewrite they can practice saying aloud)
- followUpQuestion (one realistic follow-up probe an interviewer would ask next based on their answer)
- keyTakeaway (one punchy coaching rule to remember for interview day)`;

          const response = await generateWithModelPool(
            ai,
            {
              contents: evalPrompt,
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    score: { type: Type.INTEGER },
                    rubric: {
                      type: Type.OBJECT,
                      properties: {
                        technicalDepth: { type: Type.INTEGER },
                        starStructure: { type: Type.INTEGER },
                        clarity: { type: Type.INTEGER },
                        roleAlignment: { type: Type.INTEGER },
                      },
                      required: ['technicalDepth', 'starStructure', 'clarity', 'roleAlignment'],
                    },
                    encouragement: { type: Type.STRING },
                    whatWorked: { type: Type.ARRAY, items: { type: Type.STRING } },
                    howToLevelUp: { type: Type.ARRAY, items: { type: Type.STRING } },
                    upgradedAnswer: { type: Type.STRING },
                    followUpQuestion: { type: Type.STRING },
                    keyTakeaway: { type: Type.STRING },
                  },
                  required: [
                    'score',
                    'rubric',
                    'encouragement',
                    'whatWorked',
                    'howToLevelUp',
                    'upgradedAnswer',
                    'followUpQuestion',
                    'keyTakeaway',
                  ],
                },
              },
            },
            ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
            ThinkingLevel.LOW
          );
          const clamp = (n: unknown, fb: number) => Math.max(0, Math.min(100, Math.round(Number(n) || fb)));
          const parsedEval = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
          const rawRubric = (parsedEval.rubric ?? {}) as Record<string, unknown>;
          const scoreVal = clamp(parsedEval.score, 74);
          res.json({
            ...parsedEval,
            score: scoreVal,
            rubric: {
              technicalDepth: clamp(rawRubric.technicalDepth, scoreVal),
              starStructure: clamp(rawRubric.starStructure, scoreVal),
              clarity: clamp(rawRubric.clarity, scoreVal),
              roleAlignment: clamp(rawRubric.roleAlignment, scoreVal),
            },
          });
          return;
        } catch {
          // Fall through cleanly
        }
      }

      const words = ans.split(/\s+/).filter(Boolean).length;
      const hasNumbers = /\d/.test(ans);
      const hasStar = /\b(situation|problem|challenge|built|implemented|designed|result|improved|reduced|increased|outcome)\b/i.test(ans);
      const hasTech = /\b(api|database|sql|react|python|node|cache|latency|algorithm|complexity|architecture|test|deploy|model|pipeline)\b/i.test(ans);
      const technicalDepth = Math.min(95, Math.max(55, 58 + (hasTech ? 18 : 6) + Math.min(16, Math.floor(words / 5))));
      const starStructure = Math.min(95, Math.max(54, 56 + (hasStar ? 20 : 6) + (hasNumbers ? 12 : 0)));
      const clarity = Math.min(96, Math.max(60, 66 + (words >= 25 && words <= 180 ? 18 : 8)));
      const roleAlignment = Math.min(95, Math.max(58, 62 + (hasTech ? 14 : 6) + (hasNumbers ? 10 : 0)));
      const score = Math.round(technicalDepth * 0.3 + starStructure * 0.25 + clarity * 0.2 + roleAlignment * 0.25);

      res.json({
        score,
        rubric: { technicalDepth, starStructure, clarity, roleAlignment },
        encouragement: `Great practice run for ${safeCompany}! Your response covers the core question clearly (${words} words).`,
        whatWorked: [
          'Directly addressed the interviewer prompt without meandering.',
          hasStar ? 'Included clear action and outcome framing.' : 'Easy-to-follow conversational flow.',
        ],
        howToLevelUp: [
          hasNumbers
            ? 'Keep quantifying outcomes — recruiters remember concrete numbers.'
            : 'Add at least one measurable metric (e.g., % speedup, error reduction, or user count).',
          `Explicitly connect your design choices to what ${safeCompany} values for a ${safeRole}.`,
        ],
        upgradedAnswer: `In a recent project directly relevant to ${safeRole}, I tackled a clear bottleneck: ${ans.slice(0, 175)}. I broke the solution into testable milestones, validated the improvement with concrete metrics, and documented the trade-offs so the whole team could scale it reliably.`,
        followUpQuestion: `If traffic or dataset size grew 10x on that project, what single component would break first and how would you redesign it?`,
        keyTakeaway: 'Lead with your 1-sentence headline result, then walk through your exact decision and trade-off.',
      });
      return;
    }

    const cacheKey = makeCacheKey('interview-gen', {
      roleTitle: safeRole,
      company: safeCompany,
      roundType: safeRound,
      difficulty: safeDifficulty,
      headline: resume?.headline,
      skills: resume?.skills,
    });
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = getAiClient();
        const genPrompt = `Generate 6 deeply personalized interview practice questions for "${safeRole}" at "${safeCompany}".
Round Focus: "${safeRound}"
Difficulty Bar: "${safeDifficulty}"
Candidate Resume:
Headline: ${resume?.headline || ''}
Skills: ${Array.isArray(resume?.skills) ? resume.skills.join(', ') : ''}
Experience: ${String(resume?.experienceText || '').slice(0, 2000)}
Projects: ${String(resume?.projectsText || '').slice(0, 2000)}

Tailor all 6 questions tightly to the selected Round Focus (${safeRound}) and Difficulty Bar (${safeDifficulty}), referencing their real skills/projects wherever relevant. Return JSON.`;

        const response = await generateWithModelPool(
          ai,
          {
            contents: genPrompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        category: { type: Type.STRING },
                        difficulty: { type: Type.STRING },
                        question: { type: Type.STRING },
                        whyAsked: { type: Type.STRING },
                        keyPointsToHit: { type: Type.ARRAY, items: { type: Type.STRING } },
                        sampleAnswer: { type: Type.STRING },
                      },
                      required: [
                        'id',
                        'category',
                        'difficulty',
                        'question',
                        'whyAsked',
                        'keyPointsToHit',
                        'sampleAnswer',
                      ],
                    },
                  },
                },
                required: ['questions'],
              },
            },
          },
          ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
          ThinkingLevel.LOW
        );

        const parsed = JSON.parse((response.text ?? '{}').trim());
        setCachedResponse(cacheKey, parsed);
        res.json(parsed);
        return;
      } catch {
        // Fall through to structured resume-grounded bank
      }
    }

    const skillsList: string[] = Array.isArray(resume?.skills) && resume.skills.length > 0
      ? resume.skills.map((s: unknown) => String(s)).slice(0, 5)
      : ['TypeScript', 'Python', 'SQL', 'System Design'];
    const s1 = skillsList[0] || 'your core stack';
    const s2 = skillsList[1] || 'backend APIs';
    const s3 = skillsList[2] || 'data modeling';

    const fallbackPayload = {
      questions: [
        {
          id: 'q-1',
          category: safeRound === 'Mixed Panel' ? 'Resume Deep-Dive' : safeRound,
          difficulty: safeDifficulty,
          question: `Walk me through your strongest project built with ${s1}. What architectural choice are you most proud of, and what would you redesign today for ${safeCompany}?`,
          whyAsked: 'Evaluates authentic ownership, architectural judgment, and self-awareness.',
          keyPointsToHit: ['1-sentence problem context', `Your specific ${s1} ownership`, 'Quantified impact', 'Honest v2 improvement'],
          sampleAnswer: `I built a production project using ${s1} and ${s2} to streamline a slow manual workflow, reducing processing time by 35%. Today I would decouple background jobs for even cleaner horizontal scaling.`,
        },
        {
          id: 'q-2',
          category: safeRound === 'Behavioral (STAR)' ? 'Behavioral (STAR)' : 'Technical Deep-Dive',
          difficulty: safeDifficulty,
          question: `Describe the trickiest debugging or performance issue you faced involving ${s2} or ${s3}. How did you isolate the root cause?`,
          whyAsked: 'Probes structured debugging instincts rather than textbook memorization.',
          keyPointsToHit: ['Symptom & reproduction', 'Diagnostic instrumentation', 'Root cause', 'Fix + regression test'],
          sampleAnswer: `When response latency spiked under load, I profiled query plans and network waterfalls, found an N+1 query pattern in ${s3}, batched the lookups with indexing, and cut p95 latency by 60%.`,
        },
        {
          id: 'q-3',
          category: 'System & Product Thinking',
          difficulty: safeDifficulty,
          question: `If you joined ${safeCompany} as a ${safeRole}, how would you design a reliable, low-latency feature end-to-end using ${s1} and ${s2}?`,
          whyAsked: 'Tests end-to-end thinking across API contracts, failure modes, and UX.',
          keyPointsToHit: ['Clear requirements & constraints', 'Data flow & storage choice', 'Edge cases & observability', 'Rollout plan'],
          sampleAnswer: `I would define clear API schemas first, add caching and optimistic UI updates in ${s1}, protect writes with idempotency checks, and track error rates and latency from day one.`,
        },
        {
          id: 'q-4',
          category: 'Behavioral (STAR)',
          difficulty: safeDifficulty,
          question: `Tell me about a time you had to ramp up on an unfamiliar framework or codebase under a tight deadline. What was the outcome?`,
          whyAsked: 'Signals ramp-up velocity and resilience for interns and early-career hires.',
          keyPointsToHit: ['Situation & timeline', 'Focused learning strategy', 'Working deliverable shipped', 'Lesson carried forward'],
          sampleAnswer: `Facing a 72-hour launch deadline on an unfamiliar tool, I built a minimal vertical prototype first to verify assumptions, leaned on official docs, and shipped the full feature ahead of QA.`,
        },
        {
          id: 'q-5',
          category: 'Collaboration & Ownership',
          difficulty: safeDifficulty,
          question: `Describe a disagreement with a teammate or mentor on a technical or product decision. How did you resolve it?`,
          whyAsked: 'Checks humility, evidence-driven communication, and team fit.',
          keyPointsToHit: ['Both viewpoints fairly framed', 'Data or prototype test used', 'Constructive consensus', 'Positive team outcome'],
          sampleAnswer: `We disagreed on client vs. server caching. Instead of debating abstractly, I benchmarked both options on realistic payloads, shared the numbers, and we adopted a hybrid strategy everyone backed.`,
        },
        {
          id: 'q-6',
          category: 'Role & Company Motivation',
          difficulty: safeDifficulty,
          question: `Why ${safeCompany}, and how do your strengths in ${skillsList.slice(0, 3).join(', ')} position you to make an immediate impact in the first 90 days?`,
          whyAsked: 'Separates genuinely researched candidates from generic mass applicants.',
          keyPointsToHit: ['Specific product/mission hook', '30-60-90 day ramp mindset', 'Concrete skill alignment'],
          sampleAnswer: `I admire ${safeCompany}'s product velocity and engineering bar. With hands-on experience in ${skillsList.slice(0, 3).join(', ')}, I can contribute to bug fixes and tests in week one and own scoped features within 60 days.`,
        },
      ],
    };

    res.json(fallbackPayload);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 7. Keyless-First Market-Demand Courses & Study Roadmaps
// Uses GitHub Public Repositories Search API + verified IIT NPTEL/SWAYAM & freeCodeCamp free tracks
// Zero API keys needed, zero Gemini Search Grounding quota consumed.
app.post('/api/ai/courses', async (req, res) => {
  try {
    const { targetRole, missingSkills } = req.body ?? {};
    const skillsArr = Array.isArray(missingSkills)
      ? missingSkills.map((s) => String(s || '').trim()).filter(Boolean)
      : String(missingSkills || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

    const result = await fetchKeylessCourses({
      targetRole: String(targetRole || 'Full-Stack Developer / Intern'),
      missingSkills: skillsArr,
    });
    res.json(result);
  } catch (err) {
    sendApiError(res, err);
  }
});

// 8. Multi-Turn Friendly AI Career Companion Chat ("SRII AI Friend") with Model Pool Failover
app.post('/api/ai/chat', async (req, res) => {
  try {
    const { history, message, highThinking, userContext } = req.body ?? {};
    if (!message || typeof message !== 'string') {
      res.status(400).json({ error: 'Message text is required.' });
      return;
    }
    const ai = getAiClient();

    const systemInstruction = `You are SRII AI Friend, the user's warm, encouraging, ultra-practical AI career companion inside Stride (a 50-portal one-tap job and internship platform).
Speak naturally like a trusted senior mentor and close friend — never robotic, never corporate fluff.
Help them with resume building and ATS scoring, deciding between internships/jobs across Indian and global portals (Naukri, LinkedIn, Internshala, Unstop, Wellfound, Instahyre, AICTE, YC, Remote OK, etc.), handling rejections, negotiating stipends/offers, preparing for interviews, and planning deadlines.
Candidate Context:
${userContext ? JSON.stringify(userContext).slice(0, 3000) : 'New candidate exploring roles.'}
Keep answers crisp, structured with clear next actions, and genuinely supportive.`;

    const formattedHistory = Array.isArray(history)
      ? history.slice(-14).map((h: { role: string; text: string }) => ({
          role: h.role === 'model' ? 'model' : 'user',
          parts: [{ text: String(h.text || '') }],
        }))
      : [];

    const modelsToTry = highThinking
      ? ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']
      : ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];

    let lastErr: unknown;
    for (const model of modelsToTry) {
      try {
        const chat = ai.chats.create({
          model,
          history: formattedHistory,
          config: {
            systemInstruction,
            ...(model === 'gemini-4-hydrogen' && highThinking
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
              : {}),
          },
        });
        const response = await chat.sendMessage({ message });
        res.json({ reply: response.text ?? '' });
        return;
      } catch (err: unknown) {
        lastErr = err;
        if (!isTransientError(err)) throw err;
      }
    }
    throw lastErr ?? new Error('Unable to reach SRII AI Friend right now.');
  } catch (err) {
    sendApiError(res, err);
  }
});

// 9. Text-to-Speech (v1beta client: gemini-3.8-flash-lite-tts primary -> gemini-3.8-flash-tts failover; client also has keyless Web Speech fallback)
app.post('/api/ai/tts', async (req, res) => {
  try {
    const { text, voiceName, style } = req.body ?? {};
    if (!text || typeof text !== 'string') {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }
    const ttsAi = getV1BetaAiClient();
    const safeText = text.slice(0, 1500);
    const selectedVoice = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'].includes(voiceName) ? voiceName : 'Kore';

    const response = await generateWithModelPool(
      ttsAi,
      {
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: safeText,
                speechMetadata: {
                  style: style || 'Warm, encouraging, articulate career mentor speaking clearly at a natural pace',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: selectedVoice },
            },
          },
        },
      },
      ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts']
    );

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      res.status(502).json({ error: 'Audio synthesis is momentarily unavailable.' });
      return;
    }

    res.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
  } catch (err) {
    sendApiError(res, err);
  }
});

// 10. Real-time Application Feedback Analyzer (cached, gemini-3.1-flash-lite primary -> gemini-4-hydrogen failover)
app.post('/api/ai/gmail-feedback', async (req, res) => {
  try {
    const { emails } = req.body ?? {};
    if (!Array.isArray(emails) || emails.length === 0) {
      res.json({ insights: [], summary: 'No recent recruiter emails found to analyze.' });
      return;
    }

    const cacheKey = makeCacheKey('gmail-feedback', emails.slice(0, 12));
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const ai = getAiClient();

    const prompt = `Analyze these recent recruiter/job portal email snippets from the user's Gmail inbox and extract actionable application status updates, upcoming deadlines/interviews, and friendly next-step advice:
${JSON.stringify(emails.slice(0, 12)).slice(0, 6000)}`;

    const response = await generateWithModelPool(
      ai,
      {
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              insights: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    companyOrSender: { type: Type.STRING },
                    detectedStatus: { type: Type.STRING },
                    actionItem: { type: Type.STRING },
                    urgency: { type: Type.STRING },
                  },
                  required: ['companyOrSender', 'detectedStatus', 'actionItem', 'urgency'],
                },
              },
            },
            required: ['summary', 'insights'],
          },
        },
      },
      ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']
    );

    const parsed = JSON.parse((response.text ?? '{}').trim());
    setCachedResponse(cacheKey, parsed);
    res.json(parsed);
  } catch (err) {
    sendApiError(res, err);
  }
});

async function startServer() {
  const server = http.createServer(app);

  // WebSocket server for Gemini Live API (gemini-4-live on v1beta) real-time voice coaching
  const wss = new WebSocketServer({ server, path: '/api/live' });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<ReturnType<typeof getV1BetaAiClient>['live']['connect']>> | null = null;
    let isClosed = false;

    const sendSafe = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    clientWs.on('message', async (raw) => {
      try {
        const data = JSON.parse(raw.toString());

        if (data.type === 'start') {
          const liveAi = getV1BetaAiClient();
          const role = String(data.roleTitle || 'Software & Product Roles');
          const company = String(data.company || 'your target companies');
          const roundType = String(data.roundType || 'Mixed Panel');
          const difficulty = String(data.difficulty || 'Intern / Fresher');
          const resumeSummary = String(data.resumeSummary || '').slice(0, 1800);
          const voice = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'].includes(data.voiceName)
            ? data.voiceName
            : 'Zephyr';

          liveSession = await liveAi.live.connect({
            model: 'gemini-4-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: `You are SRII AI Friend, a warm, friendly, realistic AI voice interview coach and career friend on Stride.
The candidate is practicing for: "${role}" at "${company}" (Round: ${roundType}, Difficulty: ${difficulty}).
Candidate background: ${resumeSummary || 'Student / early-career builder looking for internships and roles.'}
Start by greeting them warmly as SRII AI Friend in 1-2 short sentences and asking your first tailored interview question. Keep your turns conversational, crisp (2-4 sentences), give quick constructive coaching after each answer, and then smoothly ask the next question.`,
            },
            callbacks: {
              onopen: () => {
                sendSafe({ type: 'ready' });
              },
              onmessage: (message: LiveServerMessage) => {
                if (isClosed) return;
                const sc = message.serverContent;
                if (sc?.inputTranscription?.text) {
                  sendSafe({ type: 'inputTranscript', text: sc.inputTranscription.text });
                }
                if (sc?.outputTranscription?.text) {
                  sendSafe({ type: 'outputTranscript', text: sc.outputTranscription.text });
                }
                for (const part of sc?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendSafe({ type: 'audio', data: part.inlineData.data });
                  }
                }
                if (sc?.interrupted) {
                  sendSafe({ type: 'interrupted' });
                }
                if (sc?.turnComplete) {
                  sendSafe({ type: 'turnComplete' });
                }
              },
              onerror: (e: unknown) => {
                const { message } = formatFriendlyError(e);
                sendSafe({ type: 'error', message });
              },
              onclose: () => {
                sendSafe({ type: 'closed' });
              },
            },
          });
          return;
        }

        if (data.type === 'audio' && data.data && liveSession) {
          liveSession.sendRealtimeInput({
            audio: { data: data.data, mimeType: 'audio/pcm;rate=16000' },
          });
          return;
        }

        if (data.type === 'text' && data.text && liveSession) {
          liveSession.sendRealtimeInput({ text: String(data.text) });
          return;
        }

        if (data.type === 'stop' && liveSession) {
          liveSession.close();
          liveSession = null;
        }
      } catch (err: unknown) {
        const { message } = formatFriendlyError(err);
        sendSafe({ type: 'error', message });
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    });
  });

  const publicOrDistDir = isProd
    ? path.resolve(process.cwd(), 'dist')
    : path.resolve(process.cwd(), 'public');

  app.get('/google4f3410bbebc65269.html', (_req, res) => {
    res.sendFile(path.join(publicOrDistDir, 'google4f3410bbebc65269.html'));
  });

  app.get(['/privacy-policy', '/privacy-policy/', '/privacy-policy.html'], (_req, res) => {
    res.sendFile(path.join(publicOrDistDir, 'privacy-policy', 'index.html'));
  });

  app.get(['/terms', '/terms/', '/terms.html', '/terms-and-conditions', '/terms-and-conditions/'], (_req, res) => {
    res.sendFile(path.join(publicOrDistDir, 'terms', 'index.html'));
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build artifacts not found.');
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Stride server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Stride server:', err);
  process.exit(1);
});
