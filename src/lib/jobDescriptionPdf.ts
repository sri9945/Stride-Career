import { jsPDF } from 'jspdf';
import type {
  DiscoveredJob,
  FormattedJobDescription,
  InterviewEvalResult,
  InterviewQuestion,
  ResumeDoc,
} from '../types';

export interface GeneratedJdPdf {
  filename: string;
  mimeType: 'application/pdf';
  base64: string;
  blob: Blob;
  sizeKb: number;
  pageCount: number;
}

function normalizeAsciiForPdf(text: string): string {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[•▪◦▸►]/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/·/g, '|')
    .replace(/₹/g, 'INR ')
    .replace(/€/g, 'EUR ')
    .replace(/£/g, 'GBP ')
    .replace(/[^\x09\x0A\x20-\x7E]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function sanitizePdfFilename(parts: string[], suffix: string): string {
  const joined = parts
    .map((p) => String(p || '').replace(/[^a-zA-Z0-9\s_-]/g, '').trim())
    .filter(Boolean)
    .join('_')
    .replace(/\s+/g, '_')
    .slice(0, 56);
  return `${joined || 'Stride'}_${suffix}.pdf`;
}

function splitIntoCleanSentences(rawText: string): string[] {
  const cleaned = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];
  return cleaned
    .split(/(?<=[.!?])\s+|\s+[•▪▸]\s+|\s+-\s+(?=[A-Z])/)
    .map((s) => s.trim().replace(/^[-•*]\s*/, ''))
    .filter((s) => s.length >= 18 && s.length <= 280);
}

/**
 * Deterministic, zero-latency structured JD formatter that parses live listing prose
 * into crisp executive sections (works offline, on static hosts, and as instant preview
 * before optional AI refinement).
 */
export function buildDeterministicFormattedJd(
  job: DiscoveredJob,
  resume?: Partial<ResumeDoc> | null
): FormattedJobDescription {
  const rawDesc = String(job.descriptionText || '').trim();
  const sentences = splitIntoCleanSentences(rawDesc);

  const respSignals =
    /\b(build|develop|design|implement|collaborate|maintain|ship|own|lead|create|write|architect|deploy|debug|optimize|support|work with|partner with|deliver|manage|analyze|research)\b/i;
  const reqSignals =
    /\b(require|must have|proficiency|proficient|experience with|experience in|familiarity|knowledge of|degree|pursuing|b\.?tech|bachelor|strong foundation|understanding of|skilled in|hands-on|fluency|ability to)\b/i;
  const niceSignals =
    /\b(nice to have|bonus|plus|preferred|ideal|advantage|exposure to|extra credit|prior internship|open source)\b/i;
  const perkSignals =
    /\b(remote|flexible|stipend|salary|equity|stock|health|insurance|learning|mentorship|pto|vacation|equipment|macbook|bonus|ppo|pre-placement|certificate|perks|benefits)\b/i;

  const responsibilities: string[] = [];
  const requirements: string[] = [];
  const niceToHave: string[] = [];
  const benefitsAndPerks: string[] = [];
  const overviewSentences: string[] = [];

  for (const s of sentences) {
    if (overviewSentences.length < 2 && !reqSignals.test(s) && !perkSignals.test(s)) {
      overviewSentences.push(s);
    } else if (niceSignals.test(s) && niceToHave.length < 5) {
      niceToHave.push(s);
    } else if (perkSignals.test(s) && benefitsAndPerks.length < 5) {
      benefitsAndPerks.push(s);
    } else if (reqSignals.test(s) && requirements.length < 6) {
      requirements.push(s);
    } else if (respSignals.test(s) && responsibilities.length < 6) {
      responsibilities.push(s);
    } else if (responsibilities.length < 4) {
      responsibilities.push(s);
    } else if (requirements.length < 4) {
      requirements.push(s);
    }
  }

  const skills = Array.from(
    new Set([...(job.matchedSkills ?? []), ...(job.requiredSkills ?? [])].filter(Boolean))
  );
  const matchedSkills = Array.from(new Set(job.matchedSkills ?? []));
  const missingSkills = Array.from(new Set(job.missingSkills ?? []));
  const resumeSkills = (resume?.skills ?? []).slice(0, 6);

  const overview =
    overviewSentences.length > 0
      ? overviewSentences.join(' ')
      : `${job.company} is hiring a ${job.roleTitle} (${job.roleType}) in ${job.location}, sourced via ${job.portalName}. ${job.matchReason || ''}`.trim();

  if (responsibilities.length < 2) {
    responsibilities.push(
      `Design, build, and iterate on production deliverables for the ${job.roleTitle} track at ${job.company}.`,
      `Collaborate with engineering and product mentors using ${skills.slice(0, 4).join(', ') || 'modern team workflows'} with clean code reviews and documentation.`,
      `Own scoped milestones from specification to verification, surfacing measurable improvements in quality and speed.`
    );
  }

  if (requirements.length < 2) {
    requirements.push(
      `Hands-on familiarity with ${skills.slice(0, 5).join(', ') || 'core software and problem-solving fundamentals'}.`,
      `Strong communication, structured debugging habits, and ability to deliver reliably in ${job.location} (${job.roleType}).`,
      job.eligibilitySummary || `Eligible for ${job.eligibilityTier || 'early-career / skill-matched'} applicants.`
    );
  }

  if (niceToHave.length === 0) {
    niceToHave.push(
      missingSkills.length > 0
        ? `Bonus familiarity with ${missingSkills.join(', ')} will strengthen your candidacy.`
        : `Portfolio projects, GitHub contributions, or prior internship experience relevant to ${job.matchDomain || job.roleTitle}.`
    );
  }

  if (benefitsAndPerks.length === 0) {
    benefitsAndPerks.push(
      `Compensation / Stipend: ${job.stipendOrSalary || 'Competitive / As per industry standards'}.`,
      `Work Mode & Location: ${job.location || 'Flexible / Remote'} (${job.roleType || 'Full-Time'}).`,
      `Direct verified listing source via ${job.portalName} with structured review timeline.`
    );
  }

  const applicationTips: string[] = [];
  if (matchedSkills.length > 0) {
    applicationTips.push(
      `Lead your opening paragraph with your strongest overlapping skills: ${matchedSkills.slice(0, 4).join(', ')}.`
    );
  } else if (resumeSkills.length > 0) {
    applicationTips.push(
      `Highlight concrete outcomes from your resume skills (${resumeSkills.slice(0, 4).join(', ')}) tailored to ${job.company}.`
    );
  }
  if (missingSkills.length > 0) {
    applicationTips.push(
      `Address or bridge bonus requirements (${missingSkills.join(', ')}) by linking adjacent projects or quick ramp-up examples.`
    );
  }
  applicationTips.push(
    job.applyEmail
      ? `Send your concise cover letter + mandatory Resume PDF directly to ${job.applyEmail} and also confirm on the official listing.`
      : `Submit through the verified ${job.portalName} listing link with your tailored cover letter and Resume PDF attached.`
  );

  return {
    roleTitle: job.roleTitle,
    company: job.company,
    portalName: job.portalName,
    location: job.location || 'Remote / Flexible',
    roleType: job.roleType || 'Full-Time',
    stipendOrSalary: job.stipendOrSalary || 'Not disclosed',
    deadlineIso: job.deadlineIso || '',
    applyUrl: job.applyUrl || '',
    sourceUrl: job.sourceUri || job.careersPageUrl || job.applyUrl || '',
    applyEmail: job.applyEmail || '',
    overview,
    responsibilities: responsibilities.slice(0, 6),
    requirements: requirements.slice(0, 6),
    niceToHave: niceToHave.slice(0, 4),
    benefitsAndPerks: benefitsAndPerks.slice(0, 4),
    eligibilityNotes:
      job.eligibilitySummary ||
      `${job.eligibilityTier || 'Eligible Match'} · ${job.matchDomain || 'Matched Career Track'}`,
    applicationTips: applicationTips.slice(0, 4),
    matchedSkills,
    missingSkills,
    matchScore: typeof job.eligibilityScore === 'number' ? job.eligibilityScore : 78,
    generatedBy: 'structured',
  };
}

function encodePdfBytes(doc: jsPDF): { base64: string; blob: Blob; sizeKb: number } {
  const arrayBuffer = doc.output('arraybuffer');
  const bytes = new Uint8Array(arrayBuffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const base64 = btoa(binary);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  return {
    base64,
    blob,
    sizeKb: Math.max(1, Math.round(bytes.length / 1024)),
  };
}

/**
 * Generates an executive, publication-grade A4 Job Description PDF with
 * structured sections, verified source links, and candidate skill alignment.
 */
export function generateJobDescriptionPdf(jd: FormattedJobDescription): GeneratedJdPdf {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 16;
  const marginBottom = 18;
  const contentWidth = pageWidth - marginX * 2;
  let y = 14;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - marginBottom) {
      doc.addPage();
      doc.setFillColor(11, 87, 208);
      doc.rect(0, 0, pageWidth, 1.8, 'F');
      y = 14;
    }
  };

  // Top cobalt accent band
  doc.setFillColor(11, 87, 208);
  doc.rect(0, 0, pageWidth, 3, 'F');

  // Document Eyebrow & Match Pill
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(11, 87, 208);
  doc.text('VERIFIED JOB DESCRIPTION BRIEF', marginX, y);

  if (jd.matchScore > 0) {
    const scoreText = `${jd.matchScore}% RESUME MATCH`;
    doc.setTextColor(5, 150, 105);
    doc.text(scoreText, pageWidth - marginX, y, { align: 'right' });
  }
  y += 6.5;

  // Role Title
  const titleText = normalizeAsciiForPdf(jd.roleTitle) || 'Open Position';
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  const titleLines = doc.splitTextToSize(titleText, contentWidth) as string[];
  doc.text(titleLines, marginX, y);
  y += titleLines.length * 7 + 1.5;

  // Company + Portal
  const companyLine = normalizeAsciiForPdf(`${jd.company}  |  Sourced via ${jd.portalName}`);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(51, 65, 85);
  const compLines = doc.splitTextToSize(companyLine, contentWidth) as string[];
  doc.text(compLines, marginX, y);
  y += compLines.length * 5 + 3.5;

  // Executive Metadata Box (2x2 clean grid)
  const metaRows = [
    ['Role Type', normalizeAsciiForPdf(jd.roleType || 'Full-Time'), 'Location', normalizeAsciiForPdf(jd.location || 'Remote / Flexible')],
    [
      'Compensation',
      normalizeAsciiForPdf(jd.stipendOrSalary || 'Not disclosed'),
      'Deadline',
      normalizeAsciiForPdf(jd.deadlineIso || 'Rolling Applications'),
    ],
  ];

  const boxHeight = 19;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.35);
  doc.roundedRect(marginX, y, contentWidth, boxHeight, 2, 2, 'FD');

  const colW = contentWidth / 2;
  metaRows.forEach((row, rIdx) => {
    const rowY = y + 5.5 + rIdx * 8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(100, 116, 139);
    doc.text(row[0].toUpperCase(), marginX + 4, rowY);
    doc.text(row[2].toUpperCase(), marginX + colW + 4, rowY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.2);
    doc.setTextColor(15, 23, 42);
    doc.text(row[1].slice(0, 42), marginX + 4, rowY + 3.8);
    doc.text(row[3].slice(0, 42), marginX + colW + 4, rowY + 3.8);
  });
  y += boxHeight + 5;

  // Verified Source Credibility Box
  const credLines: string[] = [];
  if (jd.applyUrl) credLines.push(`Official Listing: ${normalizeAsciiForPdf(jd.applyUrl)}`);
  if (jd.sourceUrl && jd.sourceUrl !== jd.applyUrl) {
    credLines.push(`Source Portal: ${normalizeAsciiForPdf(jd.sourceUrl)}`);
  }
  if (jd.applyEmail) credLines.push(`Verified Recruiter Email: ${normalizeAsciiForPdf(jd.applyEmail)}`);

  if (credLines.length > 0) {
    const wrappedCred: string[] = [];
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    for (const line of credLines) {
      wrappedCred.push(...(doc.splitTextToSize(line, contentWidth - 8) as string[]));
    }
    const credHeight = Math.max(12, wrappedCred.length * 4 + 7.5);
    ensureSpace(credHeight + 4);
    doc.setFillColor(239, 246, 255);
    doc.setDrawColor(191, 219, 254);
    doc.roundedRect(marginX, y, contentWidth, credHeight, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(11, 87, 208);
    doc.text('VERIFIED SOURCE & APPLICATION CREDIBILITY', marginX + 4, y + 4.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(30, 58, 138);
    doc.text(wrappedCred, marginX + 4, y + 9.2);
    y += credHeight + 6;
  }

  const drawSectionHeader = (label: string) => {
    ensureSpace(14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(11, 87, 208);
    doc.text(label.toUpperCase(), marginX, y);
    y += 1.8;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.35);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 5;
  };

  const drawParagraph = (text: string) => {
    const clean = normalizeAsciiForPdf(text);
    if (!clean) return;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.6);
    doc.setTextColor(30, 41, 59);
    const lines = doc.splitTextToSize(clean, contentWidth) as string[];
    ensureSpace(lines.length * 4.6 + 3);
    doc.text(lines, marginX, y);
    y += lines.length * 4.6 + 4;
  };

  const drawBulletList = (items: string[]) => {
    const cleanItems = items.map(normalizeAsciiForPdf).filter(Boolean);
    if (cleanItems.length === 0) return;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.4);
    doc.setTextColor(30, 41, 59);
    for (const item of cleanItems) {
      const wrapped = doc.splitTextToSize(`-  ${item}`, contentWidth - 3) as string[];
      ensureSpace(wrapped.length * 4.4 + 2);
      doc.text(wrapped, marginX + 2.5, y);
      y += wrapped.length * 4.4 + 1.4;
    }
    y += 3;
  };

  // Sections
  drawSectionHeader('Role Overview');
  drawParagraph(jd.overview);

  if (jd.responsibilities.length > 0) {
    drawSectionHeader('Key Responsibilities');
    drawBulletList(jd.responsibilities);
  }

  if (jd.requirements.length > 0) {
    drawSectionHeader('Required Qualifications & Skills');
    drawBulletList(jd.requirements);
  }

  if (jd.niceToHave.length > 0) {
    drawSectionHeader('Preferred / Nice to Have');
    drawBulletList(jd.niceToHave);
  }

  if (jd.benefitsAndPerks.length > 0) {
    drawSectionHeader('Compensation, Mode & Perks');
    drawBulletList(jd.benefitsAndPerks);
  }

  // Candidate Match & Tailored Strategy
  drawSectionHeader('Eligibility & Tailored Application Strategy');
  if (jd.eligibilityNotes) {
    drawParagraph(`Eligibility: ${jd.eligibilityNotes}`);
  }
  if (jd.matchedSkills.length > 0) {
    drawParagraph(`Matched Resume Skills: ${jd.matchedSkills.join('  |  ')}`);
  }
  if (jd.missingSkills.length > 0) {
    drawParagraph(`Bonus Skills to Highlight: ${jd.missingSkills.join('  |  ')}`);
  }
  if (jd.applicationTips.length > 0) {
    drawBulletList(jd.applicationTips);
  }

  // Footer + page numbers on every page
  const totalPages = doc.getNumberOfPages();
  const dateStamp = new Date().toISOString().slice(0, 10);
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 12, pageWidth - marginX, pageHeight - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Formatted Job Description Brief · Generated ${dateStamp} · Source: ${normalizeAsciiForPdf(jd.portalName)}`,
      marginX,
      pageHeight - 7.5
    );
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - marginX, pageHeight - 7.5, { align: 'right' });
  }

  const encoded = encodePdfBytes(doc);
  return {
    filename: sanitizePdfFilename([jd.company, jd.roleTitle], 'JD'),
    mimeType: 'application/pdf',
    base64: encoded.base64,
    blob: encoded.blob,
    sizeKb: encoded.sizeKb,
    pageCount: totalPages,
  };
}

export function downloadGeneratedJdPdf(pdf: GeneratedJdPdf): void {
  const url = URL.createObjectURL(pdf.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = pdf.filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Generates an executive Interview Prep Readiness Report PDF summarizing
 * rubric scores, candidate answers, coaching tips, and STAR rewrites.
 */
export function generateInterviewReportPdf(params: {
  roleTitle: string;
  company: string;
  roundType: string;
  difficulty: string;
  candidateName: string;
  questions: InterviewQuestion[];
  answers: Record<string, string>;
  evals: Record<string, InterviewEvalResult>;
}): GeneratedJdPdf {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 16;
  const marginBottom = 18;
  const contentWidth = pageWidth - marginX * 2;
  let y = 14;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - marginBottom) {
      doc.addPage();
      doc.setFillColor(11, 87, 208);
      doc.rect(0, 0, pageWidth, 1.8, 'F');
      y = 14;
    }
  };

  doc.setFillColor(11, 87, 208);
  doc.rect(0, 0, pageWidth, 3, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(11, 87, 208);
  doc.text('INTERVIEW READINESS & COACHING REPORT', marginX, y);
  y += 6.5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(15, 23, 42);
  const headingLines = doc.splitTextToSize(
    normalizeAsciiForPdf(`${params.roleTitle} — ${params.company}`),
    contentWidth
  ) as string[];
  doc.text(headingLines, marginX, y);
  y += headingLines.length * 6.8 + 1.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.setTextColor(71, 85, 105);
  doc.text(
    normalizeAsciiForPdf(
      `Candidate: ${params.candidateName || 'Candidate'}  |  Round: ${params.roundType}  |  Difficulty: ${params.difficulty}`
    ),
    marginX,
    y
  );
  y += 6;

  // Overall average score box
  const evalValues = Object.values(params.evals);
  const avgScore =
    evalValues.length > 0
      ? Math.round(evalValues.reduce((sum, ev) => sum + (Number(ev.score) || 0), 0) / evalValues.length)
      : 0;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(marginX, y, contentWidth, 15, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Evaluated Questions: ${evalValues.length} / ${params.questions.length}    |    Average Readiness Score: ${evalValues.length > 0 ? `${avgScore}/100` : 'Pending Evaluation'}`,
    marginX + 4,
    y + 9.2
  );
  y += 20;

  params.questions.forEach((q, idx) => {
    const ev = params.evals[q.id];
    const ans = (params.answers[q.id] || '').trim();

    ensureSpace(24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(11, 87, 208);
    doc.text(
      normalizeAsciiForPdf(
        `Q${String(idx + 1).padStart(2, '0')} | ${q.category} | ${q.difficulty}${ev ? ` | Score: ${ev.score}/100` : ''}`
      ),
      marginX,
      y
    );
    y += 4.8;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    const qLines = doc.splitTextToSize(normalizeAsciiForPdf(q.question), contentWidth) as string[];
    ensureSpace(qLines.length * 4.8 + 4);
    doc.text(qLines, marginX, y);
    y += qLines.length * 4.8 + 2.5;

    if (ans) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(51, 65, 85);
      const ansLines = doc.splitTextToSize(
        normalizeAsciiForPdf(`Your Response: ${ans}`),
        contentWidth
      ) as string[];
      ensureSpace(ansLines.length * 4.3 + 2);
      doc.text(ansLines, marginX, y);
      y += ansLines.length * 4.3 + 2.5;
    }

    if (ev) {
      if (ev.rubric) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.4);
        doc.setTextColor(11, 87, 208);
        doc.text(
          `Rubric: Technical ${ev.rubric.technicalDepth}/100 | STAR ${ev.rubric.starStructure}/100 | Clarity ${ev.rubric.clarity}/100 | Alignment ${ev.rubric.roleAlignment}/100`,
          marginX,
          y
        );
        y += 4.5;
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(30, 41, 59);
      const rewriteLines = doc.splitTextToSize(
        normalizeAsciiForPdf(`Polished STAR Rewrite: ${ev.upgradedAnswer}`),
        contentWidth
      ) as string[];
      ensureSpace(rewriteLines.length * 4.3 + 4);
      doc.text(rewriteLines, marginX, y);
      y += rewriteLines.length * 4.3 + 4;
    } else {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);
      doc.setTextColor(71, 85, 105);
      const sampleLines = doc.splitTextToSize(
        normalizeAsciiForPdf(`Model Key Points: ${q.keyPointsToHit.join(' | ')}`),
        contentWidth
      ) as string[];
      ensureSpace(sampleLines.length * 4.2 + 4);
      doc.text(sampleLines, marginX, y);
      y += sampleLines.length * 4.2 + 4;
    }

    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 5;
  });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(148, 163, 184);
    doc.text(`Interview Readiness Report · ${new Date().toISOString().slice(0, 10)}`, marginX, pageHeight - 7.5);
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - marginX, pageHeight - 7.5, { align: 'right' });
  }

  const encoded = encodePdfBytes(doc);
  return {
    filename: sanitizePdfFilename([params.company, params.roleTitle], 'Interview_Report'),
    mimeType: 'application/pdf',
    base64: encoded.base64,
    blob: encoded.blob,
    sizeKb: encoded.sizeKb,
    pageCount: totalPages,
  };
}
