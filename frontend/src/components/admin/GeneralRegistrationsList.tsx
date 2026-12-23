import React, { useState, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import { CheckCircle2, XCircle, Search, Loader2, ChevronLeft, ChevronRight, UserCheck, FileDown } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { formatDate, isAffiliateEligibleUser } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { notify, MESSAGES } from '@/lib/notify';
import { downloadPendingRegistrationsRosterPdf } from '@/lib/registrationInquiryPdf';
import { DatePickerField } from '@/components/ui/DateTimeFields';

const GeneralRegistrationsList = () => {
  const {
    generalRegistrations,
    approveRegistrationRecord,
    deleteRegistrationRecord,
    updateGeneralRegistration,
    users,
    courses,
    diplomas,
  } = useData();
  const { user, institution } = useAuth();
  const { toast } = useToast();
  const [searchTerm, setSearchTerm] = useState('');
  const [pendingProgram, setPendingProgram] = useState('all');
  const [pendingDate, setPendingDate] = useState('');
  const [historyProgram, setHistoryProgram] = useState('all');
  const [historyDate, setHistoryDate] = useState('');
  const [rejectDialog, setRejectDialog] = useState(null); // { id, name }
  const [rejectReason, setRejectReason] = useState('');
  const [loadingId, setLoadingId] = useState(null);
  const [createdCreds, setCreatedCreds] = useState(null); // To show after approval

  // Pagination
  const [historyPage, setHistoryPage] = useState(1);
  const [pendingPage, setPendingPage] = useState(1);
  const ITEMS_PER_PAGE = 10;

  const affiliateNameById = useMemo(() => {
    const map = new Map();
    for (const u of users || []) {
      if (isAffiliateEligibleUser(u)) {
        map.set(u.id, u.name || u.full_name || u.email || 'Affiliate');
      }
    }
    return map;
  }, [users]);

  const courseNameById = useMemo(() => {
    const map = new Map();
    for (const c of courses || []) map.set(c.id, c.name);
    return map;
  }, [courses]);

  const diplomaNameById = useMemo(() => {
    const map = new Map();
    for (const d of diplomas || []) map.set(d.id, d.name);
    return map;
  }, [diplomas]);

  const resolveAffiliateName = (affiliateId) => {
    if (!affiliateId) return null;
    return affiliateNameById.get(affiliateId) || 'Referred';
  };

  const resolveProgramLabel = (reg) => {
    const name =
      reg.program_name ||
      reg.preferred_course?.name ||
      (reg.preferred_course_id ? courseNameById.get(reg.preferred_course_id) : null) ||
      reg.preferred_diploma?.name ||
      (reg.preferred_diploma_id ? diplomaNameById.get(reg.preferred_diploma_id) : null) ||
      reg.class?.course?.name ||
      reg.class?.diploma?.name ||
      (reg.class?.course_id ? courseNameById.get(reg.class.course_id) : null) ||
      (reg.class?.diploma_id ? diplomaNameById.get(reg.class.diploma_id) : null) ||
      reg.class?.name ||
      null;
    if (!name) return null;
    const type =
      reg.program_type ||
      (reg.preferred_course || reg.preferred_course_id ? 'course' : null) ||
      (reg.preferred_diploma || reg.preferred_diploma_id ? 'diploma' : null) ||
      (reg.class?.course ? 'course' : null) ||
      (reg.class?.diploma ? 'diploma' : null) ||
      reg.class?.program_type ||
      null;
    const typeLabel = type === 'diploma' ? 'Diploma' : type === 'course' ? 'Course' : null;
    return { name, typeLabel };
  };

  const digitsOnly = (value) => String(value || '').replace(/\D/g, '');

  const toLocalYmd = (value) => {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) {
      const m = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : '';
    }
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const matchesProgramFilter = (reg, programFilter) => {
    if (!programFilter || programFilter === 'all') return true;
    const program = resolveProgramLabel(reg);
    return program?.name === programFilter;
  };

  const matchesDateFilter = (reg, dateFilter) => {
    if (!dateFilter) return true;
    return toLocalYmd(reg.submitted_at) === dateFilter;
  };

  const programOptions = useMemo(() => {
    const names = new Set();
    for (const c of courses || []) {
      if (c?.name) names.add(c.name);
    }
    for (const d of diplomas || []) {
      if (d?.name) names.add(d.name);
    }
    for (const reg of generalRegistrations || []) {
      const program = resolveProgramLabel(reg);
      if (program?.name) names.add(program.name);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [courses, diplomas, generalRegistrations, courseNameById, diplomaNameById]);

  // Categorize Registrations (pending searchable by name or phone; both tables filter by program + date)
  const { pending, allPending, history, pendingTotal, historyTotal } = useMemo(() => {
    const p = [];
    const allPending = [];
    const h = [];
    let historyTotal = 0;
    const query = searchTerm.trim().toLowerCase();
    const queryDigits = digitsOnly(searchTerm);

    generalRegistrations.forEach((reg) => {
      if (reg.status === 'approved' || reg.status === 'rejected') {
        historyTotal += 1;
        if (matchesProgramFilter(reg, historyProgram) && matchesDateFilter(reg, historyDate)) {
          h.push(reg);
        }
        return;
      }
      if (reg.status !== 'pending') return;

      allPending.push(reg);
      const name = String(reg.student_name || '').toLowerCase();
      const phone = String(reg.student_phone || '').toLowerCase();
      const phoneDigits = digitsOnly(reg.student_phone);
      const matchesSearch =
        !query ||
        name.includes(query) ||
        phone.includes(query) ||
        (queryDigits.length > 0 && phoneDigits.includes(queryDigits));

      if (
        matchesSearch &&
        matchesProgramFilter(reg, pendingProgram) &&
        matchesDateFilter(reg, pendingDate)
      ) {
        p.push(reg);
      }
    });
    // Newest first
    const byDateDesc = (x, y) => Number(new Date(y.submitted_at)) - Number(new Date(x.submitted_at));
    p.sort(byDateDesc);
    allPending.sort(byDateDesc);
    h.sort(byDateDesc);
    return {
      pending: p,
      allPending,
      history: h,
      pendingTotal: allPending.length,
      historyTotal,
    };
  }, [
    generalRegistrations,
    searchTerm,
    pendingProgram,
    pendingDate,
    historyProgram,
    historyDate,
    courseNameById,
    diplomaNameById,
  ]);

  const pendingFiltersActive =
    Boolean(searchTerm.trim()) || pendingProgram !== 'all' || Boolean(pendingDate);
  const historyFiltersActive = historyProgram !== 'all' || Boolean(historyDate);

  // Pagination Logic
  const totalHistoryPages = Math.max(1, Math.ceil(history.length / ITEMS_PER_PAGE));
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages);
  const currentHistory = history.slice(
    (safeHistoryPage - 1) * ITEMS_PER_PAGE,
    safeHistoryPage * ITEMS_PER_PAGE
  );

  const totalPendingPages = Math.max(1, Math.ceil(pending.length / ITEMS_PER_PAGE));
  const safePendingPage = Math.min(pendingPage, totalPendingPages);
  const currentPending = pending.slice(
    (safePendingPage - 1) * ITEMS_PER_PAGE,
    safePendingPage * ITEMS_PER_PAGE
  );

  const handleApprove = async (reg) => {
    setLoadingId(reg.id);
    try {
      // Use the robust RPC method that creates user, profile, student record, and enrollment
      const response = await approveRegistrationRecord(reg.id, user.id);
      
      if (response?.already_approved) {
          toast({
            title: 'Already approved',
            description: 'This application was already processed. No duplicate account was created.',
          });
      } else {
          const emailNote = response?.emailed
            ? ' Welcome email with login details was sent to the student.'
            : response?.password
              ? ' Welcome email could not be sent — share the credentials below manually.'
              : '';
          toast({
            title: 'Registration Approved',
            description: `Student ${reg.student_name} account created. Application kept in Registration History.${emailNote}`,
          });
      }

      // Show credentials when a new account was created (admin backup if email fails)
      if (response?.password) {
          setCreatedCreds({
              name: response.name,
              email: response.email,
              username: response.student_code,
              password: response.password
          });
      }
    } catch (error) {
      notify.error(error, {
        context: 'GeneralRegistrationsList.approve',
        title: 'Approval Failed',
        fallback: { description: 'Failed to approve registration.' },
      });
    } finally {
      setLoadingId(null);
    }
  };

  const handleRejectClick = (reg) => {
      setRejectDialog(reg);
      setRejectReason('');
  };

  const confirmReject = async () => {
      if (!rejectDialog) return;
      try {
          const result = await updateGeneralRegistration(rejectDialog.id, { status: 'rejected', rejection_reason: rejectReason });
          toast({
            title: 'Rejected',
            description: result?.emailed
              ? 'The applicant was emailed that their registration was not approved.'
              : 'Registration rejected. The email could not be sent — they can still submit again.',
          });
          setRejectDialog(null);
      } catch (error) {
          notify.error(error, { context: 'GeneralRegistrationsList.reject', fallback: MESSAGES.UPDATE_FAILED });
      }
  };

  const handleDelete = async (id) => {
      if (!window.confirm("Are you sure you want to delete this record permanently?")) return;
      try {
          await deleteRegistrationRecord(id);
          toast({ title: "Success", description: MESSAGES.SUCCESS.DELETED });
      } catch (error) {
          notify.error(error, { context: 'GeneralRegistrationsList.delete', fallback: MESSAGES.DELETE_FAILED });
      }
  };

  const handleDownloadAllPendingPdf = () => {
      if (!allPending.length) {
          toast({
              title: 'Nothing to export',
              description: 'There are no pending applications.',
          });
          return;
      }
      try {
          downloadPendingRegistrationsRosterPdf({
              institutionName: institution?.name,
              rows: allPending.map((reg) => {
                  const program = resolveProgramLabel(reg);
                  return {
                      name: reg.student_name || reg.full_name || '',
                      phone: reg.student_phone || reg.phone || '',
                      university: reg.university || '',
                      program: program?.name || '',
                  };
              }),
          });
          toast({
              title: 'Downloaded',
              description: `${allPending.length} pending applicant(s) saved in one PDF.`,
          });
      } catch (error) {
          notify.error(error, {
              context: 'GeneralRegistrationsList.downloadAllPendingPdf',
              fallback: { title: 'Download Failed', description: 'Could not generate the roster PDF.' },
          });
      }
  };

  return (
    <div className="space-y-8">
        {/* Credentials Modal */}
        <Dialog open={!!createdCreds} onOpenChange={(open) => !open && setCreatedCreds(null)}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2 text-[var(--ds-success,#059669)]"><CheckCircle2 /> Approval Successful</DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-4">
                    <p className="text-sm text-[var(--ds-text-secondary,#5B6B61)]">The student account has been created. Please share these credentials with the student:</p>
                    <div className="space-y-2 rounded-md border border-[var(--ds-border,#DDE5DF)] bg-[var(--ds-surface-muted,#F7FAF8)] p-4 font-mono text-sm">
                        <div className="flex justify-between"><span className="text-[var(--ds-text-tertiary,#8A978E)]">Name:</span> <span className="text-[var(--ds-text-primary,#122018)]">{createdCreds?.name}</span></div>
                        <div className="flex justify-between"><span className="text-[var(--ds-text-tertiary,#8A978E)]">Email:</span> <span className="text-[var(--ds-text-primary,#122018)]">{createdCreds?.email}</span></div>
                        <div className="flex justify-between"><span className="text-[var(--ds-text-tertiary,#8A978E)]">Student ID:</span> <span className="font-bold text-[var(--ds-warning,#C2410C)]">{createdCreds?.username}</span></div>
                        <p className="pt-1 text-xs text-[var(--ds-text-tertiary,#8A978E)]">First password is the Student ID. The student can change it after login.</p>
                        <div className="flex justify-between"><span className="text-[var(--ds-text-tertiary,#8A978E)]">First password (same as ID):</span> <span className="font-bold text-[var(--ds-success,#059669)]">{createdCreds?.password}</span></div>
                    </div>
                    <p className="text-xs italic text-[var(--ds-text-tertiary,#8A978E)]">Usually the password is the same as the Student Code.</p>
                </div>
                <DialogFooter>
                    <Button onClick={() => setCreatedCreds(null)}>Close</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>

        {/* Rejection Modal */}
        <Dialog open={!!rejectDialog} onOpenChange={(open) => !open && setRejectDialog(null)}>
            <DialogContent>
                <DialogHeader><DialogTitle>Reject Application</DialogTitle></DialogHeader>
                <div className="py-4 space-y-2">
                    <p className="text-sm text-[var(--ds-text-secondary,#5B6B61)]">Reason for rejection (optional):</p>
                    <Textarea 
                        value={rejectReason} 
                        onChange={e => setRejectReason(e.target.value)} 
                        placeholder="e.g. Missing documents, Duplicate application..."
                    />
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={() => setRejectDialog(null)}>Cancel</Button>
                    <Button variant="destructive" onClick={confirmReject}>Confirm Rejection</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>

        {/* SECTION 1: PENDING REGISTRATIONS */}
        <Card className="border-l-4 border-l-[var(--ds-warning,#C2410C)]">
            <CardHeader className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <CardTitle className="text-[var(--ds-warning,#C2410C)]">Pending Applications</CardTitle>
                        <CardDescription>New registrations waiting for review and approval.</CardDescription>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-[var(--ds-border,#DDE5DF)]"
                        onClick={handleDownloadAllPendingPdf}
                        disabled={!allPending.length}
                        title="Download all pending applicants on one PDF roster"
                      >
                        <FileDown className="mr-1 h-4 w-4" />
                        Download all PDF
                      </Button>
                      <Badge className="bg-[var(--ds-warning,#C2410C)] text-[var(--ds-text-on-primary,#fff)]">
                        {pendingFiltersActive && pending.length !== pendingTotal
                          ? `${pending.length} of ${pendingTotal} Pending`
                          : `${pendingTotal} Pending`}
                      </Badge>
                    </div>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
                    <div className="relative min-w-[200px] flex-1 sm:max-w-md">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ds-text-tertiary,#8A978E)]" />
                        <Input
                            placeholder="Search by name or phone..."
                            className="pl-9"
                            value={searchTerm}
                            onChange={(e) => {
                              setSearchTerm(e.target.value);
                              setPendingPage(1);
                            }}
                            aria-label="Search pending applications by name or phone"
                        />
                    </div>
                    <div className="w-full sm:w-[200px]">
                        <Select
                          value={pendingProgram}
                          onValueChange={(val) => {
                            setPendingProgram(val);
                            setPendingPage(1);
                          }}
                        >
                          <SelectTrigger aria-label="Filter pending by program">
                            <SelectValue placeholder="All programs" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All programs</SelectItem>
                            {programOptions.map((name) => (
                              <SelectItem key={name} value={name}>{name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                    </div>
                    <div className="w-full sm:w-[200px]">
                        <DatePickerField
                          id="pending-date-filter"
                          value={pendingDate}
                          onChange={(ymd) => {
                            setPendingDate(ymd);
                            setPendingPage(1);
                          }}
                        />
                    </div>
                </div>
            </CardHeader>
            <CardContent>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Applicant</TableHead>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Details</TableHead>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Program</TableHead>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Affiliate</TableHead>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Date</TableHead>
                            <TableHead className="min-w-[200px] px-5 py-3 text-right text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {currentPending.length > 0 ? (
                            currentPending.map(reg => (
                                <TableRow key={reg.id}>
                                    <TableCell className="px-5">
                                        <div className="font-medium text-[var(--ds-text-primary,#122018)]">{reg.student_name}</div>
                                        <div className="text-xs text-[var(--ds-text-tertiary,#8A978E)]">{reg.student_email}</div>
                                        <div className="text-xs text-[var(--ds-text-tertiary,#8A978E)]">{reg.student_phone}</div>
                                    </TableCell>
                                    <TableCell className="px-5 text-xs text-[var(--ds-text-secondary,#5B6B61)]">
                                        <div>{reg.university}</div>
                                        <div>{reg.faculty}</div>
                                        <div>Year: {reg.year}</div>
                                    </TableCell>
                                    <TableCell className="px-5 font-medium text-[var(--ds-text-primary,#122018)]">
                                      {(() => {
                                        const program = resolveProgramLabel(reg);
                                        if (!program) {
                                          return <span className="italic text-[var(--ds-text-tertiary,#8A978E)]">No program selected</span>;
                                        }
                                        return (
                                          <div>
                                            <div>{program.name}</div>
                                            {program.typeLabel ? (
                                              <div className="text-[11px] font-normal text-[var(--ds-text-tertiary,#8A978E)]">{program.typeLabel}</div>
                                            ) : null}
                                          </div>
                                        );
                                      })()}
                                    </TableCell>
                                    <TableCell className="px-5 text-sm text-[var(--ds-accent,#1F8A5B)]">
                                        {resolveAffiliateName(reg.affiliate_id) || '—'}
                                    </TableCell>
                                    <TableCell className="px-5 text-xs text-[var(--ds-text-secondary,#5B6B61)]">{formatDate(reg.submitted_at)}</TableCell>
                                    <TableCell className="px-5 text-right whitespace-nowrap">
                                        <div className="inline-flex flex-nowrap items-center justify-end gap-3">
                                            <Button size="sm" variant="ghost" className="shrink-0 text-[var(--ds-danger,#DC2626)] hover:bg-[var(--ds-danger-bg,#FEF2F2)] hover:text-[var(--ds-danger,#DC2626)]" onClick={() => handleRejectClick(reg)}>
                                                <XCircle className="h-4 w-4 mr-1" /> Reject
                                            </Button>
                                            <Button 
                                                size="sm" 
                                                className="shrink-0 bg-[var(--ds-success,#059669)] text-[var(--ds-text-on-primary,#fff)] hover:opacity-90" 
                                                onClick={() => handleApprove(reg)}
                                                disabled={loadingId === reg.id}
                                            >
                                                {loadingId === reg.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}
                                                Approve
                                            </Button>
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))
                        ) : (
                            <TableRow>
                                <TableCell colSpan={6} className="py-12 text-center text-[var(--ds-text-tertiary,#8A978E)]">
                                    <div className="flex flex-col items-center gap-2">
                                        <CheckCircle2 className="h-8 w-8 opacity-40" />
                                        <span>
                                          {pendingFiltersActive
                                            ? 'No pending applications match your filters.'
                                            : "No pending applications. You're all caught up!"}
                                        </span>
                                    </div>
                                </TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>

                {/* Pending Pagination */}
                {pending.length > ITEMS_PER_PAGE && (
                    <div className="flex items-center justify-between gap-2 mt-4">
                        <span className="text-xs text-[var(--ds-text-tertiary,#8A978E)]">
                            Showing {(safePendingPage - 1) * ITEMS_PER_PAGE + 1}–
                            {Math.min(safePendingPage * ITEMS_PER_PAGE, pending.length)} of {pending.length}
                        </span>
                        <div className="flex items-center gap-2">
                            <Button variant="outline" size="sm" onClick={() => setPendingPage(p => Math.max(1, p - 1))} disabled={safePendingPage === 1}>
                                <ChevronLeft className="h-4 w-4" />
                            </Button>
                            <span className="text-xs text-[var(--ds-text-secondary,#5B6B61)]">Page {safePendingPage} of {totalPendingPages}</span>
                            <Button variant="outline" size="sm" onClick={() => setPendingPage(p => Math.min(totalPendingPages, p + 1))} disabled={safePendingPage === totalPendingPages}>
                                <ChevronRight className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>
                )}
            </CardContent>
        </Card>

        {/* SECTION 2: APPROVED + REJECTED HISTORY (mixed) */}
        <Card>
            <CardHeader className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <CardTitle className="flex items-center gap-2 text-[var(--ds-text-primary,#122018)]">
                            <UserCheck className="h-5 w-5 text-[var(--ds-success,#059669)]" /> Registration History
                        </CardTitle>
                        <CardDescription>Approved and rejected online registrations, newest first.</CardDescription>
                    </div>
                    <Badge variant="outline" className="border-[var(--ds-border,#DDE5DF)] text-[var(--ds-text-secondary,#5B6B61)]">
                      {historyFiltersActive && history.length !== historyTotal
                        ? `${history.length} of ${historyTotal} Total`
                        : `${historyTotal} Total`}
                    </Badge>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
                    <div className="w-full sm:w-[220px]">
                        <Select
                          value={historyProgram}
                          onValueChange={(val) => {
                            setHistoryProgram(val);
                            setHistoryPage(1);
                          }}
                        >
                          <SelectTrigger aria-label="Filter history by program">
                            <SelectValue placeholder="All programs" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All programs</SelectItem>
                            {programOptions.map((name) => (
                              <SelectItem key={`history-${name}`} value={name}>{name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                    </div>
                    <div className="w-full sm:w-[200px]">
                        <DatePickerField
                          id="history-date-filter"
                          value={historyDate}
                          onChange={(ymd) => {
                            setHistoryDate(ymd);
                            setHistoryPage(1);
                          }}
                        />
                    </div>
                </div>
            </CardHeader>
            <CardContent>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Student</TableHead>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Program</TableHead>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Affiliate</TableHead>
                            <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Date</TableHead>
                            <TableHead className="px-5 py-3 text-right text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Status</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {currentHistory.length > 0 ? (
                            currentHistory.map(reg => (
                                <TableRow key={reg.id}>
                                    <TableCell className="px-5">
                                        <div className="font-medium text-[var(--ds-text-primary,#122018)]">{reg.student_name}</div>
                                        <div className="text-xs text-[var(--ds-text-tertiary,#8A978E)]">{reg.student_email}</div>
                                        {reg.status === 'rejected' && reg.rejection_reason ? (
                                          <div className="mt-0.5 text-xs italic text-[var(--ds-text-tertiary,#8A978E)]">
                                            {reg.rejection_reason}
                                          </div>
                                        ) : null}
                                    </TableCell>
                                    <TableCell className="px-5 text-[var(--ds-text-secondary,#5B6B61)]">
                                      {(() => {
                                        const program = resolveProgramLabel(reg);
                                        if (!program) {
                                          return <span className="italic text-[var(--ds-text-tertiary,#8A978E)]">No program selected</span>;
                                        }
                                        return (
                                          <div>
                                            <div className="font-medium text-[var(--ds-text-primary,#122018)]">{program.name}</div>
                                            {program.typeLabel ? (
                                              <div className="text-[11px] text-[var(--ds-text-tertiary,#8A978E)]">{program.typeLabel}</div>
                                            ) : null}
                                          </div>
                                        );
                                      })()}
                                    </TableCell>
                                    <TableCell className="px-5 text-sm text-[var(--ds-accent,#1F8A5B)]">
                                        {resolveAffiliateName(reg.affiliate_id) || '—'}
                                    </TableCell>
                                    <TableCell className="px-5 text-xs text-[var(--ds-text-secondary,#5B6B61)]">{formatDate(reg.submitted_at)}</TableCell>
                                    <TableCell className="px-5 text-right">
                                        <div className="flex flex-col items-end gap-1">
                                          {reg.status === 'approved' ? (
                                            <Badge className="border-0 bg-[var(--ds-success-bg,#ECFDF5)] text-[var(--ds-success,#059669)]">Approved</Badge>
                                          ) : (
                                            <Badge className="border-0 bg-[var(--ds-danger-bg,#FEF2F2)] text-[var(--ds-danger,#DC2626)]">Rejected</Badge>
                                          )}
                                          {reg.status === 'rejected' ? (
                                            <Button
                                              variant="ghost"
                                              size="sm"
                                              className="h-6 px-2 text-[var(--ds-danger,#DC2626)] hover:bg-[var(--ds-danger-bg,#FEF2F2)]"
                                              onClick={() => handleDelete(reg.id)}
                                            >
                                              Delete
                                            </Button>
                                          ) : null}
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))
                        ) : (
                            <TableRow>
                                <TableCell colSpan={5} className="py-8 text-center text-[var(--ds-text-tertiary,#8A978E)]">
                                  {historyFiltersActive
                                    ? 'No registration history matches your filters.'
                                    : 'No registration history yet.'}
                                </TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>
                
                {history.length > ITEMS_PER_PAGE && (
                    <div className="flex items-center justify-end gap-2 mt-4">
                        <Button variant="outline" size="sm" onClick={() => setHistoryPage(p => Math.max(1, p - 1))} disabled={safeHistoryPage === 1}>
                            <ChevronLeft className="h-4 w-4" />
                        </Button>
                        <span className="text-xs text-[var(--ds-text-secondary,#5B6B61)]">Page {safeHistoryPage} of {totalHistoryPages}</span>
                        <Button variant="outline" size="sm" onClick={() => setHistoryPage(p => Math.min(totalHistoryPages, p + 1))} disabled={safeHistoryPage === totalHistoryPages}>
                            <ChevronRight className="h-4 w-4" />
                        </Button>
                    </div>
                )}
            </CardContent>
        </Card>
    </div>
  );
};

export default GeneralRegistrationsList;