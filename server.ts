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
  fetchKeylessCourses,
  fetchKeylessHiringHubs,
  fetchLiveKeylessJobs,
} from './serverKeyless.ts';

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

// 3. Keyless-First Live Eligible Job & Internship Discovery
// Aggregates 6 real keyless public job APIs (Remotive, Arbeitnow, Jobicy, Himalayas, Remote OK, Y Combinator/HN)
// Zero API keys needed, zero Gemini Search Grounding quota consumed, instant HTTP 200.
app.post('/api/ai/discover-jobs', async (req, res) => {
  try {
    const {
      query,
      roleType,
      location,
      skills,
      resume,
      experienceLevel,
      includeCollegeInternships = true,
      includeFresherRoles = true,
    } = req.body ?? {};

    const result = await fetchLiveKeylessJobs({
      query: String(query || ''),
      roleType: String(roleType || ''),
      location: String(location || ''),
      skills: Array.isArray(skills) ? skills : [],
      resume,
      experienceLevel: String(experienceLevel || ''),
      includeCollegeInternships: Boolean(includeCollegeInternships),
      includeFresherRoles: Boolean(includeFresherRoles),
    });

    res.json({
      jobs: result.jobs,
      summaryNote: result.summaryNote,
      rawMarkdown: result.summaryNote,
      sources: result.sources,
    });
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

// 6. Tailored Interview Practice & Answer Coaching (gemini-3.1-flash-lite primary -> gemini-4-hydrogen failover)
app.post('/api/ai/interview-prep', async (req, res) => {
  try {
    const { mode, roleTitle, company, resume, question, candidateAnswer } = req.body ?? {};
    const ai = getAiClient();

    if (mode === 'evaluate') {
      const evalPrompt = `You are SRII AI Friend, a warm and sharp technical & behavioral interview coach.
Role: "${roleTitle || 'Target Role'}" at "${company || 'Company'}"
Question asked: "${question}"
Candidate's Answer: "${candidateAnswer}"

Evaluate their answer thoroughly and kindly. Return JSON with:
- score (0-100 integer)
- encouragement (warm 1-sentence friend-like note)
- whatWorked (array of 2-3 specific positives)
- howToLevelUp (array of 2-3 concrete fixes)
- upgradedAnswer (a crisp STAR/technical rewrite they can practice saying aloud)`;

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
                encouragement: { type: Type.STRING },
                whatWorked: { type: Type.ARRAY, items: { type: Type.STRING } },
                howToLevelUp: { type: Type.ARRAY, items: { type: Type.STRING } },
                upgradedAnswer: { type: Type.STRING },
              },
              required: ['score', 'encouragement', 'whatWorked', 'howToLevelUp', 'upgradedAnswer'],
            },
          },
        },
        ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
        ThinkingLevel.LOW
      );
      res.json(JSON.parse((response.text ?? '{}').trim()));
      return;
    }

    const cacheKey = makeCacheKey('interview-gen', {
      roleTitle,
      company,
      headline: resume?.headline,
      skills: resume?.skills,
    });
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const genPrompt = `Generate 6 deeply personalized interview practice questions for "${roleTitle || 'Software / Product Intern'}" at "${company || 'a high-growth tech company'}" based specifically on this candidate's resume background.
Resume:
Headline: ${resume?.headline || ''}
Skills: ${Array.isArray(resume?.skills) ? resume.skills.join(', ') : ''}
Experience: ${String(resume?.experienceText || '').slice(0, 2000)}
Projects: ${String(resume?.projectsText || '').slice(0, 2000)}

Include a mix of Resume Deep-Dive, Technical/Domain, Behavioral (STAR), and Role-Specific Case questions. Return JSON.`;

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
                  required: ['id', 'category', 'difficulty', 'question', 'whyAsked', 'keyPointsToHit', 'sampleAnswer'],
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

// 9. Text-to-Speech (gemini-3.8-flash-lite-tts primary -> gemini-3.8-flash-tts failover; client also has keyless Web Speech fallback)
app.post('/api/ai/tts', async (req, res) => {
  try {
    const { text, voiceName, style } = req.body ?? {};
    if (!text || typeof text !== 'string') {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }
    const ai = getAiClient();
    const safeText = text.slice(0, 1500);
    const selectedVoice = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'].includes(voiceName) ? voiceName : 'Kore';

    const response = await generateWithModelPool(
      ai,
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

  // WebSocket server for Gemini Live API (gemini-3.8-live) real-time voice coaching
  const wss = new WebSocketServer({ server, path: '/api/live' });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<ReturnType<typeof getAiClient>['live']['connect']>> | null = null;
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
          const ai = getAiClient();
          const role = String(data.roleTitle || 'Software & Product Roles');
          const company = String(data.company || 'your target companies');
          const resumeSummary = String(data.resumeSummary || '').slice(0, 1800);
          const voice = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'].includes(data.voiceName)
            ? data.voiceName
            : 'Zephyr';

          liveSession = await ai.live.connect({
            model: 'gemini-3.8-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: `You are SRII AI Friend, a warm, friendly, realistic AI voice interview coach and career friend on Stride.
The candidate is practicing for: "${role}" at "${company}".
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
