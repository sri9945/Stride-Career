import { useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import type { ConfirmDialogRequest } from '../types';

interface Props {
  request: ConfirmDialogRequest | null;
  onClose: () => void;
}

export function ConfirmModal({ request, onClose }: Props) {
  const [busy, setBusy] = useState(false);

  if (!request) return null;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await request.onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-slate-200">
          <div className="flex items-center gap-3">
            <ShieldCheck className="w-5 h-5 text-[#0B57D0] shrink-0" />
            <h3 id="confirm-modal-title" className="text-base font-semibold text-slate-900">
              {request.title}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close confirmation dialog"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4">
          <p className="text-sm text-slate-700 leading-relaxed">{request.description}</p>
          {request.details && request.details.length > 0 && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-1.5">
              {request.details.map((line, i) => (
                <p key={i} className="text-xs text-slate-700 font-mono break-words">
                  {line}
                </p>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 px-6 py-4 bg-slate-50 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={busy}
            className={`px-4 py-2 text-sm font-medium text-white rounded-lg transition-colors whitespace-nowrap ${
              request.tone === 'danger'
                ? 'bg-red-600 hover:bg-red-700'
                : 'bg-[#0B57D0] hover:bg-[#0842A0]'
            } disabled:opacity-60`}
          >
            {busy ? 'Processing...' : request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
