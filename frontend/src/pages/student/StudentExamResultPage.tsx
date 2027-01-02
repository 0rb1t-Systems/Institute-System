import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet';
import AnimatedPage from '@/components/AnimatedPage';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { useData } from '@/contexts/DataContext';
import { getExamResultById } from '@/lib/api';
import { Printer, ArrowLeft, Award, Loader2 } from 'lucide-react';
import { formatDate, cn } from '@/lib/utils';
import {
  getExamScorePercent,
  getExamTotalMarks,
  getLetterGrade,
  getGradePoints,
  isCoursePassed,
} from '@/lib/examPass';
import { getCombinedExamWithBonus } from '@/lib/assignmentBonus';
import { getUserMessage } from '@/lib/mapError';
import { MESSAGES } from '@/lib/messages';
import { useAuth } from '@/contexts/AuthContext';
import { getInstitutionGradeScale } from '@/lib/gradingScale';

/**
 * Student grading detail — opened from Gradebook "View".
 * Program gradebook: one table for diploma or course. Legacy single-result view still supported.
 */
const StudentExamResultPage = () => {
  const params = useParams();
  const resultId = params.resultId || params.examId;
  const navigate = useNavigate();
  const location = useLocation();
  const gradeRowFromNav = location.state?.gradeRow || null;
  const programGradebook =
    location.state?.programGradebook ||
    (location.state?.diplomaGradebook
      ? {
          ...location.state.diplomaGradebook,
          kind: 'diploma',
          programId: location.state.diplomaGradebook.diplomaId,
        }
      : null);
  const { institution } = useAuth();
  const gradeScale = useMemo(() => getInstitutionGradeScale(institution), [institution]);
  const { results, exams, courses, allClasses: classes, assignments, assignmentSubmissions } = useData();
  const [fetchedResult, setFetchedResult] = useState(() => location.state?.result || null);
  const [loading, setLoading] = useState(
    !location.state?.result && !gradeRowFromNav && !programGradebook
  );
  const [fetchError, setFetchError] = useState(null);

  const contextResult = useMemo(() => {
    if (!resultId) return null;
    return (
      results.find((r) => r.id === resultId) ||
      results.find((r) => r.exam_id === resultId) ||
      null
    );
  }, [results, resultId]);

  const result = contextResult || fetchedResult;

  useEffect(() => {
    if (programGradebook?.courses?.length) {
      setLoading(false);
      setFetchError(null);
      return;
    }
    if (contextResult) {
      setFetchedResult(contextResult);
      setLoading(false);
      setFetchError(null);
      return;
    }
    if (!resultId || String(resultId).startsWith('diploma-') || String(resultId).startsWith('program-')) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    getExamResultById(resultId)
      .then((row) => {
        if (cancelled) return;
        if (!row) {
          setFetchError('Result not found.');
          setFetchedResult(null);
        } else {
          setFetchedResult(row);
          setFetchError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFetchError(getUserMessage(err, { context: 'StudentExamResultPage', fallback: MESSAGES.LOAD_FAILED }));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resultId, contextResult, programGradebook]);

  const exam = useMemo(() => {
    if (!result) return null;
    return exams.find((e) => e.id === result.exam_id) || null;
  }, [result, exams]);

  const course = useMemo(() => {
    if (!exam?.course_id) return null;
    return courses.find((c) => c.id === exam.course_id) || null;
  }, [exam, courses]);

  const classData = useMemo(() => {
    if (!exam?.class_id) return null;
    return classes.find((c) => c.id === exam.class_id) || null;
  }, [exam, classes]);

  const gradingRows = useMemo(() => {
    const rows = [];

    if (result) {
      const totalMarks = exam ? getExamTotalMarks(exam) : Number(result.total_marks) || 100;
      const score = Number(result.score ?? result.final_score ?? 0);
      const percentage = getExamScorePercent(score, exam || { total_marks: totalMarks });
      const letter = getLetterGrade(percentage, gradeScale);
      const points = getGradePoints(percentage, gradeScale);
      const passed = isCoursePassed(percentage, gradeScale);

      rows.push({
        key: 'exam',
        component: exam?.title || gradeRowFromNav?.courseName || 'Final Exam',
        type: 'Exam',
        score,
        total: totalMarks,
        percentage,
        grade: letter,
        points,
        status: passed ? 'Pass' : 'Fail',
      });

      // Assignment bonus points for same class/course (gradebook only)
      const relatedAssignments = (assignments || []).filter(
        (a) =>
          a.counts_toward_grade !== false &&
          a.class_id === exam?.class_id &&
          (!a.course_id || !exam?.course_id || a.course_id === exam.course_id)
      );
      relatedAssignments.forEach((a) => {
        const sub = (assignmentSubmissions || []).find(
          (s) => s.assignment_id === a.id && s.student_id === result.student_id && s.score != null
        );
        if (!sub) return;
        const bonusScore = Number(sub.score);
        const bonusTotal = Number(a.total_marks) || 0;
        rows.push({
          key: `assign-${a.id}`,
          component: a.title || 'Assignment',
          type: 'Bonus',
          score: bonusScore,
          total: bonusTotal,
          percentage: bonusTotal > 0 ? (bonusScore / bonusTotal) * 100 : 0,
          grade: '—',
          points: '—',
          status: 'Bonus',
        });
      });
    } else if (gradeRowFromNav) {
      rows.push({
        key: 'nav',
        component: gradeRowFromNav.courseName || 'Course',
        type: 'Course',
        score: gradeRowFromNav.score,
        total: gradeRowFromNav.total,
        percentage: gradeRowFromNav.percentage,
        grade: gradeRowFromNav.grade,
        points: gradeRowFromNav.points,
        status: gradeRowFromNav.status,
      });
    }

    return rows;
  }, [result, exam, assignments, assignmentSubmissions, gradeRowFromNav, gradeScale]);

  const courseTotals = useMemo(() => {
    if (result) {
      const totalMarks = exam ? getExamTotalMarks(exam) : Number(result.total_marks) || 100;
      const examScore = Number(result.score ?? result.final_score ?? 0);
      const primaryCourseId =
        exam?.course_id ||
        (exam?.class_id ? classes.find((c) => c.id === exam.class_id)?.course_id : null) ||
        null;
      const combined = getCombinedExamWithBonus({
        studentId: result.student_id,
        classId: exam?.class_id,
        courseId: exam?.course_id || null,
        examScore,
        examTotal: totalMarks,
        assignments,
        submissions: assignmentSubmissions,
        classPrimaryCourseId: primaryCourseId,
      });
      const percentage = Math.round(combined.percentage);
      return {
        score: combined.combinedScore,
        totalMarks: combined.examTotal,
        percentage,
        letter: getLetterGrade(percentage, gradeScale),
        points: getGradePoints(percentage, gradeScale),
        passed: isCoursePassed(percentage, gradeScale),
      };
    }

    const score = Number(gradeRowFromNav?.score ?? 0);
    const totalMarks = Number(gradeRowFromNav?.total) || 100;
    const percentage = Math.round(
      gradeRowFromNav?.percentage != null ? Number(gradeRowFromNav.percentage) : (score / totalMarks) * 100
    );
    return {
      score,
      totalMarks,
      percentage,
      letter: getLetterGrade(percentage, gradeScale),
      points: getGradePoints(percentage, gradeScale),
      passed: gradeRowFromNav?.status === 'Pass' || isCoursePassed(percentage, gradeScale),
    };
  }, [result, exam, classes, assignments, assignmentSubmissions, gradeRowFromNav, gradeScale]);

  if (loading) {
    return (
      <div className="p-8 text-center flex items-center justify-center gap-2 text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin" /> Loading grading…
      </div>
    );
  }

  // Program gradebook: one unified table (diploma or course) after View from list.
  if (programGradebook?.courses?.length) {
    const programCourses = programGradebook.courses;
    const showSemester = programCourses.some((c) => c.semesterName);
    const graded = programCourses.filter((c) => c.score !== '-' && c.status !== 'Pending');
    const passedCount = graded.filter((c) => c.status === 'Pass').length;
    const failedCount = graded.filter((c) => c.status === 'Fail').length;
    const totalPoints = graded.reduce((sum, c) => sum + (Number(c.points) || 0), 0);
    const gpa = graded.length > 0 ? (totalPoints / graded.length).toFixed(2) : '0.00';
    const isDiploma = programGradebook.kind === 'diploma';
    const formatProgramScore = (row) => {
      if (row.score === '-' || row.score == null) return '—';
      if (row.total !== '-' && row.total != null) return `${row.score} / ${row.total}`;
      return String(row.score);
    };

    return (
      <AnimatedPage>
        <Helmet>
          <title>Gradebook - {programGradebook.title || 'Program'}</title>
        </Helmet>

        <div className="max-w-5xl mx-auto pb-20 print:max-w-none print:pb-0 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
            <Button variant="ghost" onClick={() => navigate('/portal/gradebook')} className="justify-start w-full sm:w-auto">
              <ArrowLeft className="mr-2 h-4 w-4" /> Back to Gradebook
            </Button>
            <Button variant="outline" onClick={() => window.print()} className="w-full sm:w-auto">
              <Printer className="mr-2 h-4 w-4" /> Print
            </Button>
          </div>

          <div>
            <h1 className="text-2xl font-bold text-white">{programGradebook.title || 'Program'}</h1>
            <p className="text-slate-400 mt-1">
              {isDiploma
                ? `${programCourses.length} course${programCourses.length !== 1 ? 's' : ''} in one gradebook`
                : 'Course gradebook'}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card className="bg-slate-900/60 border-slate-800">
              <CardContent className="p-4 text-center">
                <div className="text-xs uppercase text-slate-500 font-semibold">GPA</div>
                <div className="text-2xl font-bold text-white mt-1 tabular-nums">{gpa}</div>
              </CardContent>
            </Card>
            <Card className="bg-slate-900/60 border-slate-800">
              <CardContent className="p-4 text-center">
                <div className="text-xs uppercase text-slate-500 font-semibold">Graded</div>
                <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                  {graded.length}
                  <span className="text-sm text-slate-500 font-normal"> / {programCourses.length}</span>
                </div>
              </CardContent>
            </Card>
            <Card className="bg-slate-900/60 border-slate-800">
              <CardContent className="p-4 text-center">
                <div className="text-xs uppercase text-slate-500 font-semibold">Passed</div>
                <div className="text-2xl font-bold text-emerald-400 mt-1 tabular-nums">{passedCount}</div>
              </CardContent>
            </Card>
            <Card className="bg-slate-900/60 border-slate-800">
              <CardContent className="p-4 text-center">
                <div className="text-xs uppercase text-slate-500 font-semibold">Failed</div>
                <div className="text-2xl font-bold text-rose-400 mt-1 tabular-nums">{failedCount}</div>
              </CardContent>
            </Card>
          </div>

          <Card className="bg-slate-900/60 border-slate-800 overflow-hidden print:bg-white print:border">
            <CardHeader className="border-b border-slate-800 print:border-slate-200">
              <CardTitle className="text-base text-slate-100 print:text-black">
                {isDiploma ? 'Program Gradebook' : 'Course Gradebook'}
              </CardTitle>
              <CardDescription>
                {isDiploma ? 'All diploma courses in one table' : 'Marks for this course'}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="border-slate-800 hover:bg-transparent bg-slate-950/50 print:bg-slate-100">
                      {showSemester ? (
                        <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider pl-5">
                          Semester
                        </TableHead>
                      ) : null}
                      <TableHead
                        className={cn(
                          'text-slate-500 font-semibold text-[11px] uppercase tracking-wider',
                          !showSemester && 'pl-5',
                        )}
                      >
                        Course
                      </TableHead>
                      <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center">
                        Score
                      </TableHead>
                      <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center">
                        Mark %
                      </TableHead>
                      <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center">
                        Grade
                      </TableHead>
                      <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center hidden sm:table-cell">
                        Points
                      </TableHead>
                      <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-right pr-5">
                        Status
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {programCourses.map((row, i) => {
                      const pending = row.score === '-' || row.status === 'Pending';
                      return (
                        <TableRow
                          key={`${row.courseCode || row.courseName}-${i}`}
                          className="border-slate-800/80 print:border-slate-200"
                        >
                          {showSemester ? (
                            <TableCell className="pl-5 py-3 text-slate-400 text-sm print:text-black">
                              {row.semesterName || '—'}
                            </TableCell>
                          ) : null}
                          <TableCell className={cn('py-3', !showSemester && 'pl-5')}>
                            <div className="font-medium text-white print:text-black">{row.courseName}</div>
                            {row.courseCode ? (
                              <div className="text-[11px] text-slate-500 font-mono mt-0.5">{row.courseCode}</div>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-center py-3 font-semibold tabular-nums text-slate-100 print:text-black">
                            {formatProgramScore(row)}
                          </TableCell>
                          <TableCell className="text-center py-3 tabular-nums text-slate-200 print:text-black">
                            {pending ? '—' : `${Math.round(Number(row.percentage) || 0)}%`}
                          </TableCell>
                          <TableCell className="text-center py-3 font-bold text-white print:text-black">
                            {row.grade || '—'}
                          </TableCell>
                          <TableCell className="text-center py-3 hidden sm:table-cell font-mono text-sm text-slate-300 print:text-black">
                            {pending ? '—' : Number(row.points || 0).toFixed(1)}
                          </TableCell>
                          <TableCell className="text-right pr-5 py-3">
                            <Badge
                              variant="secondary"
                              className={cn(
                                'font-medium border',
                                row.status === 'Pass' && 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25',
                                row.status === 'Fail' && 'bg-rose-500/10 text-rose-400 border-rose-500/25',
                                row.status === 'Pending' && 'bg-slate-800/60 text-slate-500 border-slate-700',
                              )}
                            >
                              {row.status || 'Pending'}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </div>
      </AnimatedPage>
    );
  }

  if ((!result && !gradeRowFromNav) || fetchError) {
    return (
      <div className="p-8 text-center space-y-4">
        <p className="text-slate-400">{fetchError || 'Grading record not found.'}</p>
        <Button variant="outline" onClick={() => navigate('/portal/gradebook')}>
          <ArrowLeft className="mr-2 h-4 w-4" /> Back to Gradebook
        </Button>
      </div>
    );
  }

  const totalMarks = courseTotals.totalMarks;
  const score = courseTotals.score;
  const percentage = courseTotals.percentage;
  const passed = courseTotals.passed;
  const letter = courseTotals.letter;
  const points = courseTotals.points;
  const submittedAt = result?.submission_date || result?.graded_at || result?.created_at;
  const title =
    course?.name ||
    gradeRowFromNav?.courseName ||
    exam?.title ||
    'Course Grading';
  const subtitle = [classData?.name || gradeRowFromNav?.className, exam?.title]
    .filter(Boolean)
    .join(' · ');

  return (
    <AnimatedPage>
      <Helmet>
        <title>Grading - {title}</title>
      </Helmet>

      <div className="max-w-5xl mx-auto pb-20 print:max-w-none print:pb-0 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
          <Button variant="ghost" onClick={() => navigate('/portal/gradebook')} className="justify-start w-full sm:w-auto">
            <ArrowLeft className="mr-2 h-4 w-4" /> Back to Gradebook
          </Button>
          <Button variant="outline" onClick={() => window.print()} className="w-full sm:w-auto">
            <Printer className="mr-2 h-4 w-4" /> Print
          </Button>
        </div>

        <div>
          <h1 className="text-2xl font-bold text-white">{title}</h1>
          {subtitle && <p className="text-slate-400 mt-1">{subtitle}</p>}
          {submittedAt && (
            <p className="text-slate-500 text-sm mt-1">Graded: {formatDate(submittedAt)}</p>
          )}
        </div>

        {/* Summary strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Card className="bg-slate-900/60 border-slate-800">
            <CardContent className="p-4 text-center">
              <div className="text-xs uppercase text-slate-500 font-semibold">Score</div>
              <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                {score} <span className="text-sm text-slate-500 font-normal">/ {totalMarks}</span>
              </div>
            </CardContent>
          </Card>
          <Card className="bg-slate-900/60 border-slate-800">
            <CardContent className="p-4 text-center">
              <div className="text-xs uppercase text-slate-500 font-semibold">Mark %</div>
              <div className={`text-2xl font-bold mt-1 ${passed ? 'text-emerald-400' : 'text-rose-400'}`}>
                {percentage}%
              </div>
            </CardContent>
          </Card>
          <Card className="bg-slate-900/60 border-slate-800">
            <CardContent className="p-4 text-center">
              <div className="text-xs uppercase text-slate-500 font-semibold">Grade</div>
              <div className={`text-2xl font-bold mt-1 ${passed ? 'text-emerald-400' : 'text-rose-400'}`}>
                {letter}
              </div>
            </CardContent>
          </Card>
          <Card className="bg-slate-900/60 border-slate-800">
            <CardContent className="p-4 text-center">
              <div className="text-xs uppercase text-slate-500 font-semibold">Result</div>
              <div className={`text-2xl font-bold mt-1 ${passed ? 'text-emerald-400' : 'text-rose-400'}`}>
                {passed ? 'PASS' : 'FAIL'}
              </div>
            </CardContent>
          </Card>
        </div>

        {passed && (
          <p className="text-emerald-400 flex items-center gap-2 text-sm print:hidden">
            <Award className="h-4 w-4" /> You passed this assessment.
          </p>
        )}

        {/* Grading table */}
        <Card className="bg-slate-900/60 border-slate-800 overflow-hidden print:bg-white print:border">
          <CardHeader className="border-b border-slate-800 print:border-slate-200">
            <CardTitle className="text-base text-slate-100 print:text-black">Grading Table</CardTitle>
            <CardDescription>Marks breakdown for this course</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-slate-800 hover:bg-transparent bg-slate-950/50 print:bg-slate-100">
                    <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider pl-5">Component</TableHead>
                    <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center">Type</TableHead>
                    <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center">Score</TableHead>
                    <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center">Mark %</TableHead>
                    <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center">Grade</TableHead>
                    <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-center hidden sm:table-cell">Points</TableHead>
                    <TableHead className="text-slate-500 font-semibold text-[11px] uppercase tracking-wider text-right pr-5">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {gradingRows.map((row) => (
                    <TableRow key={row.key} className="border-slate-800/80 print:border-slate-200">
                      <TableCell className="pl-5 py-3 font-medium text-white print:text-black">
                        {row.component}
                      </TableCell>
                      <TableCell className="text-center py-3 text-slate-400 text-sm">{row.type}</TableCell>
                      <TableCell className="text-center py-3 font-semibold tabular-nums text-slate-100 print:text-black">
                        {row.score} / {row.total}
                      </TableCell>
                      <TableCell className="text-center py-3 tabular-nums text-slate-200 print:text-black">
                        {Math.round(Number(row.percentage) || 0)}%
                      </TableCell>
                      <TableCell className="text-center py-3 font-bold text-white print:text-black">
                        {row.grade}
                      </TableCell>
                      <TableCell className="text-center py-3 hidden sm:table-cell font-mono text-sm text-slate-300 print:text-black">
                        {row.points === '—' ? '—' : Number(row.points).toFixed(1)}
                      </TableCell>
                      <TableCell className="text-right pr-5 py-3">
                        <Badge
                          variant="secondary"
                          className={cn(
                            'font-medium border',
                            row.status === 'Pass' && 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25',
                            row.status === 'Fail' && 'bg-rose-500/10 text-rose-400 border-rose-500/25',
                            row.status === 'Bonus' && 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                          )}
                        >
                          {row.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="border-slate-700 bg-slate-950/40 print:bg-slate-50">
                    <TableCell className="pl-5 py-3 font-bold text-white print:text-black" colSpan={2}>
                      Course Total
                    </TableCell>
                    <TableCell className="text-center py-3 font-bold tabular-nums text-white print:text-black">
                      {score} / {totalMarks}
                    </TableCell>
                    <TableCell className="text-center py-3 font-bold tabular-nums text-white print:text-black">
                      {percentage}%
                    </TableCell>
                    <TableCell className="text-center py-3 font-bold text-white print:text-black">{letter}</TableCell>
                    <TableCell className="text-center py-3 hidden sm:table-cell font-mono font-bold text-white print:text-black">
                      {points.toFixed(1)}
                    </TableCell>
                    <TableCell className="text-right pr-5 py-3">
                      <Badge
                        className={cn(
                          'font-medium border',
                          passed
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                            : 'bg-rose-500/10 text-rose-400 border-rose-500/25'
                        )}
                      >
                        {passed ? 'Pass' : 'Fail'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>
    </AnimatedPage>
  );
};

export default StudentExamResultPage;
