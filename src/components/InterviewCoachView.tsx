import { useEffect, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  Mic,
  MicOff,
  Sparkles,
  Video,
  Volume2,
} from 'lucide-react';
import {
  evaluateInterviewAnswerWithAI,
  generateInterviewQuestionsWithAI,
  speakTextWithFallback,
} from '../lib/aiApi';
import {
  createGoogleMeetSpace,
  createInterviewPrepGoogleForm,
} from '../lib/workspace';
import type {
  ConfirmDialogRequest,
  InterviewEvalResult,
  InterviewQuestion,
  ResumeDoc,
  UserProfile,
} from '../types';

interface Props {
  profile: UserProfile | null;
  activeResume: ResumeDoc | null;
  accessToken: string | null;
  onRequireReconnect: () => void;
  onRequestConfirm: (req: ConfirmDialogRequest) => void;
  onNotify: (msg: string) => void;
}

function floatTo16BitPcmBase64(input: Float32Array): string {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64Pcm24kToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = bytes.byteLength / 2;
  const samples = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = view.getInt16(i * 2, true) / 32768;
  }
  return samples;
}

export function InterviewCoachView({
  profile,
  activeResume,
  accessToken,
  onRequireReconnect,
  onRequestConfirm,
  onNotify,
}: Props) {
  const [subTab, setSubTab] = useState<'voice' | 'qa'>('voice');
  const [roleTitle, setRoleTitle] = useState(profile?.targetRole || 'Software Engineering Intern');
  const [company, setCompany] = useState('Top Tech & Product Companies');
  const [voiceName, setVoiceName] = useState('Zephyr');

  // Live Voice API State
  const [liveStatus, setLiveStatus] = useState<'idle' | 'connecting' | 'live'>('idle');
  const [liveError, setLiveError] = useState('');
  const [transcripts, setTranscripts] = useState<Array<{ speaker: 'You' | 'SRII'; text: string }>>([]);
  const [imgError, setImgError] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const isLiveRef = useRef<boolean>(false);

  // Q&A Practice State
  const [questions, setQuestions] = useState<InterviewQuestion[]>([]);
  const [generatingQs, setGeneratingQs] = useState(false);
  const [qaError, setQaError] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [evals, setEvals] = useState<Record<string, InterviewEvalResult>>({});
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  // Workspace Links created
  const [meetLink, setMeetLink] = useState('');
  const [formResult, setFormResult] = useState<{ responderUri: string; editUrl: string } | null>(null);

  const stopLiveSession = () => {
    isLiveRef.current = false;
    setLiveStatus('idle');
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    activeSourcesRef.current = [];
    if (inputCtxRef.current) {
      void inputCtxRef.current.close();
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      void outputCtxRef.current.close();
      outputCtxRef.current = null;
    }
    nextStartTimeRef.current = 0;
  };

  useEffect(() => {
    return () => {
      stopLiveSession();
    };
  }, []);

  const schedulePcmPlayback = (base64Pcm: string) => {
    const ctx = outputCtxRef.current;
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const floats = base64Pcm24kToFloat32(base64Pcm);
    const audioBuffer = ctx.createBuffer(1, floats.length, 24000);
    audioBuffer.copyToChannel(floats, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startTime = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startTime);
    nextStartTimeRef.current = startTime + audioBuffer.duration;
    activeSourcesRef.current.push(source);
    source.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
    };
  };

  const clearPlaybackQueue = () => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    }
  };

  const startLiveSession = async () => {
    setLiveError('');
    setLiveStatus('connecting');
    setTranscripts([]);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${window.location.host}/api/live`);
      wsRef.current = ws;

      ws.onopen = () => {
        const resumeSummary = activeResume
          ? `${activeResume.headline}. Skills: ${activeResume.skills.join(', ')}. Projects: ${activeResume.projectsText.slice(0, 800)}`
          : `Skills: ${(profile?.skills ?? []).join(', ')}. Level: ${profile?.experienceLevel || 'Student'}`;

        ws.send(
          JSON.stringify({
            type: 'start',
            roleTitle,
            company,
            voiceName,
            resumeSummary,
          })
        );
      };

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'ready') {
          isLiveRef.current = true;
          setLiveStatus('live');

          // Attach microphone audio pipeline
          const source = inputCtx.createMediaStreamSource(stream);
          const processor = inputCtx.createScriptProcessor(4096, 1, 1);
          processorRef.current = processor;
          source.connect(processor);
          processor.connect(inputCtx.destination);

          processor.onaudioprocess = (e) => {
            if (!isLiveRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
              return;
            }
            const base64 = floatTo16BitPcmBase64(e.inputBuffer.getChannelData(0));
            wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
          };

          // Prompt SRII AI Friend to greet and ask Question #1
          ws.send(
            JSON.stringify({
              type: 'text',
              text: `Hi SRII AI Friend! I am ready to start my live mock interview for ${roleTitle} at ${company}. Please greet me and ask the first question.`,
            })
          );
        } else if (msg.type === 'audio' && msg.data) {
          schedulePcmPlayback(msg.data);
        } else if (msg.type === 'interrupted') {
          clearPlaybackQueue();
        } else if (msg.type === 'inputTranscript' && msg.text) {
          setTranscripts((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.speaker === 'You') {
              return [...prev.slice(0, -1), { speaker: 'You', text: last.text + msg.text }];
            }
            return [...prev, { speaker: 'You', text: msg.text }];
          });
        } else if (msg.type === 'outputTranscript' && msg.text) {
          setTranscripts((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.speaker === 'SRII') {
              return [...prev.slice(0, -1), { speaker: 'SRII', text: last.text + msg.text }];
            }
            return [...prev, { speaker: 'SRII', text: msg.text }];
          });
        } else if (msg.type === 'error') {
          setLiveError(msg.message || 'Live voice session encountered an error.');
          stopLiveSession();
        } else if (msg.type === 'closed') {
          stopLiveSession();
        }
      };

      ws.onerror = () => {
        setLiveError('Could not establish live voice connection. Please verify microphone access and try again.');
        stopLiveSession();
      };
    } catch (err) {
      setLiveError(
        err instanceof Error
          ? err.message
          : 'Microphone access is required for live voice interviews.'
      );
      stopLiveSession();
    }
  };

  const handleGenerateQuestions = async () => {
    setGeneratingQs(true);
    setQaError('');
    try {
      const res = await generateInterviewQuestionsWithAI({
        roleTitle,
        company,
        resume: activeResume ?? undefined,
      });
      setQuestions(res.questions || []);
      onNotify(`Prepared ${res.questions?.length || 0} tailored interview questions.`);
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Failed to generate questions.');
    } finally {
      setGeneratingQs(false);
    }
  };

  const handleEvaluateAnswer = async (q: InterviewQuestion) => {
    const answerText = (answers[q.id] || '').trim();
    if (!answerText) return;
    setEvaluatingId(q.id);
    setQaError('');
    try {
      const res = await evaluateInterviewAnswerWithAI({
        roleTitle,
        company,
        question: q.question,
        candidateAnswer: answerText,
      });
      setEvals((prev) => ({ ...prev, [q.id]: res }));
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Could not evaluate answer.');
    } finally {
      setEvaluatingId(null);
    }
  };

  const handleSpeakQuestion = async (id: string, text: string) => {
    setSpeakingId(id);
    try {
      await speakTextWithFallback({
        text,
        voiceName: 'Kore',
        style: 'Clear, supportive hiring manager asking an interview question aloud',
      });
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Speech playback failed.');
    } finally {
      setSpeakingId(null);
    }
  };

  const handleExportToGoogleForm = () => {
    if (!accessToken) {
      onRequireReconnect();
      return;
    }
    if (questions.length === 0) {
      setQaError('Generate your tailored questions first before exporting to Google Forms.');
      return;
    }
    onRequestConfirm({
      title: 'Create Interview Prep Quiz in Google Forms',
      description: `Stride will create a new Google Form in your Google account with ${questions.length} tailored practice questions for ${roleTitle}.`,
      details: [
        `Form Title: Stride Interview Prep — ${roleTitle} (${company})`,
        `Questions included: ${questions.length}`,
      ],
      confirmLabel: 'Create Google Form',
      onConfirm: async () => {
        const created = await createInterviewPrepGoogleForm(accessToken, {
          title: `Stride Interview Prep — ${roleTitle} (${company})`,
          questions: questions.map((q) => `[${q.category}] ${q.question}`),
        });
        setFormResult({ responderUri: created.responderUri, editUrl: created.editUrl });
        onNotify('Created your interactive interview prep quiz in Google Forms.');
      },
    });
  };

  const handleCreateMeetRoom = () => {
    if (!accessToken) {
      onRequireReconnect();
      return;
    }
    onRequestConfirm({
      title: 'Create Google Meet Mock Interview Space',
      description:
        'Stride will create a new Google Meet conference room in your Google account for peer mock interviews or mentor feedback sessions.',
      details: [`Purpose: Mock interview practice for ${roleTitle}`],
      confirmLabel: 'Create Meet Room',
      onConfirm: async () => {
        const space = await createGoogleMeetSpace(accessToken);
        setMeetLink(space.meetingUri);
        onNotify('Google Meet room created and ready to share.');
      },
    });
  };

  return (
    <div className="space-y-6">
      {/* Shared Context & Mode Switcher */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setSubTab('voice')}
              className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === 'voice' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Live Voice Mock Interview
            </button>
            <button
              type="button"
              onClick={() => setSubTab('qa')}
              className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === 'qa' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Tailored Question Bank & STAR Evaluator
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCreateMeetRoom}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Video className="w-3.5 h-3.5 text-[#0B57D0]" />
              Create Google Meet Room
            </button>
            <button
              type="button"
              onClick={handleExportToGoogleForm}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#0B57D0]" />
              Export Quiz to Google Forms
            </button>
          </div>
        </div>

        {(meetLink || formResult) && (
          <div className="flex flex-wrap items-center gap-4 text-xs bg-slate-50 border border-slate-200 rounded-lg px-4 py-3">
            {meetLink && (
              <a
                href={meetLink}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[#0B57D0] hover:underline"
              >
                Join Google Meet Room: {meetLink}
              </a>
            )}
            {formResult && (
              <a
                href={formResult.editUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[#0B57D0] hover:underline"
              >
                Open Google Form Prep Quiz
              </a>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Role you are interviewing for</span>
            <input
              type="text"
              value={roleTitle}
              onChange={(e) => setRoleTitle(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Target Company / Sector</span>
            <input
              type="text"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Coach Voice Persona</span>
            <select
              value={voiceName}
              onChange={(e) => setVoiceName(e.target.value)}
              disabled={liveStatus !== 'idle'}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="Zephyr">Zephyr (Warm & Natural)</option>
              <option value="Kore">Kore (Clear Mentor)</option>
              <option value="Puck">Puck (Energetic)</option>
              <option value="Charon">Charon (Executive)</option>
              <option value="Fenrir">Fenrir (Deep Technical)</option>
            </select>
          </label>
        </div>
      </section>

      {subTab === 'voice' ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-5 pb-5 border-b border-slate-100">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-full overflow-hidden border border-slate-200 bg-slate-100 shrink-0">
                {!imgError ? (
                  <img
                    src="./src/assets/images/coach_avatar_maya_1795435879455.jpg"
                    alt="SRII AI Friend portrait"
                    referrerPolicy="no-referrer"
                    onError={() => setImgError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-sm font-semibold text-slate-600">
                    SRII
                  </div>
                )}
              </div>
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Real-Time Voice Interview with SRII AI Friend
                </h2>
                <p className="text-sm text-slate-600 mt-0.5">
                  Speak naturally using your microphone — SRII AI Friend listens in real time, asks follow-ups on your projects, and coaches your delivery.
                </p>
              </div>
            </div>

            {liveStatus === 'idle' ? (
              <button
                type="button"
                onClick={startLiveSession}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors whitespace-nowrap"
              >
                <Mic className="w-4 h-4" />
                Start Live Voice Interview
              </button>
            ) : (
              <button
                type="button"
                onClick={stopLiveSession}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors whitespace-nowrap"
              >
                <MicOff className="w-4 h-4" />
                {liveStatus === 'connecting' ? 'Connecting...' : 'End Voice Session'}
              </button>
            )}
          </div>

          {liveError && (
            <div className="p-3.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {liveError}
            </div>
          )}

          <div className="min-h-[260px] max-h-[420px] overflow-y-auto bg-slate-50 border border-slate-200 rounded-lg p-5 space-y-4">
            {transcripts.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-12">
                <p className="text-sm font-medium text-slate-800">
                  {liveStatus === 'live'
                    ? 'Connected — SRII AI Friend is speaking. Talk naturally whenever you are ready.'
                    : 'Click Start Live Voice Interview to begin a two-way spoken mock round.'}
                </p>
                <p className="text-xs text-slate-500 mt-1 max-w-md">
                  You can interrupt SRII mid-sentence just like a real interview, and live transcripts appear right here for review.
                </p>
              </div>
            ) : (
              transcripts.map((t, idx) => (
                <div
                  key={idx}
                  className={`flex flex-col ${t.speaker === 'You' ? 'items-end' : 'items-start'}`}
                >
                  <span className="text-xs font-medium text-slate-500 mb-1">{t.speaker}</span>
                  <div
                    className={`max-w-xl px-4 py-2.5 rounded-lg text-sm leading-relaxed ${
                      t.speaker === 'You'
                        ? 'bg-[#0B57D0] text-white'
                        : 'bg-white border border-slate-200 text-slate-800'
                    }`}
                  >
                    {t.text}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      ) : (
        <section className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Resume-Grounded Practice Questions (High Thinking Mode)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Generates behavioral, technical, and project deep-dive questions specific to your active resume.
              </p>
            </div>
            <button
              type="button"
              onClick={handleGenerateQuestions}
              disabled={generatingQs}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-60 whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              {generatingQs ? 'Generating Tailored Set...' : 'Generate 6 Practice Questions'}
            </button>
          </div>

          {qaError && (
            <div className="p-3.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {qaError}
            </div>
          )}

          {questions.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
              <p className="text-sm text-slate-600">
                Click Generate 6 Practice Questions to build a personalized mock round based on your resume skills and projects.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {questions.map((q, idx) => {
                const evaluation = evals[q.id];
                return (
                  <article
                    key={q.id || idx}
                    className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="text-xs text-slate-500">
                          Question {String(idx + 1).padStart(2, '0')} · {q.category} · {q.difficulty}
                        </p>
                        <h3 className="text-base font-semibold text-slate-900 mt-1 leading-snug">
                          {q.question}
                        </h3>
                        <p className="text-xs text-slate-600 mt-1">Why interviewers ask this: {q.whyAsked}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSpeakQuestion(q.id, q.question)}
                        disabled={speakingId === q.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap shrink-0"
                      >
                        <Volume2 className="w-3.5 h-3.5 text-[#0B57D0]" />
                        {speakingId === q.id ? 'Playing...' : 'Read Aloud'}
                      </button>
                    </div>

                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={answers[q.id] || ''}
                        onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                        placeholder="Draft your spoken response using Situation, Task, Action, and Result..."
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <details className="text-xs text-slate-600">
                          <summary className="cursor-pointer font-medium text-slate-700 hover:text-slate-900">
                            View key points & model answer
                          </summary>
                          <div className="mt-2 p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2 max-w-2xl">
                            <p className="font-medium text-slate-800">
                              Hit these points: {q.keyPointsToHit.join(' · ')}
                            </p>
                            <p className="text-slate-700 leading-relaxed">{q.sampleAnswer}</p>
                          </div>
                        </details>

                        <button
                          type="button"
                          onClick={() => handleEvaluateAnswer(q)}
                          disabled={evaluatingId === q.id || !(answers[q.id] || '').trim()}
                          className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          {evaluatingId === q.id ? 'Evaluating...' : "Get SRII's Feedback"}
                        </button>
                      </div>
                    </div>

                    {evaluation && (
                      <div className="pt-4 border-t border-slate-200 space-y-3">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-sm font-medium text-slate-900">{evaluation.encouragement}</p>
                          <span className="text-base font-bold font-mono tabular-nums text-[#0B57D0]">
                            {evaluation.score}/100
                          </span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                          <div>
                            <p className="font-semibold text-emerald-700 mb-1">What worked</p>
                            <ul className="list-disc pl-4 space-y-1 text-slate-700">
                              {evaluation.whatWorked.map((w, i) => (
                                <li key={i}>{w}</li>
                              ))}
                            </ul>
                          </div>
                          <div>
                            <p className="font-semibold text-amber-700 mb-1">How to sharpen</p>
                            <ul className="list-disc pl-4 space-y-1 text-slate-700">
                              {evaluation.howToLevelUp.map((h, i) => (
                                <li key={i}>{h}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
                        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 leading-relaxed">
                          <span className="font-semibold block mb-1">Polished STAR Rewrite:</span>
                          {evaluation.upgradedAnswer}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
