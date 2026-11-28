import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { Brain, Link2, RefreshCw, Send, ShieldCheck, Upload, Volume2 } from 'lucide-react';
import { sendCoachChatMessage, speakTextWithFallback } from '../lib/aiApi';
import type { ApplicationDoc, DeadlineItem, ResumeDoc, UserProfile } from '../types';

interface Props {
  profile: UserProfile | null;
  activeResume: ResumeDoc | null;
  applications: ApplicationDoc[];
  deadlines: DeadlineItem[];
  clearTrigger?: number;
  onOpenConversationalTerms: () => void;
  onConnectAllApps: () => Promise<void> | void;
  onReconnectWorkspace: () => Promise<void> | void;
  onGoToResumeUpload: () => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
}

const STARTER_PROMPTS = [
  'Which of my 50 portals should I prioritize this week for paid tech internships?',
  'Help me write a warm LinkedIn cold message to a hiring manager after applying.',
  'How should I structure my next 14 days to turn saved roles into interview calls?',
  'Give me a calm strategy to compare two offers and negotiate stipend politely.',
];

export function MayaCoachChatView({
  profile,
  activeResume,
  applications,
  deadlines,
  clearTrigger = 0,
  onOpenConversationalTerms,
  onConnectAllApps,
  onReconnectWorkspace,
  onGoToResumeUpload,
}: Props) {
  const buildWelcomeMessage = (): ChatMessage => ({
    id: `welcome_${Date.now()}`,
    role: 'model',
    text: `Hey ${profile?.displayName?.split(' ')[0] || 'friend'} — I'm **SRII AI Friend**, your personal AI career companion here in Stride. I can see your active resume, ${applications.length} tracked application${applications.length === 1 ? '' : 's'}, and ${deadlines.filter((d) => !d.completed).length} upcoming deadline${deadlines.filter((d) => !d.completed).length === 1 ? '' : 's'}.\n\nYou can also run quick commands anytime: \`/dediscloseourconversationalterms\`, \`/connectallapps\`, or \`/reconnectgoogleworkspaceandcalendar\`. What's on your mind today?`,
  });

  const [messages, setMessages] = useState<ChatMessage[]>([buildWelcomeMessage()]);
  const [input, setInput] = useState('');
  const [highThinking, setHighThinking] = useState(false);
  const [sending, setSending] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [imgError, setImgError] = useState(false);

  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (clearTrigger > 0) {
      setMessages([buildWelcomeMessage()]);
      setError('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearTrigger]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending) return;
    setError('');
    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', text };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');

    const lower = text.toLowerCase();
    const hasTermsCmd = lower.includes('/dediscloseourconversationalterms');
    const hasConnectAllCmd = lower.includes('/connectallapps');
    const hasReconnectWsCmd = lower.includes('/reconnectgoogleworkspaceandcalendar');

    if (hasTermsCmd || hasConnectAllCmd || hasReconnectWsCmd) {
      setSending(true);
      const responses: string[] = [];
      try {
        if (hasTermsCmd) {
          onOpenConversationalTerms();
          responses.push(
            '**Conversational Terms & Privacy Disclosure opened:**\n- Conversations with SRII AI Friend stay in your active browser session only.\n- Only items you explicitly save (resumes, applications, notes, deadlines) are stored in your private Firestore database.\n- Every outbound Google Workspace action (Gmail, Calendar, Tasks, Forms, Meet) requires your explicit confirmation click first.\n- Your Google Workspace token stays strictly in browser memory and clears on sign-out or tab close.'
          );
        }
        if (hasConnectAllCmd) {
          await onConnectAllApps();
          responses.push(
            '**All 50 Job & Internship Portals Connected:** Activated all 50 platforms across Corporate, Campus/Internship, Startup/Tech, Govt/PSU, Freelance, and Global Remote ecosystems in your priority profile.'
          );
        }
        if (hasReconnectWsCmd) {
          await onReconnectWorkspace();
          responses.push(
            '**Google Workspace & Calendar Reconnection triggered:** Completed fresh OAuth consent for Gmail, Google Calendar, Google Tasks, Google Forms, and Google Meet.'
          );
        }

        setMessages((prev) => [
          ...prev,
          { id: `m_${Date.now()}`, role: 'model', text: responses.join('\n\n') },
        ]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to complete that command right now.');
      } finally {
        setSending(false);
      }
      return;
    }

    setSending(true);
    try {
      const userContext = {
        displayName: profile?.displayName,
        targetRole: profile?.targetRole,
        experienceLevel: profile?.experienceLevel,
        preferredCity: profile?.preferredCity,
        skills: activeResume?.skills?.length ? activeResume.skills : profile?.skills,
        resumeHeadline: activeResume?.headline,
        atsScore: activeResume?.atsScore,
        applicationCount: applications.length,
        interviewingCount: applications.filter((a) => a.status === 'interviewing').length,
        upcomingDeadlines: deadlines
          .filter((d) => !d.completed)
          .slice(0, 4)
          .map((d) => `${d.title} (${d.dueAtIso.slice(0, 10)})`),
      };

      const { reply } = await sendCoachChatMessage({
        history: messages.map((m) => ({ role: m.role, text: m.text })),
        message: text,
        highThinking,
        userContext,
      });

      setMessages((prev) => [
        ...prev,
        { id: `m_${Date.now()}`, role: 'model', text: reply || 'I am here whenever you want to continue.' },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach SRII AI Friend right now.');
    } finally {
      setSending(false);
    }
  };

  const handleSpeak = async (msg: ChatMessage) => {
    setSpeakingId(msg.id);
    try {
      const plain = msg.text.replace(/[#*_`>-]/g, ' ').slice(0, 1200);
      await speakTextWithFallback({
        text: plain,
        voiceName: 'Kore',
        style: 'Friendly, encouraging career mentor giving thoughtful advice',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audio playback failed.');
    } finally {
      setSpeakingId(null);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl flex flex-col h-[calc(100vh-148px)] min-h-[540px] overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full overflow-hidden border border-slate-200 bg-slate-100 shrink-0">
            {!imgError ? (
              <img
                src="./src/assets/images/coach_avatar_maya_1795435879455.jpg"
                alt="SRII AI Friend"
                referrerPolicy="no-referrer"
                onError={() => setImgError(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs font-semibold text-slate-600">
                SRII
              </div>
            )}
          </div>
          <div>
            <h1 className="text-base font-semibold text-slate-900">SRII AI Friend — Your Career Companion</h1>
            <p className="text-xs text-slate-500">
              Multi-turn personalized career coaching grounded in your resume, applications, and deadlines
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenConversationalTerms}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#0B57D0]" />
            Conversational Terms
          </button>
          <button
            type="button"
            onClick={() => setHighThinking((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              highThinking
                ? 'bg-blue-50 text-[#0B57D0] border-blue-200'
                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <Brain className="w-3.5 h-3.5" />
            High Thinking Mode: {highThinking ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      {/* Quick Action Bar */}
      <div className="px-6 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onGoToResumeUpload}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 whitespace-nowrap"
        >
          <Upload className="w-3.5 h-3.5 text-[#0B57D0]" />
          Upload Resume for ATS Score
        </button>
        <button
          type="button"
          onClick={() => void handleSend('/connectallapps')}
          disabled={sending}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 whitespace-nowrap"
        >
          <Link2 className="w-3.5 h-3.5 text-[#0B57D0]" />
          /connectallapps
        </button>
        <button
          type="button"
          onClick={() => void handleSend('/reconnectgoogleworkspaceandcalendar')}
          disabled={sending}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5 text-[#0B57D0]" />
          /reconnectgoogleworkspaceandcalendar
        </button>
        <button
          type="button"
          onClick={() => void handleSend('/dediscloseourconversationalterms')}
          disabled={sending}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 whitespace-nowrap"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-[#0B57D0]" />
          /dediscloseourconversationalterms
        </button>
      </div>

      {/* Scrollable Thread */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 bg-[#FAFBFD]">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-2xl rounded-xl px-4 py-3 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-[#0B57D0] text-white'
                  : 'bg-white border border-slate-200 text-slate-800'
              }`}
            >
              {msg.role === 'model' ? (
                <div className="prose prose-sm max-w-none text-slate-800">
                  <ReactMarkdown>{msg.text}</ReactMarkdown>
                </div>
              ) : (
                <p className="whitespace-pre-wrap">{msg.text}</p>
              )}
            </div>
            {msg.role === 'model' && (
              <button
                type="button"
                onClick={() => handleSpeak(msg)}
                disabled={speakingId === msg.id}
                className="mt-1.5 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-[#0B57D0]"
              >
                <Volume2 className="w-3.5 h-3.5" />
                {speakingId === msg.id ? 'Playing...' : 'Listen'}
              </button>
            )}
          </div>
        ))}

        {sending && (
          <div className="flex items-start">
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-500">
              {highThinking
                ? 'SRII AI Friend is thinking deeply through your career strategy...'
                : 'SRII AI Friend is replying...'}
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Starter prompts */}
      {messages.length <= 1 && (
        <div className="px-6 py-3 border-t border-slate-100 bg-white flex flex-wrap gap-2">
          {STARTER_PROMPTS.map((p, i) => (
            <button
              key={i}
              type="button"
              onClick={() => handleSend(p)}
              className="text-xs text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-3 py-1.5 text-left transition-colors"
            >
              {p}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="px-6 py-2 bg-red-50 border-t border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        className="px-6 py-4 bg-white border-t border-slate-200 flex items-center gap-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask SRII AI Friend anything or run /connectallapps, /reconnectgoogleworkspaceandcalendar..."
          className="flex-1 px-4 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="inline-flex items-center gap-1.5 px-5 py-2.5 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-50 whitespace-nowrap"
        >
          <Send className="w-4 h-4" />
          Send
        </button>
      </form>
    </div>
  );
}
