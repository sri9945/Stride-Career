import { ShieldCheck, Trash2, X } from 'lucide-react';

interface Props {
  open: boolean;
  onClose: () => void;
  onClearConversation?: () => void;
}

export function ConversationalTermsModal({ open, onClose, onClearConversation }: Props) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="conv-terms-title"
    >
      <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#0B57D0] shrink-0" />
            <h2 id="conv-terms-title" className="text-base font-semibold text-slate-900">
              SRII AI Friend — Conversational Terms &amp; Privacy Disclosure
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close conversational terms"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4 text-sm text-slate-700 leading-relaxed max-h-[70vh] overflow-y-auto">
          <div>
            <h3 className="text-xs font-semibold text-slate-900">1. Session-Only Chat Memory</h3>
            <p className="text-xs text-slate-600 mt-1">
              Conversations with SRII AI Friend stay in your active browser session and are not published or shared with other users. Only items you explicitly save (resumes, applications, notes, and deadlines) are stored in your private Firestore database scoped strictly to your verified Google account.
            </p>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-900">2. Context Shared With AI Models</h3>
            <p className="text-xs text-slate-600 mt-1">
              When you message SRII AI Friend, upload a resume for ATS scoring, or practice a voice interview, only the relevant prompt and career context (target role, skills, resume draft, and application counts) are sent securely through Stride&apos;s server routes to Gemini to generate your response.
            </p>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-900">3. Explicit Confirmation for Google Workspace</h3>
            <p className="text-xs text-slate-600 mt-1">
              SRII AI Friend never sends a Gmail email, creates a Google Calendar event, adds a Google Task, generates a Google Form, or opens a Google Meet room silently. Every outbound Workspace action requires your explicit click inside a confirmation dialog.
            </p>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-900">4. In-Memory Token Safety</h3>
            <p className="text-xs text-slate-600 mt-1">
              Your Google Workspace access token is held strictly in browser memory (never persisted to localStorage or sessionStorage) and is wiped immediately when you close the tab or sign out. Use &ldquo;Reconnect Google Workspace &amp; Calendar&rdquo; anytime to grant a fresh session token.
            </p>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-900">5. Advisory Career Guidance</h3>
            <p className="text-xs text-slate-600 mt-1">
              ATS scores, cover letters, interview evaluations, and course suggestions are AI-assisted recommendations—always review recruiter emails, salary numbers, and deadlines before final submission.
            </p>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          {onClearConversation ? (
            <button
              type="button"
              onClick={() => {
                onClearConversation();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Chat History
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] whitespace-nowrap"
          >
            Understood
          </button>
        </div>
      </div>
    </div>
  );
}
