import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { ArrowUpRight, BookOpen, CheckSquare, StickyNote } from 'lucide-react';
import { recommendCoursesWithAI } from '../lib/aiApi';
import { createNoteDoc } from '../lib/store';
import { createGoogleTask } from '../lib/workspace';
import type {
  ConfirmDialogRequest,
  CourseRecommendation,
  GroundingSource,
  ResumeDoc,
  UserProfile,
} from '../types';

interface Props {
  uid: string;
  profile: UserProfile | null;
  activeResume: ResumeDoc | null;
  accessToken: string | null;
  onRequireReconnect: () => void;
  onRequestConfirm: (req: ConfirmDialogRequest) => void;
  onNotify: (msg: string) => void;
}

export function CoursesGrowthView({
  uid,
  profile,
  activeResume,
  accessToken,
  onRequireReconnect,
  onRequestConfirm,
  onNotify,
}: Props) {
  const [targetRole, setTargetRole] = useState(profile?.targetRole || 'Full-Stack / SDE Intern');
  const [missingSkillsText, setMissingSkillsText] = useState('System Design, Docker, Cloud Deployment, SQL Tuning');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [courses, setCourses] = useState<CourseRecommendation[]>([]);
  const [roadmapMarkdown, setRoadmapMarkdown] = useState('');
  const [sources, setSources] = useState<GroundingSource[]>([]);

  const handleFetchCourses = async () => {
    setLoading(true);
    setError('');
    try {
      const currentSkills = activeResume?.skills?.length
        ? activeResume.skills
        : profile?.skills ?? ['React', 'TypeScript', 'Python'];
      const missingSkills = missingSkillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await recommendCoursesWithAI({
        targetRole: targetRole.trim() || 'Software Engineer',
        currentSkills,
        missingSkills,
      });
      setCourses(res.courses || []);
      setRoadmapMarkdown(res.roadmapMarkdown || '');
      setSources(res.sources || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch course recommendations.');
    } finally {
      setLoading(false);
    }
  };

  const handleAddToTasks = (course: CourseRecommendation) => {
    if (!accessToken) {
      onRequireReconnect();
      return;
    }
    onRequestConfirm({
      title: 'Add Course Milestone to Google Tasks',
      description: `Stride will add "${course.title}" as a learning task in your Google Tasks list.`,
      details: [
        `Provider: ${course.provider} (${course.duration})`,
        `Target Skill: ${course.skillTarget}`,
      ],
      confirmLabel: 'Add to Google Tasks',
      onConfirm: async () => {
        await createGoogleTask(accessToken, {
          title: `Complete course: ${course.title} (${course.provider})`,
          notes: `Skill goal: ${course.skillTarget}\nLink: ${course.url}`,
        });
        onNotify(`Added "${course.title}" to Google Tasks.`);
      },
    });
  };

  const handleSaveCourseNote = async (course: CourseRecommendation) => {
    await createNoteDoc(uid, {
      title: `Study Plan: ${course.title}`,
      body: `Provider: ${course.provider} (${course.cost}, ${course.duration})\nSkill: ${course.skillTarget}\nWhy it matters: ${course.whyMarketDemandsIt}\nURL: ${course.url}`,
      category: 'Courses',
      pinned: false,
    });
    onNotify(`Saved "${course.title}" to your Career Notes.`);
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Market-Demand Skill & Course Recommendations
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Grounded via live Google Search across NPTEL, SWAYAM, Skill India Digital, Coursera, freeCodeCamp, and official vendor tracks.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <label className="block md:col-span-4">
            <span className="text-xs font-medium text-slate-600">Target Role / Internship</span>
            <input
              type="text"
              value={targetRole}
              onChange={(e) => setTargetRole(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </label>
          <label className="block md:col-span-5">
            <span className="text-xs font-medium text-slate-600">Skills to strengthen (comma-separated)</span>
            <input
              type="text"
              value={missingSkillsText}
              onChange={(e) => setMissingSkillsText(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </label>
          <div className="md:col-span-3">
            <button
              type="button"
              onClick={handleFetchCourses}
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-60 whitespace-nowrap"
            >
              <BookOpen className="w-4 h-4" />
              {loading ? 'Searching Courses...' : 'Find Courses'}
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="p-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {loading && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-40 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      )}

      {!loading && courses.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {courses.map((course, idx) => (
            <article
              key={idx}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <h2 className="text-base font-semibold text-slate-900 leading-snug">
                    {course.title}
                  </h2>
                  {course.url && (
                    <a
                      href={course.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${course.title}`}
                      className="p-1 text-slate-500 hover:text-[#0B57D0] shrink-0"
                    >
                      <ArrowUpRight className="w-4 h-4" />
                    </a>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-1.5">
                  {course.provider} · {course.level} · {course.duration} · {course.cost}
                </p>
                <p className="text-xs font-medium text-slate-800 mt-2">
                  Target Skill: {course.skillTarget}
                </p>
                <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                  {course.whyMarketDemandsIt}
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleSaveCourseNote(course)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  <StickyNote className="w-3.5 h-3.5" />
                  Save Note
                </button>
                <button
                  type="button"
                  onClick={() => handleAddToTasks(course)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  Add to Tasks
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {roadmapMarkdown && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">SRII AI Friend&apos;s 4-Week Study Roadmap</h2>
          <div className="prose prose-sm max-w-none text-slate-700">
            <ReactMarkdown>{roadmapMarkdown}</ReactMarkdown>
          </div>
          {sources.length > 0 && (
            <div className="pt-3 border-t border-slate-100 flex flex-wrap gap-x-4 gap-y-1">
              {sources.slice(0, 6).map((s, i) => (
                <a
                  key={i}
                  href={s.uri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-[#0B57D0] hover:underline truncate max-w-[240px]"
                >
                  {s.title}
                </a>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
