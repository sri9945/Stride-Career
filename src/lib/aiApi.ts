import type {
  CourseRecommendation,
  DiscoveredJob,
  GroundingSource,
  InterviewEvalResult,
  InterviewQuestion,
  ResumeAnalysisResult,
  ResumeDoc,
} from '../types';
import {
  discoverJobsKeylessBrowser,
  fetchNearbyHubsKeylessBrowser,
  recommendCoursesKeylessBrowser,
} from './keylessBrowser';

function sanitizeClientError(raw: string, status: number): string {
  const lower = raw.toLowerCase();
  if (
    status === 429 ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('ai.dev/rate-limit')
  ) {
    return 'SRII AI Friend is momentarily catching up on high demand. Please retry in a few seconds.';
  }
  if (status === 404 && typeof window !== 'undefined' && window.location.hostname.endsWith('github.io')) {
    return 'This AI feature requires the live Stride backend server (GitHub Pages hosts static frontend files only). Keyless job discovery, hiring hubs, courses, and browser speech work directly here!';
  }
  if (raw.trim().startsWith('{') && raw.includes('"error"')) {
    return 'Service is briefly busy. Please try again in a few moments.';
  }
  return raw;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok || !contentType.includes('application/json')) {
    const rawMsg = (data as { error?: string }).error || `Request failed (${res.status})`;
    throw new Error(sanitizeClientError(String(rawMsg), res.status));
  }
  return data as T;
}

export async function buildResumeWithAI(params: {
  fullName: string;
  targetRole: string;
  experienceLevel: string;
  skills: string[];
  backgroundNotes: string;
  existingResume?: Partial<ResumeDoc>;
}) {
  return postJson<{
    headline: string;
    summary: string;
    skills: string[];
    experienceText: string;
    projectsText: string;
    educationText: string;
    coachTip: string;
  }>('/api/ai/resume-build', params);
}

export async function analyzeResumeWithAI(params: {
  resume: Partial<ResumeDoc>;
  targetRole: string;
  jobDescription?: string;
}) {
  return postJson<ResumeAnalysisResult>('/api/ai/resume-analyze', params);
}

export async function uploadAndScoreResumeWithAI(params: {
  fileName: string;
  mimeType: string;
  fileBase64?: string;
  plainText?: string;
  targetRole: string;
  jobDescription?: string;
}) {
  return postJson<{
    extractedResume: {
      fullName: string;
      headline: string;
      phone: string;
      location: string;
      links: string;
      summary: string;
      skills: string[];
      experienceText: string;
      projectsText: string;
      educationText: string;
    };
    analysis: ResumeAnalysisResult;
  }>('/api/ai/resume-upload', params);
}

export async function discoverJobsWithAI(params: {
  query: string;
  roleType: string;
  location: string;
  skills: string[];
  portals: string[];
  resume?: Partial<ResumeDoc>;
  experienceLevel?: string;
  includeCollegeInternships?: boolean;
  includeFresherRoles?: boolean;
}) {
  try {
    return await postJson<{
      jobs: DiscoveredJob[];
      summaryNote: string;
      rawMarkdown: string;
      sources: GroundingSource[];
    }>('/api/ai/discover-jobs', params);
  } catch {
    return discoverJobsKeylessBrowser(params);
  }
}

export async function fetchNearbyHubsWithAI(params: {
  city: string;
  targetRole: string;
  latitude?: number;
  longitude?: number;
}) {
  try {
    return await postJson<{
      markdown: string;
      places: Array<{ title: string; uri: string; reviewSnippets: string[] }>;
    }>('/api/ai/nearby-hubs', params);
  } catch {
    return fetchNearbyHubsKeylessBrowser(params.city, params.targetRole);
  }
}

export async function generateCoverLetterWithAI(params: {
  roleTitle: string;
  company: string;
  portalName: string;
  tone?: string;
  resume?: Partial<ResumeDoc>;
  candidateName: string;
  fastMode?: boolean;
}) {
  return postJson<{
    subject: string;
    body: string;
    followUpNote: string;
  }>('/api/ai/cover-letter', params);
}

export async function generateInterviewQuestionsWithAI(params: {
  roleTitle: string;
  company: string;
  resume?: Partial<ResumeDoc>;
}) {
  return postJson<{ questions: InterviewQuestion[] }>('/api/ai/interview-prep', {
    mode: 'generate',
    ...params,
  });
}

export async function evaluateInterviewAnswerWithAI(params: {
  roleTitle: string;
  company: string;
  question: string;
  candidateAnswer: string;
}) {
  return postJson<InterviewEvalResult>('/api/ai/interview-prep', {
    mode: 'evaluate',
    ...params,
  });
}

export async function recommendCoursesWithAI(params: {
  targetRole: string;
  currentSkills: string[];
  missingSkills: string[];
}) {
  try {
    return await postJson<{
      courses: CourseRecommendation[];
      roadmapMarkdown: string;
      sources: GroundingSource[];
    }>('/api/ai/courses', params);
  } catch {
    return recommendCoursesKeylessBrowser({
      targetRole: params.targetRole,
      missingSkills: params.missingSkills,
    });
  }
}

export async function sendCoachChatMessage(params: {
  history: Array<{ role: 'user' | 'model'; text: string }>;
  message: string;
  highThinking: boolean;
  userContext?: Record<string, unknown>;
}) {
  return postJson<{ reply: string }>('/api/ai/chat', params);
}

export async function synthesizeSpeechWav(params: {
  text: string;
  voiceName?: string;
  style?: string;
}) {
  return postJson<{ audioBase64: string; mimeType: string }>('/api/ai/tts', params);
}

/**
 * Plays speech via Gemini TTS first, and seamlessly switches to keyless
 * native browser Web Speech API (`window.speechSynthesis`) if TTS quota is busy.
 */
export async function speakTextWithFallback(params: {
  text: string;
  voiceName?: string;
  style?: string;
}): Promise<void> {
  const cleanText = params.text.replace(/[#*_`>-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1400);
  if (!cleanText) return;

  try {
    const { audioBase64 } = await synthesizeSpeechWav({
      text: cleanText,
      voiceName: params.voiceName,
      style: params.style,
    });
    await new Promise<void>((resolve, reject) => {
      const audio = new Audio(`data:audio/wav;base64,${audioBase64}`);
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('Audio decode failed'));
      audio.play().catch(reject);
    });
    return;
  } catch {
    // Keyless native Web Speech API playback (zero API keys, zero quota limits)
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      await new Promise<void>((resolve) => {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.rate = 1.0;
        utterance.pitch = 1.0;
        utterance.onend = () => resolve();
        utterance.onerror = () => resolve();
        window.speechSynthesis.speak(utterance);
      });
      return;
    }
    throw new Error('Speech playback is not supported in this browser.');
  }
}

export async function analyzeGmailFeedbackWithAI(
  emails: Array<{ subject: string; from: string; date: string; snippet: string }>
) {
  return postJson<{
    summary: string;
    insights: Array<{
      companyOrSender: string;
      detectedStatus: string;
      actionItem: string;
      urgency: string;
    }>;
  }>('/api/ai/gmail-feedback', { emails });
}
