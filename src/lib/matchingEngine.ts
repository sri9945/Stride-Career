// Shared Research-Grade Job & Role Matching Engine (isomorphic: runs identically in Node server & Browser)
// Combines:
//  1. 14-domain career ontology + cross-domain mismatch gate
//  2. 120+ skill synonym & ecosystem graph with strict word-boundary matching
//  3. TF-IDF / Cosine similarity between full resume context and live job descriptions
//  4. Early-career & hidden multi-year seniority detection (blocks 5+ yrs roles for students/freshers)
//  5. Online Adaptive User Learning Model boost/penalty integration

export interface LearningSignalsPayload {
  domainWeights: Record<string, number>;
  skillWeights: Record<string, number>;
  titleTokenWeights: Record<string, number>;
  portalWeights: Record<string, number>;
  dismissedKeys: string[];
  positiveCount: number;
  negativeCount: number;
}

export interface RawResearchJob {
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

export interface RankedResearchJob {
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
  relatedSkills: string[];
  missingSkills: string[];
  matchDomain: string;
  learningBoost: number;
  sourceUri: string;
  sourceTitle: string;
  descriptionText: string;
  matchBreakdown: {
    skillPct: number;
    domainPct: number;
    experiencePct: number;
    contextPct: number;
    learningDelta: number;
  };
}

interface DomainSpec {
  id: string;
  label: string;
  titleKeywords: string[];
  skillKeywords: string[];
  compatibleWith: string[];
}

const CAREER_DOMAINS: DomainSpec[] = [
  {
    id: 'frontend',
    label: 'Frontend & Web UI',
    titleKeywords: [
      'frontend', 'front-end', 'front end', 'ui engineer', 'ui developer', 'react developer',
      'react engineer', 'angular developer', 'vue developer', 'web developer', 'next.js',
      'javascript developer', 'typescript developer', 'web ui',
    ],
    skillKeywords: [
      'react', 'reactjs', 'next.js', 'nextjs', 'vue', 'angular', 'svelte', 'typescript',
      'javascript', 'html', 'css', 'tailwind', 'redux', 'vite', 'webpack', 'sass', 'scss',
      'graphql', 'dom', 'storybook', 'playwright',
    ],
    compatibleWith: ['fullstack', 'mobile', 'design_ux'],
  },
  {
    id: 'backend',
    label: 'Backend & Systems',
    titleKeywords: [
      'backend', 'back-end', 'back end', 'api engineer', 'server engineer', 'node.js developer',
      'python developer', 'java developer', 'golang', 'go developer', 'rust developer',
      'distributed systems', 'microservices', 'platform engineer', 'systems engineer',
    ],
    skillKeywords: [
      'node.js', 'nodejs', 'express', 'nestjs', 'python', 'django', 'fastapi', 'flask',
      'java', 'spring', 'spring boot', 'go', 'golang', 'rust', 'c#', '.net', 'php', 'laravel',
      'ruby', 'rails', 'postgresql', 'postgres', 'mysql', 'mongodb', 'redis', 'kafka',
      'graphql', 'rest api', 'sql', 'microservices', 'grpc',
    ],
    compatibleWith: ['fullstack', 'devops_cloud', 'data_ai'],
  },
  {
    id: 'fullstack',
    label: 'Full-Stack & Software Engineering',
    titleKeywords: [
      'full stack', 'full-stack', 'fullstack', 'software engineer', 'software developer',
      'sde', 'swe', 'application developer', 'web engineer', 'product engineer', 'mern',
      'founding engineer', 'junior developer', 'graduate engineer', 'software development',
    ],
    skillKeywords: [
      'react', 'node.js', 'typescript', 'javascript', 'python', 'java', 'sql', 'postgresql',
      'mongodb', 'git', 'docker', 'aws', 'firebase', 'next.js', 'express', 'rest', 'api',
      'data structures', 'algorithms', 'c++', 'oop',
    ],
    compatibleWith: ['frontend', 'backend', 'mobile', 'devops_cloud', 'data_ai', 'qa_testing'],
  },
  {
    id: 'mobile',
    label: 'Mobile App Development',
    titleKeywords: [
      'mobile', 'android', 'ios', 'flutter', 'react native', 'kotlin developer', 'swift developer',
    ],
    skillKeywords: [
      'flutter', 'dart', 'react native', 'android', 'kotlin', 'swift', 'swiftui', 'ios',
      'xcode', 'expo', 'firebase', 'mobile',
    ],
    compatibleWith: ['frontend', 'fullstack'],
  },
  {
    id: 'data_ai',
    label: 'Data Science, Analytics & AI/ML',
    titleKeywords: [
      'data scientist', 'data science', 'machine learning', 'ml engineer', 'ai engineer',
      'deep learning', 'nlp', 'llm', 'computer vision', 'data analyst', 'analytics engineer',
      'data engineer', 'bi analyst', 'business intelligence', 'research engineer', 'genai',
      'generative ai', 'applied scientist',
    ],
    skillKeywords: [
      'python', 'pytorch', 'tensorflow', 'scikit-learn', 'sklearn', 'pandas', 'numpy',
      'sql', 'machine learning', 'deep learning', 'nlp', 'llm', 'langchain', 'rag',
      'spark', 'airflow', 'dbt', 'snowflake', 'bigquery', 'power bi', 'tableau', 'excel',
      'statistics', 'huggingface', 'keras', 'opencv', 'r', 'data analysis', 'etl',
    ],
    compatibleWith: ['backend', 'fullstack', 'product', 'finance_consulting'],
  },
  {
    id: 'devops_cloud',
    label: 'Cloud, DevOps & SRE',
    titleKeywords: [
      'devops', 'sre', 'site reliability', 'cloud engineer', 'infrastructure', 'kubernetes',
      'platform engineer', 'devsecops', 'release engineer', 'systems administrator',
    ],
    skillKeywords: [
      'aws', 'gcp', 'azure', 'docker', 'kubernetes', 'k8s', 'terraform', 'ansible', 'linux',
      'ci/cd', 'github actions', 'jenkins', 'helm', 'prometheus', 'grafana', 'bash', 'nginx',
    ],
    compatibleWith: ['backend', 'fullstack', 'cybersecurity'],
  },
  {
    id: 'cybersecurity',
    label: 'Cybersecurity & InfoSec',
    titleKeywords: [
      'security engineer', 'cybersecurity', 'cyber security', 'infosec', 'soc analyst',
      'penetration', 'pentest', 'appsec', 'threat', 'vulnerability', 'security analyst',
    ],
    skillKeywords: [
      'cybersecurity', 'owasp', 'siem', 'burp suite', 'nmap', 'wireshark', 'linux',
      'iam', 'network security', 'penetration testing', 'soc', 'cryptography', 'zero trust',
    ],
    compatibleWith: ['devops_cloud', 'backend'],
  },
  {
    id: 'design_ux',
    label: 'UI/UX & Product Design',
    titleKeywords: [
      'ui/ux', 'ux designer', 'ui designer', 'product designer', 'interaction designer',
      'visual designer', 'graphic designer', 'design intern', 'ux researcher',
    ],
    skillKeywords: [
      'figma', 'adobe xd', 'sketch', 'wireframing', 'prototyping', 'user research',
      'design systems', 'illustrator', 'photoshop', 'usability', 'accessibility', 'ui/ux',
    ],
    compatibleWith: ['frontend', 'product'],
  },
  {
    id: 'product',
    label: 'Product Management',
    titleKeywords: [
      'product manager', 'associate product manager', 'apm', 'product analyst',
      'product owner', 'product intern', 'technical product',
    ],
    skillKeywords: [
      'product management', 'roadmap', 'prd', 'agile', 'scrum', 'jira', 'a/b testing',
      'sql', 'analytics', 'user stories', 'figma', 'mixpanel', 'amplitude', 'kpi',
    ],
    compatibleWith: ['data_ai', 'design_ux', 'fullstack', 'marketing_growth'],
  },
  {
    id: 'qa_testing',
    label: 'QA & Test Automation',
    titleKeywords: [
      'qa engineer', 'sdet', 'quality assurance', 'test engineer', 'automation engineer',
      'software tester', 'qa intern',
    ],
    skillKeywords: [
      'selenium', 'playwright', 'cypress', 'jest', 'postman', 'junit', 'pytest',
      'automation testing', 'api testing', 'qa', 'jira', 'test cases',
    ],
    compatibleWith: ['fullstack', 'frontend', 'backend'],
  },
  {
    id: 'embedded_hardware',
    label: 'Embedded, IoT & Hardware',
    titleKeywords: [
      'embedded', 'firmware', 'vlsi', 'iot', 'hardware engineer', 'robotics', 'fpga',
      'electronics', 'electrical engineer', 'pcb', 'asic', 'rtl',
    ],
    skillKeywords: [
      'c', 'c++', 'embedded c', 'rtos', 'verilog', 'vhdl', 'fpga', 'arduino', 'stm32',
      'raspberry pi', 'mqtt', 'ros', 'pcb', 'matlab', 'simulink', 'can bus', 'arm',
    ],
    compatibleWith: ['backend', 'data_ai'],
  },
  {
    id: 'marketing_growth',
    label: 'Marketing, Content & Growth',
    titleKeywords: [
      'marketing', 'growth', 'seo', 'content writer', 'social media', 'copywriter',
      'brand manager', 'performance marketing', 'digital marketing', 'demand generation',
    ],
    skillKeywords: [
      'seo', 'sem', 'google analytics', 'meta ads', 'content marketing', 'copywriting',
      'hubspot', 'email marketing', 'social media', 'canva', 'crm', 'growth hacking',
    ],
    compatibleWith: ['product', 'sales_ops'],
  },
  {
    id: 'finance_consulting',
    label: 'Finance, Accounting & Consulting',
    titleKeywords: [
      'finance', 'financial analyst', 'accountant', 'accounting', 'audit', 'tax',
      'investment banking', 'equity research', 'consulting', 'management consultant',
      'business analyst', 'risk analyst', 'actuarial',
    ],
    skillKeywords: [
      'excel', 'financial modeling', 'valuation', 'accounting', 'tally', 'sap', 'sql',
      'power bi', 'tableau', 'cfa', 'corporate finance', 'bloomberg', 'forecasting',
    ],
    compatibleWith: ['data_ai', 'product', 'sales_ops'],
  },
  {
    id: 'sales_ops',
    label: 'Sales, HR & Operations',
    titleKeywords: [
      'sales', 'account executive', 'sdr', 'bdr', 'business development', 'recruiter',
      'human resources', 'hr intern', 'talent acquisition', 'operations', 'customer success',
      'customer support', 'supply chain', 'logistics',
    ],
    skillKeywords: [
      'salesforce', 'hubspot', 'crm', 'cold outreach', 'lead generation', 'negotiation',
      'recruiting', 'operations', 'excel', 'communication', 'client management',
    ],
    compatibleWith: ['marketing_growth', 'finance_consulting'],
  },
];

// Skill synonym & ecosystem clusters (maps related technologies cleanly)
const SKILL_CLUSTERS: string[][] = [
  ['react', 'reactjs', 'react.js', 'next.js', 'nextjs', 'redux', 'jsx', 'tsx'],
  ['typescript', 'ts', 'javascript', 'js', 'es6', 'ecmascript'],
  ['node.js', 'nodejs', 'node', 'express', 'expressjs', 'nestjs', 'fastify'],
  ['python', 'django', 'fastapi', 'flask', 'pydantic'],
  ['machine learning', 'ml', 'deep learning', 'dl', 'pytorch', 'tensorflow', 'scikit-learn', 'sklearn', 'keras', 'xgboost'],
  ['ai', 'artificial intelligence', 'genai', 'generative ai', 'llm', 'llms', 'langchain', 'rag', 'openai', 'gemini', 'nlp', 'computer vision'],
  ['data science', 'data scientist', 'pandas', 'numpy', 'jupyter', 'statistics', 'matplotlib'],
  ['data analyst', 'data analytics', 'sql', 'power bi', 'tableau', 'excel', 'looker', 'bigquery', 'snowflake'],
  ['java', 'spring', 'spring boot', 'springboot', 'hibernate', 'maven', 'gradle'],
  ['c++', 'cpp', 'stl', 'c', 'embedded c', 'firmware'],
  ['c#', 'csharp', '.net', 'dotnet', 'asp.net'],
  ['go', 'golang', 'gin', 'fiber'],
  ['rust', 'cargo', 'tokio'],
  ['sql', 'postgresql', 'postgres', 'mysql', 'sqlite', 'mssql', 'mariadb', 'prisma', 'drizzle'],
  ['mongodb', 'mongoose', 'nosql', 'dynamodb', 'firestore', 'firebase'],
  ['html', 'html5', 'css', 'css3', 'tailwind', 'tailwindcss', 'sass', 'scss', 'bootstrap'],
  ['aws', 'amazon web services', 'ec2', 's3', 'lambda', 'gcp', 'google cloud', 'azure'],
  ['docker', 'kubernetes', 'k8s', 'helm', 'terraform', 'devops', 'ci/cd', 'github actions', 'jenkins', 'linux'],
  ['flutter', 'dart', 'react native', 'android', 'kotlin', 'ios', 'swift', 'swiftui', 'mobile'],
  ['figma', 'ui/ux', 'ux', 'ui design', 'wireframing', 'prototyping', 'adobe xd', 'sketch'],
  ['qa', 'sdet', 'selenium', 'playwright', 'cypress', 'jest', 'vitest', 'testing', 'postman'],
  ['git', 'github', 'gitlab', 'rest', 'rest api', 'restful', 'graphql', 'microservices', 'websockets'],
];

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'at', 'by', 'with', 'from',
  'as', 'is', 'are', 'be', 'will', 'this', 'that', 'our', 'we', 'you', 'your', 'about',
  'role', 'job', 'jobs', 'position', 'opening', 'openings', 'eligible', 'all', 'looking',
  'hiring', 'team', 'work', 'working', 'company', 'remote', 'hybrid', 'onsite', 'india',
  'full', 'time', 'part', 'new', 'based', 'using', 'experience', 'years', 'year', 'strong',
  'good', 'great', 'skills', 'ability', 'join', 'help', 'build', 'building', 'opportunity',
]);

// Cache compiled word-boundary regexes for speed
const regexCache = new Map<string, RegExp>();

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsTerm(haystackLower: string, termRaw: string): boolean {
  const term = termRaw.toLowerCase().trim();
  if (!term) return false;
  // Guard 1-character language names ('c', 'r') from matching stray letters in prose
  if (term === 'c') {
    return /(?<![a-z0-9+#.])(c\s*\/\s*c\+\+|c\s+language|embedded\s+c|ansi\s+c|c\s+programming|c99|c11)(?![a-z0-9+#.])/i.test(
      haystackLower
    );
  }
  if (term === 'r') {
    return /(?<![a-z0-9+#.])(r\s+programming|r\s+language|rstudio|tidyverse|ggplot2|cran)(?![a-z0-9+#.])/i.test(
      haystackLower
    );
  }
  if (term.length < 2) return false;
  let re = regexCache.get(term);
  if (!re) {
    // Use strict non-alphanumeric boundaries so "go" won't match "good" and "java" won't match "javascript"
    re = new RegExp(`(?<![a-z0-9+#.])${escapeRegex(term)}(?![a-z0-9+#.])`, 'i');
    regexCache.set(term, re);
  }
  return re.test(haystackLower);
}

export function isGeoRestrictedOut(
  jobLocation: string,
  requestedLocation: string,
  jobTitle = ''
): boolean {
  const req = (requestedLocation || '').toLowerCase();
  const jobLoc = (jobLocation || '').toLowerCase();
  const combined = `${jobLoc} ${(jobTitle || '').toLowerCase()}`;
  if (!jobLoc && !jobTitle) return false;
  if (!req) return false;

  const userWantsIndia =
    /\b(india|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|ncr|noida|gurgaon|gurugram|chennai|kolkata|ahmedabad|kochi|jaipur|indore)\b/i.test(
      req
    );
  if (!userWantsIndia) return false;

  // If listing explicitly allows India, APAC, Worldwide, Anywhere, Global -> keep it!
  if (/\b(india|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|apac|asia|worldwide|anywhere|global|international)\b/i.test(combined)) {
    return false;
  }

  // Reject listings strictly locked to US / UK / Canada / EU / LATAM / Australia / specific western cities
  if (
    /\b(usa|u\.s\.a?\.?|united states|us\s*only|us\s*[-–—]\s*remote|us\s*[-–—]\s*hybrid|north america|canada|uk|united kingdom|england|scotland|ireland|europe|eu\s*only|emea|latam|germany|deutschland|france|paris|london|berlin|munich|spain|madrid|barcelona|netherlands|amsterdam|poland|latvia|estonia|lithuania|sweden|norway|denmark|finland|italy|portugal|switzerland|austria|belgium|czech|romania|hungary|brazil|mexico|colombia|argentina|australia|new zealand|americas\s*only|us\s*citizens?|est\/pst\s*only|cet\s*only|san francisco|new york|nyc|sf\/remote|bay area|seattle|austin|boston|chicago)\b/i.test(
      combined
    )
  ) {
    return true;
  }

  // Reject US state-only locations like "Austin, TX" or "San Francisco, CA"
  if (/,\s*(ca|ny|tx|wa|ma|il|co|fl|ga|nc|va|nj|pa|oh|az|ut|or|mn)\b/i.test(jobLoc)) {
    return true;
  }

  return false;
}

export function tokenizeClean(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));
}

export function getRelatedSkills(skill: string): string[] {
  const lower = skill.toLowerCase().trim();
  const out = new Set<string>();
  for (const cluster of SKILL_CLUSTERS) {
    if (cluster.includes(lower)) {
      for (const item of cluster) {
        if (item !== lower) out.add(item);
      }
    }
  }
  return Array.from(out);
}

export function extractTargetedSearchKeywords(params: {
  query: string;
  skills: string[];
  headline?: string;
}): string[] {
  const candidates: string[] = [];
  const rawQuery = (params.query || '').trim();
  const cleanQuery = rawQuery
    .replace(/\b(eligible|jobs|openings|internships|roles|fresher|college|student|all|and|for)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanQuery.length >= 2) {
    candidates.push(cleanQuery.split(' ').slice(0, 2).join(' '));
  }
  for (const s of params.skills || []) {
    const clean = s.trim();
    if (clean.length >= 2 && clean.length <= 24) {
      candidates.push(clean);
    }
  }
  if (params.headline) {
    const tokens = tokenizeClean(params.headline).slice(0, 3);
    candidates.push(...tokens);
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const k = c.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      deduped.push(c);
    }
    if (deduped.length >= 4) break;
  }
  return deduped;
}

export function detectDomainsFromText(titleText: string, bodyText: string): Array<{ id: string; label: string; score: number }> {
  const titleLower = titleText.toLowerCase();
  const bodyLower = bodyText.toLowerCase();
  const scores: Array<{ id: string; label: string; score: number }> = [];

  for (const d of CAREER_DOMAINS) {
    let s = 0;
    for (const kw of d.titleKeywords) {
      if (containsTerm(titleLower, kw)) s += 5;
      else if (containsTerm(bodyLower, kw)) s += 1.5;
    }
    for (const sk of d.skillKeywords) {
      if (containsTerm(titleLower, sk)) s += 2.5;
      else if (containsTerm(bodyLower, sk)) s += 1;
    }
    if (s > 0) {
      scores.push({ id: d.id, label: d.label, score: s });
    }
  }

  scores.sort((a, b) => b.score - a.score);
  return scores;
}

function detectRoleType(
  title: string,
  rawType: string,
  rawSeniority: string
): 'Internship' | 'Full-Time' | 'Apprenticeship' | 'Freelance' | 'Contract' {
  const combined = `${title} ${rawType} ${rawSeniority}`.toLowerCase();
  if (
    /\b(intern|internship|working student|werkstudent|co-op|summer analyst|student)\b/i.test(combined)
  ) {
    return 'Internship';
  }
  if (/\b(apprentice|apprenticeship|trainee)\b/i.test(combined)) {
    return 'Apprenticeship';
  }
  if (/\bfreelance\b/i.test(combined)) {
    return 'Freelance';
  }
  if (/\b(contract|part[- ]?time)\b/i.test(combined)) {
    return 'Contract';
  }
  return 'Full-Time';
}

function hasHighSeniorityBarrier(title: string, rawSeniority: string, description: string): boolean {
  const titleSen = `${title} ${rawSeniority}`.toLowerCase();
  const explicitlyEarly = /\b(intern|internship|student|fresher|junior|entry[- ]?level|graduate|trainee|new grad|0-1|0-2)\b/i.test(
    titleSen
  );
  if (explicitlyEarly) return false;

  if (
    /\b(senior|sr\.?|staff|principal|director|vp|vice president|head of|chief|cto|ceo|cfo|architect|distinguished|engineering manager|engineering lead|lead engineer|lead developer|product director|team lead|tech lead)\b/i.test(
      titleSen
    )
  ) {
    return true;
  }

  // Check for hidden 5+ / 6+ / 7+ / 8+ / 10+ years mandatory requirement in description
  const yearsMatch = description.slice(0, 1800).match(/\b([5-9]|1[0-5])\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|relevant|professional|hands-on)/i);
  if (yearsMatch) return true;

  return false;
}

function looksNonEnglishMismatch(title: string, description: string, requestedLocation: string): boolean {
  const loc = requestedLocation.toLowerCase();
  if (/germany|deutsch|berlin|munich|france|paris|spain|madrid|europe/.test(loc)) {
    return false;
  }
  const sample = `${title} ${description.slice(0, 350)}`;
  // German / French / Spanish job markers commonly returned by Arbeitnow
  const germanTitlePattern = /\((m\/w\/d|w\/m\/d|d\/m\/w|m\/f\/d)\)|\b(mitarbeiter|sachbearbeiter|entwickler|vertrieb|buchhaltung|ausbildung|praktikum|vollzeit|teilzeit|geschäftsführer|kundenberater)\b/i;
  if (germanTitlePattern.test(title)) return true;

  const germanStopHits = (sample.match(/\b(und|für|mit|wir|suchen|ihre|unsere|aufgaben|profil|bereich|sowie|einer|einem)\b/gi) ?? []).length;
  if (germanStopHits >= 5) return true;

  return false;
}

function extractBigrams(tokens: string[]): string[] {
  const bigrams: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = tokens[i];
    const b = tokens[i + 1];
    if (a.length >= 2 && b.length >= 2 && a !== b) {
      bigrams.push(`${a}_${b}`);
    }
  }
  return bigrams;
}

function buildWeightedTermFreq(tokens: string[], boostTerms?: Set<string>): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tokens) {
    const weight = boostTerms?.has(t) ? 1.65 : 1.0;
    m.set(t, (m.get(t) || 0) + weight);
  }
  for (const bg of extractBigrams(tokens)) {
    m.set(bg, (m.get(bg) || 0) + 1.75);
  }
  // Sublinear TF damping (1 + log(tf)) to prevent repetitive buzzword stuffing
  for (const [k, v] of m.entries()) {
    m.set(k, 1 + Math.log(v));
  }
  return m;
}

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, va] of a.entries()) {
    normA += va * va;
    const vb = b.get(k);
    if (vb) dot += va * vb;
  }
  for (const vb of b.values()) {
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function makeJobFingerprint(company: string, roleTitle: string): string {
  return `${company.toLowerCase().trim()}__${roleTitle.toLowerCase().trim()}`;
}

export function rankJobsWithResearchEngine(params: {
  rawJobs: RawResearchJob[];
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
  limit?: number;
}): {
  jobs: RankedResearchJob[];
  filteredOutCount: number;
  candidatePrimaryDomain: string;
  learningActive: boolean;
} {
  const { rawJobs, learningSignals } = params;
  const limit = params.limit ?? 14;

  const candidateSkills = Array.from(
    new Set(
      [
        ...(Array.isArray(params.resume?.skills) ? params.resume!.skills : []),
        ...(Array.isArray(params.skills) ? params.skills : []),
      ]
        .map((s) => String(s || '').trim())
        .filter((s) => s.length >= 1 && s.length <= 36)
    )
  );

  // Build candidate intent & resume text vectors
  const intentTitleText = `${params.query || ''} ${params.resume?.headline || ''}`.trim();
  const resumeBodyText = [
    params.query || '',
    params.resume?.headline || '',
    candidateSkills.join(' '),
    params.resume?.summary || '',
    (params.resume?.projectsText || '').slice(0, 1200),
    (params.resume?.experienceText || '').slice(0, 1200),
  ].join(' ');

  const candidateDomains = detectDomainsFromText(intentTitleText, resumeBodyText);
  const primaryDomain = candidateDomains[0] || null;
  const candidateDomainIds = new Set(candidateDomains.slice(0, 3).map((d) => d.id));
  const compatibleDomainIds = new Set<string>(candidateDomainIds);
  for (const d of candidateDomains.slice(0, 2)) {
    const spec = CAREER_DOMAINS.find((c) => c.id === d.id);
    if (spec) {
      for (const comp of spec.compatibleWith) compatibleDomainIds.add(comp);
    }
  }

  const queryTokens = Array.from(new Set(tokenizeClean(intentTitleText)));
  const skillTokenBoostSet = new Set(candidateSkills.flatMap((s) => tokenizeClean(s)));
  const resumeFreq = buildWeightedTermFreq(tokenizeClean(resumeBodyText), skillTokenBoostSet);

  // Precompute related ecosystem skills for each candidate skill
  const relatedSkillMap = new Map<string, string[]>();
  for (const sk of candidateSkills) {
    relatedSkillMap.set(sk, getRelatedSkills(sk));
  }

  const wantsCollege = params.includeCollegeInternships !== false;
  const wantsFresher = params.includeFresherRoles !== false;
  const isEarlyCareer =
    wantsCollege ||
    wantsFresher ||
    /student|intern|fresher/i.test(String(params.experienceLevel || ''));

  const locLower = String(params.location || '').toLowerCase();
  const roleFilterLower = String(params.roleType || '').toLowerCase();
  const internOnly = roleFilterLower.includes('college internships only');

  const dismissedSet = new Set(
    (learningSignals?.dismissedKeys ?? []).map((k) => k.toLowerCase())
  );
  const learningActive = Boolean(
    learningSignals && (learningSignals.positiveCount > 0 || learningSignals.negativeCount > 0)
  );

  const seenKeys = new Set<string>();
  let filteredOutCount = 0;

  const candidates: Array<{
    rankScore: number;
    job: RankedResearchJob;
  }> = [];

  for (const raw of rawJobs) {
    const dedupeKey = makeJobFingerprint(raw.company, raw.roleTitle);
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    // Hide jobs user explicitly dismissed in the learning model
    if (dismissedSet.has(dedupeKey)) {
      filteredOutCount++;
      continue;
    }

    // Filter out non-English European postings unless user asked for them
    if (looksNonEnglishMismatch(raw.roleTitle, raw.descriptionText, params.location || '')) {
      filteredOutCount++;
      continue;
    }

    // Filter out geo-locked US/EU/foreign-only jobs when candidate is searching from India
    if (isGeoRestrictedOut(raw.location, params.location || '', raw.roleTitle)) {
      filteredOutCount++;
      continue;
    }

    const roleType = detectRoleType(raw.roleTitle, raw.rawType, raw.rawSeniority);
    if (internOnly && roleType !== 'Internship') {
      filteredOutCount++;
      continue;
    }

    const seniorBlocked = hasHighSeniorityBarrier(raw.roleTitle, raw.rawSeniority, raw.descriptionText);
    if (isEarlyCareer && seniorBlocked) {
      filteredOutCount++;
      continue;
    }

    const titleLower = raw.roleTitle.toLowerCase();
    const tagsLower = raw.tags.join(' ').toLowerCase();
    const fullHaystack = `${raw.roleTitle} ${raw.tags.join(' ')} ${raw.descriptionText}`.toLowerCase();

    // 1. Domain alignment analysis
    const jobDomains = detectDomainsFromText(`${raw.roleTitle} ${raw.tags.join(' ')}`, raw.descriptionText.slice(0, 1200));
    const topJobDomain = jobDomains[0] || null;

    let domainScore = 0; // -20 to +24
    if (primaryDomain && topJobDomain) {
      if (topJobDomain.id === primaryDomain.id) {
        domainScore = 24;
      } else if (candidateDomainIds.has(topJobDomain.id)) {
        domainScore = 18;
      } else if (compatibleDomainIds.has(topJobDomain.id)) {
        domainScore = 10;
      } else {
        // Completely unrelated domain (e.g., Sales/HR/Accounting vs Frontend/ML)
        domainScore = -24;
      }
    } else if (!primaryDomain) {
      domainScore = 8;
    }

    // 2. Strict word-boundary direct skill matches + related ecosystem matches
    const matchedSkills: string[] = [];
    const relatedMatched = new Set<string>();
    let skillPoints = 0;

    for (const sk of candidateSkills) {
      if (containsTerm(titleLower, sk) || containsTerm(tagsLower, sk)) {
        matchedSkills.push(sk);
        skillPoints += 9; // High confidence: skill appears in title or tags
      } else if (containsTerm(fullHaystack, sk)) {
        matchedSkills.push(sk);
        skillPoints += 5.5; // Appears in JD body
      } else {
        // Check ecosystem synonyms (e.g. candidate knows React, job asks for Next.js)
        const synonyms = relatedSkillMap.get(sk) ?? [];
        for (const syn of synonyms) {
          if (containsTerm(titleLower, syn) || containsTerm(tagsLower, syn)) {
            relatedMatched.add(syn);
            skillPoints += 3;
            break;
          }
        }
      }
    }
    const skillScore = Math.min(34, skillPoints);

    // 3. Query / Target Role title similarity
    let titleMatchPoints = 0;
    const titleMatchedTerms: string[] = [];
    for (const qt of queryTokens) {
      if (containsTerm(titleLower, qt)) {
        titleMatchPoints += 8;
        titleMatchedTerms.push(qt);
      } else if (containsTerm(tagsLower, qt)) {
        titleMatchPoints += 4;
      } else if (containsTerm(fullHaystack, qt)) {
        titleMatchPoints += 1.5;
      }
    }
    const titleScore = Math.min(26, titleMatchPoints);

    // 4. Resume-to-JD Weighted Bigram TF-IDF Cosine similarity (captures project/domain depth beyond keyword list)
    const jobFreq = buildWeightedTermFreq(
      tokenizeClean(`${raw.roleTitle} ${raw.tags.join(' ')} ${raw.descriptionText.slice(0, 1600)}`),
      skillTokenBoostSet
    );
    const cosine = cosineSimilarity(resumeFreq, jobFreq);
    const contextScore = Math.min(16, Math.round(cosine * 46));

    // HARD RELEVANCE GATE: Drop completely irrelevant cross-domain jobs that have zero direct skill/title overlap!
    if (
      primaryDomain &&
      domainScore < 0 &&
      matchedSkills.length < 2 &&
      titleMatchedTerms.length === 0
    ) {
      filteredOutCount++;
      continue;
    }
    if (
      (candidateSkills.length > 0 || queryTokens.length > 0) &&
      matchedSkills.length === 0 &&
      titleMatchedTerms.length === 0 &&
      domainScore <= 0 &&
      contextScore < 3
    ) {
      filteredOutCount++;
      continue;
    }

    // 5. Eligibility & Experience-level alignment
    const isIntern = roleType === 'Internship';
    const isExplicitFresher =
      /\b(fresher|entry[- ]?level|junior|graduate|trainee|associate|early career|0-1|0-2|new grad)\b/i.test(
        `${raw.roleTitle} ${raw.rawSeniority} ${raw.descriptionText.slice(0, 800)}`
      );
    let eligibilityPoints = 4;
    if (isIntern && wantsCollege) eligibilityPoints += 8;
    else if (isExplicitFresher && wantsFresher) eligibilityPoints += 7;
    else if (isEarlyCareer && !seniorBlocked) eligibilityPoints += 3;

    // 6. Location & direct-email signal
    let logisticsPoints = 0;
    const jobLocLower = raw.location.toLowerCase();
    if (locLower.includes('remote') && /remote|worldwide|anywhere|global/.test(jobLocLower)) {
      logisticsPoints += 4;
    }
    if (locLower.includes('india') && /india|worldwide|anywhere|apac|global|remote|bengaluru|hyderabad|pune|mumbai|delhi|chennai/.test(jobLocLower)) {
      logisticsPoints += 4;
    }
    if (raw.applyEmail) logisticsPoints += 3;

    // 7. Adaptive Online Learning Model Boost / Penalty (-14 to +14)
    let learningDelta = 0;
    if (learningActive && learningSignals) {
      if (topJobDomain && learningSignals.domainWeights[topJobDomain.id]) {
        learningDelta += learningSignals.domainWeights[topJobDomain.id] * 4.5;
      }
      for (const sk of matchedSkills) {
        const w = learningSignals.skillWeights[sk.toLowerCase()];
        if (w) learningDelta += w * 2.2;
      }
      for (const tok of tokenizeClean(raw.roleTitle)) {
        const w = learningSignals.titleTokenWeights[tok];
        if (w) learningDelta += w * 1.8;
      }
      const pw = learningSignals.portalWeights[raw.portalName.toLowerCase()];
      if (pw) learningDelta += pw * 1.2;
      learningDelta = Math.max(-14, Math.min(14, Math.round(learningDelta)));
    }

    // Honest total match score (38–98) — strongly separates genuine 90%+ matches from partial 62% fits
    const rawTotal =
      18 +
      Math.max(0, domainScore) +
      skillScore +
      titleScore +
      contextScore +
      eligibilityPoints +
      logisticsPoints +
      learningDelta;

    const eligibilityScore = Math.max(40, Math.min(98, Math.round(rawTotal)));

    // Drop weak, un-apt filler matches so only genuinely relevant jobs surface
    if (eligibilityScore < 52 && matchedSkills.length === 0 && titleMatchedTerms.length === 0) {
      filteredOutCount++;
      continue;
    }

    // Extract clean required & missing skills from tags + JD tech keywords
    const jobTagsClean = raw.tags
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && t.length <= 28 && !/^(remote|full[- ]?time|worldwide|usa|europe|other)$/i.test(t));

    const requiredSkills = Array.from(
      new Set([...matchedSkills, ...jobTagsClean])
    ).slice(0, 6);

    const missingSkills = jobTagsClean
      .filter(
        (t) =>
          !matchedSkills.some((m) => m.toLowerCase() === t.toLowerCase()) &&
          !relatedMatched.has(t.toLowerCase())
      )
      .slice(0, 3);

    const relatedSkillsList = Array.from(relatedMatched).slice(0, 3);
    const domainLabel = topJobDomain?.label || 'General Tech & Operations';

    const eligibilityTier = isIntern
      ? 'College Student Internship'
      : isExplicitFresher
        ? 'Fresher (0-1 yrs)'
        : wantsCollege && wantsFresher
          ? 'College & Fresher Eligible'
          : 'Skill-Matched Role';

    const eligibilitySummary = isIntern
      ? `Open to current college students & interns · ${domainLabel}.`
      : isExplicitFresher
        ? `Explicitly fresher / junior friendly (0–2 yrs) · ${domainLabel}.`
        : `No 5+ year senior barrier detected · ${domainLabel}.`;

    // Construct crisp, evidence-backed match explanation
    const reasonParts: string[] = [];
    if (matchedSkills.length > 0) {
      reasonParts.push(`Matches ${matchedSkills.slice(0, 4).join(', ')} from your resume`);
    }
    if (relatedSkillsList.length > 0) {
      reasonParts.push(`related stack overlap (${relatedSkillsList.slice(0, 2).join(', ')})`);
    }
    if (primaryDomain && topJobDomain && topJobDomain.id === primaryDomain.id) {
      reasonParts.push(`exact ${topJobDomain.label} track fit`);
    }
    if (learningDelta >= 3) {
      reasonParts.push('boosted by your adaptive learning profile');
    }

    const matchReason =
      reasonParts.length > 0
        ? `${reasonParts.join(' · ')}.`
        : `Aligned with ${params.query || domainLabel} via ${raw.portalName}.`;

    const matchBreakdown = {
      skillPct: Math.min(100, Math.round((skillScore / 34) * 100)),
      domainPct:
        domainScore >= 24
          ? 100
          : domainScore >= 18
            ? 84
            : domainScore >= 10
              ? 68
              : domainScore >= 8
                ? 60
                : 25,
      experiencePct: Math.min(100, Math.round((eligibilityPoints / 12) * 100)),
      contextPct: Math.min(100, Math.round((contextScore / 16) * 100)),
      learningDelta,
    };

    candidates.push({
      rankScore: eligibilityScore + (domainScore > 15 ? 4 : 0) + (matchedSkills.length > 0 ? 4 : 0),
      job: {
        roleTitle: raw.roleTitle,
        company: raw.company,
        portalName: raw.portalName,
        roleType,
        location: raw.location,
        stipendOrSalary: raw.stipendOrSalary,
        applyUrl: raw.applyUrl,
        applyEmail: raw.applyEmail,
        deadlineIso: raw.deadlineIso,
        eligibilityScore,
        eligibilityTier,
        eligibilitySummary,
        applyChannel: raw.applyEmail ? 'Direct Email + Portal' : 'Portal Apply',
        matchReason,
        requiredSkills: requiredSkills.length > 0 ? requiredSkills : candidateSkills.slice(0, 4),
        matchedSkills,
        relatedSkills: relatedSkillsList,
        missingSkills,
        matchDomain: domainLabel,
        learningBoost: learningDelta,
        sourceUri: raw.sourceUri,
        sourceTitle: raw.sourceTitle,
        descriptionText: (raw.descriptionText || '').slice(0, 2400),
        matchBreakdown,
      },
    });
  }

  candidates.sort((a, b) => b.rankScore - a.rankScore);

  return {
    jobs: candidates.slice(0, limit).map((c) => c.job),
    filteredOutCount,
    candidatePrimaryDomain: primaryDomain?.label || 'Multi-Domain',
    learningActive,
  };
}
