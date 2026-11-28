// Direct browser-side keyless public API integrations (CORS-enabled, zero API keys).
// Automatically used when Stride is hosted on static platforms like GitHub Pages where no Express backend runs.

import type {
  CourseRecommendation,
  DiscoveredJob,
  GroundingSource,
  ResumeDoc,
  RoleType,
} from '../types';

function stripHtml(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEmail(rawHtml: string, plainText: string): string {
  const isAllowed = (email: string) => {
    const l = email.toLowerCase();
    return (
      l.includes('@') &&
      l.includes('.') &&
      !l.includes('noreply') &&
      !l.includes('no-reply') &&
      !l.includes('example.com') &&
      !l.includes('sentry.io') &&
      !l.endsWith('.png') &&
      !l.endsWith('.jpg')
    );
  };
  const mailtos = rawHtml.match(/mailto:([^"'\s<>?&#]+)/gi) ?? [];
  for (const m of mailtos) {
    const addr = decodeURIComponent(m.replace(/^mailto:/i, '')).trim();
    if (isAllowed(addr)) return addr;
  }
  const matches = `${plainText} ${rawHtml}`.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
  for (const addr of matches) {
    if (isAllowed(addr)) return addr;
  }
  return '';
}

function detectRoleType(title: string, rawType: string): RoleType {
  const combined = `${title} ${rawType}`.toLowerCase();
  if (/intern|working student|werkstudent|co-op|student/.test(combined)) return 'Internship';
  if (/apprentice|trainee/.test(combined)) return 'Apprenticeship';
  if (/freelance/.test(combined)) return 'Freelance';
  if (/contract|part[- ]?time/.test(combined)) return 'Contract';
  return 'Full-Time';
}

function isSeniorOnly(title: string): boolean {
  const l = title.toLowerCase();
  if (/intern|student|fresher|junior|entry|graduate|trainee/.test(l)) return false;
  return /\b(senior|sr\.?|staff|principal|director|vp|vice president|head of|chief|cto|ceo|manager)\b/i.test(l);
}

async function fetchJsonBrowser<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function discoverJobsKeylessBrowser(params: {
  query: string;
  roleType: string;
  location: string;
  skills: string[];
  resume?: Partial<ResumeDoc>;
  experienceLevel?: string;
  includeCollegeInternships?: boolean;
  includeFresherRoles?: boolean;
}): Promise<{
  jobs: DiscoveredJob[];
  summaryNote: string;
  rawMarkdown: string;
  sources: GroundingSource[];
}> {
  const [remotive, arbeitnow, hn] = await Promise.all([
    fetchJsonBrowser<{
      jobs?: Array<{
        title?: string;
        company_name?: string;
        url?: string;
        tags?: string[];
        job_type?: string;
        candidate_required_location?: string;
        salary?: string;
        description?: string;
      }>;
    }>('https://remotive.com/api/remote-jobs?limit=50'),
    fetchJsonBrowser<{
      data?: Array<{
        title?: string;
        company_name?: string;
        url?: string;
        tags?: string[];
        job_types?: string[];
        location?: string;
        remote?: boolean;
        description?: string;
      }>;
    }>('https://www.arbeitnow.com/api/job-board-api'),
    fetchJsonBrowser<{
      hits?: Array<{
        objectID?: string;
        title?: string;
        url?: string;
        story_text?: string;
        job_text?: string;
      }>;
    }>('https://hn.algolia.com/api/v1/search_by_date?tags=job&hitsPerPage=25'),
  ]);

  const candidateSkills = Array.from(
    new Set(
      [...(params.resume?.skills ?? []), ...(params.skills ?? [])]
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  );
  const queryTerms = `${params.query} ${params.resume?.headline || ''}`
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length >= 2 && !['and', 'the', 'for', 'with', 'role', 'jobs', 'all'].includes(w));

  const wantsCollege = params.includeCollegeInternships !== false;
  const wantsFresher = params.includeFresherRoles !== false;
  const internOnly = params.roleType.toLowerCase().includes('college internships only');

  const rawItems: Array<{
    roleTitle: string;
    company: string;
    portalName: string;
    rawType: string;
    location: string;
    stipendOrSalary: string;
    applyUrl: string;
    applyEmail: string;
    desc: string;
    tags: string[];
    sourceUri: string;
    sourceTitle: string;
  }> = [];

  for (const j of remotive?.jobs ?? []) {
    if (!j.title || !j.company_name) continue;
    const rawHtml = j.description || '';
    const desc = stripHtml(rawHtml);
    rawItems.push({
      roleTitle: j.title.trim(),
      company: j.company_name.trim(),
      portalName: 'Remotive',
      rawType: j.job_type || '',
      location: j.candidate_required_location || 'Remote / Worldwide',
      stipendOrSalary: j.salary?.trim() || 'Competitive / Not disclosed',
      applyUrl: j.url || 'https://remotive.com',
      applyEmail: extractEmail(rawHtml, desc),
      desc: desc.slice(0, 1500),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 8) : [],
      sourceUri: 'https://remotive.com',
      sourceTitle: 'Remotive Live Remote Jobs API',
    });
  }

  for (const j of (arbeitnow?.data ?? []).slice(0, 100)) {
    if (!j.title || !j.company_name) continue;
    const rawHtml = j.description || '';
    const desc = stripHtml(rawHtml);
    rawItems.push({
      roleTitle: j.title.trim(),
      company: j.company_name.trim(),
      portalName: 'Arbeitnow',
      rawType: Array.isArray(j.job_types) ? j.job_types.join(' ') : '',
      location: j.remote ? `${j.location || 'Global'} (Remote)` : j.location || 'Remote',
      stipendOrSalary: 'Not disclosed',
      applyUrl: j.url || 'https://www.arbeitnow.com',
      applyEmail: extractEmail(rawHtml, desc),
      desc: desc.slice(0, 1500),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 8) : [],
      sourceUri: 'https://www.arbeitnow.com',
      sourceTitle: 'Arbeitnow Live Job Board API',
    });
  }

  for (const h of hn?.hits ?? []) {
    if (!h.title) continue;
    const companyMatch = h.title.match(/^([^(]+?)(?:\s*\(YC[^)]*\))?\s+is hiring/i);
    const company = companyMatch ? companyMatch[1].trim() : 'YC Startup';
    const roleMatch = h.title.match(/is hiring\s+(?:a|an)?\s*(.+)$/i);
    const roleTitle = roleMatch ? roleMatch[1].trim() : h.title.trim();
    const rawHtml = h.job_text || h.story_text || h.title;
    const desc = stripHtml(rawHtml);
    rawItems.push({
      roleTitle: roleTitle.slice(0, 140),
      company: company.slice(0, 100),
      portalName: 'Y Combinator (Work at a Startup)',
      rawType: 'Startup / Full-Time',
      location: /remote/i.test(desc) ? 'Remote / Startup' : 'Startup Hub',
      stipendOrSalary: 'Startup Salary + Equity',
      applyUrl: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      applyEmail: extractEmail(rawHtml, desc),
      desc: desc.slice(0, 1500),
      tags: ['YC Startup', 'Engineering'],
      sourceUri: 'https://www.workatastartup.com',
      sourceTitle: 'Y Combinator / Hacker News Live Jobs',
    });
  }

  const scored: Array<{ score: number; job: DiscoveredJob; sourceUri: string; sourceTitle: string }> = [];
  const seen = new Set<string>();

  for (const raw of rawItems) {
    const key = `${raw.company.toLowerCase()}__${raw.roleTitle.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const roleType = detectRoleType(raw.roleTitle, raw.rawType);
    if ((wantsCollege || wantsFresher) && isSeniorOnly(raw.roleTitle)) continue;
    if (internOnly && roleType !== 'Internship') continue;

    const hay = `${raw.roleTitle} ${raw.company} ${raw.tags.join(' ')} ${raw.desc}`.toLowerCase();
    const matchedSkills = candidateSkills.filter((sk) => hay.includes(sk.toLowerCase()));
    const queryHits = queryTerms.filter((t) => hay.includes(t));
    const isIntern = roleType === 'Internship';

    let score = 58 + Math.min(24, matchedSkills.length * 7) + Math.min(12, queryHits.length * 4);
    if (isIntern && wantsCollege) score += 8;
    if (raw.applyEmail) score += 5;
    const clamped = Math.max(60, Math.min(97, Math.round(score)));

    scored.push({
      score: clamped + (matchedSkills.length > 0 ? 6 : 0),
      sourceUri: raw.sourceUri,
      sourceTitle: raw.sourceTitle,
      job: {
        roleTitle: raw.roleTitle,
        company: raw.company,
        portalName: raw.portalName,
        roleType,
        location: raw.location,
        stipendOrSalary: raw.stipendOrSalary,
        applyUrl: raw.applyUrl,
        applyEmail: raw.applyEmail,
        deadlineIso: '',
        eligibilityScore: clamped,
        eligibilityTier: isIntern ? 'College Student Internship' : 'Fresher & Early-Career Eligible',
        eligibilitySummary: isIntern
          ? 'Open to current college students and early-career interns.'
          : 'No senior-only barrier detected; suitable for freshers & skill-matched applicants.',
        applyChannel: raw.applyEmail ? 'Direct Email + Portal' : 'Portal Apply',
        matchReason:
          matchedSkills.length > 0
            ? `Matches ${matchedSkills.slice(0, 4).join(', ')} from your resume via ${raw.portalName}.`
            : `Live ${roleType.toLowerCase()} opening at ${raw.company} via ${raw.portalName}.`,
        requiredSkills: Array.from(new Set([...matchedSkills, ...raw.tags])).slice(0, 6),
        matchedSkills,
        missingSkills: raw.tags
          .filter((t) => !matchedSkills.some((m) => m.toLowerCase() === t.toLowerCase()))
          .slice(0, 2),
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 12);
  const srcMap = new Map<string, string>();
  for (const t of top) srcMap.set(t.sourceUri, t.sourceTitle);

  const summaryNote = `**SRII AI Friend Live Keyless Match:** Analyzed **${rawItems.length} live openings** directly from Remotive, Arbeitnow & Y Combinator feeds and matched **${top.length} eligible roles** to your skills.`;

  return {
    jobs: top.map((t) => t.job),
    summaryNote,
    rawMarkdown: summaryNote,
    sources: Array.from(srcMap.entries()).map(([uri, title]) => ({ uri, title })),
  };
}

export async function fetchNearbyHubsKeylessBrowser(city: string, targetRole: string): Promise<{
  markdown: string;
  places: Array<{ title: string; uri: string; reviewSnippets: string[] }>;
}> {
  const safeCity = (city || 'Bengaluru').trim();
  const data = await fetchJsonBrowser<
    Array<{ display_name?: string; name?: string; lat?: string; lon?: string }>
  >(
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(`IT tech park ${safeCity}`)}&format=json&limit=6`
  );

  const seen = new Set<string>();
  const places: Array<{ title: string; uri: string; reviewSnippets: string[] }> = [];
  for (const p of data ?? []) {
    const title = (p.name || p.display_name?.split(',')[0] || '').trim();
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    places.push({
      title,
      uri: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${title}, ${safeCity}`)}`,
      reviewSnippets: [p.display_name || `${title}, ${safeCity}`],
    });
  }

  const markdown =
    places.length > 0
      ? `### Hiring Hubs & Tech Parks in ${safeCity}\n\nFound **${places.length} employer hubs** for **${targetRole || 'tech roles'}**:\n\n${places
          .map((p) => `- **${p.title}** — ${p.reviewSnippets[0]}`)
          .join('\n')}`
      : `No tech parks returned for "${safeCity}". Try a major city like Bengaluru, Hyderabad, Pune, or Chennai.`;

  return { markdown, places };
}

export async function recommendCoursesKeylessBrowser(params: {
  targetRole: string;
  missingSkills: string[];
}): Promise<{
  courses: CourseRecommendation[];
  roadmapMarkdown: string;
  sources: GroundingSource[];
}> {
  const primaryTopic = params.missingSkills[0] || params.targetRole || 'Software Engineering';
  const secondaryTopic = params.missingSkills[1] || params.targetRole || 'System Design';
  const gh = await fetchJsonBrowser<{
    items?: Array<{ name?: string; html_url?: string; description?: string; stargazers_count?: number }>;
  }>(
    `https://api.github.com/search/repositories?q=${encodeURIComponent(`${primaryTopic} course OR roadmap OR tutorial`)}&sort=stars&order=desc&per_page=4`
  );

  const courses: CourseRecommendation[] = (gh?.items ?? [])
    .filter((r) => r.name && r.html_url)
    .map((r) => ({
      title: r.name!.replace(/[-_]/g, ' '),
      provider: `GitHub Open Curriculum (${r.stargazers_count?.toLocaleString() || 'Popular'}★)`,
      skillTarget: primaryTopic,
      level: 'Beginner to Intermediate',
      duration: 'Self-paced (2–4 weeks)',
      cost: 'Free',
      url: r.html_url!,
      whyMarketDemandsIt:
        r.description?.slice(0, 180) || `Open-source curriculum for ${primaryTopic}.`,
    }));

  courses.push(
    {
      title: `NPTEL / SWAYAM — ${primaryTopic} Track`,
      provider: 'IITs / NPTEL (SWAYAM India)',
      skillTarget: primaryTopic,
      level: 'Student / Fresher',
      duration: '4–8 weeks',
      cost: 'Free',
      url: `https://swayam.gov.in/explorer?searchText=${encodeURIComponent(primaryTopic)}`,
      whyMarketDemandsIt: `Recognized across Indian campus placements and fresher hiring for ${params.targetRole}.`,
    },
    {
      title: `freeCodeCamp — ${secondaryTopic} Projects`,
      provider: 'freeCodeCamp.org',
      skillTarget: secondaryTopic,
      level: 'Beginner to Intermediate',
      duration: 'Self-paced',
      cost: 'Free',
      url: `https://www.freecodecamp.org/news/search/?query=${encodeURIComponent(secondaryTopic)}`,
      whyMarketDemandsIt: `Builds resume-ready portfolio projects for ${params.targetRole} interviews.`,
    }
  );

  const roadmapMarkdown = `### 4-Week Study Plan for ${params.targetRole}\n\n- **Week 1:** Master **${primaryTopic}** fundamentals via the top free curriculum.\n- **Week 2:** Build a portfolio project applying **${primaryTopic}**.\n- **Week 3:** Add measurable project results to your resume.\n- **Week 4:** Apply to 10+ eligible openings via One-Tap Apply.`;

  return {
    courses,
    roadmapMarkdown,
    sources: courses.map((c) => ({ uri: c.url, title: `${c.title} (${c.provider})` })),
  };
}
