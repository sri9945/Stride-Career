import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  Camera,
  Download,
  Eye,
  FileText,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  analyzeResumeWithAI,
  buildResumeWithAI,
  speakTextWithFallback,
  uploadAndScoreResumeWithAI,
} from '../lib/aiApi';
import {
  downloadGeneratedResumePdf,
  generateResumePdf,
  loadResumePhoto,
  processUploadedPhotoToJpegDataUrl,
  saveResumePhoto,
  type GeneratedResumePdf,
} from '../lib/resumePdf';
import { deleteResumeDoc, saveResumeDoc } from '../lib/store';
import type { ResumeAnalysisResult, ResumeDoc, UserProfile } from '../types';

interface Props {
  uid: string;
  profile: UserProfile | null;
  resumes: ResumeDoc[];
  selectedResumeId: string | null;
  onSelectResume: (id: string | null) => void;
  onFindEligibleJobs?: () => void;
  onNotify: (msg: string) => void;
}

export function ResumeStudioView({
  uid,
  profile,
  resumes,
  selectedResumeId,
  onSelectResume,
  onFindEligibleJobs,
  onNotify,
}: Props) {
  const activeResume = resumes.find((r) => r.id === selectedResumeId) ?? resumes[0] ?? null;

  const [title, setTitle] = useState('Primary Technical Resume');
  const [fullName, setFullName] = useState(profile?.displayName || '');
  const [headline, setHeadline] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState(profile?.preferredCity || 'Bengaluru, India');
  const [links, setLinks] = useState('');
  const [summary, setSummary] = useState('');
  const [skillsText, setSkillsText] = useState((profile?.skills ?? []).join(', '));
  const [experienceText, setExperienceText] = useState('');
  const [projectsText, setProjectsText] = useState('');
  const [educationText, setEducationText] = useState('');
  const [backgroundNotes, setBackgroundNotes] = useState('');

  // High-thinking ATS Analysis
  const [targetRole, setTargetRole] = useState(profile?.targetRole || 'Software Engineering Intern');
  const [jobDescription, setJobDescription] = useState('');
  const [analysis, setAnalysis] = useState<ResumeAnalysisResult | null>(null);
  const [atsScore, setAtsScore] = useState<number>(0);

  const [building, setBuilding] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [saving, setSaving] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const [coachTip, setCoachTip] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [generatedPdf, setGeneratedPdf] = useState<GeneratedResumePdf | null>(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (activeResume) {
      setTitle(activeResume.title || 'Primary Resume');
      setFullName(activeResume.fullName || profile?.displayName || '');
      setHeadline(activeResume.headline || '');
      setPhone(activeResume.phone || '');
      setLocation(activeResume.location || profile?.preferredCity || '');
      setLinks(activeResume.links || '');
      setSummary(activeResume.summary || '');
      setSkillsText((activeResume.skills || []).join(', '));
      setExperienceText(activeResume.experienceText || '');
      setProjectsText(activeResume.projectsText || '');
      setEducationText(activeResume.educationText || '');
      setAtsScore(activeResume.atsScore || 0);
    }
    setPhotoDataUrl(loadResumePhoto(uid, activeResume?.id));
  }, [activeResume?.id, uid]);

  useEffect(() => {
    return () => {
      if (pdfPreviewUrl) {
        URL.revokeObjectURL(pdfPreviewUrl);
      }
    };
  }, [pdfPreviewUrl]);

  const parsedSkills = () =>
    skillsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50);

  const handleSave = async (asNew = false) => {
    setSaving(true);
    setError('');
    try {
      const id = await saveResumeDoc(uid, {
        id: asNew ? undefined : activeResume?.id,
        title: title.trim() || 'Primary Resume',
        fullName: fullName.trim() || profile?.displayName || '',
        headline: headline.trim(),
        phone: phone.trim(),
        location: location.trim(),
        links: links.trim(),
        summary: summary.trim(),
        skills: parsedSkills(),
        experienceText,
        projectsText,
        educationText,
        atsScore,
        analysisSummary: analysis?.detailedMarkdown || activeResume?.analysisSummary || '',
      });
      if (photoDataUrl) {
        saveResumePhoto(uid, id, photoDataUrl);
      }
      onSelectResume(id);
      onNotify(asNew ? 'Created new resume version in cloud storage.' : 'Saved resume changes.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save resume.');
    } finally {
      setSaving(false);
    }
  };

  const handleAIBuild = async () => {
    setBuilding(true);
    setError('');
    try {
      const result = await buildResumeWithAI({
        fullName: fullName || profile?.displayName || 'Candidate',
        targetRole,
        experienceLevel: profile?.experienceLevel || 'Student / Intern',
        skills: parsedSkills(),
        backgroundNotes:
          backgroundNotes.trim() ||
          `${headline}\n${summary}\n${experienceText}\n${projectsText}\n${educationText}`,
        existingResume: {
          headline,
          summary,
          skills: parsedSkills(),
          experienceText,
          projectsText,
          educationText,
        },
      });
      setHeadline(result.headline || headline);
      setSummary(result.summary || summary);
      if (Array.isArray(result.skills) && result.skills.length > 0) {
        setSkillsText(result.skills.join(', '));
      }
      setExperienceText(result.experienceText || experienceText);
      setProjectsText(result.projectsText || projectsText);
      setEducationText(result.educationText || educationText);
      setCoachTip(result.coachTip || '');
      onNotify('SRII AI Friend polished your resume structure. Review and click Save Resume.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI resume builder failed.');
    } finally {
      setBuilding(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    setError('');
    if (file.size > 10 * 1024 * 1024) {
      setError('Please upload a resume file smaller than 10 MB.');
      return;
    }

    const lower = file.name.toLowerCase();
    const isTextFile = lower.endsWith('.txt') || lower.endsWith('.md') || file.type === 'text/plain';
    const isSupported =
      isTextFile ||
      lower.endsWith('.pdf') ||
      lower.endsWith('.docx') ||
      lower.endsWith('.png') ||
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg') ||
      lower.endsWith('.webp') ||
      file.type === 'application/pdf' ||
      file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.type.startsWith('image/');

    if (!isSupported) {
      setError('Unsupported file format. Upload a PDF, DOCX, TXT, MD, PNG, JPG, or WEBP resume.');
      return;
    }

    setUploading(true);
    setUploadedFileName(file.name);
    try {
      let plainText: string | undefined;
      let fileBase64: string | undefined;

      if (isTextFile) {
        plainText = await file.text();
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read the selected file.'));
          reader.readAsDataURL(file);
        });
        fileBase64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      }

      const result = await uploadAndScoreResumeWithAI({
        fileName: file.name,
        mimeType: file.type || (lower.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'),
        fileBase64,
        plainText,
        targetRole: targetRole.trim() || profile?.targetRole || 'Software Engineering Intern',
        jobDescription: jobDescription.trim() || undefined,
      });

      const ext = result.extractedResume;
      const cleanName = file.name.replace(/\.[^.]+$/, '').slice(0, 60);
      const nextTitle = cleanName ? `Uploaded · ${cleanName}` : 'Uploaded Resume';
      const nextFullName = ext.fullName || fullName || profile?.displayName || '';
      const nextSkills = Array.isArray(ext.skills) ? ext.skills.filter(Boolean).slice(0, 50) : [];
      const nextScore = result.analysis?.atsScore ?? 0;

      setTitle(nextTitle);
      setFullName(nextFullName);
      setHeadline(ext.headline || '');
      setPhone(ext.phone || '');
      setLocation(ext.location || location);
      setLinks(ext.links || '');
      setSummary(ext.summary || '');
      setSkillsText(nextSkills.join(', '));
      setExperienceText(ext.experienceText || '');
      setProjectsText(ext.projectsText || '');
      setEducationText(ext.educationText || '');
      setAnalysis(result.analysis);
      setAtsScore(nextScore);

      const savedId = await saveResumeDoc(uid, {
        title: nextTitle,
        fullName: nextFullName,
        headline: ext.headline || '',
        phone: ext.phone || '',
        location: ext.location || location,
        links: ext.links || '',
        summary: ext.summary || '',
        skills: nextSkills,
        experienceText: ext.experienceText || '',
        projectsText: ext.projectsText || '',
        educationText: ext.educationText || '',
        atsScore: nextScore,
        analysisSummary: result.analysis?.detailedMarkdown || '',
      });
      onSelectResume(savedId);
      onNotify(
        `Uploaded "${file.name}" — SRII AI Friend scored your existing resume at ${nextScore}/100 ATS.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse and score uploaded resume.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDeepAnalyze = async () => {
    setAnalyzing(true);
    setError('');
    try {
      const result = await analyzeResumeWithAI({
        targetRole,
        jobDescription: jobDescription.trim() || undefined,
        resume: {
          headline,
          summary,
          skills: parsedSkills(),
          experienceText,
          projectsText,
          educationText,
        },
      });
      setAnalysis(result);
      setAtsScore(result.atsScore ?? 0);
      if (activeResume?.id) {
        await saveResumeDoc(uid, {
          id: activeResume.id,
          title,
          fullName,
          headline,
          phone,
          location,
          links,
          summary,
          skills: parsedSkills(),
          experienceText,
          projectsText,
          educationText,
          atsScore: result.atsScore ?? 0,
          analysisSummary: result.detailedMarkdown || '',
        });
      }
      onNotify(`High-thinking resume audit finished (ATS score: ${result.atsScore}/100).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Resume analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSpeakReview = async () => {
    if (!analysis) return;
    setSpeaking(true);
    setError('');
    try {
      const script = `${analysis.friendlyVerdict} Your ATS readiness score is ${analysis.atsScore} out of 100. Key strengths: ${analysis.strengths.slice(0, 2).join('. ')}. Top area to sharpen next: ${analysis.gaps[0] || 'adding measurable impact numbers'}.`;
      await speakTextWithFallback({
        text: script,
        voiceName: 'Kore',
        style: 'Warm, encouraging career friend reviewing a resume with clear energy',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audio playback failed.');
    } finally {
      setSpeaking(false);
    }
  };

  const handleApplyRewrite = (before: string, after: string) => {
    if (experienceText.includes(before)) {
      setExperienceText(experienceText.replace(before, after));
    } else if (projectsText.includes(before)) {
      setProjectsText(projectsText.replace(before, after));
    } else {
      setExperienceText((prev) => `${prev ? prev + '\n' : ''}• ${after}`);
    }
    onNotify('Applied upgraded bullet to your resume draft.');
  };

  const buildCurrentResumePdf = (): GeneratedResumePdf => {
    return generateResumePdf({
      fullName: fullName.trim() || profile?.displayName || 'Candidate',
      email: profile?.email || '',
      headline: headline.trim(),
      phone: phone.trim(),
      location: location.trim(),
      links: links.trim(),
      summary: summary.trim(),
      skills: parsedSkills(),
      experienceText,
      projectsText,
      educationText,
      photoDataUrl,
    });
  };

  const handlePhotoUpload = async (file: File) => {
    setError('');
    setPhotoProcessing(true);
    try {
      const processed = await processUploadedPhotoToJpegDataUrl(file);
      setPhotoDataUrl(processed);
      saveResumePhoto(uid, activeResume?.id, processed);
      onNotify('Resume photo added (optional). It will appear in your generated Resume PDF.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process the selected photo.');
    } finally {
      setPhotoProcessing(false);
      if (photoInputRef.current) {
        photoInputRef.current.value = '';
      }
    }
  };

  const handleRemovePhoto = () => {
    setPhotoDataUrl(null);
    saveResumePhoto(uid, activeResume?.id, null);
    onNotify('Removed optional resume photo.');
  };

  const handleGenerateAndDownloadPdf = () => {
    setError('');
    try {
      const pdf = buildCurrentResumePdf();
      setGeneratedPdf(pdf);
      if (pdfPreviewUrl) URL.revokeObjectURL(pdfPreviewUrl);
      setPdfPreviewUrl(URL.createObjectURL(pdf.blob));
      downloadGeneratedResumePdf(pdf);
      onNotify(
        `Generated & downloaded ${pdf.filename} (${pdf.sizeKb} KB${pdf.hasPhoto ? ' · with photo' : ''}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to build Resume PDF.');
    }
  };

  const handlePreviewPdf = () => {
    setError('');
    try {
      const pdf = buildCurrentResumePdf();
      setGeneratedPdf(pdf);
      if (pdfPreviewUrl) URL.revokeObjectURL(pdfPreviewUrl);
      setPdfPreviewUrl(URL.createObjectURL(pdf.blob));
      onNotify(`Generated live PDF preview for ${pdf.filename} (${pdf.sizeKb} KB).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to preview Resume PDF.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Resume Selector & Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <FileText className="w-4 h-4 text-slate-500" />
          <select
            value={activeResume?.id || ''}
            onChange={(e) => onSelectResume(e.target.value || null)}
            className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white font-medium text-slate-900"
          >
            {resumes.length === 0 && <option value="">Unsaved Draft</option>}
            {resumes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title} {r.atsScore ? `(${r.atsScore}/100)` : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => handleSave(true)}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Save as New Version
          </button>
          {activeResume?.id && resumes.length > 1 && (
            <button
              type="button"
              onClick={async () => {
                await deleteResumeDoc(uid, activeResume.id);
                onSelectResume(null);
                onNotify('Deleted resume version.');
              }}
              className="p-1.5 text-slate-500 hover:text-red-600 rounded-md"
              aria-label="Delete selected resume"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePreviewPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Eye className="w-3.5 h-3.5" />
            Preview PDF
          </button>
          <button
            type="button"
            onClick={handleGenerateAndDownloadPdf}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Generate &amp; Download PDF
          </button>
          <button
            type="button"
            onClick={() => handleSave(false)}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Resume'}
          </button>
        </div>
      </div>

      {pdfPreviewUrl && generatedPdf && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Generated Resume PDF Preview — {generatedPdf.filename}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {generatedPdf.sizeKb} KB · A4 PDF · {generatedPdf.hasPhoto ? 'Includes uploaded photo' : 'Text-only ATS layout'} · Automatically attached to every Gmail application
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => downloadGeneratedResumePdf(generatedPdf)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download PDF
              </button>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(pdfPreviewUrl);
                  setPdfPreviewUrl(null);
                }}
                aria-label="Close PDF preview"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <iframe
            src={pdfPreviewUrl}
            title="Generated Resume PDF Preview"
            className="w-full h-[540px] border border-slate-200 rounded-lg bg-slate-50"
          />
        </section>
      )}

      {error && (
        <div className="p-3.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {/* Upload Existing Resume for Instant ATS Scoring */}
      <section
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) {
            void handleFileUpload(dropped);
          }
        }}
        className={`bg-white border-2 border-dashed rounded-xl p-5 transition-colors ${
          dragActive ? 'border-[#0B57D0] bg-blue-50/40' : 'border-slate-300'
        }`}
      >
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5 text-[#0B57D0]" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Upload Existing Resume for Instant ATS Score
              </h2>
              <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                Drop your current resume (PDF, DOCX, TXT, MD, or screenshot image — up to 10 MB). SRII AI Friend extracts every section, scores its ATS readiness out of 100, and loads it directly into the editor below.
              </p>
              {uploadedFileName && (
                <p className="text-xs font-mono text-slate-500 mt-1">
                  {uploading
                    ? `Analyzing "${uploadedFileName}" with High Thinking ATS audit...`
                    : `Last uploaded: ${uploadedFileName}${atsScore ? ` · ATS Score ${atsScore}/100` : ''}`}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,image/*"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                if (chosen) {
                  void handleFileUpload(chosen);
                }
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              {uploading ? 'Scoring Resume...' : 'Upload Resume & Score ATS'}
            </button>
            {onFindEligibleJobs && (
              <button
                type="button"
                onClick={onFindEligibleJobs}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#0B57D0]" />
                Find Eligible Jobs
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Structured Resume Builder */}
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">AI Resume Builder</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Upload an existing file above or edit sections directly — SRII AI Friend structures them into ATS-ready impact bullets.
              </p>
            </div>
            <button
              type="button"
              onClick={handleAIBuild}
              disabled={building}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {building ? 'Building Resume...' : 'Build / Polish with AI'}
            </button>
          </div>

          {coachTip && (
            <p className="text-xs text-slate-700 bg-blue-50 border border-blue-200 rounded-lg px-4 py-3">
              SRII AI Friend: {coachTip}
            </p>
          )}

          <label className="block">
            <span className="text-xs font-medium text-slate-600">
              Quick Brain-Dump Notes (optional — paste raw experience, internships, projects, or college info for AI Build)
            </span>
            <textarea
              rows={3}
              value={backgroundNotes}
              onChange={(e) => setBackgroundNotes(e.target.value)}
              placeholder="e.g. 3rd year B.Tech CSE student at VIT, built a real-time IoT energy monitor in React + Node + MQTT, interned 2 months at a fintech startup fixing checkout latency..."
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
            />
          </label>

          {/* Optional Candidate Photo Upload for Generated Resume PDF */}
          <div className="flex flex-wrap items-center justify-between gap-4 p-4 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="flex items-center gap-3.5">
              <div className="w-14 h-14 rounded-lg overflow-hidden border border-slate-300 bg-white flex items-center justify-center shrink-0">
                {photoDataUrl ? (
                  <img
                    src={photoDataUrl}
                    alt="Candidate resume portrait"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Camera className="w-5 h-5 text-slate-400" />
                )}
              </div>
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Resume Photo <span className="text-xs font-normal text-slate-500">(Optional)</span>
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  {photoDataUrl
                    ? 'Photo ready — automatically embedded in the top-right header of your generated Resume PDF.'
                    : 'Upload a headshot (JPG, PNG, or WEBP) if you want your photo printed on your generated Resume PDF.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={photoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) {
                    void handlePhotoUpload(chosen);
                  }
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                disabled={photoProcessing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 whitespace-nowrap"
              >
                <Camera className="w-3.5 h-3.5 text-[#0B57D0]" />
                {photoProcessing
                  ? 'Processing...'
                  : photoDataUrl
                    ? 'Replace Photo'
                    : 'Upload Photo (Optional)'}
              </button>
              {photoDataUrl && (
                <button
                  type="button"
                  onClick={handleRemovePhoto}
                  className="px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-lg whitespace-nowrap"
                >
                  Remove
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Resume Version Name</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Full Name</span>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="text-xs font-medium text-slate-600">Professional Headline</span>
              <input
                type="text"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder="Full-Stack Developer & CS Undergrad · React, TypeScript, Cloud Systems"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Phone</span>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98XXX XXXXX"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Location</span>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="text-xs font-medium text-slate-600">Portfolio / GitHub / LinkedIn Links</span>
              <input
                type="text"
                value={links}
                onChange={(e) => setLinks(e.target.value)}
                placeholder="github.com/username · linkedin.com/in/username · portfolio.dev"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Career Summary</span>
            <textarea
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg leading-relaxed"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Skills (comma-separated)</span>
            <input
              type="text"
              value={skillsText}
              onChange={(e) => setSkillsText(e.target.value)}
              placeholder="TypeScript, React, Node.js, Python, PostgreSQL, Docker"
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Experience & Internships</span>
            <textarea
              rows={5}
              value={experienceText}
              onChange={(e) => setExperienceText(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg leading-relaxed font-mono"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Key Projects</span>
            <textarea
              rows={5}
              value={projectsText}
              onChange={(e) => setProjectsText(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg leading-relaxed font-mono"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Education & Certifications</span>
            <textarea
              rows={3}
              value={educationText}
              onChange={(e) => setEducationText(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg leading-relaxed"
            />
          </label>
        </section>

        {/* Right: High-Thinking ATS Analyzer */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="pb-4 border-b border-slate-100">
            <h2 className="text-lg font-semibold text-slate-900">Deep ATS & Skill Analyzer</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Uses High Thinking reasoning to audit your resume against any role or job description.
            </p>
          </div>

          <div className="space-y-3">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Target Role / Internship</span>
              <input
                type="text"
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Paste Job Description (optional)</span>
              <textarea
                rows={3}
                value={jobDescription}
                onChange={(e) => setJobDescription(e.target.value)}
                placeholder="Paste a posting from Naukri, Internshala, LinkedIn, or Wellfound for exact keyword gap scoring..."
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <button
              type="button"
              onClick={handleDeepAnalyze}
              disabled={analyzing}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors disabled:opacity-60"
            >
              {analyzing ? 'Running High-Thinking Resume Audit...' : 'Run High-Thinking ATS Audit'}
            </button>
          </div>

          {analysis ? (
            <div className="space-y-5 pt-2">
              <div className="flex items-center justify-between gap-4 py-4 border-y border-slate-200">
                <div>
                  <p className="text-xs text-slate-500">ATS Readiness</p>
                  <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                    {analysis.atsScore}
                    <span className="text-sm font-normal text-slate-400"> / 100</span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSpeakReview}
                  disabled={speaking}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Volume2 className="w-4 h-4 text-[#0B57D0]" />
                  {speaking ? 'Speaking...' : "Listen to SRII's Review"}
                </button>
              </div>

              <p className="text-sm text-slate-700 leading-relaxed">{analysis.friendlyVerdict}</p>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-emerald-700">Strengths Standing Out</h3>
                <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5">
                  {analysis.strengths.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-amber-700">Gaps & Missing Keywords</h3>
                <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5">
                  {analysis.gaps.map((g, i) => (
                    <li key={i}>{g}</li>
                  ))}
                </ul>
              </div>

              {analysis.bulletRewrites.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold text-slate-900">Suggested Bullet Upgrades</h3>
                  {analysis.bulletRewrites.map((rw, idx) => (
                    <div key={idx} className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                      <p className="text-xs text-slate-500 line-through">{rw.before}</p>
                      <p className="text-sm text-slate-900 font-medium">{rw.after}</p>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-xs text-slate-600">{rw.why}</span>
                        <button
                          type="button"
                          onClick={() => handleApplyRewrite(rw.before, rw.after)}
                          className="text-xs font-medium text-[#0B57D0] hover:underline whitespace-nowrap"
                        >
                          Apply Rewrite
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {analysis.recommendedRoles.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 mb-1.5">Best-Fit Role Titles</h3>
                  <p className="text-sm text-slate-700">
                    {analysis.recommendedRoles.join(' · ')}
                  </p>
                </div>
              )}

              {analysis.detailedMarkdown && (
                <div className="pt-3 border-t border-slate-200 prose prose-sm max-w-none text-slate-700">
                  <ReactMarkdown>{analysis.detailedMarkdown}</ReactMarkdown>
                </div>
              )}
            </div>
          ) : (
            <div className="py-8 text-center border-t border-slate-100">
              <p className="text-sm text-slate-600">
                Upload an existing resume above or run an ATS audit to uncover keyword gaps, quantified bullet upgrades, and SRII AI Friend&apos;s spoken voice feedback.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
