export type PortalCategoryId =
  | 'corporate'
  | 'campus'
  | 'tech_startup'
  | 'government'
  | 'remote_global'
  | 'fast_niche';

export interface JobPortal {
  id: string;
  index: number;
  name: string;
  category: PortalCategoryId;
  categoryLabel: string;
  url: string;
  focus: string;
  bestFor: string;
}

export const PORTAL_CATEGORIES: Array<{
  id: PortalCategoryId;
  label: string;
  shortLabel: string;
  description: string;
  range: string;
}> = [
  {
    id: 'corporate',
    label: 'Major All-Sector Job & Corporate Portals',
    shortLabel: 'Corporate & MNC',
    description: 'High-volume corporate openings, MNCs, IT, core engineering, operations, and management.',
    range: '1–10',
  },
  {
    id: 'campus',
    label: 'Dedicated Internship & Campus Fresher Platforms',
    shortLabel: 'Internships & Campus',
    description: 'College students, off-campus drives, hackathons, case competitions, and PPO internships.',
    range: '11–22',
  },
  {
    id: 'tech_startup',
    label: 'Tech, Engineering & Startup Hiring Platforms',
    shortLabel: 'Tech & Startups',
    description: 'Funded startups, product companies, coding contests, referrals, and direct founder access.',
    range: '23–34',
  },
  {
    id: 'government',
    label: 'Government & Official Student Portals',
    shortLabel: 'Govt & PSU',
    description: 'Verified zero-fee portals backed by Indian ministries, PSUs, and national skill bodies.',
    range: '35–39',
  },
  {
    id: 'remote_global',
    label: 'Remote, Freelance & Global Job Boards',
    shortLabel: 'Remote & Global',
    description: 'International stipends, 100% remote engineering, and freelance project portfolios.',
    range: '40–46',
  },
  {
    id: 'fast_niche',
    label: 'Fast-Apply, Local & Niche Career Portals',
    shortLabel: 'Fast-Apply & Niche',
    description: 'Direct HR outreach, women returnships, management consulting, and rapid student tracks.',
    range: '47–50',
  },
];

export const JOB_PORTALS: JobPortal[] = [
  // 1. Major All-Sector Job & Corporate Portals (1-10)
  { id: 'naukri', index: 1, name: 'Naukri.com', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.naukri.com', focus: 'India’s largest job portal across all experience levels and industries.', bestFor: 'MNCs & IT' },
  { id: 'linkedin', index: 2, name: 'LinkedIn', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.linkedin.com/jobs', focus: 'Professional networking, direct recruiter outreach, MNC internships, and full-time roles.', bestFor: 'Direct Outreach' },
  { id: 'indeed-india', index: 3, name: 'Indeed India', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://in.indeed.com', focus: 'Global job aggregator pulling listings directly from company career pages and job boards.', bestFor: 'Career Pages' },
  { id: 'foundit', index: 4, name: 'Foundit (Monster India)', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.foundit.in', focus: 'Strong focus on IT, engineering, and corporate roles with detailed search filters.', bestFor: 'IT & Engineering' },
  { id: 'shine', index: 5, name: 'Shine.com', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.shine.com', focus: 'Major general job board with strong recruiter database access across India.', bestFor: 'Pan-India Roles' },
  { id: 'timesjobs', index: 6, name: 'TimesJobs', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.timesjobs.com', focus: 'Operated by The Times Group; widely used for mainstream corporate and technical hiring.', bestFor: 'Corporate Tech' },
  { id: 'glassdoor-india', index: 7, name: 'Glassdoor India', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.glassdoor.co.in', focus: 'Combines job listings with verified employee reviews, salary insights, and interview questions.', bestFor: 'Salary & Reviews' },
  { id: 'simplyhired-india', index: 8, name: 'SimplyHired India', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.simplyhired.co.in', focus: 'Clean job aggregator indexing listings from thousands of company portals.', bestFor: 'Fast Aggregation' },
  { id: 'careerbuilder-india', index: 9, name: 'CareerBuilder India', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.careerbuilder.co.in', focus: 'Lists mid-level and entry-level corporate and IT positions.', bestFor: 'Entry & Mid-Level' },
  { id: 'adzuna-india', index: 10, name: 'Adzuna India', category: 'corporate', categoryLabel: 'Corporate & MNC', url: 'https://www.adzuna.in', focus: 'Search engine for job ads aggregating openings from hundreds of Indian and global boards.', bestFor: 'Market Search' },

  // 2. Dedicated Internship & Campus Fresher Platforms (11-22)
  { id: 'internshala', index: 11, name: 'Internshala', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://internshala.com', focus: 'India’s largest dedicated platform for paid/unpaid internships and fresher jobs.', bestFor: 'Student Internships' },
  { id: 'unstop', index: 12, name: 'Unstop', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://unstop.com', focus: 'Premier platform for corporate hiring challenges, hackathons, case competitions, and internships.', bestFor: 'Hackathons & PPOs' },
  { id: 'freshersworld', index: 13, name: 'Freshersworld', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://www.freshersworld.com', focus: 'Dedicated exclusively to entry-level hiring, off-campus drives, and graduate roles.', bestFor: 'Off-Campus Drives' },
  { id: 'naukri-campus', index: 14, name: 'Naukri Campus', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://www.naukri.com/campus', focus: 'Info Edge’s dedicated portal for college students and fresh graduates.', bestFor: 'Fresh Graduates' },
  { id: 'superset', index: 15, name: 'Superset', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://joinsuperset.com', focus: 'Widely used by Indian engineering colleges and MNCs (Cognizant, Capgemini, Wipro) for placements.', bestFor: 'Campus Placements' },
  { id: 'pod-ai', index: 16, name: 'Pod.ai', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://www.pod.ai', focus: 'Campus placement and career discovery platform connecting students directly with recruiters.', bestFor: 'Campus Matching' },
  { id: 'getwork', index: 17, name: 'GetWork', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://www.getwork.org', focus: 'AI-powered fresher hiring and internship ecosystem connecting students with startups and SMEs.', bestFor: 'Startups & SMEs' },
  { id: 'cuvette', index: 18, name: 'Cuvette', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://cuvette.tech', focus: 'Focused on connecting students and fresh graduates with tech internships leading to PPOs.', bestFor: 'SDE & Data PPOs' },
  { id: 'letsintern', index: 19, name: 'LetsIntern', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://www.letsintern.com', focus: 'Student-focused portal for engineering, design, media, and management internships.', bestFor: 'Multi-Disciplinary' },
  { id: 'hello-intern', index: 20, name: 'Hello Intern', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://www.hellointern.com', focus: 'Connects college students with startups and NGOs for in-office and remote internships.', bestFor: 'Startups & NGOs' },
  { id: 'youth4work', index: 21, name: 'Youth4work', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://www.youth4work.com', focus: 'Uses skill-based assessments and talent tests to match freshers with employers.', bestFor: 'Skill Tests' },
  { id: 'prosple-india', index: 22, name: 'Prosple India', category: 'campus', categoryLabel: 'Internships & Campus', url: 'https://in.prosple.com', focus: 'Focuses on graduate programs and structured corporate internships.', bestFor: 'Grad Programs' },

  // 3. Tech, Engineering & Startup Hiring Platforms (23-34)
  { id: 'wellfound', index: 23, name: 'Wellfound (AngelList)', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://wellfound.com', focus: 'Top global platform for funded startups with salary and equity transparency.', bestFor: 'Funded Startups' },
  { id: 'instahyre', index: 24, name: 'Instahyre', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://www.instahyre.com', focus: 'AI-curated hiring platform used by top Indian tech companies and unicorns.', bestFor: 'Indian Unicorns' },
  { id: 'cutshort', index: 25, name: 'Cutshort', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://cutshort.io', focus: 'AI-matched tech and product hiring platform allowing direct chat with hiring managers.', bestFor: 'Direct Hiring Chat' },
  { id: 'hirist', index: 26, name: 'Hirist.tech', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://www.hirist.tech', focus: 'Specialized job board for software developers, data scientists, DevOps, and architects.', bestFor: 'Core Tech Roles' },
  { id: 'yc-waas', index: 27, name: 'Y Combinator (WaaS)', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://www.workatastartup.com', focus: 'Direct job board for YC-backed startups (including top Indian and remote global startups).', bestFor: 'YC Startups' },
  { id: 'hackerearth', index: 28, name: 'HackerEarth', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://www.hackerearth.com/challenges', focus: 'Developer assessment platform hosting coding challenges leading to tech interviews.', bestFor: 'Coding Challenges' },
  { id: 'hackerrank', index: 29, name: 'HackerRank Jobs', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://www.hackerrank.com/apply', focus: 'Technical hiring platform where coding certifications and skill badges match you to roles.', bestFor: 'Verified Badges' },
  { id: 'leetcode', index: 30, name: 'LeetCode Jobs / Contests', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://leetcode.com/contest', focus: 'Weekly contests and job boards used by top product companies for algorithmic hiring.', bestFor: 'DSA & Product Cos' },
  { id: 'tophire', index: 31, name: 'TopHire', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://tophire.co', focus: 'Curated tech recruitment platform for top engineering and product talent.', bestFor: 'Curated Tech' },
  { id: 'weekday', index: 32, name: 'Weekday', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://www.weekday.works', focus: 'Referral-driven tech job platform where engineers and alumni refer candidates.', bestFor: 'Peer Referrals' },
  { id: 'hasjob', index: 33, name: 'Hasjob', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://hasjob.co', focus: 'Minimalist, high-signal job board run by Hasgeek for Indian developers and startups.', bestFor: 'High-Signal Dev' },
  { id: 'snaphunt', index: 34, name: 'Snaphunt', category: 'tech_startup', categoryLabel: 'Tech & Startups', url: 'https://snaphunt.com', focus: 'AI-driven talent platform strong for remote and APAC/Indian tech and business roles.', bestFor: 'APAC & Remote' },

  // 4. Government & Official Student Portals (35-39)
  { id: 'aicte', index: 35, name: 'AICTE Internship Portal', category: 'government', categoryLabel: 'Govt & PSU', url: 'https://internship.aicte-india.org', focus: 'Official AICTE portal offering verified industry, PSU, and smart city internships.', bestFor: 'Verified PSU / Govt' },
  { id: 'ncs', index: 36, name: 'National Career Service (NCS)', category: 'government', categoryLabel: 'Govt & PSU', url: 'https://www.ncs.gov.in', focus: 'Government of India’s official job portal run by the Ministry of Labour & Employment.', bestFor: 'Public & Private' },
  { id: 'sidh', index: 37, name: 'Skill India Digital Hub', category: 'government', categoryLabel: 'Govt & PSU', url: 'https://www.skillindiadigital.gov.in', focus: 'Government-backed platform integrating skilling, apprenticeships, and job opportunities.', bestFor: 'Skilling & Jobs' },
  { id: 'nats', index: 38, name: 'NATS Apprenticeship', category: 'government', categoryLabel: 'Govt & PSU', url: 'https://nats.education.gov.in', focus: 'Official MHRD portal for 1-year paid Graduate/Technician apprenticeships in PSUs.', bestFor: '1-Yr Paid PSU' },
  { id: 'pm-internship', index: 39, name: 'PM Internship Scheme', category: 'government', categoryLabel: 'Govt & PSU', url: 'https://pminternship.mca.gov.in', focus: 'Central government initiative connecting youth with 12-month internships at top 500 companies.', bestFor: 'Top 500 Corporates' },

  // 5. Remote, Freelance & Global Job Boards (40-46)
  { id: 'upwork', index: 40, name: 'Upwork', category: 'remote_global', categoryLabel: 'Remote & Global', url: 'https://www.upwork.com', focus: 'Leading global freelance marketplace for software, embedded systems, data, and design.', bestFor: 'Global Freelance' },
  { id: 'fiverr', index: 41, name: 'Fiverr', category: 'remote_global', categoryLabel: 'Remote & Global', url: 'https://www.fiverr.com', focus: 'Gig-based platform to monetize technical, coding, editing, and design skills.', bestFor: 'Skill Gigs' },
  { id: 'turing', index: 42, name: 'Turing', category: 'remote_global', categoryLabel: 'Remote & Global', url: 'https://www.turing.com', focus: 'Connects Indian software engineers with full-time remote roles at US and global firms.', bestFor: 'US Remote Dev' },
  { id: 'toptal', index: 43, name: 'Toptal', category: 'remote_global', categoryLabel: 'Remote & Global', url: 'https://www.toptal.com', focus: 'Freelance network for top-tier software developers, designers, and finance experts.', bestFor: 'Elite Remote' },
  { id: 'remoteok', index: 44, name: 'Remote OK', category: 'remote_global', categoryLabel: 'Remote & Global', url: 'https://remoteok.com', focus: 'Aggregator for 100% remote tech, engineering, and design jobs worldwide.', bestFor: '100% Remote' },
  { id: 'weworkremotely', index: 45, name: 'We Work Remotely', category: 'remote_global', categoryLabel: 'Remote & Global', url: 'https://weworkremotely.com', focus: 'Major global board for remote programming, DevOps, and product roles.', bestFor: 'Remote Product' },
  { id: 'himalayas', index: 46, name: 'Himalayas', category: 'remote_global', categoryLabel: 'Remote & Global', url: 'https://himalayas.app', focus: 'Modern remote job board with detailed company tech stacks and timezone filters.', bestFor: 'Stack & Timezone' },

  // 6. Fast-Apply, Blue/Grey-Collar & Niche Portals (47-50)
  { id: 'apna', index: 47, name: 'Apna', category: 'fast_niche', categoryLabel: 'Fast-Apply & Niche', url: 'https://apna.co', focus: 'India’s largest mobile-first job app for fast local hiring, operations, sales, and entry roles.', bestFor: 'Fast Local Hiring' },
  { id: 'workindia', index: 48, name: 'WorkIndia', category: 'fast_niche', categoryLabel: 'Fast-Apply & Niche', url: 'https://www.workindia.in', focus: 'Mobile app focused on direct HR calls for entry-level, back-office, and field roles.', bestFor: 'Direct HR Calls' },
  { id: 'herkey', index: 49, name: 'HerKey (JobsForHer)', category: 'fast_niche', categoryLabel: 'Fast-Apply & Niche', url: 'https://www.herkey.com', focus: 'Dedicated career platform for women offering jobs, internships, and returnship programs.', bestFor: 'Women Careers' },
  { id: 'iimjobs', index: 50, name: 'IIMJobs', category: 'fast_niche', categoryLabel: 'Fast-Apply & Niche', url: 'https://www.iimjobs.com', focus: 'Specialized job board focused on management, consulting, finance, and analytics roles.', bestFor: 'Mgmt & Consulting' },
];

export const DEFAULT_PRIORITY_PORTAL_IDS = [
  'naukri',
  'linkedin',
  'internshala',
  'unstop',
  'wellfound',
  'instahyre',
  'cuvette',
  'aicte',
  'pm-internship',
  'remoteok',
];

const PORTAL_STATUS_URLS: Array<{ match: RegExp; label: string; url: string }> = [
  { match: /linkedin/i, label: 'LinkedIn Applied Jobs', url: 'https://www.linkedin.com/my-items/saved-jobs/?cardType=APPLIED' },
  { match: /naukri/i, label: 'Naukri Application Status', url: 'https://www.naukri.com/mnjuser/myapply' },
  { match: /internshala/i, label: 'Internshala My Applications', url: 'https://internshala.com/student/dashboard' },
  { match: /unstop/i, label: 'Unstop My Registrations', url: 'https://unstop.com/manage-registrations' },
  { match: /indeed/i, label: 'Indeed My Jobs', url: 'https://in.indeed.com/myjobs' },
  { match: /wellfound|angellist/i, label: 'Wellfound Applications', url: 'https://wellfound.com/jobs/applications' },
  { match: /foundit|monster/i, label: 'Foundit My Applications', url: 'https://www.foundit.in/seeker/my-applications' },
  { match: /instahyre/i, label: 'Instahyre Opportunities', url: 'https://www.instahyre.com/candidate/opportunities/' },
  { match: /cuvette/i, label: 'Cuvette Dashboard', url: 'https://cuvette.tech/app/student/jobs' },
  { match: /aicte/i, label: 'AICTE Student Dashboard', url: 'https://internship.aicte-india.org/dashboard.php' },
  { match: /y combinator|workatastartup/i, label: 'YC Startup Applications', url: 'https://www.workatastartup.com/applications' },
  { match: /cutshort/i, label: 'Cutshort Applications', url: 'https://cutshort.io/my-applications' },
  { match: /glassdoor/i, label: 'Glassdoor Applied Jobs', url: 'https://www.glassdoor.co.in/Job/my-jobs' },
  { match: /himalayas/i, label: 'Himalayas Jobs', url: 'https://himalayas.app/jobs' },
  { match: /remotive/i, label: 'Remotive Jobs', url: 'https://remotive.com/remote-jobs' },
  { match: /arbeitnow/i, label: 'Arbeitnow Jobs', url: 'https://www.arbeitnow.com/jobs' },
  { match: /jobicy/i, label: 'Jobicy Jobs', url: 'https://jobicy.com' },
  { match: /remote ok/i, label: 'Remote OK Jobs', url: 'https://remoteok.com' },
];

export function getPortalStatusUrl(
  portalName: string,
  fallbackApplyUrl?: string
): { label: string; url: string } {
  const safePortal = String(portalName || '').trim();
  for (const entry of PORTAL_STATUS_URLS) {
    if (entry.match.test(safePortal)) {
      return { label: entry.label, url: entry.url };
    }
  }
  const matchedPortal = JOB_PORTALS.find(
    (p) => p.name.toLowerCase() === safePortal.toLowerCase()
  );
  if (matchedPortal) {
    return { label: `${matchedPortal.name} Portal`, url: matchedPortal.url };
  }
  return {
    label: safePortal ? `${safePortal} Listing` : 'Portal Listing',
    url: fallbackApplyUrl || 'https://www.linkedin.com/jobs',
  };
}

