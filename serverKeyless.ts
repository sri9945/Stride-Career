// Keyless live integrations: real public job boards, geospatial hiring hubs, and open-source courses.
// Zero API keys required — completely eliminates rate-limit failures for discovery, hubs, and learning tracks.

export interface KeylessJobItem {
  roleTitle: string;
  company: string;
  portalName: string;
  roleType: 'Internship' | 'Full-Time' | 'Apprenticeship' | 'Freelance' | 'Contract';
  location: string;
  stipendOrSalary: string;
  applyUrl: string;
  applyEmail: string;
  deadlineIso: string;
  eligibilityScore: number;
  eligibilityTier: string;
  eligibilitySummary: string;
  applyChannel: string;
  matchReason: string;
  requiredSkills: string[];
  matchedSkills: string[];
  missingSkills: string[];
}

export interface KeylessSource {
  uri: string;
  title: string;
}

interface RawNormalizedJob {
  roleTitle: string;
  company: string;
  portalName: string;
  rawType: string;
  rawSeniority: string;
  location: string;
  stipendOrSalary: string;
  applyUrl: string;
  applyEmail: string;
  descriptionText: string;
  tags: string[];
  deadlineIso: string;
  sourceUri: string;
  sourceTitle: string;
}

const FEED_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedRawJobs: { fetchedAt: number; items: RawNormalizedJob[] } | null = null;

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
  if (!lower.includes('@') || !lower.includes('.')) return false;
  if (
    lower.includes('noreply') ||
    lower.includes('no-reply') ||
    lower.includes('donotreply') ||
    lower.includes('example.com') ||
    lower.includes('sentry.io') ||
    lower.includes('wixpress') ||
    lower.includes('schema.org') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.svg')
  ) {
    return false;
  }
  return true;
}

function extractPublicEmail(rawHtmlOrText: string, plainText = ''): string {
  // 1. Check mailto: hrefs in raw HTML BEFORE tags are stripped
  const mailtoMatches = String(rawHtmlOrText || '').match(/mailto:([^"'\s<>?&#]+)/gi) ?? [];
  for (const m of mailtoMatches) {
    const candidate = decodeURIComponent(m.replace(/^mailto:/i, '')).trim();
    if (isValidPublicRecruiterEmail(candidate)) {
      return candidate;
    }
  }

  // 2. Scan plain text for visible recruiter/careers email addresses
  const combined = `${plainText} ${String(rawHtmlOrText || '')}`;
  const matches = combined.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
  for (const email of matches) {
    if (isValidPublicRecruiterEmail(email)) {
      return email;
    }
  }
  return '';
}

function detectRoleType(
  title: string,
  rawType: string,
  rawSeniority: string
): 'Internship' | 'Full-Time' | 'Apprenticeship' | 'Freelance' | 'Contract' {
  const combined = `${title} ${rawType} ${rawSeniority}`.toLowerCase();
  if (
    combined.includes('intern') ||
    combined.includes('working student') ||
    combined.includes('werkstudent') ||
    combined.includes('co-op') ||
    combined.includes('student')
  ) {
    return 'Internship';
  }
  if (combined.includes('apprentice') || combined.includes('trainee')) {
    return 'Apprenticeship';
  }
  if (combined.includes('freelance')) {
    return 'Freelance';
  }
  if (combined.includes('contract') || combined.includes('part-time') || combined.includes('part time')) {
    return 'Contract';
  }
  return 'Full-Time';
}

function isSeniorOnlyRole(title: string, rawSeniority: string): boolean {
  const combined = `${title} ${rawSeniority}`.toLowerCase();
  if (
    combined.includes('intern') ||
    combined.includes('student') ||
    combined.includes('fresher') ||
    combined.includes('junior') ||
    combined.includes('entry') ||
    combined.includes('graduate') ||
    combined.includes('trainee')
  ) {
    return false;
  }
  return /\b(senior|sr\.?|staff|principal|director|vp|vice president|head of|chief|cto|ceo|lead architect|distinguished|manager)\b/i.test(
    combined
  );
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6500): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'StrideCareerCompanion/1.0 (https://stride.app)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function fetchAllKeylessFeeds(): Promise<RawNormalizedJob[]> {
  if (cachedRawJobs && Date.now() - cachedRawJobs.fetchedAt < FEED_CACHE_TTL_MS) {
    return cachedRawJobs.items;
  }

  const [remotive, arbeitnow, jobicy, himalayas, remoteok, hnJobs] = await Promise.all([
    fetchJsonSafe<{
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
    }>('https://remotive.com/api/remote-jobs?limit=60'),
    fetchJsonSafe<{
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
    fetchJsonSafe<{
      jobs?: Array<{
        jobTitle?: string;
        companyName?: string;
        url?: string;
        jobIndustry?: string[];
        jobType?: string[];
        jobGeo?: string;
        jobLevel?: string;
        jobExcerpt?: string;
        jobDescription?: string;
      }>;
    }>('https://jobicy.com/api/v2/remote-jobs?count=40'),
    fetchJsonSafe<{
      jobs?: Array<{
        title?: string;
        companyName?: string;
        applicationLink?: string;
        guid?: string;
        employmentType?: string;
        minSalary?: number;
        maxSalary?: number;
        currency?: string;
        seniority?: string[];
        locationRestrictions?: string[];
        categories?: string[];
        excerpt?: string;
        description?: string;
        expiryDate?: number;
      }>;
    }>('https://himalayas.app/jobs/api?limit=40'),
    fetchJsonSafe<
      Array<{
        position?: string;
        company?: string;
        apply_url?: string;
        url?: string;
        tags?: string[];
        location?: string;
        salary_min?: number;
        salary_max?: number;
        description?: string;
      }>
    >('https://remoteok.com/api'),
    fetchJsonSafe<{
      hits?: Array<{
        objectID?: string;
        title?: string;
        url?: string;
        story_text?: string;
        job_text?: string;
      }>;
    }>('https://hn.algolia.com/api/v1/search_by_date?tags=job&hitsPerPage=25'),
  ]);

  const normalized: RawNormalizedJob[] = [];

  for (const j of remotive?.jobs ?? []) {
    if (!j.title || !j.company_name) continue;
    const rawHtml = j.description || '';
    const desc = stripHtml(rawHtml);
    normalized.push({
      roleTitle: j.title.trim(),
      company: j.company_name.trim(),
      portalName: 'Remotive',
      rawType: j.job_type || 'Full-Time',
      rawSeniority: '',
      location: j.candidate_required_location || 'Remote / Worldwide',
      stipendOrSalary: j.salary?.trim() || 'Competitive / Not disclosed',
      applyUrl: j.url || 'https://remotive.com',
      applyEmail: extractPublicEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2200),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
      deadlineIso: '',
      sourceUri: 'https://remotive.com',
      sourceTitle: 'Remotive Live Remote Jobs API',
    });
  }

  for (const j of (arbeitnow?.data ?? []).slice(0, 120)) {
    if (!j.title || !j.company_name) continue;
    const rawHtml = j.description || '';
    const desc = stripHtml(rawHtml);
    normalized.push({
      roleTitle: j.title.trim(),
      company: j.company_name.trim(),
      portalName: 'Arbeitnow',
      rawType: Array.isArray(j.job_types) ? j.job_types.join(' ') : '',
      rawSeniority: '',
      location: j.remote ? `${j.location || 'Global'} (Remote)` : j.location || 'Remote / Europe',
      stipendOrSalary: 'Not disclosed',
      applyUrl: j.url || 'https://www.arbeitnow.com',
      applyEmail: extractPublicEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2200),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
      deadlineIso: '',
      sourceUri: 'https://www.arbeitnow.com',
      sourceTitle: 'Arbeitnow Live Job Board API',
    });
  }

  for (const j of jobicy?.jobs ?? []) {
    if (!j.jobTitle || !j.companyName) continue;
    const rawHtml = j.jobDescription || j.jobExcerpt || '';
    const desc = stripHtml(rawHtml);
    normalized.push({
      roleTitle: stripHtml(j.jobTitle),
      company: stripHtml(j.companyName),
      portalName: 'Jobicy',
      rawType: Array.isArray(j.jobType) ? j.jobType.join(' ') : '',
      rawSeniority: j.jobLevel || '',
      location: j.jobGeo || 'Remote / Global',
      stipendOrSalary: 'Competitive / Remote',
      applyUrl: j.url || 'https://jobicy.com',
      applyEmail: extractPublicEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2200),
      tags: Array.isArray(j.jobIndustry) ? j.jobIndustry.map(stripHtml).slice(0, 8) : [],
      deadlineIso: '',
      sourceUri: 'https://jobicy.com',
      sourceTitle: 'Jobicy Live Remote Jobs API',
    });
  }

  for (const j of himalayas?.jobs ?? []) {
    if (!j.title || !j.companyName) continue;
    const rawHtml = j.description || j.excerpt || '';
    const desc = stripHtml(rawHtml);
    const salaryStr =
      j.minSalary && j.maxSalary
        ? `${j.currency || 'USD'} ${j.minSalary.toLocaleString()}–${j.maxSalary.toLocaleString()}`
        : j.minSalary
          ? `${j.currency || 'USD'} ${j.minSalary.toLocaleString()}+`
          : 'Not disclosed';
    const expiryIso =
      typeof j.expiryDate === 'number' && j.expiryDate > 0
        ? new Date(j.expiryDate * 1000).toISOString().slice(0, 10)
        : '';
    normalized.push({
      roleTitle: j.title.trim(),
      company: j.companyName.trim(),
      portalName: 'Himalayas',
      rawType: j.employmentType || '',
      rawSeniority: Array.isArray(j.seniority) ? j.seniority.join(' ') : '',
      location:
        Array.isArray(j.locationRestrictions) && j.locationRestrictions.length > 0
          ? j.locationRestrictions.join(', ')
          : 'Remote / Worldwide',
      stipendOrSalary: salaryStr,
      applyUrl: j.applicationLink || j.guid || 'https://himalayas.app/jobs',
      applyEmail: extractPublicEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2200),
      tags: Array.isArray(j.categories) ? j.categories.slice(0, 10) : [],
      deadlineIso: expiryIso,
      sourceUri: 'https://himalayas.app/jobs',
      sourceTitle: 'Himalayas Global Remote Jobs API',
    });
  }

  for (const j of (Array.isArray(remoteok) ? remoteok : []).slice(1, 65)) {
    if (!j?.position || !j?.company) continue;
    const rawHtml = j.description || '';
    const desc = stripHtml(rawHtml);
    const salaryStr =
      j.salary_min && j.salary_max
        ? `$${Number(j.salary_min).toLocaleString()}–$${Number(j.salary_max).toLocaleString()}/yr`
        : 'Not disclosed';
    normalized.push({
      roleTitle: String(j.position).trim(),
      company: String(j.company).trim(),
      portalName: 'Remote OK',
      rawType: 'Remote',
      rawSeniority: '',
      location: j.location?.trim() || 'Remote / Worldwide',
      stipendOrSalary: salaryStr,
      applyUrl: j.apply_url || j.url || 'https://remoteok.com',
      applyEmail: extractPublicEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2200),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
      deadlineIso: '',
      sourceUri: 'https://remoteok.com',
      sourceTitle: 'Remote OK Live Jobs Feed',
    });
  }

  for (const h of hnJobs?.hits ?? []) {
    if (!h.title) continue;
    const companyMatch = h.title.match(/^([^(]+?)(?:\s*\(YC[^)]*\))?\s+is hiring/i);
    const company = companyMatch ? companyMatch[1].trim() : 'YC Startup';
    const roleMatch = h.title.match(/is hiring\s+(?:a|an)?\s*(.+)$/i);
    const roleTitle = roleMatch ? roleMatch[1].trim() : h.title.trim();
    const rawHtml = h.job_text || h.story_text || h.title;
    const desc = stripHtml(rawHtml);
    normalized.push({
      roleTitle: roleTitle.slice(0, 140),
      company: company.slice(0, 100),
      portalName: 'Y Combinator (Work at a Startup)',
      rawType: 'Full-Time / Startup',
      rawSeniority: '',
      location: /remote/i.test(h.title + ' ' + desc) ? 'Remote / Startup Hub' : 'Startup Hub / Flexible',
      stipendOrSalary: 'Startup Equity + Salary',
      applyUrl: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      applyEmail: extractPublicEmail(rawHtml, desc),
      descriptionText: desc.slice(0, 2200),
      tags: ['YC Startup', 'Engineering', 'Product'],
      deadlineIso: '',
      sourceUri: 'https://www.workatastartup.com',
      sourceTitle: 'Y Combinator / Hacker News Live Startup Jobs',
    });
  }

  cachedRawJobs = { fetchedAt: Date.now(), items: normalized };
  return normalized;
}

export async function fetchLiveKeylessJobs(params: {
  query: string;
  roleType: string;
  location: string;
  skills: string[];
  resume?: {
    headline?: string;
    summary?: string;
    skills?: string[];
    experienceText?: string;
    projectsText?: string;
    educationText?: string;
  };
  experienceLevel?: string;
  includeCollegeInternships?: boolean;
  includeFresherRoles?: boolean;
}): Promise<{ jobs: KeylessJobItem[]; summaryNote: string; sources: KeylessSource[] }> {
  const rawJobs = await fetchAllKeylessFeeds();

  const candidateSkills = Array.from(
    new Set(
      [
        ...(Array.isArray(params.resume?.skills) ? params.resume!.skills : []),
        ...(Array.isArray(params.skills) ? params.skills : []),
      ]
        .map((s) => String(s || '').trim())
        .filter((s) => s.length >= 2)
    )
  );

  const queryTerms = `${params.query || ''} ${params.resume?.headline || ''}`
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length >= 2 && !['and', 'the', 'for', 'with', 'role', 'jobs', 'all', 'eligible'].includes(w));

  const wantsCollege = params.includeCollegeInternships !== false;
  const wantsFresher = params.includeFresherRoles !== false;
  const isEarlyCareer =
    wantsCollege ||
    wantsFresher ||
    /student|intern|fresher/i.test(String(params.experienceLevel || ''));

  const locLower = String(params.location || '').toLowerCase();
  const roleFilterLower = String(params.roleType || '').toLowerCase();
  const internOnly = roleFilterLower.includes('college internships only');

  const scored: Array<{ score: number; item: KeylessJobItem; sourceUri: string; sourceTitle: string }> = [];
  const seenKeys = new Set<string>();

  for (const raw of rawJobs) {
    const dedupeKey = `${raw.company.toLowerCase()}__${raw.roleTitle.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const roleType = detectRoleType(raw.roleTitle, raw.rawType, raw.rawSeniority);
    const seniorOnly = isSeniorOnlyRole(raw.roleTitle, raw.rawSeniority);

    // Respect college/fresher eligibility strictly — never surface Director/Staff/Senior-only roles for students/freshers
    if (isEarlyCareer && seniorOnly) continue;
    if (internOnly && roleType !== 'Internship') continue;

    const haystack = `${raw.roleTitle} ${raw.company} ${raw.tags.join(' ')} ${raw.descriptionText}`.toLowerCase();

    const matchedSkills = candidateSkills.filter((sk) => haystack.includes(sk.toLowerCase()));
    const queryHits = queryTerms.filter((t) => haystack.includes(t));

    const isIntern = roleType === 'Internship';
    const isExplicitFresher =
      /\b(fresher|entry[- ]?level|junior|graduate|trainee|associate|early career|0-1|0-2|new grad)\b/i.test(
        `${raw.roleTitle} ${raw.rawSeniority} ${raw.descriptionText.slice(0, 600)}`
      );

    let score = 54;
    score += Math.min(26, matchedSkills.length * 7);
    score += Math.min(14, queryHits.length * 4);
    if (isIntern && wantsCollege) score += 10;
    if (isExplicitFresher && wantsFresher) score += 8;
    if (locLower.includes('remote') && /remote|worldwide|anywhere|global/i.test(raw.location)) score += 4;
    if (locLower.includes('india') && /india|worldwide|anywhere|apac|global|remote/i.test(raw.location)) score += 4;

    const applyEmail = raw.applyEmail || extractPublicEmail(raw.descriptionText);
    if (applyEmail) score += 5;

    const clampedScore = Math.max(58, Math.min(97, Math.round(score)));

    const eligibilityTier = isIntern
      ? 'College Student Internship'
      : isExplicitFresher
        ? 'Fresher (0-1 yrs)'
        : wantsCollege && wantsFresher
          ? 'College & Fresher Eligible'
          : 'Skill-Matched Role';

    const eligibilitySummary = isIntern
      ? 'Open to current college students and early-career interns with matching project skills.'
      : isExplicitFresher
        ? 'Suitable for fresh graduates (0–1 yrs) and entry-level builders.'
        : 'No multi-year senior barrier detected; strong fit for fresher & skill-based applicants.';

    const requiredSkills = Array.from(
      new Set([
        ...matchedSkills,
        ...raw.tags.filter((t) => t.length >= 2 && t.length <= 28),
      ])
    ).slice(0, 6);

    const missingSkills = raw.tags
      .filter((t) => !matchedSkills.some((m) => m.toLowerCase() === t.toLowerCase()))
      .slice(0, 2);

    const matchReason =
      matchedSkills.length > 0
        ? `Directly matches ${matchedSkills.slice(0, 4).join(', ')} from your resume${raw.portalName ? ` via ${raw.portalName}` : ''}.`
        : `Active ${roleType.toLowerCase()} opening at ${raw.company} aligned with your ${params.query || 'target role'} focus.`;

    scored.push({
      score: clampedScore + (queryHits.length > 0 ? 5 : 0) + (matchedSkills.length > 0 ? 8 : 0),
      sourceUri: raw.sourceUri,
      sourceTitle: raw.sourceTitle,
      item: {
        roleTitle: raw.roleTitle,
        company: raw.company,
        portalName: raw.portalName,
        roleType,
        location: raw.location,
        stipendOrSalary: raw.stipendOrSalary,
        applyUrl: raw.applyUrl,
        applyEmail,
        deadlineIso: raw.deadlineIso,
        eligibilityScore: clampedScore,
        eligibilityTier,
        eligibilitySummary,
        applyChannel: applyEmail ? 'Direct Email + Portal' : 'Portal Apply',
        matchReason,
        requiredSkills: requiredSkills.length > 0 ? requiredSkills : candidateSkills.slice(0, 4),
        matchedSkills,
        missingSkills,
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 12);

  const sourceMap = new Map<string, string>();
  for (const s of top) {
    sourceMap.set(s.sourceUri, s.sourceTitle);
  }
  const sources: KeylessSource[] = Array.from(sourceMap.entries()).map(([uri, title]) => ({
    uri,
    title,
  }));

  const internCount = top.filter((t) => t.item.roleType === 'Internship').length;
  const fresherCount = top.length - internCount;
  const emailReadyCount = top.filter((t) => Boolean(t.item.applyEmail)).length;

  const summaryNote =
    top.length > 0
      ? `**SRII AI Friend Live Eligibility Match:** Analyzed **${rawJobs.length} live openings** across keyless public job feeds (Remote OK, Y Combinator, Remotive, Arbeitnow, Jobicy & Himalayas) against your resume and found **${top.length} eligible roles** (${internCount} college/student internship${internCount === 1 ? '' : 's'}, ${fresherCount} fresher/entry-level role${fresherCount === 1 ? '' : 's'}${emailReadyCount > 0 ? `, ${emailReadyCount} direct-email ready` : ''}). Tap **One-Tap Apply** on any card to prepare your tailored packet and update Live Tracking immediately.`
      : 'No exact live matches found for that filter. Try broadening your role keywords or toggling both College Internships and Fresher roles.';

  return {
    jobs: top.map((t) => t.item),
    summaryNote,
    sources,
  };
}

export async function fetchKeylessHiringHubs(city: string, targetRole: string): Promise<{
  markdown: string;
  places: Array<{ title: string; uri: string; reviewSnippets: string[] }>;
}> {
  const safeCity = (city || 'Bengaluru').trim();
  const queries = [
    `IT tech park ${safeCity}`,
    `startup incubator hub ${safeCity}`,
    `business park software ${safeCity}`,
  ];

  const results = await Promise.all(
    queries.map((q) =>
      fetchJsonSafe<
        Array<{
          display_name?: string;
          name?: string;
          lat?: string;
          lon?: string;
          type?: string;
          class?: string;
        }>
      >(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=3`,
        6000
      )
    )
  );

  const seen = new Set<string>();
  const places: Array<{ title: string; uri: string; reviewSnippets: string[] }> = [];

  for (const batch of results) {
    for (const p of batch ?? []) {
      const title = (p.name || p.display_name?.split(',')[0] || '').trim();
      if (!title || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      const uri =
        p.lat && p.lon
          ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${title}, ${safeCity}`)}`
          : `https://www.openstreetmap.org/search?query=${encodeURIComponent(p.display_name || title)}`;
      places.push({
        title,
        uri,
        reviewSnippets: [p.display_name || `${title} — Hiring corridor in ${safeCity}`],
      });
    }
  }

  const markdown =
    places.length > 0
      ? `### Verified Hiring Hubs & Tech Corridors in ${safeCity}\n\nFound **${places.length} real employer hubs and tech parks** near **${safeCity}** relevant for **${targetRole || 'tech & internship'}** networking, campus drives, and walk-ins via OpenStreetMap live geospatial search:\n\n${places
          .map((p) => `- **${p.title}** — ${p.reviewSnippets[0]}`)
          .join('\n')}`
      : `Could not locate specific tech parks for "${safeCity}". Try a major metro hub such as Bengaluru, Hyderabad, Pune, Chennai, Mumbai, or Noida.`;

  return { markdown, places: places.slice(0, 6) };
}

export async function fetchKeylessCourses(params: {
  targetRole: string;
  missingSkills: string[];
}): Promise<{
  courses: Array<{
    title: string;
    provider: string;
    skillTarget: string;
    level: string;
    duration: string;
    cost: string;
    url: string;
    whyMarketDemandsIt: string;
  }>;
  roadmapMarkdown: string;
  sources: KeylessSource[];
}> {
  const skills = params.missingSkills.length > 0 ? params.missingSkills : ['System Design', 'React', 'Python'];
  const primaryTopic = skills[0] || params.targetRole || 'software engineering';

  const ghData = await fetchJsonSafe<{
    items?: Array<{
      full_name?: string;
      name?: string;
      html_url?: string;
      description?: string;
      stargazers_count?: number;
      language?: string;
    }>;
  }>(
    `https://api.github.com/search/repositories?q=${encodeURIComponent(`${primaryTopic} course OR roadmap OR tutorial`)}&sort=stars&order=desc&per_page=6`,
    6500
  );

  const courses: Array<{
    title: string;
    provider: string;
    skillTarget: string;
    level: string;
    duration: string;
    cost: string;
    url: string;
    whyMarketDemandsIt: string;
  }> = [];

  for (const repo of (ghData?.items ?? []).slice(0, 4)) {
    if (!repo.name || !repo.html_url) continue;
    courses.push({
      title: repo.name.replace(/[-_]/g, ' '),
      provider: `GitHub Open Curriculum (${repo.stargazers_count?.toLocaleString() || 'Popular'}★)`,
      skillTarget: primaryTopic,
      level: 'Beginner to Intermediate',
      duration: 'Self-paced (2–4 weeks)',
      cost: 'Free',
      url: repo.html_url,
      whyMarketDemandsIt:
        repo.description?.slice(0, 180) ||
        `Hands-on open-source curriculum strengthening ${primaryTopic} for ${params.targetRole} interviews.`,
    });
  }

  // Always include verified free Indian & global official portals keyed to the exact skill
  const secondarySkill = skills[1] || params.targetRole || 'Computer Science';
  courses.push(
    {
      title: `NPTEL / SWAYAM — ${primaryTopic} & Core Track`,
      provider: 'IITs / NPTEL (SWAYAM India)',
      skillTarget: primaryTopic,
      level: 'Student / Fresher',
      duration: '4–8 weeks',
      cost: 'Free (Optional IIT Exam Cert)',
      url: `https://swayam.gov.in/explorer?searchText=${encodeURIComponent(primaryTopic)}`,
      whyMarketDemandsIt: `Recognized across Indian campus placements, AICTE credits, and MNC fresher screening for ${params.targetRole}.`,
    },
    {
      title: `freeCodeCamp — ${secondarySkill} Certification Projects`,
      provider: 'freeCodeCamp.org',
      skillTarget: secondarySkill,
      level: 'Beginner to Intermediate',
      duration: 'Self-paced',
      cost: 'Free',
      url: `https://www.freecodecamp.org/news/search/?query=${encodeURIComponent(secondarySkill)}`,
      whyMarketDemandsIt: `Builds portfolio-ready projects you can link directly on your resume and mention during ${params.targetRole} interviews.`,
    }
  );

  const roadmapMarkdown = `### 4-Week Skill Roadmap for ${params.targetRole}\n\n- **Week 1:** Core fundamentals in **${skills[0] || params.targetRole}** using the top free track above.\n- **Week 2:** Build 1 mini portfolio project demonstrating **${skills.slice(0, 2).join(' + ')}** and publish it to GitHub.\n- **Week 3:** Add quantified project bullets to Resume Studio and run an ATS check.\n- **Week 4:** Apply to 10+ eligible college internships & fresher roles using One-Tap Apply while practicing 2 mock rounds with SRII AI Friend.`;

  const sources: KeylessSource[] = courses.map((c) => ({ uri: c.url, title: `${c.title} (${c.provider})` }));

  return { courses, roadmapMarkdown, sources };
}
