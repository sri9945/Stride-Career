import type {
  CourseRecommendation,
  DiscoveredJob,
  FormattedJobDescription,
  GroundingSource,
  InterviewEvalResult,
  InterviewQuestion,
  ResumeAnalysisResult,
  ResumeDoc,
} from '../types';
import { buildDeterministicFormattedJd } from './jobDescriptionPdf';
import {
  discoverJobsKeylessBrowser,
  fetchNearbyHubsKeylessBrowser,
  recommendCoursesKeylessBrowser,
  resolveRecruiterEmailKeylessBrowser,
} from './keylessBrowser';

class StaticHostUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaticHostUnavailableError';
  }
}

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
  if (raw.trim().startsWith('{') && raw.includes('"error"')) {
    return 'Service is briefly busy. Please try again in a few moments.';
  }
  return raw;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new StaticHostUnavailableError('Backend server unreachable in static mode.');
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new StaticHostUnavailableError(`Static host returned ${res.status}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 404 || res.status === 405) {
      throw new StaticHostUnavailableError(`Endpoint unavailable (${res.status})`);
    }
    const rawMsg = (data as { error?: string }).error || `Request failed (${res.status})`;
    throw new Error(sanitizeClientError(String(rawMsg), res.status));
  }
  return data as T;
}

function scoreResumeLocally(resume: Partial<ResumeDoc>, targetRole: string, jobDescription?: string): ResumeAnalysisResult {
  const fullText = [
    resume.headline || '',
    resume.summary || '',
    (resume.skills || []).join(' '),
    resume.experienceText || '',
    resume.projectsText || '',
    resume.educationText || '',
  ]
    .join('\n')
    .toLowerCase();

  const skills = (resume.skills || []).filter(Boolean);
  const hasMetrics = /\d+%|\d+\+|\d+x|\$\d+|\d+k/i.test(fullText);
  const hasProjects = (resume.projectsText || '').trim().length > 40;
  const hasExperience = (resume.experienceText || '').trim().length > 40;
  const hasEducation = (resume.educationText || '').trim().length > 20;
  const hasSummary = (resume.summary || '').trim().length > 40;
  const hasLinks = /github|linkedin|http|portfolio/i.test(resume.links || fullText);

  const jdKeywords = (jobDescription || targetRole || '')
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'that', 'this', 'from', 'role', 'job'].includes(w));
  const uniqueJd = Array.from(new Set(jdKeywords)).slice(0, 12);
  const matchedJd = uniqueJd.filter((k) => fullText.includes(k));
  const missingJd = uniqueJd.filter((k) => !fullText.includes(k));

  let score = 42;
  score += Math.min(20, skills.length * 3);
  if (hasSummary) score += 8;
  if (hasExperience) score += 10;
  if (hasProjects) score += 10;
  if (hasEducation) score += 5;
  if (hasMetrics) score += 8;
  if (hasLinks) score += 4;
  if (uniqueJd.length > 0) {
    score += Math.round((matchedJd.length / uniqueJd.length) * 10);
  }
  const atsScore = Math.max(38, Math.min(96, score));

  const strengths: string[] = [];
  if (skills.length >= 4) strengths.push(`Strong core skills section covering ${skills.slice(0, 5).join(', ')}.`);
  if (hasProjects) strengths.push('Hands-on projects demonstrate real implementation ability for internships and fresher roles.');
  if (hasMetrics) strengths.push('Includes quantified numbers/metrics that stand out to both ATS filters and recruiters.');
  if (hasLinks) strengths.push('Includes verifiable portfolio/LinkedIn/GitHub links.');
  if (strengths.length === 0) strengths.push('Clean baseline structure ready for ATS optimization.');

  const gaps: string[] = [];
  if (!hasMetrics) gaps.push('Add measurable impact numbers (e.g., latency reduced by 30%, 500+ users, 99% accuracy).');
  if (skills.length < 6) gaps.push(`Expand technical skills aligned to ${targetRole || 'your target role'}.`);
  if (!hasLinks) gaps.push('Add your GitHub, LinkedIn, or portfolio link in the header.');
  if (missingJd.length > 0) gaps.push(`Weave in role keywords: ${missingJd.slice(0, 5).join(', ')}.`);

  const recommendedRoles = Array.from(
    new Set([
      targetRole || 'Software Engineer Intern',
      `${(targetRole || 'Software').split(' ')[0]} Intern`,
      'Graduate Engineer Trainee (Fresher)',
      'Junior Full-Stack Developer',
    ])
  ).slice(0, 4);

  return {
    atsScore,
    friendlyVerdict:
      atsScore >= 78
        ? `Great shape! Your resume scores ${atsScore}/100 for ${targetRole || 'your target role'} and is ready for One-Tap Apply.`
        : `Solid foundation (${atsScore}/100). Adding a few quantified outcomes and role keywords will lift your ATS match past 85+.`,
    strengths,
    gaps,
    bulletRewrites: [
      {
        before: 'Worked on building web features and fixing bugs for the project.',
        after: `Engineered core ${skills[0] || 'application'} modules for ${targetRole || 'production'} workflows, reducing load time by 28% and shipping zero-regression releases.`,
        why: 'Starts with a strong action verb, names the stack, and quantifies impact.',
      },
      {
        before: 'Collaborated with team members on APIs and database tasks.',
        after: `Designed and integrated REST endpoints using ${skills[1] || 'TypeScript'} and structured data models supporting 1,000+ test records cleanly.`,
        why: 'Shows clear ownership and technical depth recruiters scan for in 6 seconds.',
      },
    ],
    recommendedRoles,
    detailedMarkdown: `### ATS Readiness Summary (${atsScore}/100)\n\n- **Target Role**: ${targetRole || 'Software / Tech Role'}\n- **Matched Skills**: ${skills.slice(0, 8).join(', ') || 'Add 5+ skills in Resume Studio'}\n- **Next Priority**: ${gaps[0] || 'Keep tailoring your summary for each company.'}`,
  };
}

export async function buildResumeWithAI(params: {
  fullName: string;
  targetRole: string;
  experienceLevel: string;
  skills: string[];
  backgroundNotes: string;
  existingResume?: Partial<ResumeDoc>;
}) {
  try {
    return await postJson<{
      headline: string;
      summary: string;
      skills: string[];
      experienceText: string;
      projectsText: string;
      educationText: string;
      coachTip: string;
    }>('/api/ai/resume-build', params);
  } catch {
    const cleanSkills = params.skills.length > 0 ? params.skills : ['JavaScript', 'React', 'TypeScript', 'Git', 'SQL'];
    return {
      headline: `${params.targetRole || 'Software Engineer'} | ${params.experienceLevel} | ${cleanSkills.slice(0, 3).join(' · ')}`,
      summary: `Motivated ${params.experienceLevel.toLowerCase()} pursuing ${params.targetRole || 'software engineering'} opportunities. Experienced with ${cleanSkills.slice(0, 5).join(', ')}, with a strong track record of building clean, user-focused projects and shipping on tight timelines.`,
      skills: cleanSkills,
      experienceText:
        params.existingResume?.experienceText ||
        `- Built and delivered responsive web features using ${cleanSkills.slice(0, 3).join(', ')}.\n- Collaborated in agile sprints, reviewed pull requests, and improved usability based on user testing.\n- ${params.backgroundNotes || 'Documented architecture and automated repeatable workflows.'}`,
      projectsText:
        params.existingResume?.projectsText ||
        `- Career & Workflow Automation App (${cleanSkills.slice(0, 3).join(', ')}): Designed end-to-end UI and API integration with real-time state tracking.\n- Portfolio Showcase Project: Built modular components, responsive layouts, and clean documentation.`,
      educationText:
        params.existingResume?.educationText ||
        'B.Tech / B.E. in Computer Science or Related Field — Relevant Coursework: Data Structures, DBMS, Web Development, Operating Systems',
      coachTip: 'Resume structured in ATS-clean format! Add 1–2 specific metrics (users, % speedup, hackathon rank) to boost your score even higher.',
    };
  }
}

export async function analyzeResumeWithAI(params: {
  resume: Partial<ResumeDoc>;
  targetRole: string;
  jobDescription?: string;
}) {
  try {
    return await postJson<ResumeAnalysisResult>('/api/ai/resume-analyze', params);
  } catch {
    return scoreResumeLocally(params.resume, params.targetRole, params.jobDescription);
  }
}

export async function uploadAndScoreResumeWithAI(params: {
  fileName: string;
  mimeType: string;
  fileBase64?: string;
  plainText?: string;
  targetRole: string;
  jobDescription?: string;
}) {
  try {
    return await postJson<{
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
  } catch {
    const raw = (params.plainText || '').trim();
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const knownSkills = [
      'React', 'TypeScript', 'JavaScript', 'Python', 'Java', 'C++', 'Node.js', 'SQL',
      'HTML', 'CSS', 'Tailwind', 'Git', 'Docker', 'AWS', 'Firebase', 'MongoDB', 'Next.js',
      'Express', 'Figma', 'Machine Learning', 'Data Analysis', 'Excel', 'REST API',
    ];
    const detectedSkills = knownSkills.filter((sk) => raw.toLowerCase().includes(sk.toLowerCase()));
    const phoneMatch = raw.match(/(\+?\d[\d\s\-()]{8,16}\d)/);
    const linkMatches = raw.match(/https?:\/\/[^\s,)]+|(?:github\.com|linkedin\.com)\/[^\s,)]+/gi) || [];
    const extractedResume = {
      fullName: lines[0]?.slice(0, 60) || params.fileName.replace(/\.[^.]+$/, ''),
      headline: `${params.targetRole || 'Candidate'} | ${detectedSkills.slice(0, 3).join(' · ') || 'Uploaded Resume'}`,
      phone: phoneMatch ? phoneMatch[1] : '',
      location: 'India',
      links: Array.from(new Set(linkMatches)).slice(0, 3).join(' | '),
      summary: lines.slice(1, 5).join(' ').slice(0, 360) || `Resume imported from ${params.fileName}.`,
      skills: detectedSkills.length > 0 ? detectedSkills : ['Problem Solving', 'Communication', 'Git'],
      experienceText: raw.slice(0, 900) || `Imported from ${params.fileName}. Review and refine your bullets in Resume Studio.`,
      projectsText: '',
      educationText: lines.find((l) => /b\.?tech|b\.?e|bachelor|university|college|degree|cgpa|gpa/i.test(l)) || '',
    };
    return {
      extractedResume,
      analysis: scoreResumeLocally(extractedResume, params.targetRole, params.jobDescription),
    };
  }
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
  learningSignals?: import('./matchingEngine').LearningSignalsPayload;
}) {
  try {
    return await postJson<{
      jobs: DiscoveredJob[];
      summaryNote: string;
      rawMarkdown: string;
      sources: GroundingSource[];
      matchingMeta?: import('../types').JobMatchingMeta;
    }>('/api/ai/discover-jobs', params);
  } catch {
    return discoverJobsKeylessBrowser(params);
  }
}

export async function resolveRecruiterEmailWithAI(params: {
  company: string;
  roleTitle?: string;
  applyUrl?: string;
  portalName?: string;
  existingEmail?: string;
}): Promise<import('../types').ResolvedRecruiterEmailResult> {
  try {
    return await postJson<import('../types').ResolvedRecruiterEmailResult>(
      '/api/ai/resolve-recruiter-email',
      params
    );
  } catch {
    const cleanExisting = (params.existingEmail || '').trim().toLowerCase();
    if (cleanExisting && cleanExisting.includes('@')) {
      return {
        email: cleanExisting,
        candidateEmails: [cleanExisting],
        verifiedDomain: true,
        confidence: 'verified_listing',
        sourceUrl: params.applyUrl || '',
        careersPageUrl: params.applyUrl || '',
        note: 'Using the public recruiting email listed on this job posting.',
      };
    }
    return resolveRecruiterEmailKeylessBrowser({
      company: params.company,
      applyUrl: params.applyUrl,
    });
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
  try {
    return await postJson<{
      subject: string;
      body: string;
      followUpNote: string;
    }>('/api/ai/cover-letter', params);
  } catch {
    const candidate = params.candidateName || params.resume?.fullName || 'Candidate';
    const skills = (params.resume?.skills || []).slice(0, 6);
    const skillText = skills.length > 0 ? skills.join(', ') : 'software engineering, problem solving, and fast execution';
    const summarySnippet = params.resume?.summary
      ? params.resume.summary.slice(0, 260)
      : `I bring hands-on project experience across ${skillText} and am excited to contribute immediately.`;
    const linksLine = params.resume?.links ? `\nPortfolio / Links: ${params.resume.links}` : '';
    return {
      subject: `Application for ${params.roleTitle} — ${candidate}`,
      body: `Dear ${params.company} Hiring Team,\n\nI am writing to express my strong interest in the ${params.roleTitle} opportunity listed via ${params.portalName}. ${summarySnippet}\n\nMy core toolkit includes ${skillText}. I enjoy taking ownership from design through delivery, collaborating across teams, and shipping reliable work that creates measurable impact for users.${linksLine}\n\nI would welcome the opportunity to discuss how my background aligns with ${params.company}'s goals. Thank you for your time and consideration.\n\nWarm regards,\n${candidate}`,
      followUpNote: `Follow up with ${params.company} in 5 business days with a brief update on a relevant project.`,
    };
  }
}

export async function formatJobDescriptionWithAI(params: {
  job: DiscoveredJob;
  resume?: Partial<ResumeDoc>;
}): Promise<FormattedJobDescription> {
  try {
    return await postJson<FormattedJobDescription>('/api/ai/format-jd', params);
  } catch {
    return buildDeterministicFormattedJd(params.job, params.resume);
  }
}

export async function generateInterviewQuestionsWithAI(params: {
  roleTitle: string;
  company: string;
  resume?: Partial<ResumeDoc>;
  roundType?: string;
  difficulty?: string;
}) {
  try {
    return await postJson<{ questions: InterviewQuestion[] }>('/api/ai/interview-prep', {
      mode: 'generate',
      ...params,
    });
  } catch {
    const topSkill = params.resume?.skills?.[0] || 'your core stack';
    const secondSkill = params.resume?.skills?.[1] || 'system design';
    const thirdSkill = params.resume?.skills?.[2] || 'data modeling';
    const round = params.roundType || 'Mixed Panel';
    const diff = params.difficulty || 'Intern / Fresher';
    return {
      questions: [
        {
          id: 'q-1',
          category: round === 'Mixed Panel' ? 'Resume Deep-Dive' : round,
          difficulty: diff,
          question: `Walk me through your strongest project using ${topSkill} and why you want to join ${params.company} as a ${params.roleTitle}.`,
          whyAsked: 'Evaluates clarity, ownership, and genuine alignment with the role.',
          keyPointsToHit: ['Problem statement in 1 sentence', 'Your exact technical contribution', 'Measurable outcome', `Why ${params.company}`],
          sampleAnswer: `I recently built a full-stack project with ${topSkill} to solve a real workflow bottleneck, owning the architecture and shipping a 30% faster user flow—which aligns directly with what ${params.company} is scaling.`,
        },
        {
          id: 'q-2',
          category: 'Technical Deep Dive',
          difficulty: diff,
          question: `What was the trickiest bug or performance bottleneck you solved with ${topSkill} or ${secondSkill}?`,
          whyAsked: 'Tests real debugging methodology rather than memorized definitions.',
          keyPointsToHit: ['How you reproduced and isolated the bug', 'Root cause', 'Fix and prevention test'],
          sampleAnswer: 'I profiled the failing request path, isolated a race condition in state updates, fixed it with deterministic handling, and added regression checks.',
        },
        {
          id: 'q-3',
          category: 'System & Architecture',
          difficulty: diff,
          question: `How would you design a clean, scalable feature end-to-end at ${params.company} using ${topSkill} and ${thirdSkill}?`,
          whyAsked: 'Checks structured engineering trade-offs, failure handling, and API clarity.',
          keyPointsToHit: ['Scope & constraints', 'API & data schema', 'Edge cases & monitoring'],
          sampleAnswer: `I would define clean contracts between frontend and backend, index primary queries in ${thirdSkill}, handle retries gracefully, and instrument latency alerts before rollout.`,
        },
        {
          id: 'q-4',
          category: 'Behavioral (STAR)',
          difficulty: diff,
          question: 'Tell me about a time you had to learn an unfamiliar tool quickly under a tight deadline.',
          whyAsked: 'Crucial for interns and freshers who ramp up on new codebases fast.',
          keyPointsToHit: ['Situation & deadline', 'Learning strategy', 'Delivered result'],
          sampleAnswer: 'During a 48-hour build sprint, I read the official docs, prototyped a small vertical slice first, and shipped the integration 4 hours ahead of demo.',
        },
      ],
    };
  }
}

export async function evaluateInterviewAnswerWithAI(params: {
  roleTitle: string;
  company: string;
  question: string;
  candidateAnswer: string;
  roundType?: string;
  difficulty?: string;
}) {
  try {
    return await postJson<InterviewEvalResult>('/api/ai/interview-prep', {
      mode: 'evaluate',
      ...params,
    });
  } catch {
    const words = params.candidateAnswer.trim().split(/\s+/).filter(Boolean).length;
    const hasNumbers = /\d/.test(params.candidateAnswer);
    const hasTech = /\b(api|sql|react|python|node|cache|latency|algorithm|architecture|test|deploy|model|pipeline)\b/i.test(
      params.candidateAnswer
    );
    const hasStar = /\b(situation|problem|challenge|built|implemented|designed|result|improved|reduced|increased)\b/i.test(
      params.candidateAnswer
    );
    const technicalDepth = Math.min(95, Math.max(56, 58 + (hasTech ? 18 : 6) + Math.min(16, Math.floor(words / 5))));
    const starStructure = Math.min(95, Math.max(55, 56 + (hasStar ? 20 : 6) + (hasNumbers ? 12 : 0)));
    const clarity = Math.min(96, Math.max(60, 65 + (words >= 25 && words <= 180 ? 18 : 8)));
    const roleAlignment = Math.min(95, Math.max(58, 60 + (hasTech ? 14 : 6) + (hasNumbers ? 10 : 0)));
    const score = Math.round(technicalDepth * 0.3 + starStructure * 0.25 + clarity * 0.2 + roleAlignment * 0.25);

    return {
      score,
      rubric: { technicalDepth, starStructure, clarity, roleAlignment },
      encouragement: `Nice work practicing for ${params.company}! Your answer is ${words} words and gives a clear starting structure.`,
      whatWorked: [
        'Directly addressed the interview prompt.',
        words >= 40 ? 'Good depth and concrete detail.' : 'Concise and easy to follow.',
      ],
      howToLevelUp: [
        hasNumbers ? 'Keep highlighting concrete metrics like you did.' : 'Add one specific metric (e.g., % speedup, user count, or time saved).',
        'Close by linking your takeaway directly to the impact you will bring as a ' + params.roleTitle + '.',
      ],
      upgradedAnswer: `In my recent project relevant to ${params.roleTitle}, I faced a clear challenge: ${params.candidateAnswer.slice(0, 180).trim()}. I broke it into verifiable steps, measured the improvement, and delivered a reliable solution that I am excited to bring to ${params.company}.`,
      followUpQuestion: `If this system had to handle 10x traffic or a tighter latency budget, what single trade-off would you revisit first?`,
      keyTakeaway: 'Lead with your 1-sentence result first, then explain the technical decision behind it.',
    };
  }
}

export async function evaluateFollowUpWithAI(params: {
  roleTitle: string;
  company: string;
  question: string;
  followUpQuestion: string;
  followUpAnswer: string;
}): Promise<{ score: number; feedback: string; improvedResponse: string }> {
  try {
    return await postJson<{ score: number; feedback: string; improvedResponse: string }>(
      '/api/ai/interview-prep',
      {
        mode: 'followup',
        ...params,
      }
    );
  } catch {
    const words = params.followUpAnswer.trim().split(/\s+/).filter(Boolean).length;
    const hasMetrics = /\d/.test(params.followUpAnswer);
    const score = Math.min(96, Math.max(62, 62 + Math.min(22, Math.floor(words / 3)) + (hasMetrics ? 8 : 0)));
    return {
      score,
      feedback: `Good follow-up response (${words} words). ${hasMetrics ? 'Quantifying your reasoning makes the trade-off credible.' : 'Anchor your trade-off with one concrete number or failure mode.'}`,
      improvedResponse: `To expand on that trade-off: ${params.followUpAnswer.slice(0, 175).trim()}. I would validate the change with targeted load tests and keep a clean rollback switch.`,
    };
  }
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
  try {
    return await postJson<{ reply: string }>('/api/ai/chat', params);
  } catch {
    const role = String(params.userContext?.targetRole || 'your target role');
    const skills = Array.isArray(params.userContext?.skills)
      ? (params.userContext?.skills as string[]).slice(0, 6).join(', ')
      : '';
    return {
      reply: `Hey! I'm **SRII AI Friend** running in zero-key GitHub Pages mode.\n\nFor **${role}**${skills ? ` (${skills})` : ''}, here is your fastest next step based on "${params.message.slice(0, 120)}":\n1. Open **50-Portal Discovery** to scan live fresher & internship listings matched to your skills.\n2. Tap **One-Tap Apply** on your top 3 matches — Stride drafts your tailored cover letter and sends directly via your connected Gmail.\n3. Check **Applications** → **Verify Gmail Sent Box** to see every sent dispatch and portal link in real time.`,
    };
  }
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
 * native browser Web Speech API (`window.speechSynthesis`) if TTS quota is busy
 * or when hosted statically on GitHub Pages.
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
  try {
    return await postJson<{
      summary: string;
      insights: Array<{
        companyOrSender: string;
        detectedStatus: string;
        actionItem: string;
        urgency: string;
      }>;
    }>('/api/ai/gmail-feedback', { emails });
  } catch {
    const insights = emails.slice(0, 8).map((m) => {
      const text = `${m.subject} ${m.snippet}`.toLowerCase();
      let detectedStatus = 'Update Received';
      let urgency = 'Normal';
      let actionItem = 'Review email thread in Gmail.';
      if (/interview|schedule|slot|meet|call/i.test(text)) {
        detectedStatus = 'Interview Invite';
        urgency = 'High';
        actionItem = 'Confirm interview time and add to Calendar.';
      } else if (/assessment|test|hackerrank|codility|assignment/i.test(text)) {
        detectedStatus = 'Online Assessment';
        urgency = 'High';
        actionItem = 'Check test deadline and complete assessment.';
      } else if (/offer|congratulations|selected/i.test(text)) {
        detectedStatus = 'Offer / Shortlisted';
        urgency = 'High';
        actionItem = 'Review offer details and respond promptly.';
      } else if (/unfortunately|regret|not moving forward|rejected/i.test(text)) {
        detectedStatus = 'Closed / Rejected';
        urgency = 'Low';
        actionItem = 'Update status in tracker and focus on active roles.';
      }
      return {
        companyOrSender: m.from.replace(/<.*?>/, '').trim() || m.subject.slice(0, 40),
        detectedStatus,
        actionItem,
        urgency,
      };
    });
    return {
      summary: `Scanned ${emails.length} recent Gmail messages and categorized recruiter updates.`,
      insights,
    };
  }
}
