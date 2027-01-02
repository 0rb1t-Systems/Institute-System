import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import * as api from '@/lib/api';
import { logError } from '@/lib/errorHandler';
import { computeStudentBalance } from '@/lib/finance';
import { notify, MESSAGES } from '@/lib/notify';

const DataContext = createContext<any>(null);

/**
 * Efficient data strategy:
 * 1) Core shell first (dashboard + most menus) → clear loading quickly
 * 2) Light secondary in background — never blocks nav
 * 3) Heavy secondary (exam_results ~4k, gradebook ~4k, transcripts, certificates)
 *    loads ONLY on routes that need them (not on every login)
 * 4) Attendance is NOT loaded globally — pages fetch filtered data on demand
 * 5) Mutations refresh ONLY the resources they touched (see MUTATION_SCOPES)
 *
 * Performance notes:
 * - Every fetch is generation-stamped. Responses from a superseded load are
 *   discarded, so switching pages mid-flight can no longer overwrite fresh
 *   state with stale rows (the old cause of the flicker on rapid navigation).
 * - setState is skipped when the incoming rows are identical to what is already
 *   held, which keeps array identities stable and stops every downstream
 *   useMemo in the app from recomputing after an unrelated mutation.
 */

/** Routes that need the multi-thousand-row caches. Tab-aware for /reports. */
function heavyKeysForPath(pathname: string, search = ''): string[] {
  const p = String(pathname || '');
  if (
    p.startsWith('/gradebook') ||
    p.startsWith('/examinations') ||
    p.startsWith('/admin/grading') ||
    p.startsWith('/assignments/') ||
    p.startsWith('/portal/gradebook') ||
    p.startsWith('/portal/exam-result') ||
    p === '/student/dashboard'
  ) {
    return ['results', 'gradebookEntries'];
  }
  if (p.startsWith('/admin/certificates')) {
    return ['certificates'];
  }
  if (p.startsWith('/reports')) {
    const params = new URLSearchParams(
      search.startsWith('?') ? search.slice(1) : search,
    );
    const tab = params.get('tab') || '';
    // Only pull the heavy slice the open report tab actually needs.
    if (tab === 'certificates') return ['certificates'];
    if (tab === 'transcripts') return ['transcripts', 'gradebookEntries'];
    if (tab === 'exams') return ['results', 'gradebookEntries'];
    return [];
  }
  return [];
}

/** Which slices each fetcher owns. */
const CORE_KEYS = ['students', 'courses', 'diplomas', 'diplomaCourses', 'diplomaSemesters', 'classes', 'enrollments', 'payments', 'generalRegistrations'];
/** Small / rarely grows huge — safe to load soon after core. */
const LIGHT_SECONDARY_KEYS = [
  'users',
  'affiliateSettlements',
  'withdrawalRequests',
  'instructorEarnings',
  'classCourses',
  'exams',
  'assignments',
  'assignmentSubmissions',
  'ratingEvaluations',
  'ratingQuestions',
  'ratingResponses',
  'consultancyEngagements',
  'consultancyPayments',
  'otherIncome',
  'expenses',
  'employees',
  'payrollRecords',
];
/** Multi-thousand-row tenants: defer so Mark Attendance / Finance stay responsive. */
const HEAVY_SECONDARY_KEYS = [
  'results',
  'gradebookEntries',
  'certificates',
  'transcripts',
];
const SECONDARY_KEYS = [...LIGHT_SECONDARY_KEYS, ...HEAVY_SECONDARY_KEYS];

const FETCHERS = {
  students: api.getStudents,
  courses: api.getCourses,
  diplomas: api.getDiplomas,
  diplomaCourses: api.getDiplomaCourses,
  diplomaSemesters: api.getDiplomaSemesters,
  classes: api.getClasses,
  enrollments: api.getEnrollments,
  payments: api.getPayments,
  users: api.getAllProfiles,
  affiliateSettlements: api.getAffiliateSettlements,
  withdrawalRequests: api.getWithdrawalRequests,
  instructorEarnings: api.getInstructorEarnings,
  classCourses: api.getClassCourses,
  exams: api.getExams,
  results: api.getResults,
  assignments: api.getAssignments,
  assignmentSubmissions: api.getAssignmentSubmissions,
  ratingEvaluations: api.getRatingEvaluations,
  ratingQuestions: api.getRatingQuestions,
  ratingResponses: api.getRatingResponses,
  gradebookEntries: api.getGradebookEntries,
  certificates: api.getAllCertificates,
  transcripts: api.getTranscripts,
  generalRegistrations: api.getGeneralRegistrations,
  consultancyEngagements: api.getConsultancyEngagements,
  consultancyPayments: api.getConsultancyPayments,
  otherIncome: api.getOtherIncome,
  expenses: api.getExpenses,
  employees: api.getEmployees,
  payrollRecords: api.getPayrollRecords,
};

/**
 * A mutation only invalidates the tables it can actually change. Previously
 * every mutation re-ran all ten endpoints (~10 round trips at ~300 ms each)
 * and replaced all twenty state arrays, re-rendering the whole app.
 */
const MUTATION_SCOPES = {
  student: ['students', 'generalRegistrations'],
  studentEnrolled: ['students', 'enrollments', 'generalRegistrations'],
  course: ['courses', 'diplomaCourses', 'diplomaSemesters'],
  diploma: ['diplomas', 'courses', 'diplomaCourses', 'diplomaSemesters'],
  // Instructor change triggers settlement transfer + may cancel pending withdrawals
  class: ['classes', 'classCourses', 'instructorEarnings', 'withdrawalRequests'],
  // Plain enroll / soft-unenroll: roster only (fast).
  enrollment: ['enrollments'],
  // Transfer moves class_id and may copy grades — refresh academic slices.
  enrollmentTransfer: ['enrollments', 'results', 'gradebookEntries', 'exams'],
  payment: ['payments', 'instructorEarnings', 'affiliateSettlements'],
  withdrawal: ['withdrawalRequests', 'instructorEarnings'],
  // Creating/updating an exam shell must NOT re-download all exam_results
  // (4k+ rows) — that made "Grade Course" hang for minutes.
  exam: ['exams'],
  // Grade writes: callers merge rows locally; background refresh is optional.
  examResults: ['results', 'gradebookEntries'],
  assignment: ['assignments', 'assignmentSubmissions', 'gradebookEntries'],
  rating: ['ratingEvaluations', 'ratingQuestions', 'ratingResponses'],
  certificate: ['certificates'],
  transcript: ['transcripts', 'gradebookEntries'],
  consultancy: ['consultancyEngagements', 'consultancyPayments'],
  otherIncome: ['otherIncome'],
  expense: ['expenses'],
  employee: ['employees'],
  payroll: ['payrollRecords', 'employees'],
  certificateFee: ['diplomas', 'courses', 'payments'],
  // Deleting a course, class or student cascades in the database; refresh
  // everything the cascade can remove.
  cascadeDelete: [
    'students', 'courses', 'diplomaCourses', 'classes', 'classCourses', 'enrollments',
    'payments', 'instructorEarnings', 'affiliateSettlements', 'withdrawalRequests',
    'exams', 'results', 'gradebookEntries', 'assignments', 'assignmentSubmissions',
    'certificates', 'transcripts', 'ratingEvaluations', 'ratingResponses',
    'generalRegistrations',
  ],
  none: [],
};

/**
 * Shared frozen empty array for the Phase 2/3 stub slices. Using one constant
 * (instead of a per-provider useState([])) guarantees these never change
 * identity, so consumers' memos that depend on them never invalidate.
 */
const EMPTY = Object.freeze([]);

/** Cheap identity check so unchanged rows keep their array identity. */
const sameRows = (a, b) => {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false;
    // Rows are re-created by the mappers on every fetch, so compare by identity
    // fields rather than reference.
    const xk = Object.keys(x);
    if (xk.length !== Object.keys(y).length) return false;
    for (const k of xk) {
      if (x[k] !== y[k]) return false;
    }
  }
  return true;
};

export const DataProvider = ({ children }) => {
  const location = useLocation();
  const { user, institution } = useAuth();

  const [students, setStudents] = useState([]);
  const [courses, setCourses] = useState([]);
  const [diplomas, setDiplomas] = useState([]);
  const [diplomaCourses, setDiplomaCourses] = useState([]);
  const [diplomaSemesters, setDiplomaSemesters] = useState([]);
  // allClasses includes deleted (archived) ones, kept for their money records.
  const [allClasses, setClasses] = useState([]);
  const classes = useMemo(() => allClasses.filter((c) => !c.archived_at), [allClasses]);
  const reportClasses = useMemo(
    () => allClasses.map((c) => (c.archived_at ? { ...c, name: `${c.name} (deleted)` } : c)),
    [allClasses]
  );
  const [enrollments, setEnrollments] = useState([]);
  const [payments, setPayments] = useState([]);
  const [users, setUsers] = useState([]);
  const [withdrawalRequests, setWithdrawalRequests] = useState([]);
  const [instructorEarnings, setInstructorEarnings] = useState([]);
  const [classCourses, setClassCourses] = useState([]);
  const [exams, setExams] = useState([]);
  const [results, setResults] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [assignmentSubmissions, setAssignmentSubmissions] = useState([]);
  const [ratingEvaluations, setRatingEvaluations] = useState([]);
  const [ratingQuestions, setRatingQuestions] = useState([]);
  const [ratingResponses, setRatingResponses] = useState([]);
  const [gradebookEntries, setGradebookEntries] = useState([]);
  const [certificates, setCertificates] = useState([]);
  const [transcripts, setTranscripts] = useState([]);
  const [affiliateSettlements, setAffiliateSettlements] = useState([]);
  const [generalRegistrations, setGeneralRegistrations] = useState([]);
  const [consultancyEngagements, setConsultancyEngagements] = useState([]);
  const [consultancyPayments, setConsultancyPayments] = useState([]);
  const [otherIncome, setOtherIncome] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [payrollRecords, setPayrollRecords] = useState([]);

  // Remaining stubs — frozen so they never invalidate consumer memos.
  // Attendance is fetched per-page, never held globally.
  const attendance = EMPTY;
  const notifications = EMPTY;
  const documentRequests = EMPTY;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const userIdRef = useRef(null);
  const hasLoadedOnceRef = useRef(false);
  /** Heavy keys already fetched at least once this session (avoid re-download storms). */
  const heavyLoadedKeysRef = useRef(new Set());
  /** Bumped on every full (re)load; stale responses are dropped. */
  const generationRef = useRef(0);
  /** key -> in-flight promise, so concurrent refreshes share one request. */
  const inFlightRef = useRef(new Map());

  const SETTERS = useRef({
    students: setStudents,
    courses: setCourses,
    diplomas: setDiplomas,
    diplomaCourses: setDiplomaCourses,
    diplomaSemesters: setDiplomaSemesters,
    classes: setClasses,
    enrollments: setEnrollments,
    payments: setPayments,
    users: setUsers,
    withdrawalRequests: setWithdrawalRequests,
    instructorEarnings: setInstructorEarnings,
    classCourses: setClassCourses,
    exams: setExams,
    results: setResults,
    assignments: setAssignments,
    assignmentSubmissions: setAssignmentSubmissions,
    ratingEvaluations: setRatingEvaluations,
    ratingQuestions: setRatingQuestions,
    ratingResponses: setRatingResponses,
    gradebookEntries: setGradebookEntries,
    certificates: setCertificates,
    transcripts: setTranscripts,
    affiliateSettlements: setAffiliateSettlements,
    generalRegistrations: setGeneralRegistrations,
    consultancyEngagements: setConsultancyEngagements,
    consultancyPayments: setConsultancyPayments,
    otherIncome: setOtherIncome,
    expenses: setExpenses,
    employees: setEmployees,
    payrollRecords: setPayrollRecords,
  }).current;

  /**
   * Fetch a set of slices. Concurrent requests for the same key are shared,
   * and a response is only applied if its generation is still current.
   *
   * `force: true` drops any in-flight promise for those keys and starts a
   * fresh network request. Required after mutations — otherwise a soft refresh
   * can reuse a getResults/getExams that started *before* the write and paint
   * stale rows (success toast while grades look unsaved).
   */
  const fetchKeys = useCallback(async (keys, generation, { force = false } = {}) => {
    const results = await Promise.allSettled(
      keys.map((key) => {
        if (!force) {
          const existing = inFlightRef.current.get(key);
          if (existing) return existing;
        } else {
          inFlightRef.current.delete(key);
        }
        const p = FETCHERS[key]().finally(() => {
          if (inFlightRef.current.get(key) === p) inFlightRef.current.delete(key);
        });
        inFlightRef.current.set(key, p);
        return p;
      })
    );

    // A newer load started while this one was in flight — discard.
    if (generation !== generationRef.current) return;

    keys.forEach((key, i) => {
      const outcome = results[i];
      if (outcome.status !== 'fulfilled') {
        logError(`DataContext - fetch ${key}`, outcome.reason);
        return;
      }
      const next = outcome.value || [];
      SETTERS[key]((prev) => (sameRows(prev, next) ? prev : next));
    });
  }, [SETTERS]);

  const loadData = useCallback(
    async ({ soft = false, keys = null, force = false } = {}) => {
      const isPartial = Boolean(keys);
      const generation = isPartial ? generationRef.current : (generationRef.current += 1);

      // Full reload: drop every shared in-flight promise. Otherwise the new
      // generation can still join a pre-reload getResults and apply stale rows.
      if (!isPartial) {
        inFlightRef.current.clear();
      }

      try {
        if (!soft) {
          setLoading(true);
          setError(null);
        }

        if (keys) {
          await fetchKeys(keys, generation, { force });
          return;
        }

        await fetchKeys(CORE_KEYS, generation, { force: true });
        hasLoadedOnceRef.current = true;
        if (!soft) setLoading(false);

        // Light secondary never blocks the UI.
        fetchKeys(LIGHT_SECONDARY_KEYS, generation, { force: true }).catch((err) =>
          console.warn('Secondary data fetch failed', err)
        );

        // If the user landed directly on a heavy route, load those caches now
        // (otherwise wait until they navigate — see pathname/search effect).
        const heavyNeeded = heavyKeysForPath(
          typeof window !== 'undefined' ? window.location.pathname : '',
          typeof window !== 'undefined' ? window.location.search : '',
        ).filter((k) => !heavyLoadedKeysRef.current.has(k));
        if (heavyNeeded.length) {
          fetchKeys(heavyNeeded, generation, { force: true })
            .then(() => {
              if (generation !== generationRef.current) return;
              for (const k of heavyNeeded) heavyLoadedKeysRef.current.add(k);
            })
            .catch((err) => console.warn('Heavy secondary data fetch failed', err));
        }
      } catch (err) {
        logError('DataContext - loadData', err);
        if (generation === generationRef.current) setError(err);
        if (!soft) {
          notify.error(err, {
            context: 'DataContext - loadData',
            fallback: MESSAGES.LOAD_FAILED,
          });
        }
      } finally {
        if (!soft && !keys) setLoading(false);
      }
    },
    [fetchKeys]
  );

  useEffect(() => {
    if (!user?.id) {
      setLoading(false);
      userIdRef.current = null;
      hasLoadedOnceRef.current = false;
      heavyLoadedKeysRef.current = new Set();
      generationRef.current += 1; // invalidate anything still in flight
      return;
    }
    // Platform System Owner has no tenant data shell
    if (user.role === 'super_admin') {
      setLoading(false);
      userIdRef.current = user.id;
      hasLoadedOnceRef.current = true;
      return;
    }
    if (user.id !== userIdRef.current) {
      userIdRef.current = user.id;
      hasLoadedOnceRef.current = false;
      heavyLoadedKeysRef.current = new Set();
      loadData({ soft: false });
    } else if (!hasLoadedOnceRef.current) {
      loadData({ soft: false });
    }
  }, [user?.id, user?.role, loadData]);

  // Load heavy academic caches only when the open route/tab needs them.
  useEffect(() => {
    if (!user?.id || user.role === 'super_admin' || !hasLoadedOnceRef.current) return;
    const needed = heavyKeysForPath(location.pathname, location.search);
    const missing = needed.filter((k) => !heavyLoadedKeysRef.current.has(k));
    if (!missing.length) return;
    const generation = generationRef.current;
    fetchKeys(missing, generation, { force: true })
      .then(() => {
        if (generation !== generationRef.current) return;
        for (const k of missing) heavyLoadedKeysRef.current.add(k);
      })
      .catch((err) => console.warn('Heavy route data fetch failed', err));
  }, [user?.id, user?.role, location.pathname, location.search, fetchKeys]);

  const calculateStudentFinancials = useCallback(() => {
    // Index payments/enrollments once instead of scanning the full arrays for
    // every student (this was O(students × payments) on every call).
    const paymentsByStudent = new Map();
    for (const p of payments) {
      const list = paymentsByStudent.get(p.student_id);
      if (list) list.push(p);
      else paymentsByStudent.set(p.student_id, [p]);
    }
    const activeEnrollmentByStudent = new Map();
    for (const e of enrollments) {
      if (e.status === 'active' && !activeEnrollmentByStudent.has(e.student_id)) {
        activeEnrollmentByStudent.set(e.student_id, e);
      }
    }
    const classById = new Map(classes.map((c) => [c.id, c]));

    return students.map((student) => {
      const studentPayments = paymentsByStudent.get(student.id) || [];
      const activeEnrollment = activeEnrollmentByStudent.get(student.id) || undefined;
      const activeClass = activeEnrollment ? classById.get(activeEnrollment.class_id) || null : null;
      const bal = computeStudentBalance({
        payments: studentPayments,
        activeClass,
        enrollment: activeEnrollment,
        institution,
      });

      return {
        student,
        activeEnrollment,
        activeClass,
        registrationPaid: bal.registrationPaid,
        registrationPaidAmount: bal.registrationPaidAmount,
        totalPaid: bal.totalPaid,
        balance: bal.balance,
        payments: studentPayments,
      };
    });
  }, [students, payments, enrollments, classes, institution]);

  const getNextPaymentMonth = useCallback(
    (studentId) => {
      const studentPayments = payments.filter(
        (p) => p.student_id === studentId && p.month_paid && !p.is_registration_fee
      );
      if (studentPayments.length === 0) return new Date().toISOString().slice(0, 7);
      const sorted = [...studentPayments].sort((a, b) => a.month_paid.localeCompare(b.month_paid));
      const lastMonthStr = sorted[sorted.length - 1].month_paid;
      const [year, month] = lastMonthStr.split('-').map(Number);
      const date = new Date(year, month - 1 + 1, 1);
      const nextY = date.getFullYear();
      const nextM = String(date.getMonth() + 1).padStart(2, '0');
      return `${nextY}-${nextM}`;
    },
    [payments]
  );

  // loadData in a ref so every action below keeps a stable identity forever.
  const loadDataRef = useRef(loadData);
  loadDataRef.current = loadData;

  /** Merge upserted exam_results into local state by exam_id+student_id. */
  const mergeExamResults = useCallback((prev, rows) => {
    if (!rows?.length) return prev;
    const byKey = new Map(
      (prev || []).map((r) => [`${r.exam_id}:${r.student_id}`, r]),
    );
    for (const row of rows) {
      if (!row?.exam_id || !row?.student_id) continue;
      byKey.set(`${row.exam_id}:${row.student_id}`, row);
    }
    return Array.from(byKey.values());
  }, []);

  /**
   * Runs the mutation, then force-refreshes only the slices it can have changed.
   * Awaits the refresh so callers never toast "saved" against a stale cache.
   */
  const runMutation = useCallback(async (scope, apiCall) => {
    const result = await apiCall();
    const keys = MUTATION_SCOPES[scope] || [];
    if (keys.length) {
      await loadDataRef.current({ soft: true, keys, force: true });
    }
    return result;
  }, []);

  // Actions are created once and never change identity, so passing them to
  // memoised children no longer defeats the memo.
  const actions = useMemo(
    () => ({
      addStudent: (data) =>
        runMutation(data.class_id && data.class_id !== 'none' ? 'studentEnrolled' : 'student', () =>
          data.class_id && data.class_id !== 'none'
            ? api.registerManualStudent(data)
            : api.createStudentWithAutoCode(data)
        ),
      updateStudentData: (id, u) => runMutation('student', () => api.updateStudent(id, u)),
      deleteStudentData: (id) => runMutation('cascadeDelete', () => api.deleteStudent(id)),

      addCourse: (d) => runMutation('course', () => api.createCourse(d)),
      updateCourseData: (id, u) => runMutation('course', () => api.updateCourse(id, u)),
      deleteCourse: (id) => runMutation('cascadeDelete', () => api.deleteCourse(id)),
      reorderDiplomaCourses: (diplomaId, courseIds) =>
        runMutation('course', () => api.reorderDiplomaCourses(diplomaId, courseIds)),
      assignCourseToDiploma: (diplomaId, courseId, semesterId) =>
        runMutation('course', () => api.assignCourseToDiploma(diplomaId, courseId, semesterId)),
      removeCourseFromDiploma: (diplomaId, courseId) =>
        runMutation('course', () => api.removeCourseFromDiploma(diplomaId, courseId)),
      addDiplomaSemester: (diplomaId, name) =>
        runMutation('diploma', () => api.createDiplomaSemester(diplomaId, name)),
      updateDiplomaSemesterData: (id, data) =>
        runMutation('diploma', () => api.updateDiplomaSemester(id, data)),
      deleteDiplomaSemesterData: (id) =>
        runMutation('diploma', () => api.deleteDiplomaSemester(id)),
      setDiplomaCourseSemester: (diplomaId, courseId, semesterId) =>
        runMutation('course', () => api.setDiplomaCourseSemester(diplomaId, courseId, semesterId)),

      addDiploma: (d) => runMutation('diploma', () => api.createDiploma(d)),
      updateDiplomaData: (id, u) => runMutation('diploma', () => api.updateDiploma(id, u)),
      deleteDiplomaData: (id) => runMutation('diploma', () => api.deleteDiploma(id)),

      addClass: (d) => runMutation('class', () => api.createClass(d)),
      updateClassData: (id, u) => runMutation('class', () => api.updateClass(id, u)),
      changeClassInstructor: (id, args) => runMutation('class', () => api.changeClassInstructor(id, args)),
      deleteClassData: (id, options) => runMutation('cascadeDelete', () => api.deleteClass(id, options)),
      addCourseToClass: (cid, coid) => runMutation('class', () => api.addClassCourse(cid, coid)),
      removeCourseFromClass: (id) => runMutation('class', () => api.removeClassCourse(id)),

      enrollStudent: (d) =>
        runMutation('enrollment', () =>
          api.createEnrollment({ ...d, status: 'active', enrollment_date: new Date().toISOString() })
        ),
      enrollStudents: (list) =>
        runMutation('enrollment', async () => {
          const rows = Array.isArray(list) ? list : [];
          return Promise.all(
            rows.map((d) =>
              api.createEnrollment({
                ...d,
                status: 'active',
                enrollment_date: new Date().toISOString(),
              }),
            ),
          );
        }),
      updateEnrollment: (id, data) =>
        runMutation(data?.class_id ? 'enrollmentTransfer' : 'enrollment', () =>
          api.updateEnrollment(id, data),
        ),
      unenrollStudent: (id) => runMutation('enrollment', () => api.deleteEnrollment(id)),
      transferStudent: (id, nid) =>
        runMutation('enrollmentTransfer', () => api.updateEnrollment(id, { class_id: nid })),

      addPayment: (d) => runMutation('payment', () => api.createPayment(d)),
      addFullClassPayment: (d) => runMutation('payment', () => api.createFullClassPayments(d)),
      updatePaymentData: (id, d) => runMutation('payment', () => api.updatePayment(id, d)),
      deletePaymentData: (id) => runMutation('payment', () => api.deletePayment(id)),

      // --- Finance module upgrade ---
      addConsultancyEngagement: (d) => runMutation('consultancy', () => api.createConsultancyEngagement(d)),
      updateConsultancyEngagementData: (id, d) =>
        runMutation('consultancy', () => api.updateConsultancyEngagement(id, d)),
      deleteConsultancyEngagementData: (id) =>
        runMutation('consultancy', () => api.deleteConsultancyEngagement(id)),
      addConsultancyPayment: (d) => runMutation('consultancy', () => api.createConsultancyPayment(d)),

      addOtherIncome: (d) => runMutation('otherIncome', () => api.createOtherIncome(d)),
      updateOtherIncomeData: (id, d) => runMutation('otherIncome', () => api.updateOtherIncome(id, d)),
      deleteOtherIncomeData: (id) => runMutation('otherIncome', () => api.deleteOtherIncome(id)),

      addExpense: (d) => runMutation('expense', () => api.createExpense(d)),
      updateExpenseData: (id, d) => runMutation('expense', () => api.updateExpense(id, d)),
      deleteExpenseData: (id) => runMutation('expense', () => api.deleteExpense(id)),

      addEmployee: (d) => runMutation('employee', () => api.createEmployee(d)),
      updateEmployeeData: (id, d) => runMutation('employee', () => api.updateEmployee(id, d)),
      deleteEmployeeData: (id) => runMutation('employee', () => api.deleteEmployee(id)),

      generatePayroll: (periodMonth) => runMutation('payroll', () => api.generateMonthlyPayroll(periodMonth)),
      updatePayrollRecordData: (id, d) => runMutation('payroll', () => api.updatePayrollRecord(id, d)),
      deletePayrollRecordData: (id) => runMutation('payroll', () => api.deletePayrollRecord(id)),

      setDiplomaCertificateFee: (diplomaId, amount) =>
        runMutation('certificateFee', () => api.setDiplomaCertificateFee(diplomaId, amount)),
      setCourseCertificateFee: (courseId, amount) =>
        runMutation('certificateFee', () => api.setCourseCertificateFee(courseId, amount)),
      recordCertificateFeePayment: (d) => runMutation('certificateFee', () => api.createCertificateFeePayment(d)),

      saveAssignment: (assignmentData) =>
        runMutation('assignment', async () =>
          assignmentData.id
            ? api.updateAssignment(assignmentData.id, assignmentData)
            : api.createAssignment(assignmentData)
        ),
      deleteAssignmentData: (id) => runMutation('assignment', () => api.deleteAssignment(id)),
      saveSubmissionGrade: (submissionId, gradeData) =>
        runMutation('assignment', () => api.gradeSubmission(submissionId, gradeData)),
      createManualSubmission: (submissionData) =>
        runMutation('assignment', () => api.createSubmission(submissionData)),

      saveRatingEvaluation: (ratingData) =>
        runMutation('rating', async () =>
          ratingData.id
            ? api.updateRatingEvaluation(ratingData.id, ratingData)
            : api.createRatingEvaluation(ratingData)
        ),
      deleteRatingEvaluationData: (id) =>
        runMutation('rating', () => api.deleteRatingEvaluation(id)),
      submitRatingResponseData: (responseData) =>
        runMutation('rating', () => api.submitRatingResponse(responseData)),

      createWithdrawal: (data) => runMutation('withdrawal', () => api.createWithdrawalRequest(data)),
      approveWithdrawal: (id, updates) =>
        runMutation('withdrawal', () => api.updateWithdrawalRequest(id, updates)),

      sendPaymentReminder: (studentId, message) => api.sendPaymentReminderEmail(studentId, message),

      markRead: (id) => runMutation('none', () => api.markNotificationRead(id)),

      requestDocument: (data) => runMutation('none', () => api.createDocumentRequest(data)),
      updateDocumentStatus: (id, status, docUrl = null) =>
        runMutation('none', () =>
          api.updateDocumentRequest(id, { status, ...(docUrl && { document_url: docUrl }) })
        ),

      approveRegistrationRecord: (id, _approverId) =>
        runMutation('studentEnrolled', () => api.approveRegistrationInquiry(id)),
      updateGeneralRegistration: (id, data) =>
        runMutation('student', () => api.updateGeneralRegistration(id, data)),
      deleteRegistrationRecord: (id) => runMutation('student', () => api.deleteRegistrationRecord(id)),

      saveExam: (examData) =>
        runMutation('exam', async () => {
          const { total_marks, ...rest } = examData;
          const dataToSave = {
            ...rest,
            // Institution exams are manual-only (staff/instructor enter grades).
            marking_type: 'manual',
            final_marks: total_marks || rest.final_marks || 0,
            attendance_marks: rest.attendance_marks || 0,
            open_time: rest.open_time || new Date().toISOString(),
            close_time: rest.close_time || new Date(Date.now() + 31536000000).toISOString(),
          };
          if (dataToSave.id) {
            return api.updateExam(dataToSave.id, dataToSave);
          }
          return api.createExam(dataToSave);
        }),
      updateExamPartial: (id, u) => runMutation('exam', () => api.updateExam(id, u)),
      deleteExamData: (id) => runMutation('exam', () => api.deleteExam(id)),
      saveManualGrades: async (gradesArray) => {
        const list = Array.isArray(gradesArray) ? gradesArray : [];
        // Sequential upserts avoid gradebook-trigger lock storms that hung Save.
        const saved = [];
        const failures = [];
        for (const g of list) {
          try {
            saved.push(await api.upsertResult(g));
          } catch (reason) {
            failures.push({ student_id: g?.student_id, error: reason });
          }
        }

        // Paint confirmed rows immediately — do not await a full 4k-row results reload.
        if (saved.length) {
          setResults((prev) => mergeExamResults(prev, saved));
        }

        // Gradebook is synced by DB triggers; refresh it in the background only.
        if (saved.length) {
          void loadDataRef
            .current({ soft: true, keys: ['gradebookEntries'], force: true })
            .then(() => {
              if (saved.length) {
                setResults((prev) => mergeExamResults(prev, saved));
              }
            })
            .catch((err) => logError('DataContext - gradebook refresh after save', err));
        }

        if (failures.length) {
          const err = Object.assign(
            new Error(
              failures.length === list.length
                ? 'Failed to save grades.'
                : `Saved ${saved.length} of ${list.length} grades; ${failures.length} failed.`,
            ),
            { partialFailures: failures, savedCount: saved.length },
          );
          throw err;
        }
        return saved;
      },
      finalizeGradebookForClass: (classId) =>
        runMutation('transcript', () => api.finalizeGradebook(classId)),
      ensureStudentTranscript: (classId, studentId = null) =>
        runMutation('transcript', () => api.ensureStudentTranscript(classId, studentId)),
      issueCertificates: (items) =>
        runMutation('certificate', () => api.generateCertificatesBatch(items)),

      refreshData: () => {
        // After first paint, never flip the global loading spinner (that froze
        // the whole Vercel app while re-downloading ~8k grade rows).
        // Also skip untouched heavy caches — only reload ones already in session.
        if (hasLoadedOnceRef.current) {
          const heavyLoaded = HEAVY_SECONDARY_KEYS.filter((k) =>
            heavyLoadedKeysRef.current.has(k),
          );
          return loadDataRef.current({ soft: true, keys: CORE_KEYS, force: true }).then(() =>
            loadDataRef.current({
              soft: true,
              keys: [...LIGHT_SECONDARY_KEYS, ...heavyLoaded],
              force: true,
            }),
          );
        }
        return loadDataRef.current({ soft: false });
      },
      /** Soft partial refresh — does not flip global loading (avoids full-app freeze on Vercel). */
      refreshKeys: (keys) => {
        const list = Array.isArray(keys) && keys.length ? keys : null;
        if (list) {
          for (const k of list) {
            if (HEAVY_SECONDARY_KEYS.includes(k)) heavyLoadedKeysRef.current.add(k);
          }
        }
        return loadDataRef.current({
          soft: true,
          keys: list,
          force: true,
        });
      },
    }),
    [runMutation, mergeExamResults]
  );

  const value = useMemo(
    () => ({
      students,
      courses,
      diplomas,
      diplomaCourses,
      diplomaSemesters,
      classes,
      allClasses,
      reportClasses,
      classCourses,
      enrollments,
      payments,
      exams,
      results,
      assignments,
      assignmentSubmissions,
      ratingEvaluations,
      ratingQuestions,
      ratingResponses,
      gradebookEntries,
      certificates,
      transcripts,
      attendance,
      users,
      // Alias only — same array as instructorEarnings (no second fetch)
      commissions: instructorEarnings,
      affiliateSettlements,
      withdrawalRequests,
      instructorEarnings,
      notifications,
      generalRegistrations,
      documentRequests,
      consultancyEngagements,
      consultancyPayments,
      otherIncome,
      expenses,
      employees,
      payrollRecords,
      loading,
      error,
      getNextPaymentMonth,
      calculateStudentFinancials,
      ...actions,
    }),
    [
      students,
      courses,
      diplomas,
      diplomaCourses,
      diplomaSemesters,
      classes,
      allClasses,
      reportClasses,
      classCourses,
      enrollments,
      payments,
      exams,
      results,
      assignments,
      assignmentSubmissions,
      ratingEvaluations,
      ratingQuestions,
      ratingResponses,
      gradebookEntries,
      certificates,
      transcripts,
      attendance,
      users,
      affiliateSettlements,
      withdrawalRequests,
      instructorEarnings,
      notifications,
      generalRegistrations,
      documentRequests,
      consultancyEngagements,
      consultancyPayments,
      otherIncome,
      expenses,
      employees,
      payrollRecords,
      loading,
      error,
      getNextPaymentMonth,
      calculateStudentFinancials,
      actions,
    ]
  );

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
};

export const useData = () => {
  const context = useContext(DataContext);
  if (!context) {
    throw new Error('useData must be used within DataProvider');
  }
  return context;
};
