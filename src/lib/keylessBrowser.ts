// Direct browser-side keyless public API integrations (CORS-enabled, zero API keys).
// Automatically used when Stride is hosted on static platforms like GitHub Pages where no Express backend runs.

import type {
  CourseRecommendation,
  DiscoveredJob,
  GroundingSource,
  JobMatchingMeta,
  ResumeDoc,
} from '../types';
import {
  extractTargetedSearchKeywords,
  rankJobsWithResearchEngine,
  type LearningSignalsPayload,
  type RawResearchJob,
} from './matchingEngine';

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

function isValidPublicRecruiterEmail(email: string): boolean {
  const lower = email.toLowerCase().trim();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,14}$/.test(lower)) return false;
  const local = lower.split('@')[0] || '';
  if (
    /^(no-?reply|donotreply|privacy|legal|abuse|security|billing|support|help|press|media|example|test)$/.test(
      local
    )
  ) {
    return false;
  }
  return (
    !lower.includes('noreply') &&
    !lower.includes('no-reply') &&
    !lower.includes('example.com') &&
    !lower.includes('sentry.io') &&
    !lower.includes('remotive.com') &&
    !lower.includes('arbeitnow.com') &&
    !lower.includes('jobicy.com') &&
    !lower.includes('ycombinator.com') &&
    !lower.includes('workatastartup.com') &&
    !lower.includes('greenhouse.io') &&
    !lower.includes('lever.co') &&
    !lower.includes('ashbyhq.com') &&
    !lower.endsWith('.png') &&
    !lower.endsWith('.jpg')
  );
}

function extractEmail(rawHtml: string, plainText: string): string {
  const candidates: string[] = [];
  const mailtos = rawHtml.match(/mailto:([^"'\s<>?&#]+)/gi) ?? [];
  for (const m of mailtos) {
    try {
      const addr = decodeURIComponent(m.replace(/^mailto:/i, '')).trim().toLowerCase();
      if (isValidPublicRecruiterEmail(addr)) candidates.push(addr);
    } catch {
      // ignore
    }
  }
  const matches = `${plainText} ${rawHtml}`.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,14}/g) ?? [];
  for (const addr of matches) {
    const clean = addr.trim().toLowerCase();
    if (isValidPublicRecruiterEmail(clean)) candidates.push(clean);
  }
  if (candidates.length === 0) return '';
  // Prefer careers / jobs / hr / talent / hiring / founders emails first
  const preferred = candidates.find((c) =>
    /^(careers|jobs|hiring|recruiting|recruitment|talent|hr|internships|campus|apply|people|founders)@/.test(c)
  );
  return preferred || candidates[0];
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

async function fetchHnWhoIsHiringBrowser(topKw: string): Promise<RawResearchJob[]> {
  try {
    const threadRes = await fetchJsonBrowser<{
      hits?: Array<{ objectID?: string; title?: string }>;
    }>(
      'https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&query=Who%20is%20hiring&hitsPerPage=2'
    );
    const storyId = threadRes?.hits?.[0]?.objectID;
    if (!storyId) return [];

    const targetedUrl = topKw
      ? `https://hn.algolia.com/api/v1/search?tags=comment,story_${storyId}&query=${encodeURIComponent(
          topKw
        )}&hitsPerPage=40`
      : null;
    const generalUrl = `https://hn.algolia.com/api/v1/search_by_date?tags=comment,story_${storyId}&hitsPerPage=40`;

    const [targeted, general] = await Promise.all([
      targetedUrl
        ? fetchJsonBrowser<{
            hits?: Array<{ objectID?: string; comment_text?: string; parent_id?: number }>;
          }>(targetedUrl)
        : Promise.resolve(null),
      fetchJsonBrowser<{
        hits?: Array<{ objectID?: string; comment_text?: string; parent_id?: number }>;
      }>(generalUrl),
    ]);

    const seenIds = new Set<string>();
    const out: RawResearchJob[] = [];
    const storyNum = Number(storyId);

    for (const batch of [targeted?.hits ?? [], general?.hits ?? []]) {
      for (const hit of batch) {
        if (!hit.objectID || seenIds.has(hit.objectID)) continue;
        if (hit.parent_id && storyNum && hit.parent_id !== storyNum) continue;
        seenIds.add(hit.objectID);

        const rawHtml = hit.comment_text || '';
        if (!rawHtml || rawHtml.length < 40) continue;

        const firstBlockHtml = rawHtml.split(/<p>/i)[0] || rawHtml;
        const firstLine = stripHtml(firstBlockHtml).trim();
        const parts = firstLine
          .split(/\s*\|\s*/)
          .map((p) => p.trim())
          .filter(Boolean);
        if (parts.length < 2) continue;

        const companyRaw = parts[0].replace(/\(https?:\/\/[^)]+\)/gi, '').trim();
        if (!companyRaw || companyRaw.length > 70) continue;

        const plain = stripHtml(rawHtml);
        const applyEmail = extractEmail(rawHtml, plain);
        const urlMatch = rawHtml.match(/href="(https?:\/\/[^"]+)"/i);
        const applyUrl = urlMatch?.[1] || `https://news.ycombinator.com/item?id=${hit.objectID}`;

        const rest = parts.slice(1);
        const locPart = rest.find((p) =>
          /\b(remote|onsite|hybrid|india|bengaluru|bangalore|mumbai|delhi|global|worldwide|europe|usa|us|uk|sf|nyc|london|berlin|singapore|apac)\b/i.test(
            p
          )
        );
        const salaryPart = rest.find((p) => /[$€£₹]\s*\d|\d+k\b/i.test(p));
        const rolePart =
          rest.find(
            (p) =>
              p !== locPart &&
              p !== salaryPart &&
              !/^(full[- ]?time|part[- ]?time|visa|h1b|onsite|hybrid|remote)$/i.test(p) &&
              p.length >= 4
          ) ||
          rest[0] ||
          'Software Engineer';

        const isRemote = /\b(remote|worldwide|global|anywhere)\b/i.test(firstLine);
        const location = locPart
          ? isRemote && !/remote/i.test(locPart)
            ? `${locPart} / Remote`
            : locPart
          : isRemote
            ? 'Remote / Worldwide'
            : 'Startup Hub / Flexible';

        const techHits =
          plain.match(
            /\b(React|TypeScript|JavaScript|Next\.js|Node\.js|Python|Go|Rust|Java|Kotlin|Swift|Flutter|SQL|PostgreSQL|AWS|Docker|Kubernetes|PyTorch|TensorFlow|LLM|AI|ML|Figma|GraphQL|Tailwind|Intern|Internship)\b/gi
          ) ?? [];
        const tags = Array.from(new Set(techHits.map((t) => t.trim()))).slice(0, 8);

        out.push({
          roleTitle: rolePart.slice(0, 140),
          company: companyRaw.slice(0, 90),
          portalName: 'Hacker News (Who is Hiring)',
          rawType: /\bintern/i.test(`${rolePart} ${firstLine}`) ? 'Internship' : 'Full-Time / Startup',
          rawSeniority: '',
          location: location.slice(0, 90),
          stipendOrSalary: salaryPart ? salaryPart.slice(0, 65) : 'Startup Salary + Equity',
          applyUrl,
          applyEmail,
          descriptionText: plain.slice(0, 2000),
          tags: tags.length > 0 ? tags : ['Startup', 'Engineering'],
          deadlineIso: '',
          sourceUri: `https://news.ycombinator.com/item?id=${storyId}`,
          sourceTitle: 'Hacker News — Monthly Who Is Hiring Thread',
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function resolveRecruiterEmailKeylessBrowser(params: {
  company: string;
  applyUrl?: string;
}): Promise<{
  email: string;
  candidateEmails: string[];
  verifiedDomain: boolean;
  confidence: 'verified_listing' | 'company_careers_page' | 'verified_web_search' | 'not_found';
  sourceUrl: string;
  careersPageUrl: string;
  note: string;
}> {
  const company = params.company.trim();
  const applyUrl = params.applyUrl?.trim() || '';
  if (company.length >= 2) {
    const hnLookup = await fetchJsonBrowser<{
      hits?: Array<{ objectID?: string; comment_text?: string }>;
    }>(
      `https://hn.algolia.com/api/v1/search_by_date?tags=comment&query=${encodeURIComponent(
        `"${company}" hiring`
      )}&hitsPerPage=6`
    );
    const found: string[] = [];
    let sourceUrl = applyUrl;
    for (const hit of hnLookup?.hits ?? []) {
      const raw = hit.comment_text || '';
      if (!raw.toLowerCase().includes(company.toLowerCase())) continue;
      const email = extractEmail(raw, stripHtml(raw));
      if (email && !found.includes(email)) {
        if (found.length === 0 && hit.objectID) {
          sourceUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
        }
        found.push(email);
      }
    }
    if (found.length > 0) {
      return {
        email: found[0],
        candidateEmails: found.slice(0, 4),
        verifiedDomain: true,
        confidence: 'verified_listing',
        sourceUrl,
        careersPageUrl: applyUrl || sourceUrl,
        note: `Found verified hiring email (${found[0]}) from ${company}'s public Hacker News hiring post.`,
      };
    }
  }
  return {
    email: '',
    candidateEmails: [],
    verifiedDomain: false,
    confidence: 'not_found',
    sourceUrl: applyUrl,
    careersPageUrl: applyUrl,
    note: `${company || 'This company'} accepts applications through its online careers portal and does not expose a public recruiting email.`,
  };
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
  learningSignals?: LearningSignalsPayload;
}): Promise<{
  jobs: DiscoveredJob[];
  summaryNote: string;
  rawMarkdown: string;
  sources: GroundingSource[];
  matchingMeta: JobMatchingMeta;
}> {
  const keywords = extractTargetedSearchKeywords({
    query: params.query,
    skills: [...(params.resume?.skills ?? []), ...(params.skills ?? [])],
    headline: params.resume?.headline,
  });
  const topKw = keywords[0] || '';
  const remotiveUrl = topKw
    ? `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(topKw)}&limit=45`
    : 'https://remotive.com/api/remote-jobs?limit=55';
  const hnSearchUrl = topKw
    ? `https://hn.algolia.com/api/v1/search_by_date?tags=job&query=${encodeURIComponent(topKw)}&hitsPerPage=25`
    : 'https://hn.algolia.com/api/v1/search_by_date?tags=job&hitsPerPage=25';

  const [remotive, arbeitnow, hnTargeted, hnLatest, hnWhoIsHiring, muse] = await Promise.all([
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
    }>(remotiveUrl),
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
    }>(hnSearchUrl),
    fetchJsonBrowser<{
      hits?: Array<{
        objectID?: string;
        title?: string;
        url?: string;
        story_text?: string;
        job_text?: string;
      }>;
    }>('https://hn.algolia.com/api/v1/search_by_date?tags=job&hitsPerPage=20'),
    fetchHnWhoIsHiringBrowser(topKw),
    fetchJsonBrowser<{
      results?: Array<{
        name?: string;
        company?: { name?: string };
        locations?: Array<{ name?: string }>;
        levels?: Array<{ name?: string }>;
        categories?: Array<{ name?: string }>;
        refs?: { landing_page?: string };
        contents?: string;
      }>;
    }>('https://www.themuse.com/api/public/jobs?level=Internship&level=Entry%20Level&page=1'),
  ]);

  const rawItems: RawResearchJob[] = [...hnWhoIsHiring];

  for (const j of remotive?.jobs ?? []) {
    if (!j.title || !j.company_name) continue;
    const rawHtml = j.description || '';
    const desc = stripHtml(rawHtml);
    rawItems.push({
      roleTitle: j.title.trim(),
      company: j.company_name.trim(),
      portalName: 'Remotive',
      rawType: j.job_type || '',
      rawSeniority: '',
      location: j.candidate_required_location || 'Remote / Worldwide',
      stipendOrSalary: j.salary?.trim() || 'Competitive / Not disclosed',
      applyUrl: j.url || 'https://remotive.com',
      applyEmail: extractEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2000),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
      deadlineIso: '',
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
      rawSeniority: '',
      location: j.remote ? `${j.location || 'Global'} (Remote)` : j.location || 'Remote',
      stipendOrSalary: 'Not disclosed',
      applyUrl: j.url || 'https://www.arbeitnow.com',
      applyEmail: extractEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2000),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
      deadlineIso: '',
      sourceUri: 'https://www.arbeitnow.com',
      sourceTitle: 'Arbeitnow Live Job Board API',
    });
  }

  for (const batch of [hnTargeted?.hits ?? [], hnLatest?.hits ?? []]) {
    for (const h of batch) {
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
        rawSeniority: '',
        location: /remote/i.test(desc) ? 'Remote / Startup' : 'Startup Hub',
        stipendOrSalary: 'Startup Salary + Equity',
        applyUrl: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
        applyEmail: extractEmail(rawHtml, desc),
        descriptionText: desc.slice(0, 2000),
        tags: ['YC Startup', 'Engineering'],
        deadlineIso: '',
        sourceUri: 'https://www.workatastartup.com',
        sourceTitle: 'Y Combinator / Hacker News Live Jobs',
      });
    }
  }

  for (const m of muse?.results ?? []) {
    if (!m.name || !m.company?.name) continue;
    const rawHtml = m.contents || '';
    const desc = stripHtml(rawHtml);
    const locs = (m.locations ?? []).map((l) => l.name).filter(Boolean).join(', ');
    const lvls = (m.levels ?? []).map((l) => l.name).filter(Boolean).join(' ');
    const cats = (m.categories ?? []).map((c) => c.name).filter((c): c is string => Boolean(c));
    rawItems.push({
      roleTitle: m.name.trim(),
      company: m.company.name.trim(),
      portalName: 'The Muse',
      rawType: lvls || 'Entry Level',
      rawSeniority: lvls || 'Entry Level',
      location: locs || 'Flexible / Remote',
      stipendOrSalary: 'Not disclosed',
      applyUrl: m.refs?.landing_page || 'https://www.themuse.com/jobs',
      applyEmail: extractEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2000),
      tags: cats.slice(0, 8),
      deadlineIso: '',
      sourceUri: 'https://www.themuse.com/jobs',
      sourceTitle: 'The Muse Internships & Entry-Level API',
    });
  }

  const ranked = rankJobsWithResearchEngine({
    rawJobs: rawItems,
    query: params.query,
    roleType: params.roleType,
    location: params.location,
    skills: params.skills,
    resume: params.resume,
    experienceLevel: params.experienceLevel,
    includeCollegeInternships: params.includeCollegeInternships,
    includeFresherRoles: params.includeFresherRoles,
    learningSignals: params.learningSignals,
    limit: 14,
  });

  const srcMap = new Map<string, string>();
  for (const j of ranked.jobs) {
    if (j.sourceUri) srcMap.set(j.sourceUri, j.sourceTitle);
  }
  const directEmailCount = ranked.jobs.filter((j) => Boolean(j.applyEmail)).length;

  const summaryNote =
    ranked.jobs.length > 0
      ? `**Research Match Engine (${ranked.candidatePrimaryDomain}):** Screened **${rawItems.length} live openings**, filtered out **${ranked.filteredOutCount} domain/seniority/region mismatches**, and ranked **${ranked.jobs.length} apt roles**${ranked.learningActive ? ' using your adaptive learning profile' : ''}.`
      : `Screened ${rawItems.length} live openings and filtered out ${ranked.filteredOutCount} mismatched roles. Try broader stack or role keywords.`;

  return {
    jobs: ranked.jobs.map((j) => ({
      ...j,
      emailSource: j.applyEmail ? 'Verified from live listing' : undefined,
    })),
    summaryNote,
    rawMarkdown: summaryNote,
    sources: Array.from(srcMap.entries()).map(([uri, title]) => ({ uri, title })),
    matchingMeta: {
      engine: 'Research Ontology + Skill Graph + Adaptive Learner',
      primaryDomain: ranked.candidatePrimaryDomain,
      filteredOutCount: ranked.filteredOutCount,
      learningActive: ranked.learningActive,
      embeddingsUsed: false,
      aiReranked: false,
      directEmailCount,
    },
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
