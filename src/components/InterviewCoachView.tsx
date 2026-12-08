import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  MessageSquarePlus,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Sparkles,
  Video,
  Volume2,
} from 'lucide-react';
import {
  evaluateFollowUpWithAI,
  evaluateInterviewAnswerWithAI,
  generateInterviewQuestionsWithAI,
  sendCoachChatMessage,
  speakTextWithFallback,
} from '../lib/aiApi';
import {
  downloadGeneratedJdPdf,
  generateInterviewReportPdf,
} from '../lib/jobDescriptionPdf';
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

interface FollowUpEval {
  score: number;
  feedback: string;
  improvedResponse: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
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

const ROUND_TYPES = [
  'Mixed Panel',
  'Technical & Coding',
  'System Design',
  'Behavioral (STAR)',
  'Resume Deep-Dive',
] as const;

const DIFFICULTY_BARS = [
  'Intern / Fresher',
  'Junior / Mid-Level',
  'FAANG Bar',
] as const;

function scoreWidthClass(pct: number): string {
  if (pct >= 95) return 'w-full';
  if (pct >= 85) return 'w-11/12';
  if (pct >= 75) return 'w-4/5';
  if (pct >= 65) return 'w-2/3';
  if (pct >= 55) return 'w-3/5';
  if (pct >= 45) return 'w-1/2';
  if (pct >= 30) return 'w-1/3';
  if (pct >= 15) return 'w-1/5';
  return 'w-1/12';
}

const PREP_SESSION_KEY = 'stride_interview_prep_session:v2';

export function InterviewCoachView({
  profile,
  activeResume,
  accessToken,
  onRequireReconnect,
  onRequestConfirm,
  onNotify,
}: Props) {
  const [subTab, setSubTab] = useState<'voice' | 'qa'>('qa');
  const [roleTitle, setRoleTitle] = useState(profile?.targetRole || 'Software Engineering Intern');
  const [company, setCompany] = useState('Top Tech & Product Companies');
  const [roundType, setRoundType] = useState<string>('Mixed Panel');
  const [difficulty, setDifficulty] = useState<string>('Intern / Fresher');
  const [voiceName, setVoiceName] = useState('Zephyr');

  // Live Voice API + Browser Voice Fallback State
  const [liveStatus, setLiveStatus] = useState<'idle' | 'connecting' | 'live' | 'browser_voice'>('idle');
  const [liveError, setLiveError] = useState('');
  const [transcripts, setTranscripts] = useState<Array<{ speaker: 'You' | 'SRII'; text: string }>>([]);
  const [browserVoiceInput, setBrowserVoiceInput] = useState('');
  const [browserListening, setBrowserListening] = useState(false);
  const [browserReplying, setBrowserReplying] = useState(false);
  const [imgError, setImgError] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const isLiveRef = useRef<boolean>(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  // Q&A Practice, Rubric, Dictation & Follow-Up Probing State
  const [questions, setQuestions] = useState<InterviewQuestion[]>([]);
  const [generatingQs, setGeneratingQs] = useState(false);
  const [qaError, setQaError] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [evals, setEvals] = useState<Record<string, InterviewEvalResult>>({});
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [dictatingId, setDictatingId] = useState<string | null>(null);

  // Follow-up probe state per question id
  const [followUpAnswers, setFollowUpAnswers] = useState<Record<string, string>>({});
  const [followUpEvals, setFollowUpEvals] = useState<Record<string, FollowUpEval>>({});
  const [evaluatingFollowUpId, setEvaluatingFollowUpId] = useState<string | null>(null);

  // Workspace Links created
  const [meetLink, setMeetLink] = useState('');
  const [formResult, setFormResult] = useState<{ responderUri: string; editUrl: string } | null>(null);

  // Restore cached interview prep session on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(PREP_SESSION_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        roleTitle?: string;
        company?: string;
        roundType?: string;
        difficulty?: string;
        questions?: InterviewQuestion[];
        answers?: Record<string, string>;
        evals?: Record<string, InterviewEvalResult>;
        followUpAnswers?: Record<string, string>;
        followUpEvals?: Record<string, FollowUpEval>;
      };
      if (Array.isArray(saved.questions) && saved.questions.length > 0) {
        if (saved.roleTitle) setRoleTitle(saved.roleTitle);
        if (saved.company) setCompany(saved.company);
        if (saved.roundType) setRoundType(saved.roundType);
        if (saved.difficulty) setDifficulty(saved.difficulty);
        setQuestions(saved.questions);
        setAnswers(saved.answers ?? {});
        setEvals(saved.evals ?? {});
        setFollowUpAnswers(saved.followUpAnswers ?? {});
        setFollowUpEvals(saved.followUpEvals ?? {});
      }
    } catch {
      // ignore corrupted session
    }
  }, []);

  // Persist interview prep progress automatically
  useEffect(() => {
    if (typeof window === 'undefined' || questions.length === 0) return;
    try {
      window.localStorage.setItem(
        PREP_SESSION_KEY,
        JSON.stringify({
          roleTitle,
          company,
          roundType,
          difficulty,
          questions,
          answers,
          evals,
          followUpAnswers,
          followUpEvals,
        })
      );
    } catch {
      // ignore storage quota
    }
  }, [roleTitle, company, roundType, difficulty, questions, answers, evals, followUpAnswers, followUpEvals]);

  const stopSpeechRecognition = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    setDictatingId(null);
    setBrowserListening(false);
  };

  const stopLiveSession = () => {
    isLiveRef.current = false;
    setLiveStatus('idle');
    stopSpeechRecognition();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const startBrowserVoiceFallback = async (reason?: string) => {
    stopLiveSession();
    setLiveError(reason ? `${reason} Switched automatically to Browser Voice Mock mode.` : '');
    setLiveStatus('browser_voice');
    const opening = `Hi! I'm SRII AI Friend running your ${roundType} mock interview for ${roleTitle} at ${company} (${difficulty}). First question: Walk me through your strongest project on your resume and the toughest trade-off you solved.`;
    setTranscripts([{ speaker: 'SRII', text: opening }]);
    try {
      await speakTextWithFallback({ text: opening, voiceName });
    } catch {
      // keep text visible even if speech synthesis is muted
    }
  };

  const handleBrowserVoiceSend = async (spokenTextOverride?: string) => {
    const userText = (spokenTextOverride ?? browserVoiceInput).trim();
    if (!userText || browserReplying) return;
    setBrowserVoiceInput('');
    const nextHistory = [...transcripts, { speaker: 'You' as const, text: userText }];
    setTranscripts(nextHistory);
    setBrowserReplying(true);
    try {
      const chatHistory = nextHistory.slice(0, -1).map((t) => ({
        role: t.speaker === 'You' ? ('user' as const) : ('model' as const),
        text: t.text,
      }));
      const prompt = `[LIVE MOCK INTERVIEW — Role: ${roleTitle}, Company: ${company}, Round: ${roundType}, Difficulty: ${difficulty}] Candidate answered: "${userText}". Give 2 crisp sentences of coaching feedback, then ask ONE sharp follow-up or next interview question.`;
      const res = await sendCoachChatMessage({
        history: chatHistory,
        message: prompt,
        highThinking: false,
        userContext: {
          targetRole: roleTitle,
          skills: activeResume?.skills ?? profile?.skills ?? [],
        },
      });
      const reply =
        res.reply?.trim() ||
        `Good clarity! Try adding a concrete performance metric next time. Follow-up: What edge case or scaling limit would you tackle first in production at ${company}?`;
      setTranscripts((prev) => [...prev, { speaker: 'SRII', text: reply }]);
      try {
        await speakTextWithFallback({ text: reply, voiceName });
      } catch {
        // ignore playback error
      }
    } finally {
      setBrowserReplying(false);
    }
  };

  const toggleBrowserVoiceMic = () => {
    if (browserListening) {
      stopSpeechRecognition();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setLiveError('Browser microphone dictation is unavailable here — type your reply below and press Send.');
      return;
    }
    stopSpeechRecognition();
    const rec = new Ctor();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = 'en-US';
    let finalChunk = '';
    rec.onresult = (ev) => {
      let combined = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        combined += ev.results[i][0].transcript;
        if (ev.results[i].isFinal) {
          finalChunk += ev.results[i][0].transcript + ' ';
        }
      }
      setBrowserVoiceInput((finalChunk || combined).trim());
    };
    rec.onerror = () => {
      setBrowserListening(false);
    };
    rec.onend = () => {
      setBrowserListening(false);
      if (finalChunk.trim()) {
        void handleBrowserVoiceSend(finalChunk.trim());
      }
    };
    recognitionRef.current = rec;
    setBrowserListening(true);
    rec.start();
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

      const connectTimeout = window.setTimeout(() => {
        if (!isLiveRef.current) {
          void startBrowserVoiceFallback('Real-time audio stream timed out.');
        }
      }, 6500);

      ws.onopen = () => {
        const resumeSummary = activeResume
          ? `${activeResume.headline}. Skills: ${activeResume.skills.join(', ')}. Projects: ${activeResume.projectsText.slice(0, 800)}`
          : `Skills: ${(profile?.skills ?? []).join(', ')}. Level: ${profile?.experienceLevel || 'Student'}`;

        ws.send(
          JSON.stringify({
            type: 'start',
            roleTitle,
            company,
            roundType,
            difficulty,
            voiceName,
            resumeSummary,
          })
        );
      };

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'ready') {
          window.clearTimeout(connectTimeout);
          isLiveRef.current = true;
          setLiveStatus('live');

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

          ws.send(
            JSON.stringify({
              type: 'text',
              text: `Hi SRII AI Friend! I am ready to start my ${roundType} (${difficulty}) live mock interview for ${roleTitle} at ${company}. Please greet me and ask the first question.`,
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
          window.clearTimeout(connectTimeout);
          void startBrowserVoiceFallback(msg.message || 'Gemini Live stream is currently busy.');
        } else if (msg.type === 'closed') {
          window.clearTimeout(connectTimeout);
          if (isLiveRef.current) stopLiveSession();
        }
      };

      ws.onerror = () => {
        window.clearTimeout(connectTimeout);
        void startBrowserVoiceFallback('Live audio WebSocket unavailable in this host.');
      };
    } catch {
      void startBrowserVoiceFallback('Live microphone stream unavailable.');
    }
  };

  const toggleAnswerDictation = (qId: string) => {
    if (dictatingId === qId) {
      stopSpeechRecognition();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setQaError('Voice dictation is not supported in this browser. Please type your response.');
      return;
    }
    stopSpeechRecognition();
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    const baseText = (answers[qId] || '').trim();
    rec.onresult = (ev) => {
      let spoken = '';
      for (let i = 0; i < ev.results.length; i++) {
        spoken += ev.results[i][0].transcript;
      }
      setAnswers((prev) => ({
        ...prev,
        [qId]: [baseText, spoken.trim()].filter(Boolean).join(' '),
      }));
    };
    rec.onerror = () => {
      setDictatingId(null);
    };
    rec.onend = () => {
      setDictatingId(null);
    };
    recognitionRef.current = rec;
    setDictatingId(qId);
    rec.start();
  };

  const handleGenerateQuestions = async () => {
    setGeneratingQs(true);
    setQaError('');
    try {
      const res = await generateInterviewQuestionsWithAI({
        roleTitle,
        company,
        resume: activeResume ?? undefined,
        roundType,
        difficulty,
      });
      setQuestions(res.questions || []);
      setAnswers({});
      setEvals({});
      setFollowUpAnswers({});
      setFollowUpEvals({});
      onNotify(`Prepared ${res.questions?.length || 0} ${roundType} questions (${difficulty}).`);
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
        roundType,
        difficulty,
      });
      setEvals((prev) => ({ ...prev, [q.id]: res }));
      onNotify(`Scored ${res.score}/100 with 4-dimension rubric & follow-up probe.`);
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Could not evaluate answer.');
    } finally {
      setEvaluatingId(null);
    }
  };

  const handleEvaluateFollowUp = async (q: InterviewQuestion, probeQuestion: string) => {
    const fAns = (followUpAnswers[q.id] || '').trim();
    if (!fAns) return;
    setEvaluatingFollowUpId(q.id);
    setQaError('');
    try {
      const res = await evaluateFollowUpWithAI({
        roleTitle,
        company,
        question: q.question,
        followUpQuestion: probeQuestion,
        followUpAnswer: fAns,
      });
      setFollowUpEvals((prev) => ({ ...prev, [q.id]: res }));
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Could not score follow-up answer.');
    } finally {
      setEvaluatingFollowUpId(null);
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

  const handleExportPrepPdf = () => {
    if (questions.length === 0) {
      setQaError('Generate practice questions first before exporting your Interview Readiness PDF.');
      return;
    }
    const pdf = generateInterviewReportPdf({
      roleTitle,
      company,
      roundType,
      difficulty,
      candidateName: profile?.displayName || activeResume?.fullName || 'Candidate',
      questions,
      answers,
      evals,
    });
    downloadGeneratedJdPdf(pdf);
    onNotify(`Downloaded ${pdf.filename} (${pdf.sizeKb} KB).`);
  };

  const handleClearSession = () => {
    setQuestions([]);
    setAnswers({});
    setEvals({});
    setFollowUpAnswers({});
    setFollowUpEvals({});
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(PREP_SESSION_KEY);
    }
    onNotify('Cleared saved interview prep session.');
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
        `Round: ${roundType} · ${difficulty}`,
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
      details: [`Purpose: ${roundType} mock interview for ${roleTitle}`],
      confirmLabel: 'Create Meet Room',
      onConfirm: async () => {
        const space = await createGoogleMeetSpace(accessToken);
        setMeetLink(space.meetingUri);
        onNotify('Google Meet room created and ready to share.');
      },
    });
  };

  const readinessStats = useMemo(() => {
    const list = Object.values(evals);
    if (list.length === 0) return null;
    const avg = (fn: (e: InterviewEvalResult) => number) =>
      Math.round(list.reduce((sum, e) => sum + fn(e), 0) / list.length);
    return {
      evaluatedCount: list.length,
      overallAvg: avg((e) => e.score || 0),
      technicalAvg: avg((e) => e.rubric?.technicalDepth ?? e.score),
      starAvg: avg((e) => e.rubric?.starStructure ?? e.score),
      clarityAvg: avg((e) => e.rubric?.clarity ?? e.score),
      alignmentAvg: avg((e) => e.rubric?.roleAlignment ?? e.score),
    };
  }, [evals]);

  return (
    <div className="space-y-6">
      {/* Shared Context, Round Selector & Mode Switcher */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setSubTab('qa')}
              className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === 'qa' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              4-Dim Rubric Q&amp;A &amp; Follow-Up Coach
            </button>
            <button
              type="button"
              onClick={() => setSubTab('voice')}
              className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === 'voice' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Live Voice Mock Interview
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {questions.length > 0 && (
              <button
                type="button"
                onClick={handleExportPrepPdf}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Export Prep Report PDF
              </button>
            )}
            <button
              type="button"
              onClick={handleCreateMeetRoom}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Video className="w-3.5 h-3.5 text-[#0B57D0]" />
              Create Meet Room
            </button>
            <button
              type="button"
              onClick={handleExportToGoogleForm}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#0B57D0]" />
              Export to Google Forms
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Target Role</span>
            <input
              type="text"
              value={roleTitle}
              onChange={(e) => setRoleTitle(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Company / Sector</span>
            <input
              type="text"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Interview Round Focus</span>
            <select
              value={roundType}
              onChange={(e) => setRoundType(e.target.value)}
              disabled={liveStatus !== 'idle'}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              {ROUND_TYPES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Difficulty Bar</span>
            <select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value)}
              disabled={liveStatus !== 'idle'}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              {DIFFICULTY_BARS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Coach Voice</span>
            <select
              value={voiceName}
              onChange={(e) => setVoiceName(e.target.value)}
              disabled={liveStatus !== 'idle'}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="Zephyr">Zephyr (Warm &amp; Natural)</option>
              <option value="Kore">Kore (Clear Mentor)</option>
              <option value="Puck">Puck (Energetic)</option>
              <option value="Charon">Charon (Executive)</option>
              <option value="Fenrir">Fenrir (Deep Technical)</option>
            </select>
          </label>
        </div>
      </section>

      {subTab === 'voice' ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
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
                  Real-Time Voice Mock Interview ({roundType})
                </h2>
                <p className="text-sm text-slate-600 mt-0.5">
                  Powered by Gemini 4 Live audio streaming with automatic Browser Voice Mock failover so voice practice always works seamlessly.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {liveStatus === 'idle' ? (
                <>
                  <button
                    type="button"
                    onClick={() => void startLiveSession()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors whitespace-nowrap"
                  >
                    <Mic className="w-4 h-4" />
                    Start Live Audio Round
                  </button>
                  <button
                    type="button"
                    onClick={() => void startBrowserVoiceFallback()}
                    className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Volume2 className="w-4 h-4 text-[#0B57D0]" />
                    Browser Voice Mode
                  </button>
                </>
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
          </div>

          {liveError && (
            <div className="p-3.5 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg">
              {liveError}
            </div>
          )}

          <div className="min-h-[260px] max-h-[420px] overflow-y-auto bg-slate-50 border border-slate-200 rounded-lg p-5 space-y-4">
            {transcripts.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-12">
                <p className="text-sm font-medium text-slate-800">
                  {liveStatus === 'live'
                    ? 'Connected — SRII AI Friend is speaking. Talk naturally whenever you are ready.'
                    : 'Click Start Live Audio Round (or Browser Voice Mode) to begin a spoken mock interview.'}
                </p>
                <p className="text-xs text-slate-500 mt-1 max-w-md">
                  Tailored to {roleTitle} at {company} · {roundType} · {difficulty}.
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

          {liveStatus === 'browser_voice' && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={toggleBrowserVoiceMic}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border whitespace-nowrap ${
                  browserListening
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {browserListening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5 text-[#0B57D0]" />}
                {browserListening ? 'Stop Listening' : 'Speak Answer'}
              </button>
              <input
                type="text"
                value={browserVoiceInput}
                onChange={(e) => setBrowserVoiceInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleBrowserVoiceSend();
                  }
                }}
                placeholder="Speak via mic or type your spoken answer here..."
                className="flex-1 min-w-[220px] px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
              <button
                type="button"
                onClick={() => void handleBrowserVoiceSend()}
                disabled={browserReplying || !browserVoiceInput.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                {browserReplying ? 'Coaching...' : 'Send Reply'}
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="space-y-4">
          {/* Session Readiness Dashboard */}
          {readinessStats && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Award className="w-4 h-4 text-[#0B57D0]" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Live Interview Readiness Scoreboard ({readinessStats.evaluatedCount}/{questions.length} evaluated)
                  </h3>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-base font-bold font-mono tabular-nums text-emerald-700">
                    {readinessStats.overallAvg}/100 Overall
                  </span>
                  <button
                    type="button"
                    onClick={handleClearSession}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset Session
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                {[
                  { label: 'Technical Depth', value: readinessStats.technicalAvg },
                  { label: 'STAR Structure', value: readinessStats.starAvg },
                  { label: 'Clarity & Conciseness', value: readinessStats.clarityAvg },
                  { label: 'Role Alignment', value: readinessStats.alignmentAvg },
                ].map((metric) => (
                  <div key={metric.label} className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600 font-medium">{metric.label}</span>
                      <span className="font-mono font-bold text-slate-900">{metric.value}%</span>
                    </div>
                    <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full bg-[#0B57D0] rounded-full transition-all ${scoreWidthClass(metric.value)}`}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Resume-Grounded {roundType} Panel ({difficulty})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Dictate or type your responses for 4-dimension rubric scoring, STAR rewrites, and realistic interviewer follow-up probes.
              </p>
            </div>
            <button
              type="button"
              onClick={handleGenerateQuestions}
              disabled={generatingQs}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-60 whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              {generatingQs ? 'Generating Tailored Set...' : `Generate 6 ${roundType} Questions`}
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
                Choose your round focus and difficulty above, then click Generate to start a tailored mock interview with 4-dimension scoring and PDF report export.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {questions.map((q, idx) => {
                const evaluation = evals[q.id];
                const followUpEval = followUpEvals[q.id];
                const isDictating = dictatingId === q.id;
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
                        placeholder="Type or dictate your spoken response using Situation, Task, Action, and Result..."
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={() => toggleAnswerDictation(q.id)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border ${
                              isDictating
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {isDictating ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5 text-[#0B57D0]" />}
                            {isDictating ? 'Stop Dictating' : 'Dictate Answer'}
                          </button>

                          <details className="text-xs text-slate-600">
                            <summary className="cursor-pointer font-medium text-slate-700 hover:text-slate-900">
                              View key points &amp; model answer
                            </summary>
                            <div className="mt-2 p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2 max-w-2xl">
                              <p className="font-medium text-slate-800">
                                Hit these points: {q.keyPointsToHit.join(' · ')}
                              </p>
                              <p className="text-slate-700 leading-relaxed">{q.sampleAnswer}</p>
                            </div>
                          </details>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleEvaluateAnswer(q)}
                          disabled={evaluatingId === q.id || !(answers[q.id] || '').trim()}
                          className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          {evaluatingId === q.id ? 'Scoring 4-Dim Rubric...' : 'Evaluate with 4-Dim Rubric'}
                        </button>
                      </div>
                    </div>

                    {evaluation && (
                      <div className="pt-4 border-t border-slate-200 space-y-4">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-sm font-medium text-slate-900">{evaluation.encouragement}</p>
                          <span className="text-base font-bold font-mono tabular-nums text-[#0B57D0]">
                            {evaluation.score}/100
                          </span>
                        </div>

                        {/* 4-Dimension Rubric Breakdown */}
                        {evaluation.rubric && (
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                            {[
                              { label: 'Technical Depth', val: evaluation.rubric.technicalDepth },
                              { label: 'STAR Structure', val: evaluation.rubric.starStructure },
                              { label: 'Clarity', val: evaluation.rubric.clarity },
                              { label: 'Role Alignment', val: evaluation.rubric.roleAlignment },
                            ].map((r) => (
                              <div key={r.label} className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-600">{r.label}</span>
                                  <span className="font-mono font-semibold text-slate-900">{r.val}%</span>
                                </div>
                                <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full bg-[#0B57D0] rounded-full ${scoreWidthClass(r.val)}`}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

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

                        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 leading-relaxed space-y-1.5">
                          <span className="font-semibold block">Polished STAR Rewrite:</span>
                          <p>{evaluation.upgradedAnswer}</p>
                          {evaluation.keyTakeaway && (
                            <p className="text-[#0B57D0] font-medium pt-1">
                              Key Takeaway: {evaluation.keyTakeaway}
                            </p>
                          )}
                        </div>

                        {/* Interactive Live Follow-Up Probe */}
                        {evaluation.followUpQuestion && (
                          <div className="p-4 bg-blue-50/60 border border-blue-200 rounded-lg space-y-2.5">
                            <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                              <MessageSquarePlus className="w-3.5 h-3.5 text-[#0B57D0]" />
                              <span>Interviewer Follow-Up Probe</span>
                            </p>
                            <p className="text-xs text-slate-800 font-medium leading-relaxed">
                              &ldquo;{evaluation.followUpQuestion}&rdquo;
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                value={followUpAnswers[q.id] || ''}
                                onChange={(e) =>
                                  setFollowUpAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                                }
                                placeholder="Answer the interviewer's follow-up probe to test depth..."
                                className="flex-1 min-w-[220px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  void handleEvaluateFollowUp(q, evaluation.followUpQuestion!)
                                }
                                disabled={
                                  evaluatingFollowUpId === q.id || !(followUpAnswers[q.id] || '').trim()
                                }
                                className="px-3 py-1.5 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-50 whitespace-nowrap"
                              >
                                {evaluatingFollowUpId === q.id ? 'Scoring Probe...' : 'Score Follow-Up'}
                              </button>
                            </div>
                            {followUpEval && (
                              <div className="p-3 bg-white border border-blue-200 rounded-md text-xs space-y-1">
                                <div className="flex items-center justify-between">
                                  <span className="font-semibold text-emerald-700 inline-flex items-center gap-1">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Follow-Up Coaching
                                  </span>
                                  <span className="font-mono font-bold text-[#0B57D0]">
                                    {followUpEval.score}/100
                                  </span>
                                </div>
                                <p className="text-slate-700">{followUpEval.feedback}</p>
                                <p className="text-slate-600 pt-1">
                                  <strong className="text-slate-800">Sharper Probe Reply:</strong>{' '}
                                  {followUpEval.improvedResponse}
                                </p>
                              </div>
                            )}
                          </div>
                        )}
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
