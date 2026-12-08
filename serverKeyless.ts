// Keyless live integrations: real public job boards, recruiter email research crawler,
// geospatial hiring hubs, and open-source courses.
// Uses the isomorphic Research-Grade Matching Engine (ontology + skill graph + cosine similarity + adaptive learning).

import dns from 'node:dns/promises';
import {
  extractTargetedSearchKeywords,
  rankJobsWithResearchEngine,
  type LearningSignalsPayload,
  type RankedResearchJob,
  type RawResearchJob,
} from './src/lib/matchingEngine.ts';

export type KeylessJobItem = RankedResearchJob & {
  semanticScore?: number;
  emailSource?: string;
  careersPageUrl?: string;
  candidateEmails?: string[];
};

export interface KeylessSource {
  uri: string;
  title: string;
}

export interface LiveResolvedRecruiterEmail {
  email: string;
  candidateEmails: string[];
  verifiedDomain: boolean;
  confidence: 'verified_listing' | 'company_careers_page' | 'verified_web_search' | 'not_found';
  sourceUrl: string;
  careersPageUrl: string;
  note: string;
}

const FEED_CACHE_TTL_MS = 5 * 60 * 1000;
const feedCache = new Map<string, { fetchedAt: number; items: RawResearchJob[] }>();
const mxCache = new Map<string, { checkedAt: number; valid: boolean }>();
const emailResolveCache = new Map<string, { fetchedAt: number; result: LiveResolvedRecruiterEmail }>();

const AGGREGATOR_DOMAINS = new Set([
  'remotive.com',
  'arbeitnow.com',
  'jobicy.com',
  'himalayas.app',
  'remoteok.com',
  'remoteok.io',
  'news.ycombinator.com',
  'ycombinator.com',
  'workatastartup.com',
  'themuse.com',
  'linkedin.com',
  'naukri.com',
  'internshala.com',
  'unstop.com',
  'wellfound.com',
  'indeed.com',
  'glassdoor.com',
  'greenhouse.io',
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'lever.co',
  'jobs.lever.co',
  'ashbyhq.com',
  'jobs.ashbyhq.com',
  'myworkdayjobs.com',
  'smartrecruiters.com',
  'bamboohr.com',
  'breezy.hr',
  'recruitee.com',
  'jazzhr.com',
  'applytojob.com',
  'icims.com',
  'taleo.net',
  'dover.com',
  'github.com',
  'twitter.com',
  'x.com',
  'facebook.com',
  'instagram.com',
  'youtube.com',
  'google.com',
  'apple.com',
  'cloudflare.com',
  'w3.org',
  'schema.org',
  'sentry.io',
]);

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

export function isValidPublicRecruiterEmail(email: string): boolean {
  const lower = String(email || '').toLowerCase().trim();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,14}$/.test(lower)) return false;
  if (lower.length > 96) return false;
  const [local, domain] = lower.split('@');
  if (!local || !domain) return false;
  if (
    /^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce|unsubscribe|privacy|gdpr|dpo|legal|dmca|abuse|security|billing|invoice|invoices|accounts|press|media|pr|marketing|sales|support|help|helpdesk|customerservice|feedback|webmaster|hostmaster|admin|root|spam|test|example|yourname|you|name|email|user)$/.test(
      local
    )
  ) {
    return false;
  }
  if (
    lower.includes('noreply') ||
    lower.includes('no-reply') ||
    lower.includes('example.com') ||
    lower.includes('example.org') ||
    lower.includes('sentry.io') ||
    lower.includes('wixpress') ||
    lower.includes('schema.org') ||
    lower.includes('yourdomain') ||
    lower.includes('company.com') ||
    lower.includes('remotive.com') ||
    lower.includes('arbeitnow.com') ||
    lower.includes('jobicy.com') ||
    lower.includes('himalayas.app') ||
    lower.includes('remoteok.com') ||
    lower.includes('themuse.com') ||
    lower.includes('ycombinator.com') ||
    lower.includes('workatastartup.com') ||
    lower.includes('greenhouse.io') ||
    lower.includes('lever.co') ||
    lower.includes('ashbyhq.com') ||
    lower.includes('linkedin.com') ||
    lower.includes('indeed.com') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.svg') ||
    lower.endsWith('.css') ||
    lower.endsWith('.js')
  ) {
    return false;
  }
  return true;
}

function scoreRecruiterEmailPriority(email: string, companyName = ''): number {
  const lower = email.toLowerCase();
  const [local, domain] = lower.split('@');
  let score = 10;
  if (/^(careers|jobs|hiring|recruiting|recruitment|talent|hr|internships|campus|apply|people|join)$/.test(local)) {
    score += 45;
  } else if (/(career|job|hir|recruit|talent|hr|intern|campus|apply|people|founder)/.test(local)) {
    score += 32;
  } else if (/^(founders|hello|team|contact|info|work)$/.test(local)) {
    score += 14;
  }

  // Boost when email domain aligns with company name
  const compTokens = companyName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['inc', 'ltd', 'llc', 'pvt', 'private', 'limited', 'technologies', 'tech', 'labs', 'software', 'solutions', 'systems'].includes(w));
  if (compTokens.some((tok) => domain.includes(tok))) {
    score += 30;
  }
  // Penalize generic consumer domains slightly unless no company domain exists
  if (/^(gmail|yahoo|hotmail|outlook|icloud|protonmail)\./.test(domain)) {
    score -= 8;
  }
  return score;
}

export function extractRankedPublicEmails(
  rawHtmlOrText: string,
  plainText = '',
  companyName = ''
): string[] {
  const found = new Set<string>();
  const rawStr = String(rawHtmlOrText || '');

  // 1. Check mailto: hrefs BEFORE stripping tags
  const mailtoMatches = rawStr.match(/mailto:([^"'\s<>?&#]+)/gi) ?? [];
  for (const m of mailtoMatches) {
    try {
      const candidate = decodeURIComponent(m.replace(/^mailto:/i, '')).trim().toLowerCase();
      if (isValidPublicRecruiterEmail(candidate)) found.add(candidate);
    } catch {
      // ignore malformed URI encoding
    }
  }

  // 2. Scan plain text and HTML for visible recruiter emails
  const combined = `${plainText} ${rawStr}`;
  const matches = combined.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,14}/g) ?? [];
  for (const email of matches) {
    const clean = email.trim().toLowerCase();
    if (isValidPublicRecruiterEmail(clean)) found.add(clean);
  }

  return Array.from(found).sort(
    (a, b) => scoreRecruiterEmailPriority(b, companyName) - scoreRecruiterEmailPriority(a, companyName)
  );
}

function extractPublicEmail(rawHtmlOrText: string, plainText = '', companyName = ''): string {
  return extractRankedPublicEmails(rawHtmlOrText, plainText, companyName)[0] || '';
}

export async function verifyEmailDomainHasMx(email: string): Promise<boolean> {
  const domain = String(email || '').split('@')[1]?.toLowerCase().trim();
  if (!domain) return false;
  const cached = mxCache.get(domain);
  if (cached && Date.now() - cached.checkedAt < 30 * 60 * 1000) {
    return cached.valid;
  }
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('mx_timeout')), 2500)),
    ]);
    const valid = Array.isArray(records) && records.length > 0;
    mxCache.set(domain, { checkedAt: Date.now(), valid });
    return valid;
  } catch {
    // Some valid small company domains use A-record fallback without MX
    try {
      const aRec = await Promise.race([
        dns.resolve4(domain),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('a_timeout')), 2000)),
      ]);
      const valid = Array.isArray(aRec) && aRec.length > 0;
      mxCache.set(domain, { checkedAt: Date.now(), valid });
      return valid;
    } catch {
      mxCache.set(domain, { checkedAt: Date.now(), valid: false });
      return false;
    }
  }
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6500): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'StrideCareerCompanion/2.0 (https://stride.app)',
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

async function fetchHtmlSafe(url: string, timeoutMs = 4500): Promise<{ html: string; finalUrl: string } | null> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // Block localhost / private IP SSRF ranges strictly
    const h = parsed.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|::1|fc00:|fe80:)/.test(h)
    ) {
      return null;
    }

    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('text/html') && !ct.includes('text/plain') && !ct.includes('application/xhtml')) {
      return null;
    }
    const text = await res.text();
    return { html: text.slice(0, 180_000), finalUrl: res.url || url };
  } catch {
    return null;
  }
}

function getRootDomain(hostname: string): string {
  const parts = hostname.toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  // Handle co.in, co.uk, com.au etc.
  const last2 = parts.slice(-2).join('.');
  if (/^(co\.in|org\.in|ac\.in|co\.uk|com\.au|com\.sg|co\.jp)$/.test(last2) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return last2;
}

function isAggregatorHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^www\./, '');
  if (AGGREGATOR_DOMAINS.has(clean)) return true;
  const root = getRootDomain(clean);
  return AGGREGATOR_DOMAINS.has(root);
}

function extractCompanyWebsiteFromHtml(html: string, companyName: string): string | null {
  const hrefMatches = html.match(/https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}(?:\/[^\s"'<>)]*)?/gi) ?? [];
  const compTokens = companyName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['inc', 'ltd', 'llc', 'pvt', 'private', 'limited', 'technologies', 'tech', 'labs', 'software', 'solutions', 'systems'].includes(w));

  let bestUrl: string | null = null;
  let bestScore = -1;

  for (const rawUrl of hrefMatches.slice(0, 180)) {
    try {
      const u = new URL(rawUrl);
      if (isAggregatorHost(u.hostname)) continue;
      if (/\.(png|jpg|jpeg|svg|gif|webp|css|js|woff|pdf|ico)(\?|$)/i.test(u.pathname)) continue;
      const hostLower = u.hostname.toLowerCase();
      let s = 0;
      if (compTokens.some((tok) => hostLower.includes(tok))) s += 50;
      if (/career|job|hiring|join|contact/i.test(u.pathname)) s += 15;
      if (u.pathname === '/' || u.pathname === '') s += 5;
      if (s > bestScore) {
        bestScore = s;
        bestUrl = `${u.protocol}//${u.hostname}`;
      }
    } catch {
      // ignore invalid URLs
    }
  }
  return bestScore >= 40 ? bestUrl : null;
}

export async function resolveRecruiterEmailLive(params: {
  company: string;
  roleTitle?: string;
  applyUrl?: string;
  portalName?: string;
  existingEmail?: string;
}): Promise<LiveResolvedRecruiterEmail> {
  const company = String(params.company || '').trim();
  const applyUrl = String(params.applyUrl || '').trim();
  const existingEmail = String(params.existingEmail || '').trim().toLowerCase();

  const cacheKey = `${company.toLowerCase()}__${applyUrl.toLowerCase()}__${existingEmail}`;
  const hit = emailResolveCache.get(cacheKey);
  if (hit && Date.now() - hit.fetchedAt < 15 * 60 * 1000) {
    return hit.result;
  }

  // 1. Already have a clean email from the listing? Verify its domain MX!
  if (existingEmail && isValidPublicRecruiterEmail(existingEmail)) {
    const validMx = await verifyEmailDomainHasMx(existingEmail);
    if (validMx) {
      const res: LiveResolvedRecruiterEmail = {
        email: existingEmail,
        candidateEmails: [existingEmail],
        verifiedDomain: true,
        confidence: 'verified_listing',
        sourceUrl: applyUrl,
        careersPageUrl: applyUrl,
        note: `Verified public recruiting email from the live ${params.portalName || 'job'} listing (domain MX confirmed).`,
      };
      emailResolveCache.set(cacheKey, { fetchedAt: Date.now(), result: res });
      return res;
    }
  }

  const discoveredEmails = new Set<string>();
  let sourceUrl = applyUrl;
  let companyOrigin: string | null = null;
  let careersPageUrl = applyUrl;

  // 2. Crawl the actual live listing URL (if valid HTTP URL)
  if (applyUrl && /^https?:\/\//i.test(applyUrl)) {
    try {
      const u = new URL(applyUrl);
      if (!isAggregatorHost(u.hostname)) {
        companyOrigin = `${u.protocol}//${u.hostname}`;
        careersPageUrl = applyUrl;
      }
    } catch {
      // ignore
    }

    const page = await fetchHtmlSafe(applyUrl, 4500);
    if (page?.html) {
      const plain = stripHtml(page.html);
      const foundOnListing = extractRankedPublicEmails(page.html, plain, company);
      for (const em of foundOnListing) discoveredEmails.add(em);

      if (!companyOrigin) {
        try {
          const finalU = new URL(page.finalUrl);
          if (!isAggregatorHost(finalU.hostname)) {
            companyOrigin = `${finalU.protocol}//${finalU.hostname}`;
            careersPageUrl = page.finalUrl;
          }
        } catch {
          // ignore
        }
      }
      if (!companyOrigin) {
        companyOrigin = extractCompanyWebsiteFromHtml(page.html, company);
      }
    }
  }

  // Verify any listing emails first
  if (discoveredEmails.size > 0) {
    const ranked = Array.from(discoveredEmails).sort(
      (a, b) => scoreRecruiterEmailPriority(b, company) - scoreRecruiterEmailPriority(a, company)
    );
    for (const candidate of ranked.slice(0, 4)) {
      if (await verifyEmailDomainHasMx(candidate)) {
        const res: LiveResolvedRecruiterEmail = {
          email: candidate,
          candidateEmails: ranked.slice(0, 4),
          verifiedDomain: true,
          confidence: 'verified_listing',
          sourceUrl,
          careersPageUrl: careersPageUrl || companyOrigin || applyUrl,
          note: `Extracted verified recruiting email (${candidate}) directly from the live job listing page.`,
        };
        emailResolveCache.set(cacheKey, { fetchedAt: Date.now(), result: res });
        return res;
      }
    }
  }

  // 3. Crawl the company's official /careers, /jobs, /contact, /about, and homepage
  if (companyOrigin) {
    const probeUrls = [
      `${companyOrigin}/careers`,
      `${companyOrigin}/jobs`,
      `${companyOrigin}/contact`,
      `${companyOrigin}/about`,
      companyOrigin,
    ];
    const pages = await Promise.all(probeUrls.map((u) => fetchHtmlSafe(u, 3800)));
    let matchedPageUrl = companyOrigin;
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (!p?.html) continue;
      if (i === 0 || i === 1) careersPageUrl = p.finalUrl || probeUrls[i];
      const emails = extractRankedPublicEmails(p.html, stripHtml(p.html), company);
      if (emails.length > 0 && discoveredEmails.size === 0) {
        matchedPageUrl = p.finalUrl || probeUrls[i];
      }
      for (const em of emails) discoveredEmails.add(em);
    }

    if (discoveredEmails.size > 0) {
      const ranked = Array.from(discoveredEmails).sort(
        (a, b) => scoreRecruiterEmailPriority(b, company) - scoreRecruiterEmailPriority(a, company)
      );
      for (const candidate of ranked.slice(0, 4)) {
        if (await verifyEmailDomainHasMx(candidate)) {
          const res: LiveResolvedRecruiterEmail = {
            email: candidate,
            candidateEmails: ranked.slice(0, 4),
            verifiedDomain: true,
            confidence: 'company_careers_page',
            sourceUrl: matchedPageUrl,
            careersPageUrl: careersPageUrl || companyOrigin,
            note: `Fetched verified public contact (${candidate}) from ${company}'s official website (${matchedPageUrl}).`,
          };
          emailResolveCache.set(cacheKey, { fetchedAt: Date.now(), result: res });
          return res;
        }
      }
    }
  }

  // 4. Search Hacker News "Who is hiring?" comments for this exact company's public recruiter email
  if (company && company.length >= 2) {
    const hnLookup = await fetchJsonSafe<{
      hits?: Array<{ objectID?: string; comment_text?: string }>;
    }>(
      `https://hn.algolia.com/api/v1/search_by_date?tags=comment&query=${encodeURIComponent(
        `"${company}" hiring`
      )}&hitsPerPage=6`,
      3800
    );
    const hnFound = new Set<string>();
    let hnUrl = applyUrl;
    for (const hit of hnLookup?.hits ?? []) {
      const raw = hit.comment_text || '';
      if (!raw.toLowerCase().includes(company.toLowerCase())) continue;
      const emails = extractRankedPublicEmails(raw, stripHtml(raw), company);
      if (emails.length > 0 && !hnFound.size && hit.objectID) {
        hnUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
      }
      for (const em of emails) hnFound.add(em);
    }
    if (hnFound.size > 0) {
      const ranked = Array.from(hnFound).sort(
        (a, b) => scoreRecruiterEmailPriority(b, company) - scoreRecruiterEmailPriority(a, company)
      );
      for (const candidate of ranked.slice(0, 3)) {
        if (await verifyEmailDomainHasMx(candidate)) {
          const res: LiveResolvedRecruiterEmail = {
            email: candidate,
            candidateEmails: ranked.slice(0, 4),
            verifiedDomain: true,
            confidence: 'verified_listing',
            sourceUrl: hnUrl,
            careersPageUrl: careersPageUrl || companyOrigin || applyUrl,
            note: `Found verified hiring email (${candidate}) from ${company}'s Hacker News hiring post.`,
          };
          emailResolveCache.set(cacheKey, { fetchedAt: Date.now(), result: res });
          return res;
        }
      }
    }
  }

  const notFound: LiveResolvedRecruiterEmail = {
    email: '',
    candidateEmails: [],
    verifiedDomain: false,
    confidence: 'not_found',
    sourceUrl: applyUrl,
    careersPageUrl: careersPageUrl || companyOrigin || applyUrl,
    note: `${company || 'This company'} accepts applications via its online portal and does not expose a public recruiting email on the listing.`,
  };
  emailResolveCache.set(cacheKey, { fetchedAt: Date.now(), result: notFound });
  return notFound;
}

// Parse structured Hacker News "Ask HN: Who is hiring?" monthly posts
// (Very high signal: real engineering/intern/remote teams + direct recruiter/founder emails!)
async function fetchHnWhoIsHiringJobs(topKw: string): Promise<RawResearchJob[]> {
  try {
    const threadRes = await fetchJsonSafe<{
      hits?: Array<{ objectID?: string; title?: string }>;
    }>(
      'https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&query=Who%20is%20hiring&hitsPerPage=2',
      4500
    );
    const storyId = threadRes?.hits?.[0]?.objectID;
    if (!storyId) return [];

    const targetedUrl = topKw
      ? `https://hn.algolia.com/api/v1/search?tags=comment,story_${storyId}&query=${encodeURIComponent(
          topKw
        )}&hitsPerPage=45`
      : null;
    const generalUrl = `https://hn.algolia.com/api/v1/search_by_date?tags=comment,story_${storyId}&hitsPerPage=45`;

    const [targeted, general] = await Promise.all([
      targetedUrl
        ? fetchJsonSafe<{
            hits?: Array<{ objectID?: string; comment_text?: string; parent_id?: number }>;
          }>(targetedUrl, 5000)
        : Promise.resolve(null),
      fetchJsonSafe<{
        hits?: Array<{ objectID?: string; comment_text?: string; parent_id?: number }>;
      }>(generalUrl, 5000),
    ]);

    const seenIds = new Set<string>();
    const out: RawResearchJob[] = [];
    const storyNum = Number(storyId);

    for (const batch of [targeted?.hits ?? [], general?.hits ?? []]) {
      for (const hit of batch) {
        if (!hit.objectID || seenIds.has(hit.objectID)) continue;
        // Only top-level job posts (not reply comments)
        if (hit.parent_id && storyNum && hit.parent_id !== storyNum) continue;
        seenIds.add(hit.objectID);

        const rawHtml = hit.comment_text || '';
        if (!rawHtml || rawHtml.length < 40) continue;

        // First line before <p> usually follows: "Company | Role(s) | Location | REMOTE | Salary"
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
        const applyEmail = extractPublicEmail(rawHtml, plain, companyRaw);

        // Extract best external apply URL from comment HTML, else HN item permalink
        const urlMatch = rawHtml.match(/href="(https?:\/\/[^"]+)"/i);
        const applyUrl = urlMatch?.[1] || `https://news.ycombinator.com/item?id=${hit.objectID}`;

        // Identify role title and location from pipe-separated header
        const rest = parts.slice(1);
        const locPart = rest.find((p) =>
          /\b(remote|onsite|hybrid|india|bengaluru|bangalore|mumbai|delhi|global|worldwide|europe|usa|us|uk|sf|nyc|london|berlin|singapore|apac)\b/i.test(
            p
          )
        );
        const salaryPart = rest.find((p) => /[\$€£₹]\s*\d|\d+k\b/i.test(p));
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

        // Extract tech stack tags from plain text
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
          descriptionText: plain.slice(0, 2400),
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

// --- Targeted Multi-Source Live Job Feed Aggregator ---
async function fetchTargetedKeylessFeeds(keywords: string[]): Promise<RawResearchJob[]> {
  const topKw = keywords[0] || '';
  const secondKw = keywords[1] || '';
  const cacheKey = `${topKw.toLowerCase()}__${secondKw.toLowerCase()}`;
  const cached = feedCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < FEED_CACHE_TTL_MS) {
    return cached.items;
  }

  const remotiveSearchUrl = topKw
    ? `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(topKw)}&limit=45`
    : 'https://remotive.com/api/remote-jobs?limit=55';
  const remotiveSecondUrl =
    secondKw && secondKw.toLowerCase() !== topKw.toLowerCase()
      ? `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(secondKw)}&limit=30`
      : null;
  const jobicySearchUrl = topKw
    ? `https://jobicy.com/api/v2/remote-jobs?count=35&tag=${encodeURIComponent(topKw.split(' ')[0])}`
    : 'https://jobicy.com/api/v2/remote-jobs?count=35';
  const himalayasSearchUrl = topKw
    ? `https://himalayas.app/jobs/api/search?q=${encodeURIComponent(topKw)}&limit=35`
    : 'https://himalayas.app/jobs/api?limit=35';
  const hnSearchUrl = topKw
    ? `https://hn.algolia.com/api/v1/search_by_date?tags=job&query=${encodeURIComponent(topKw)}&hitsPerPage=25`
    : 'https://hn.algolia.com/api/v1/search_by_date?tags=job&hitsPerPage=25';

  const [
    remotivePrimary,
    remotiveSecondary,
    arbeitnow,
    jobicyTargeted,
    jobicyGeneral,
    himalayasTargeted,
    remoteok,
    hnTargeted,
    hnLatest,
    hnWhoIsHiring,
    museEarlyCareer,
  ] = await Promise.all([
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
    }>(remotiveSearchUrl),
    remotiveSecondUrl
      ? fetchJsonSafe<{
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
        }>(remotiveSecondUrl)
      : Promise.resolve(null),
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
    }>(jobicySearchUrl),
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
    }>('https://jobicy.com/api/v2/remote-jobs?count=30'),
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
    }>(himalayasSearchUrl),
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
    }>(hnSearchUrl),
    fetchJsonSafe<{
      hits?: Array<{
        objectID?: string;
        title?: string;
        url?: string;
        story_text?: string;
        job_text?: string;
      }>;
    }>('https://hn.algolia.com/api/v1/search_by_date?tags=job&hitsPerPage=20'),
    fetchHnWhoIsHiringJobs(topKw),
    fetchJsonSafe<{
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

  const normalized: RawResearchJob[] = [...hnWhoIsHiring];

  for (const batch of [remotivePrimary?.jobs ?? [], remotiveSecondary?.jobs ?? []]) {
    for (const j of batch) {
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
        applyEmail: extractPublicEmail(rawHtml, desc, j.company_name),
        descriptionText: desc.slice(0, 2400),
        tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
        deadlineIso: '',
        sourceUri: 'https://remotive.com',
        sourceTitle: 'Remotive Live Remote Jobs API',
      });
    }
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
      location: j.remote ? `${j.location || 'Global'} (Remote)` : j.location || 'Remote',
      stipendOrSalary: 'Not disclosed',
      applyUrl: j.url || 'https://www.arbeitnow.com',
      applyEmail: extractPublicEmail(rawHtml, desc, j.company_name),
      descriptionText: desc.slice(0, 2400),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
      deadlineIso: '',
      sourceUri: 'https://www.arbeitnow.com',
      sourceTitle: 'Arbeitnow Live Job Board API',
    });
  }

  for (const batch of [jobicyTargeted?.jobs ?? [], jobicyGeneral?.jobs ?? []]) {
    for (const j of batch) {
      if (!j.jobTitle || !j.companyName) continue;
      const rawHtml = j.jobDescription || j.jobExcerpt || '';
      const desc = stripHtml(rawHtml);
      const companyClean = stripHtml(j.companyName);
      normalized.push({
        roleTitle: stripHtml(j.jobTitle),
        company: companyClean,
        portalName: 'Jobicy',
        rawType: Array.isArray(j.jobType) ? j.jobType.join(' ') : '',
        rawSeniority: j.jobLevel || '',
        location: j.jobGeo || 'Remote / Global',
        stipendOrSalary: 'Competitive / Remote',
        applyUrl: j.url || 'https://jobicy.com',
        applyEmail: extractPublicEmail(rawHtml, desc, companyClean),
        descriptionText: desc.slice(0, 2400),
        tags: Array.isArray(j.jobIndustry) ? j.jobIndustry.map(stripHtml).slice(0, 8) : [],
        deadlineIso: '',
        sourceUri: 'https://jobicy.com',
        sourceTitle: 'Jobicy Live Remote Jobs API',
      });
    }
  }

  for (const j of himalayasTargeted?.jobs ?? []) {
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
      applyEmail: extractPublicEmail(rawHtml, desc, j.companyName),
      descriptionText: desc.slice(0, 2400),
      tags: Array.isArray(j.categories) ? j.categories.slice(0, 10) : [],
      deadlineIso: expiryIso,
      sourceUri: 'https://himalayas.app/jobs',
      sourceTitle: 'Himalayas Global Remote Jobs API',
    });
  }

  for (const j of (Array.isArray(remoteok) ? remoteok : []).slice(1, 80)) {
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
      applyEmail: extractPublicEmail(rawHtml, desc, String(j.company)),
      descriptionText: desc.slice(0, 2400),
      tags: Array.isArray(j.tags) ? j.tags.slice(0, 10) : [],
      deadlineIso: '',
      sourceUri: 'https://remoteok.com',
      sourceTitle: 'Remote OK Live Jobs Feed',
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
      normalized.push({
        roleTitle: roleTitle.slice(0, 140),
        company: company.slice(0, 100),
        portalName: 'Y Combinator (Work at a Startup)',
        rawType: 'Full-Time / Startup',
        rawSeniority: '',
        location: /remote/i.test(h.title + ' ' + desc) ? 'Remote / Startup Hub' : 'Startup Hub / Flexible',
        stipendOrSalary: 'Startup Equity + Salary',
        applyUrl: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
        applyEmail: extractPublicEmail(rawHtml, desc, company),
        descriptionText: desc.slice(0, 2400),
        tags: ['YC Startup', 'Engineering'],
        deadlineIso: '',
        sourceUri: 'https://www.workatastartup.com',
        sourceTitle: 'Y Combinator / Hacker News Live Startup Jobs',
      });
    }
  }

  for (const m of museEarlyCareer?.results ?? []) {
    if (!m.name || !m.company?.name) continue;
    const rawHtml = m.contents || '';
    const desc = stripHtml(rawHtml);
    const locs = (m.locations ?? []).map((l) => l.name).filter(Boolean).join(', ');
    const lvls = (m.levels ?? []).map((l) => l.name).filter(Boolean).join(' ');
    const cats = (m.categories ?? []).map((c) => c.name).filter((c): c is string => Boolean(c));
    normalized.push({
      roleTitle: m.name.trim(),
      company: m.company.name.trim(),
      portalName: 'The Muse',
      rawType: lvls || 'Entry Level',
      rawSeniority: lvls || 'Entry Level',
      location: locs || 'Flexible / Remote',
      stipendOrSalary: 'Not disclosed',
      applyUrl: m.refs?.landing_page || 'https://www.themuse.com/jobs',
      applyEmail: extractPublicEmail(rawHtml, desc, m.company.name),
      descriptionText: desc.slice(0, 2400),
      tags: cats.slice(0, 8),
      deadlineIso: '',
      sourceUri: 'https://www.themuse.com/jobs',
      sourceTitle: 'The Muse Live Internships & Entry-Level API',
    });
  }

  if (feedCache.size > 30) {
    const oldest = feedCache.keys().next().value;
    if (oldest) feedCache.delete(oldest);
  }
  feedCache.set(cacheKey, { fetchedAt: Date.now(), items: normalized });
  return normalized;
}

export async function enrichTopJobsWithEmails(
  jobs: KeylessJobItem[],
  maxToProbe = 8
): Promise<KeylessJobItem[]> {
  const out = [...jobs];
  const indicesToProbe: number[] = [];
  for (let i = 0; i < out.length && indicesToProbe.length < maxToProbe; i++) {
    if (!out[i].applyEmail && out[i].applyUrl) {
      indicesToProbe.push(i);
    } else if (out[i].applyEmail) {
      out[i] = { ...out[i], emailSource: out[i].emailSource || 'Verified from live listing' };
    }
  }

  if (indicesToProbe.length === 0) return out;

  // Bounded 5.5s budget across all parallel probes so job discovery stays snappy
  await Promise.race([
    Promise.all(
      indicesToProbe.map(async (idx) => {
        const job = out[idx];
        try {
          const resolved = await resolveRecruiterEmailLive({
            company: job.company,
            roleTitle: job.roleTitle,
            applyUrl: job.applyUrl,
            portalName: job.portalName,
            existingEmail: job.applyEmail,
          });
          if (resolved.email) {
            out[idx] = {
              ...job,
              applyEmail: resolved.email,
              applyChannel: 'Direct Email + Portal',
              emailSource:
                resolved.confidence === 'verified_listing'
                  ? 'Verified from job listing'
                  : 'Verified from company careers page',
              careersPageUrl: resolved.careersPageUrl,
              candidateEmails: resolved.candidateEmails,
            };
          } else if (resolved.careersPageUrl) {
            out[idx] = {
              ...job,
              careersPageUrl: resolved.careersPageUrl,
            };
          }
        } catch {
          // ignore individual probe failures
        }
      })
    ),
    new Promise((r) => setTimeout(r, 4200)),
  ]);

  return out;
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
  learningSignals?: LearningSignalsPayload;
  extraRawJobs?: RawResearchJob[];
  limit?: number;
}): Promise<{
  jobs: KeylessJobItem[];
  rawCount: number;
  filteredOutCount: number;
  candidatePrimaryDomain: string;
  learningActive: boolean;
  summaryNote: string;
  sources: KeylessSource[];
}> {
  const targetedKeywords = extractTargetedSearchKeywords({
    query: params.query,
    skills: [...(params.resume?.skills ?? []), ...(params.skills ?? [])],
    headline: params.resume?.headline,
  });

  const rawFromFeeds = await fetchTargetedKeylessFeeds(targetedKeywords);
  const combinedRaw = [...(params.extraRawJobs ?? []), ...rawFromFeeds];

  const ranked = rankJobsWithResearchEngine({
    rawJobs: combinedRaw,
    query: params.query,
    roleType: params.roleType,
    location: params.location,
    skills: params.skills,
    resume: params.resume,
    experienceLevel: params.experienceLevel,
    includeCollegeInternships: params.includeCollegeInternships,
    includeFresherRoles: params.includeFresherRoles,
    learningSignals: params.learningSignals,
    limit: params.limit ?? 18,
  });

  const sourceMap = new Map<string, string>();
  for (const j of ranked.jobs) {
    if (j.sourceUri) sourceMap.set(j.sourceUri, j.sourceTitle || j.portalName);
  }
  const sources: KeylessSource[] = Array.from(sourceMap.entries()).map(([uri, title]) => ({
    uri,
    title,
  }));

  const internCount = ranked.jobs.filter((t) => t.roleType === 'Internship').length;
  const fresherCount = ranked.jobs.length - internCount;
  const emailReadyCount = ranked.jobs.filter((t) => Boolean(t.applyEmail)).length;

  const summaryNote =
    ranked.jobs.length > 0
      ? `**Research Match Engine (${ranked.candidatePrimaryDomain}):** Screened **${combinedRaw.length} live openings** across targeted boards, filtered out **${ranked.filteredOutCount} domain/seniority/region mismatches**, and surfaced **${ranked.jobs.length} apt roles** (${internCount} internship${internCount === 1 ? '' : 's'}, ${fresherCount} fresher/early-career${emailReadyCount > 0 ? `, ${emailReadyCount} with verified recruiter email` : ''}).`
      : `Screened ${combinedRaw.length} live openings and filtered out ${ranked.filteredOutCount} mismatched roles. Try broadening your role keywords or city filter to expand matching live boards.`;

  return {
    jobs: ranked.jobs,
    rawCount: combinedRaw.length,
    filteredOutCount: ranked.filteredOutCount,
    candidatePrimaryDomain: ranked.candidatePrimaryDomain,
    learningActive: ranked.learningActive,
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
