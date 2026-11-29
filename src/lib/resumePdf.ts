import { jsPDF } from 'jspdf';
import type { ResumeDoc, UserProfile } from '../types';

export interface ResumePdfInput {
  fullName?: string;
  email?: string;
  headline?: string;
  phone?: string;
  location?: string;
  links?: string;
  summary?: string;
  skills?: string[];
  experienceText?: string;
  projectsText?: string;
  educationText?: string;
  photoDataUrl?: string | null;
}

export interface GeneratedResumePdf {
  filename: string;
  mimeType: 'application/pdf';
  base64: string;
  blob: Blob;
  sizeKb: number;
  hasPhoto: boolean;
}

function photoStorageKey(uid: string, resumeId?: string | null): string {
  return `stride_resume_photo:${uid}:${resumeId || 'default'}`;
}

export function loadResumePhoto(uid: string, resumeId?: string | null): string | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    if (resumeId) {
      const specific = window.localStorage.getItem(photoStorageKey(uid, resumeId));
      if (specific) return specific;
    }
    return window.localStorage.getItem(photoStorageKey(uid, 'default'));
  } catch {
    return null;
  }
}

export function saveResumePhoto(
  uid: string,
  resumeId: string | null | undefined,
  dataUrl: string | null
): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    if (!dataUrl) {
      if (resumeId) window.localStorage.removeItem(photoStorageKey(uid, resumeId));
      window.localStorage.removeItem(photoStorageKey(uid, 'default'));
      return;
    }
    if (resumeId) {
      window.localStorage.setItem(photoStorageKey(uid, resumeId), dataUrl);
    }
    window.localStorage.setItem(photoStorageKey(uid, 'default'), dataUrl);
  } catch {
    // Ignore storage quota errors
  }
}

export async function processUploadedPhotoToJpegDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please upload a JPG, PNG, or WEBP image for your resume photo.');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('Please choose a photo smaller than 8 MB.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected photo.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode the selected image file.'));
    el.src = rawDataUrl;
  });

  const targetSize = 320;
  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas image processing is unavailable in this browser.');
  }

  // Fill crisp white background in case of transparent PNG
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetSize, targetSize);

  // Center-crop square (bias slightly upward so portrait faces stay framed)
  const side = Math.min(img.width, img.height);
  const sx = Math.max(0, (img.width - side) / 2);
  const sy = Math.max(0, (img.height - side) * 0.25);
  ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);

  return canvas.toDataURL('image/jpeg', 0.86);
}

function sanitizePdfFilename(name: string): string {
  const clean = name
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 48);
  return `${clean || 'Candidate'}_Resume.pdf`;
}

function normalizeAsciiForPdf(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[•▪◦▸►]/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/·/g, '|')
    .replace(/₹/g, 'INR ')
    .replace(/[^\x09\x0A\x20-\x7E]/g, ' ')
    .trim();
}

export function buildResumePdfInputFromDocs(params: {
  uid: string;
  userEmail?: string;
  profile: UserProfile | null;
  activeResume: ResumeDoc | null;
  photoOverride?: string | null;
}): ResumePdfInput {
  const { uid, userEmail, profile, activeResume, photoOverride } = params;
  const photo =
    photoOverride !== undefined
      ? photoOverride
      : loadResumePhoto(uid, activeResume?.id);

  const skills =
    activeResume?.skills && activeResume.skills.length > 0
      ? activeResume.skills
      : profile?.skills ?? [];

  return {
    fullName: activeResume?.fullName || profile?.displayName || 'Candidate',
    email: userEmail || profile?.email || '',
    headline:
      activeResume?.headline ||
      [profile?.targetRole, profile?.experienceLevel].filter(Boolean).join(' | '),
    phone: activeResume?.phone || '',
    location: activeResume?.location || profile?.preferredCity || '',
    links: activeResume?.links || '',
    summary:
      activeResume?.summary ||
      (profile?.targetRole
        ? `Focused ${profile.experienceLevel || 'candidate'} targeting ${profile.targetRole} opportunities${skills.length > 0 ? ` with strengths in ${skills.slice(0, 6).join(', ')}` : ''}.`
        : ''),
    skills,
    experienceText: activeResume?.experienceText || '',
    projectsText: activeResume?.projectsText || '',
    educationText: activeResume?.educationText || '',
    photoDataUrl: photo,
  };
}

export function generateResumePdf(input: ResumePdfInput): GeneratedResumePdf {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 16;
  const marginBottom = 16;
  const contentWidth = pageWidth - marginX * 2;
  let y = 14;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - marginBottom) {
      doc.addPage();
      // Subtle top rule on continuation pages
      doc.setFillColor(11, 87, 208);
      doc.rect(0, 0, pageWidth, 1.5, 'F');
      y = 14;
    }
  };

  // Top executive cobalt bar
  doc.setFillColor(11, 87, 208);
  doc.rect(0, 0, pageWidth, 2.5, 'F');

  const hasValidPhoto = Boolean(
    input.photoDataUrl && input.photoDataUrl.startsWith('data:image/')
  );
  const photoSize = 24;
  const headerTextWidth = hasValidPhoto ? contentWidth - photoSize - 6 : contentWidth;
  const headerStartY = y;

  // Optional candidate portrait photo (top-right)
  let photoEmbedded = false;
  if (hasValidPhoto && input.photoDataUrl) {
    try {
      const imgType = input.photoDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
      const photoX = pageWidth - marginX - photoSize;
      doc.addImage(input.photoDataUrl, imgType, photoX, headerStartY - 1, photoSize, photoSize);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.35);
      doc.rect(photoX, headerStartY - 1, photoSize, photoSize, 'S');
      photoEmbedded = true;
    } catch {
      photoEmbedded = false;
    }
  }

  // Full Name
  const nameText = normalizeAsciiForPdf(input.fullName || 'Candidate') || 'Candidate';
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(15, 23, 42);
  const nameLines = doc.splitTextToSize(nameText, headerTextWidth) as string[];
  doc.text(nameLines, marginX, y + 5);
  y += nameLines.length * 7.5 + 1.5;

  // Headline
  const headlineText = normalizeAsciiForPdf(input.headline || '');
  if (headlineText) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(11, 87, 208);
    const hlLines = doc.splitTextToSize(headlineText, headerTextWidth) as string[];
    doc.text(hlLines, marginX, y + 3);
    y += hlLines.length * 4.8 + 1.5;
  }

  // Contact line
  const contactParts = [
    normalizeAsciiForPdf(input.email || ''),
    normalizeAsciiForPdf(input.phone || ''),
    normalizeAsciiForPdf(input.location || ''),
  ].filter(Boolean);

  if (contactParts.length > 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(71, 85, 105);
    const contactLines = doc.splitTextToSize(contactParts.join('  |  '), headerTextWidth) as string[];
    doc.text(contactLines, marginX, y + 3);
    y += contactLines.length * 4.2 + 0.8;
  }

  const linksText = normalizeAsciiForPdf(input.links || '');
  if (linksText) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.6);
    doc.setTextColor(11, 87, 208);
    const linkLines = doc.splitTextToSize(linksText, headerTextWidth) as string[];
    doc.text(linkLines, marginX, y + 3);
    y += linkLines.length * 4.2 + 1;
  }

  // Ensure cursor clears the optional photo height
  if (photoEmbedded) {
    y = Math.max(y, headerStartY + photoSize + 2);
  } else {
    y += 2;
  }

  // Header divider
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.4);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 6;

  const drawSectionHeader = (label: string) => {
    ensureSpace(14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(11, 87, 208);
    doc.text(label.toUpperCase(), marginX, y);
    y += 1.8;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 4.8;
  };

  const drawBodyBlock = (rawText: string) => {
    const clean = normalizeAsciiForPdf(rawText);
    if (!clean) return;
    const paragraphs = clean.split('\n');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.6);
    doc.setTextColor(30, 41, 59);

    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) {
        y += 2;
        continue;
      }
      const isBullet = /^[-*]\s+/.test(trimmed);
      const displayLine = isBullet ? `-  ${trimmed.replace(/^[-*]\s+/, '')}` : trimmed;
      const indent = isBullet ? 3 : 0;
      const wrapped = doc.splitTextToSize(displayLine, contentWidth - indent) as string[];
      ensureSpace(wrapped.length * 4.5 + 1.5);

      // Bold sub-headings that look like role/project headers (non-bullet short lines with '|' or '—')
      const looksLikeHeading =
        !isBullet && trimmed.length < 95 && (trimmed.includes('|') || /\b(20\d{2}|present|intern|engineer|developer|b\.tech|b\.e|bachelor|university|college)\b/i.test(trimmed));

      doc.setFont('helvetica', looksLikeHeading ? 'bold' : 'normal');
      doc.setTextColor(looksLikeHeading ? 15 : 30, looksLikeHeading ? 23 : 41, looksLikeHeading ? 42 : 59);
      doc.text(wrapped, marginX + indent, y);
      y += wrapped.length * 4.4 + (isBullet ? 1.1 : 1.6);
    }
    y += 2.5;
  };

  // 1. Professional Summary
  if (normalizeAsciiForPdf(input.summary || '')) {
    drawSectionHeader('Professional Summary');
    drawBodyBlock(input.summary || '');
  }

  // 2. Skills
  const cleanSkills = (input.skills || []).map((s) => normalizeAsciiForPdf(s)).filter(Boolean);
  if (cleanSkills.length > 0) {
    drawSectionHeader('Technical & Core Skills');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.6);
    doc.setTextColor(30, 41, 59);
    const skillLines = doc.splitTextToSize(cleanSkills.join('   |   '), contentWidth) as string[];
    ensureSpace(skillLines.length * 4.6 + 3);
    doc.text(skillLines, marginX, y);
    y += skillLines.length * 4.6 + 4;
  }

  // 3. Experience & Internships
  if (normalizeAsciiForPdf(input.experienceText || '')) {
    drawSectionHeader('Experience & Internships');
    drawBodyBlock(input.experienceText || '');
  }

  // 4. Key Projects
  if (normalizeAsciiForPdf(input.projectsText || '')) {
    drawSectionHeader('Key Projects');
    drawBodyBlock(input.projectsText || '');
  }

  // 5. Education & Certifications
  if (normalizeAsciiForPdf(input.educationText || '')) {
    drawSectionHeader('Education & Certifications');
    drawBodyBlock(input.educationText || '');
  }

  // Page numbering when multi-page
  const totalPages = doc.getNumberOfPages();
  if (totalPages > 1) {
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(`Page ${i} of ${totalPages}`, pageWidth - marginX, pageHeight - 8, {
        align: 'right',
      });
    }
  }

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
    filename: sanitizePdfFilename(nameText),
    mimeType: 'application/pdf',
    base64,
    blob,
    sizeKb: Math.max(1, Math.round(bytes.length / 1024)),
    hasPhoto: photoEmbedded,
  };
}

export function downloadGeneratedResumePdf(pdf: GeneratedResumePdf): void {
  const url = URL.createObjectURL(pdf.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = pdf.filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
