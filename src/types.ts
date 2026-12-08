import type { Timestamp } from 'firebase/firestore';

export type ExperienceLevel =
  | 'Student / Intern'
  | 'Fresher (0-1 yrs)'
  | 'Junior (1-3 yrs)'
  | 'Mid-Level (3-6 yrs)'
  | 'Senior (6+ yrs)';

export type RoleType = 'Internship' | 'Full-Time' | 'Apprenticeship' | 'Freelance' | 'Contract';

export type ApplicationStatus =
  | 'saved'
  | 'applied'
  | 'assessment'
  | 'interviewing'
  | 'offer'
  | 'rejected';

export type NoteCategory =
  | 'Interview Prep'
  | 'Company Research'
  | 'Resume Ideas'
  | 'Networking'
  | 'Courses';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  targetRole: string;
  experienceLevel: ExperienceLevel;
  preferredCity: string;
  skills: string[];
  preferredPortals: string[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ResumeDoc {
  id: string;
  ownerId: string;
  title: string;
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
  atsScore: number;
  analysisSummary: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ApplicationDoc {
  id: string;
  ownerId: string;
  roleTitle: string;
  company: string;
  portalName: string;
  portalCategory: string;
  roleType: RoleType;
  location: string;
  stipendOrSalary: string;
  applyEmail: string;
  applyUrl: string;
  status: ApplicationStatus;
  coverLetterSubject: string;
  coverLetterBody: string;
  matchReason: string;
  feedbackNotes: string;
  deadlineIso: string;
  gmailMessageId: string;
  calendarEventId: string;
  taskId: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CareerNote {
  id: string;
  ownerId: string;
  title: string;
  body: string;
  category: NoteCategory;
  pinned: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DeadlineItem {
  id: string;
  ownerId: string;
  title: string;
  company: string;
  dueAtIso: string;
  reminderMinutes: number;
  alarmEnabled: boolean;
  completed: boolean;
  calendarEventId: string;
  taskId: string;
  meetUrl: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface JobMatchBreakdown {
  skillPct: number;
  domainPct: number;
  experiencePct: number;
  contextPct: number;
  learningDelta: number;
}

export interface DiscoveredJob {
  roleTitle: string;
  company: string;
  portalName: string;
  roleType: RoleType;
  location: string;
  stipendOrSalary: string;
  applyUrl: string;
  applyEmail: string;
  deadlineIso: string;
  matchReason: string;
  requiredSkills: string[];
  eligibilityScore?: number;
  eligibilityTier?: string;
  eligibilitySummary?: string;
  applyChannel?: 'Direct Email + Portal' | 'Direct Email' | 'Portal Apply' | string;
  matchedSkills?: string[];
  relatedSkills?: string[];
  missingSkills?: string[];
  matchDomain?: string;
  learningBoost?: number;
  semanticScore?: number;
  emailSource?: string;
  careersPageUrl?: string;
  candidateEmails?: string[];
  descriptionText?: string;
  sourceUri?: string;
  sourceTitle?: string;
  matchBreakdown?: JobMatchBreakdown;
}

export interface FormattedJobDescription {
  roleTitle: string;
  company: string;
  portalName: string;
  location: string;
  roleType: string;
  stipendOrSalary: string;
  deadlineIso: string;
  applyUrl: string;
  sourceUrl: string;
  applyEmail: string;
  overview: string;
  responsibilities: string[];
  requirements: string[];
  niceToHave: string[];
  benefitsAndPerks: string[];
  eligibilityNotes: string;
  applicationTips: string[];
  matchedSkills: string[];
  missingSkills: string[];
  matchScore: number;
  generatedBy: 'ai' | 'structured';
}

export interface JobMatchingMeta {
  engine: string;
  primaryDomain: string;
  filteredOutCount: number;
  learningActive: boolean;
  embeddingsUsed: boolean;
  aiReranked: boolean;
  directEmailCount: number;
}

export interface ResolvedRecruiterEmailResult {
  email: string;
  candidateEmails: string[];
  verifiedDomain: boolean;
  confidence: 'verified_listing' | 'company_careers_page' | 'verified_web_search' | 'not_found';
  sourceUrl: string;
  careersPageUrl: string;
  note: string;
}

export interface GroundingSource {
  uri: string;
  title: string;
}

export interface ResumeAnalysisResult {
  atsScore: number;
  friendlyVerdict: string;
  strengths: string[];
  gaps: string[];
  bulletRewrites: Array<{ before: string; after: string; why: string }>;
  recommendedRoles: string[];
  detailedMarkdown: string;
}

export interface InterviewQuestion {
  id: string;
  category: string;
  difficulty: string;
  question: string;
  whyAsked: string;
  keyPointsToHit: string[];
  sampleAnswer: string;
}

export interface InterviewRubricScores {
  technicalDepth: number;
  starStructure: number;
  clarity: number;
  roleAlignment: number;
}

export interface InterviewEvalResult {
  score: number;
  encouragement: string;
  whatWorked: string[];
  howToLevelUp: string[];
  upgradedAnswer: string;
  rubric?: InterviewRubricScores;
  followUpQuestion?: string;
  keyTakeaway?: string;
}

export interface CourseRecommendation {
  title: string;
  provider: string;
  skillTarget: string;
  level: string;
  duration: string;
  cost: string;
  url: string;
  whyMarketDemandsIt: string;
}

export interface ConfirmDialogRequest {
  title: string;
  description: string;
  details?: string[];
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  onConfirm: () => Promise<void> | void;
}
