import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Mail,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { formatJobDescriptionWithAI } from '../lib/aiApi';
import {
  buildDeterministicFormattedJd,
  downloadGeneratedJdPdf,
  generateJobDescriptionPdf,
} from '../lib/jobDescriptionPdf';
import type { DiscoveredJob, FormattedJobDescription, ResumeDoc } from '../types';

interface Props {
  open: boolean;
  job: DiscoveredJob | null;
  activeResume: ResumeDoc | null;
  onClose: () => void;
  onOneTapApply?: (job: DiscoveredJob) => void;
}

function formatHostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function JobDescriptionPdfModal({
  open,
  job,
  activeResume,
  onClose,
  onOneTapApply,
}: Props) {
  const [tab, setTab] = useState<'formatted' | 'pdf'>('formatted');
  const [formattedJd, setFormattedJd] = useState<FormattedJobDescription | null>(null);
  const [enhancing, setEnhancing] = useState(false);
  const [enhanceNote, setEnhanceNote] = useState('');

  useEffect(() => {
    if (!open || !job) {
      setFormattedJd(null);
      setEnhanceNote('');
      return;
    }
    setTab('formatted');
    setEnhanceNote('');
    setFormattedJd(buildDeterministicFormattedJd(job, activeResume));
  }, [open, job, activeResume]);

  const generatedPdf = useMemo(() => {
    if (!formattedJd) return null;
    try {
      return generateJobDescriptionPdf(formattedJd);
    } catch {
      return null;
    }
  }, [formattedJd]);

  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string>('');

  useEffect(() => {
    if (!generatedPdf) {
      setPdfPreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(generatedPdf.blob);
    setPdfPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [generatedPdf]);

  const handleEnhanceWithAi = async () => {
    if (!job) return;
    setEnhancing(true);
    setEnhanceNote('');
    try {
      const upgraded = await formatJobDescriptionWithAI({
        job,
        resume: activeResume ?? undefined,
      });
      setFormattedJd(upgraded);
      setEnhanceNote(
        upgraded.generatedBy === 'ai'
          ? 'Refined by AI into executive bullet structure & tailored match advice.'
          : 'Structured cleanly from live job listing text.'
      );
    } catch {
      setEnhanceNote('Kept clean structured job description preview.');
    } finally {
      setEnhancing(false);
    }
  };

  if (!open || !job || !formattedJd) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Formatted Job Description for ${job.roleTitle}`}
    >
      <div className="w-full max-w-4xl max-h-[90vh] bg-white border border-slate-200 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-white">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#0B57D0] flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>
                Formatted Job Description &amp; A4 PDF Preview · {formattedJd.portalName}
              </span>
            </p>
            <h2 className="text-lg font-bold text-slate-900 mt-0.5 leading-snug truncate">
              {formattedJd.roleTitle}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {formattedJd.company} · {formattedJd.roleType} · {formattedJd.location}
              {formattedJd.stipendOrSalary ? ` · ${formattedJd.stipendOrSalary}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close job description preview"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-md shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab & Action Toolbar */}
        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setTab('formatted')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === 'formatted'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Formatted JD
            </button>
            <button
              type="button"
              onClick={() => setTab('pdf')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === 'pdf'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Live PDF Preview ({generatedPdf?.sizeKb || 0} KB · {generatedPdf?.pageCount || 1}p)
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleEnhanceWithAi()}
              disabled={enhancing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0B57D0] bg-white border border-blue-200 rounded-lg hover:bg-blue-50 disabled:opacity-60 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {enhancing
                ? 'Refining JD with AI...'
                : formattedJd.generatedBy === 'ai'
                  ? 'AI Enhanced ✓'
                  : 'Enhance JD with AI'}
            </button>

            {generatedPdf && (
              <button
                type="button"
                onClick={() => downloadGeneratedJdPdf(generatedPdf)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download JD PDF
              </button>
            )}
          </div>
        </div>

        {/* Body Content */}
        <div className="flex-1 overflow-y-auto p-6 bg-slate-50/40">
          {enhanceNote && (
            <div className="mb-4 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{enhanceNote}</span>
            </div>
          )}

          {tab === 'formatted' ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6 shadow-sm">
              {/* Verified Source Credibility Strip */}
              <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-lg space-y-1.5">
                <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0B57D0] shrink-0" />
                  <span>Verified Source Credibility Links</span>
                </p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                  {formattedJd.applyUrl && (
                    <a
                      href={formattedJd.applyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#0B57D0] hover:underline"
                    >
                      Official Listing ({formatHostLabel(formattedJd.applyUrl)})
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </a>
                  )}
                  {formattedJd.sourceUrl && formattedJd.sourceUrl !== formattedJd.applyUrl && (
                    <a
                      href={formattedJd.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-[#0B57D0] hover:underline"
                    >
                      Source Portal ({formattedJd.portalName})
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {formattedJd.applyEmail && (
                    <span className="inline-flex items-center gap-1 text-emerald-800 font-medium font-mono">
                      <Mail className="w-3.5 h-3.5 shrink-0" />
                      {formattedJd.applyEmail}
                    </span>
                  )}
                </div>
              </div>

              {/* Overview */}
              <section className="space-y-1.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B57D0]">
                  Role Overview
                </h3>
                <p className="text-sm text-slate-700 leading-relaxed">{formattedJd.overview}</p>
              </section>

              {/* Responsibilities & Requirements Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B57D0]">
                    Key Responsibilities
                  </h3>
                  <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5 leading-relaxed">
                    {formattedJd.responsibilities.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </section>

                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B57D0]">
                    Required Qualifications
                  </h3>
                  <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5 leading-relaxed">
                    {formattedJd.requirements.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </section>
              </div>

              {/* Nice to have + Perks */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-slate-100">
                {formattedJd.niceToHave.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Preferred / Nice to Have
                    </h3>
                    <ul className="space-y-1.5 text-xs text-slate-700 list-disc pl-4 leading-relaxed">
                      {formattedJd.niceToHave.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </section>
                )}

                {formattedJd.benefitsAndPerks.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Compensation, Work Mode &amp; Perks
                    </h3>
                    <ul className="space-y-1.5 text-xs text-slate-700 list-disc pl-4 leading-relaxed">
                      {formattedJd.benefitsAndPerks.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>

              {/* Candidate Alignment & Tailored Tips */}
              <section className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Your Eligibility &amp; Application Strategy
                  </h3>
                  <span className="text-xs font-mono font-semibold text-emerald-700">
                    {formattedJd.matchScore}% Match
                  </span>
                </div>
                <p className="text-xs text-slate-700">{formattedJd.eligibilityNotes}</p>
                {formattedJd.matchedSkills.length > 0 && (
                  <p className="text-xs text-slate-600">
                    <span className="font-semibold text-slate-800">Matched Resume Skills:</span>{' '}
                    {formattedJd.matchedSkills.join(' · ')}
                  </p>
                )}
                {formattedJd.applicationTips.length > 0 && (
                  <ul className="space-y-1 text-xs text-slate-700 list-disc pl-4 pt-1">
                    {formattedJd.applicationTips.map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col h-[560px]">
              {pdfPreviewUrl ? (
                <iframe
                  src={`${pdfPreviewUrl}#toolbar=1&navpanes=0`}
                  title={`Job Description PDF Preview — ${formattedJd.roleTitle}`}
                  className="w-full h-full border-0"
                />
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-500 gap-3">
                  <FileText className="w-8 h-8 text-slate-400" />
                  <p className="text-sm">PDF preview is ready for download.</p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            {formattedJd.applyUrl && (
              <a
                href={formattedJd.applyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-[#0B57D0] hover:underline"
              >
                Verify Official Posting
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            )}
            <span className="text-slate-500 font-mono">{generatedPdf?.filename}</span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Close
            </button>
            {onOneTapApply && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOneTapApply(job);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0]"
              >
                <Zap className="w-3.5 h-3.5" />
                One-Tap Apply
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
