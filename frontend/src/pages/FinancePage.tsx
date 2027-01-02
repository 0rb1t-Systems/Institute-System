import ClassSelect from '@/components/ClassSelect';
import React, { useState, useMemo, useEffect } from 'react';
import { Helmet } from 'react-helmet';
import AnimatedPage from '@/components/AnimatedPage';
import PageHeader from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import { CheckCircle2, XCircle, AlertCircle, Lock, Search } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { notify, MESSAGES } from '@/lib/notify';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import FinanceStats from '@/components/finance/FinanceStats';
import StudentFinanceList from '@/components/finance/StudentFinanceList';
import CertificateFeesPanel from '@/components/finance/CertificateFeesPanel';
import ConsultancyPanel from '@/components/finance/ConsultancyPanel';
import OtherIncomePanel from '@/components/finance/OtherIncomePanel';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { formatCurrency, formatDate, getMonthsBetween } from '@/lib/utils';
import { getRegistrationFeeAmount } from '@/lib/institution';
import { computeStudentBalance, mustPayRegistrationFirst, remainingForBillingMonth, hasCompletedRegistrationPayment, planFullClassPayment } from '@/lib/finance';

// --- Payment Form Component ---
const PaymentForm = ({ closeDialog, preSelectedStudentId, preSelectedClassId, existingPayment, financials, initialMode = 'payment' }) => {
  // Deleted classes stay selectable (labelled) so unpaid fees can still be collected.
  const { students, reportClasses: classes, enrollments, addPayment, addFullClassPayment, updatePaymentData, deletePaymentData, payments } = useData();
  const { institution, user } = useAuth();
  const { toast } = useToast();
  const registrationFee = getRegistrationFeeAmount(institution);
  const canZeroOrDelete = user?.role === 'admin' || user?.role === 'staff';
  
  const isEditing = !!existingPayment;
  const targetStudentId = existingPayment ? existingPayment.student_id : preSelectedStudentId;

  const initialClassId =
    existingPayment?.class_id ||
    preSelectedClassId ||
    (targetStudentId
      ? enrollments.find((e) => e.student_id === targetStudentId && e.status === 'active')?.class_id
      : '') ||
    '';

  const [formData, setFormData] = useState({
      student_id: targetStudentId || '',
      class_id: initialClassId || '',
      amount: existingPayment ? existingPayment.amount : '', 
      method: existingPayment?.method || (initialMode === 'charge' ? 'other' : 'cash'),
      month_paid: existingPayment?.month_paid || '',
      type: existingPayment ? (existingPayment.is_registration_fee ? 'registration' : 'tuition') : 'tuition',
      notes: existingPayment?.notes || '',
      payment_date: existingPayment ? existingPayment.payment_date.slice(0, 10) : new Date().toISOString().slice(0, 10),
      status: existingPayment?.status || (initialMode === 'charge' ? 'pending' : 'completed')
  });

  const selectedClassId = formData.class_id || existingPayment?.class_id || preSelectedClassId || '';
  const activeClass = classes.find((c) => c.id === selectedClassId) || null;
  const activeEnrollment =
    enrollments.find(
      (e) =>
        e.student_id === (targetStudentId || formData.student_id) &&
        e.class_id === selectedClassId &&
        e.status === 'active'
    ) ||
    enrollments.find(
      (e) =>
        e.student_id === (targetStudentId || formData.student_id) &&
        e.class_id === selectedClassId
    ) ||
    null;

  // Determine Monthly Discount
  const monthlyDiscount = activeEnrollment?.discount_amount ? Number(activeEnrollment.discount_amount) : 0;
  
  // Calculate Standard Monthly Fee
  const standardMonthlyFee = useMemo(() => {
      if(!activeClass) return 0;
      const fee = Number(activeClass.fee || 0);
      const duration = activeClass.duration_months || 1;
      return duration > 0 ? fee / duration : fee;
  }, [activeClass]);

  // Apply Discount to Monthly Fee
  const discountedMonthlyFee = Math.max(0, standardMonthlyFee - monthlyDiscount);

  const studentClasses = useMemo(() => {
      if (!formData.student_id) return [];
      const studentEnrollmentIds = enrollments
        .filter(e => e.student_id === formData.student_id)
        .map(e => e.class_id);
      return classes.filter(c => studentEnrollmentIds.includes(c.id));
  }, [classes, enrollments, formData.student_id]);

  const validMonths = useMemo(() => {
      if (!activeClass?.start_date || !activeClass?.end_date) return [];
      return getMonthsBetween(activeClass.start_date, activeClass.end_date);
  }, [activeClass]);

  // "Full class": every unpaid month, first to last, recorded in one go.
  const fullPlan = useMemo(
      () => planFullClassPayment({
        months: validMonths,
        cls: activeClass,
        enrollment: activeEnrollment,
        payments,
        studentId: formData.student_id,
        classId: formData.class_id,
      }),
      [validMonths, activeClass, activeEnrollment, payments, formData.student_id, formData.class_id],
  )
  const [saving, setSaving] = useState(false)

  const paidByMonth = useMemo(() => {
      const map = new Map<string, number>()
      if (!targetStudentId || !formData.class_id) return map
      payments
        .filter(
          (p) =>
            p.student_id === targetStudentId &&
            p.class_id === formData.class_id &&
            !p.is_registration_fee &&
            (p.status === 'completed' || !p.status) &&
            p.id !== existingPayment?.id,
        )
        .forEach((p) => {
          const key = p.month_paid ? String(p.month_paid).slice(0, 7) : null
          if (!key || !/^\d{4}-\d{2}$/.test(key)) return
          map.set(key, (map.get(key) || 0) + Number(p.amount || 0))
        })
      return map
  }, [payments, targetStudentId, formData.class_id, existingPayment])

  const remainingForSelectedMonth = useMemo(() => {
      if (formData.type !== 'tuition' || !formData.month_paid) return discountedMonthlyFee
      return remainingForBillingMonth({
        monthlyFee: discountedMonthlyFee,
        payments,
        month: formData.month_paid,
        studentId: targetStudentId || formData.student_id,
        classId: formData.class_id,
        excludePaymentId: existingPayment?.id,
      })
  }, [
    formData.type,
    formData.month_paid,
    formData.student_id,
    formData.class_id,
    discountedMonthlyFee,
    payments,
    targetStudentId,
    existingPayment?.id,
  ])

  const isMonthFullyPaid = (month: string) => {
      const paid = paidByMonth.get(month) || 0
      return discountedMonthlyFee > 0 && paid >= discountedMonthlyFee - 0.001
  }

  const hasExistingRegFee = useMemo(() => {
      if (!targetStudentId) return false;
      return payments.some(p => 
          p.student_id === targetStudentId && 
          p.is_registration_fee === true &&
          (p.status === 'completed' || !p.status) &&
          Number(p.amount || 0) > 0 &&
          p.id !== existingPayment?.id 
      );
  }, [payments, targetStudentId, existingPayment]);

  const studentPaymentsForGate = useMemo(() => {
      const sid = formData.student_id || targetStudentId;
      if (!sid) return [];
      return payments.filter(
        (p) =>
          p.student_id === sid &&
          p.id !== existingPayment?.id
      );
  }, [payments, formData.student_id, targetStudentId, existingPayment]);

  const requiresRegistrationFirst = useMemo(() => {
      if (isEditing && existingPayment?.is_registration_fee) return false;
      return mustPayRegistrationFirst({
        payments: studentPaymentsForGate,
        institution,
        registrationFeeAmount: registrationFee,
      });
  }, [isEditing, existingPayment, studentPaymentsForGate, institution, registrationFee]);

  const getNextMonth = () => {
      if (!validMonths.length) return new Date().toISOString().slice(0, 7);
      for (const m of validMonths) {
          if (!isMonthFullyPaid(m)) return m;
      }
      return '';
  };

  useEffect(() => {
      if (!isEditing && !formData.amount && !formData.month_paid) {
         const type =
           requiresRegistrationFirst || (!hasExistingRegFee && registrationFee > 0 && preSelectedStudentId)
             ? 'registration'
             : 'tuition';
         let amount = type === 'registration' ? String(registrationFee) : discountedMonthlyFee.toFixed(2);
         let month = type === 'tuition' ? getNextMonth() : '';
         setFormData(prev => ({ ...prev, type, amount, month_paid: month }));
      }
  }, [isEditing, hasExistingRegFee, requiresRegistrationFirst, preSelectedStudentId, discountedMonthlyFee, validMonths, paidByMonth, registrationFee]);

  useEffect(() => {
      if (!isEditing && requiresRegistrationFirst && formData.type !== 'registration') {
          setFormData(prev => ({
            ...prev,
            type: 'registration',
            amount: String(registrationFee),
            month_paid: '',
          }));
      }
  }, [requiresRegistrationFirst, isEditing, formData.type, registrationFee]);

  useEffect(() => {
      if (!isEditing) {
          if (formData.type === 'registration') {
              setFormData(prev => ({ ...prev, amount: String(registrationFee), month_paid: '' }));
          } else if (formData.type === 'tuition') {
               const month = formData.month_paid || getNextMonth()
               const remaining = remainingForBillingMonth({
                 monthlyFee: discountedMonthlyFee,
                 payments,
                 month,
                 studentId: targetStudentId || formData.student_id,
                 classId: formData.class_id || activeClass?.id,
                 excludePaymentId: existingPayment?.id,
               })
               setFormData(prev => ({
                 ...prev,
                 amount: remaining.toFixed(2),
                 month_paid: month,
               }));
          }
      }
  }, [formData.type, discountedMonthlyFee]);

  // When billing month changes, cap amount to what is still due for that month
  useEffect(() => {
      if (isEditing || formData.type !== 'tuition' || !formData.month_paid) return
      setFormData((prev) => {
        const rem = remainingForBillingMonth({
          monthlyFee: discountedMonthlyFee,
          payments,
          month: formData.month_paid,
          studentId: targetStudentId || prev.student_id,
          classId: prev.class_id,
          excludePaymentId: existingPayment?.id,
        })
        const current = Number(prev.amount)
        if (!Number.isFinite(current) || current > rem || current <= 0) {
          return { ...prev, amount: rem > 0 ? rem.toFixed(2) : '0' }
        }
        return prev
      })
  }, [formData.month_paid, discountedMonthlyFee, payments, targetStudentId, existingPayment?.id, isEditing, formData.type]);

  const handleStudentChange = (sid) => {
      if (isEditing) return; 
      
      const studentPays = payments.filter((p) => p.student_id === sid);
      const mustRegFirst = mustPayRegistrationFirst({
        payments: studentPays,
        institution,
        registrationFeeAmount: registrationFee,
      });
      const hasReg = !mustRegFirst && studentPays.some(
        (p) => p.is_registration_fee === true && (p.status === 'completed' || !p.status)
      );
      const studentEnrollment =
        enrollments.find(e => e.student_id === sid && classes.some(c => c.id === e.class_id && !c.archived_at)) ||
        enrollments.find(e => e.student_id === sid);
      const studentClassId = studentEnrollment?.class_id;
      const studentClass = classes.find(c => c.id === studentClassId);
      
      const cFee = studentClass ? Number(studentClass.fee || 0) : 0;
      const cDur = studentClass ? (studentClass.duration_months || 1) : 1;
      const mFee = cDur > 0 ? cFee / cDur : cFee;
      
      // Calculate specific student discount for payment form default
      const sDiscount = studentEnrollment?.discount_amount ? Number(studentEnrollment.discount_amount) : 0;
      const finalMFee = Math.max(0, mFee - sDiscount);

      const forceRegistration = mustRegFirst || (!hasReg && registrationFee > 0);

      setFormData(prev => ({ 
          ...prev, 
          student_id: sid, 
          class_id: studentClass?.id || '',
          type: forceRegistration ? 'registration' : 'tuition', 
          amount: forceRegistration ? String(registrationFee) : finalMFee.toFixed(2),
          month_paid: forceRegistration ? '' : prev.month_paid,
      }));
  };

  const validation = useMemo(() => {
      if (requiresRegistrationFirst && formData.type !== 'registration') {
          return {
            valid: false,
            error: MESSAGES.DOMAIN.REGISTRATION_FEE_FIRST,
            requiresRegistration: true,
          };
      }
      if (formData.type === 'registration') {
          if (!formData.student_id) return { valid: false };
          if (!formData.class_id) {
              return { valid: false, error: 'Select the class/enrollment for this registration payment.' };
          }
          const amt = Number(formData.amount)
          if (!Number.isFinite(amt) || amt < 0 || (!isEditing && amt <= 0) || (isEditing && amt <= 0 && !canZeroOrDelete)) {
              return { valid: false, error: 'Enter a valid amount.' }
          }
          if (amt > registrationFee + 0.001) {
              return {
                valid: false,
                error: `Registration fee cannot exceed ${formatCurrency(registrationFee)}.`,
                isOverAmount: true,
              }
          }
      }
      if (formData.type === 'full') {
          if (!formData.student_id || !formData.class_id) return { valid: false };
          if (!validMonths.length) {
              return { valid: false, error: 'Set the class start and end dates first.' };
          }
          if (!fullPlan.installments.length) {
              return { valid: false, error: 'This class is already fully paid.' };
          }
      }
      if (formData.type === 'tuition') {
          if (!formData.student_id) return { valid: false };
          if (!formData.class_id) return { valid: false };
          if (!formData.month_paid) return { valid: false, error: "Please select a month." };
          if (validMonths.length > 0 && !validMonths.includes(formData.month_paid)) {
              return { valid: false, error: "Selected month is outside of the class duration.", isInvalidMonth: true };
          }
          const rem = remainingForBillingMonth({
            monthlyFee: discountedMonthlyFee,
            payments,
            month: formData.month_paid,
            studentId: targetStudentId || formData.student_id,
            classId: formData.class_id,
            excludePaymentId: existingPayment?.id,
          })
          if (rem <= 0 && !(isEditing && Number(formData.amount) === 0)) {
              return {
                valid: false,
                error: `${formData.month_paid} is already fully paid (${formatCurrency(discountedMonthlyFee)}).`,
                isDuplicate: true,
              };
          }
          const amt = Number(formData.amount)
          // Admins may zero an existing payment; new records still need amount > 0.
          if (!Number.isFinite(amt) || amt < 0 || (!isEditing && amt <= 0) || (isEditing && amt <= 0 && !canZeroOrDelete)) {
              return { valid: false, error: 'Enter a valid amount.' }
          }
          if (amt > rem + 0.001) {
              return {
                valid: false,
                error: `Amount cannot exceed ${formatCurrency(rem)} remaining for ${formData.month_paid} (monthly due ${formatCurrency(discountedMonthlyFee)}).`,
                isOverAmount: true,
              }
          }
          if (amt > discountedMonthlyFee + 0.001) {
              return {
                valid: false,
                error: `Amount cannot exceed the monthly fee of ${formatCurrency(discountedMonthlyFee)}.`,
                isOverAmount: true,
              }
          }
      }
      return { valid: true };
  }, [
    formData,
    validMonths,
    requiresRegistrationFirst,
    discountedMonthlyFee,
    payments,
    targetStudentId,
    existingPayment?.id,
    registrationFee,
    isEditing,
    canZeroOrDelete,
    fullPlan,
  ]);

  const handleDeletePayment = async () => {
      if (!isEditing || !existingPayment?.id || !canZeroOrDelete) return;
      if (!window.confirm('Delete this payment record permanently? Affiliate commission for this payment will also be removed.')) {
        return;
      }
      try {
          await deletePaymentData(existingPayment.id);
          toast({ title: 'Success', description: MESSAGES.SUCCESS.DELETED });
          closeDialog();
      } catch (e) {
          notify.error(e, { context: 'FinancePage - deletePayment', fallback: MESSAGES.DELETE_FAILED });
      }
  };

  const handleSubmit = async (e) => {
      e.preventDefault();
      if (!validation.valid || saving) return;

      setSaving(true);
      try {
          const isRegistration = formData.type === 'registration';
          if (requiresRegistrationFirst && !isRegistration) {
              toast({
                title: 'Registration fee required',
                description: MESSAGES.DOMAIN.REGISTRATION_FEE_FIRST,
                variant: 'destructive',
              });
              return;
          }
          const methodMap = {
            Cash: 'cash',
            'EVC Plus': 'other',
            'Bank Transfer': 'bank',
            Pending: 'other',
            cash: 'cash',
            bank: 'bank',
            other: 'other',
          };
          const paymentPayload = {
              student_id: formData.student_id,
              class_id: formData.class_id || null,
              amount: formData.amount,
              method: methodMap[formData.method] || 'cash',
              month_paid: isRegistration ? null : formData.month_paid,
              is_registration_fee: isRegistration,
              notes: formData.notes,
              // Always keep YYYY-MM as the note prefix for tuition so month caps stay reliable
              note: isRegistration
                ? (formData.notes || 'Registration Fee')
                : (() => {
                    const month = String(formData.month_paid || '').slice(0, 7)
                    const extra = String(formData.notes || '').trim()
                    if (!/^\d{4}-\d{2}$/.test(month)) return extra || null
                    if (!extra || extra === month) return month
                    const cleaned = extra.replace(/^\d{4}-\d{2}\s*[—\-–]?\s*/, '')
                    return cleaned ? `${month} — ${cleaned}` : month
                  })(),
              payment_date: new Date(formData.payment_date).toISOString(),
              status: formData.status
          };
          
          if (formData.type === 'full') {
              await addFullClassPayment({
                  ...paymentPayload,
                  notes: formData.notes,
                  installments: fullPlan.installments,
              });
              toast({
                  title: "Success",
                  description: `${fullPlan.installments.length} month(s) recorded: ${formatCurrency(fullPlan.total)}.`,
              });
          } else if (isEditing) {
              await updatePaymentData(existingPayment.id, paymentPayload);
              toast({ title: "Success", description: MESSAGES.SUCCESS.UPDATED });
          } else {
              await addPayment(paymentPayload);
              toast({ title: "Success", description: MESSAGES.SUCCESS.PAYMENT_RECORDED });
          }

          // addPayment/updatePaymentData already soft-refresh payment slices —
          // do not call full refreshData() (that freezes the whole app online).
          closeDialog();
      } catch(e) {
          notify.error(e, { context: 'FinancePage - savePayment', fallback: { title: 'Error', description: MESSAGES.DOMAIN.PAYMENT_SAVE } });
      } finally {
          setSaving(false);
      }
  };

  return (
      <form onSubmit={handleSubmit} className="space-y-4 py-4">
          <div className="space-y-2">
              <Label>Student</Label>
              <Select value={formData.student_id} onValueChange={handleStudentChange} required disabled={!!preSelectedStudentId || isEditing}>
                  <SelectTrigger><SelectValue placeholder="Select student" /></SelectTrigger>
                  <SelectContent className="max-h-[200px]">
                      {students.map(s => <SelectItem key={s.id} value={s.id}>{s.name} ({s.student_code})</SelectItem>)}
                  </SelectContent>
              </Select>
          </div>

          {requiresRegistrationFirst && (
              <Alert className="border-[var(--ds-warning,#C2410C)]/25 bg-[var(--ds-warning-bg,#FFF7ED)] text-[var(--ds-warning,#C2410C)]">
                  <Lock className="h-4 w-4" />
                  <AlertTitle>Registration fee required first</AlertTitle>
                  <AlertDescription>
                      This student cannot pay tuition or other fees until the registration fee ({formatCurrency(registrationFee)}) is recorded.
                  </AlertDescription>
              </Alert>
          )}

          <div className="space-y-2">
              <Label>Payment Type</Label>
              <Select
                value={formData.type}
                onValueChange={v => setFormData({
                  ...formData, 
                  type: v,
                  month_paid: v === 'tuition' ? getNextMonth() : ''
                })}
                disabled={requiresRegistrationFirst && !isEditing}
              >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                      {!requiresRegistrationFirst && (
                        <SelectItem value="tuition">Tuition / Class Fee</SelectItem>
                      )}
                      {!requiresRegistrationFirst && !isEditing && (
                        <SelectItem value="full">Full Class (first to last month)</SelectItem>
                      )}
                      {((!hasExistingRegFee && registrationFee > 0) || requiresRegistrationFirst || (isEditing && existingPayment?.is_registration_fee)) && (
                          <SelectItem value="registration">Registration Fee ({formatCurrency(registrationFee)})</SelectItem>
                      )}
                      {!requiresRegistrationFirst && (
                        <SelectItem value="other">Other/Misc</SelectItem>
                      )}
                  </SelectContent>
              </Select>
          </div>

          {(formData.type === 'tuition' || formData.type === 'registration' || formData.type === 'full') && (
              <>
                <div className={formData.type === 'tuition' ? 'grid grid-cols-1 sm:grid-cols-2 gap-4' : 'space-y-2'}>
                    <div className="space-y-2">
                        <Label>Class</Label>
                        <ClassSelect
                          value={formData.class_id} onValueChange={(v) => setFormData({...formData, class_id: v, month_paid: ''})}
                          classes={studentClasses} placeholder={studentClasses.length ? 'Select class...' : 'No enrolled classes found'}
                        />
                    </div>
                    {formData.type === 'tuition' && (
                    <div className="space-y-2">
                        <Label>For Month</Label>
                        {activeClass && validMonths.length > 0 ? (
                            <Select
                              value={formData.month_paid}
                              onValueChange={(v) => {
                                const rem = remainingForBillingMonth({
                                  monthlyFee: discountedMonthlyFee,
                                  payments,
                                  month: v,
                                  studentId: targetStudentId || formData.student_id,
                                  classId: formData.class_id,
                                  excludePaymentId: existingPayment?.id,
                                })
                                setFormData({
                                  ...formData,
                                  month_paid: v,
                                  amount: rem > 0 ? rem.toFixed(2) : '0',
                                })
                              }}
                            >
                                <SelectTrigger className={validation.isDuplicate || validation.isInvalidMonth || validation.isOverAmount ? "border-[var(--ds-danger,#DC2626)] focus:ring-[var(--ds-danger,#DC2626)]" : ""}>
                                    <SelectValue placeholder="Select billing month" />
                                </SelectTrigger>
                                <SelectContent>
                                    {validMonths.map(m => {
                                        const paidAmt = paidByMonth.get(m) || 0
                                        const rem = Math.max(0, discountedMonthlyFee - paidAmt)
                                        const full = isMonthFullyPaid(m) && m !== existingPayment?.month_paid
                                        return (
                                        <SelectItem 
                                            key={m} 
                                            value={m} 
                                            disabled={full} 
                                            className={full ? "opacity-50" : ""}
                                        >
                                            {m}{full ? ' (Paid)' : rem < discountedMonthlyFee - 0.001 ? ` · ${formatCurrency(rem)} left` : ''}
                                        </SelectItem>
                                        )
                                    })}
                                </SelectContent>
                            </Select>
                        ) : (
                            <Input 
                                type="month" 
                                value={formData.month_paid} 
                                onChange={e => setFormData({...formData, month_paid: e.target.value})}
                            />
                        )}
                    </div>
                    )}
                </div>
                {validation.error && (formData.type === 'tuition' || formData.type === 'registration' || formData.type === 'full') && (
                    <Alert variant="destructive" className="py-2">
                        <AlertCircle className="h-4 w-4" />
                        <AlertTitle>Invalid Selection</AlertTitle>
                        <AlertDescription>{validation.error}</AlertDescription>
                    </Alert>
                )}
              </>
          )}

          {formData.type === 'full' && fullPlan.installments.length > 0 && (
              <div className="rounded-md border border-[var(--ds-border,#DDE5DF)] bg-[var(--ds-surface-muted,#F7FAF8)] p-3 text-sm">
                  <p className="mb-2 font-medium">
                      {fullPlan.installments.length} month(s): {fullPlan.installments[0].month} to {fullPlan.installments[fullPlan.installments.length - 1].month}
                  </p>
                  <ul className="max-h-32 space-y-1 overflow-y-auto">
                      {fullPlan.installments.map((i) => (
                          <li key={i.month} className="flex justify-between">
                              <span>{i.month}</span>
                              <span className="font-mono">{formatCurrency(i.amount)}</span>
                          </li>
                      ))}
                  </ul>
                  {fullPlan.uncovered >= 1 && (
                      <p className="mt-2 text-[var(--ds-warning,#C2410C)]">
                          {formatCurrency(fullPlan.uncovered)} stays unpaid: the class dates cover fewer months than its duration.
                      </p>
                  )}
              </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
               <div className="space-y-2">
                  <Label>Amount ($)</Label>
                  <Input 
                    type="number"
                    step="0.01"
                    min={isEditing && canZeroOrDelete ? '0' : '0.01'}
                    max={
                      formData.type === 'tuition'
                        ? Math.max(remainingForSelectedMonth, Number(existingPayment?.amount) || 0)
                        : formData.type === 'registration'
                          ? registrationFee
                          : undefined
                    }
                    value={formData.type === 'full' ? fullPlan.total.toFixed(2) : formData.amount} 
                    onChange={e => setFormData({...formData, amount: e.target.value})} 
                    required 
                    readOnly={(formData.type === 'registration' && !isEditing) || formData.type === 'full'}
                    className={validation.isOverAmount ? 'border-[var(--ds-danger,#DC2626)] focus-visible:ring-[var(--ds-danger,#DC2626)]' : undefined}
                  />
                  {isEditing && canZeroOrDelete ? (
                     <div className="text-[10px] text-[var(--ds-text-secondary,#5B6B61)]">
                        Set to 0 to void this payment (commission clears automatically).
                     </div>
                  ) : null}
                  {formData.type === 'tuition' && formData.month_paid ? (
                     <div className="text-right text-[10px] text-[var(--ds-text-secondary,#5B6B61)]">
                        Max for {formData.month_paid}: {formatCurrency(remainingForSelectedMonth)}
                        {discountedMonthlyFee > 0 ? ` · monthly due ${formatCurrency(discountedMonthlyFee)}` : ''}
                     </div>
                  ) : null}
                  {monthlyDiscount > 0 && formData.type === 'tuition' && (
                     <div className="text-right text-[10px] text-[var(--ds-primary,#1F8A5B)]">
                        Discount applied: -{formatCurrency(monthlyDiscount)}
                     </div>
                  )}
               </div>
               <div className="space-y-2">
                  <Label>Status</Label>
                  <Select value={formData.status} onValueChange={v => setFormData({...formData, status: v})}>
                      <SelectTrigger className={formData.status === 'pending' ? 'font-medium text-[var(--ds-warning,#C2410C)]' : 'font-medium text-[var(--ds-primary,#1F8A5B)]'}><SelectValue /></SelectTrigger>
                      <SelectContent>
                          <SelectItem value="completed" className="text-[var(--ds-primary,#1F8A5B)]">Completed (Paid)</SelectItem>
                          <SelectItem value="pending" className="text-[var(--ds-warning,#C2410C)]">Pending (Charge/Invoice)</SelectItem>
                      </SelectContent>
                  </Select>
               </div>
          </div>
          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
               <div className="space-y-2">
                  <Label>Method</Label>
                   <Select value={formData.method} onValueChange={v => setFormData({...formData, method: v})}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                          <SelectItem value="cash">Cash</SelectItem>
                          <SelectItem value="bank">Bank Transfer</SelectItem>
                          <SelectItem value="other">Other / EVC</SelectItem>
                      </SelectContent>
                  </Select>
               </div>
               <div className="space-y-2">
                  <Label>Date</Label>
                  <Input 
                      type="date" 
                      value={formData.payment_date} 
                      onChange={e => setFormData({...formData, payment_date: e.target.value})} 
                      required 
                  />
               </div>
          </div>

          <div className="space-y-2">
              <Label>Notes</Label>
              <Input value={formData.notes} onChange={e => setFormData({...formData, notes: e.target.value})} placeholder="Optional notes..." />
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-col">
              <Button 
                type="submit" 
                className={`w-full disabled:opacity-50 disabled:cursor-not-allowed ${formData.status === 'pending' ? 'bg-[var(--ds-warning,#C2410C)] hover:bg-[var(--ds-warning,#C2410C)]/90' : ''}`}
                disabled={!validation.valid || saving}
              >
                {validation.isDuplicate ? "Month fully paid" : validation.isOverAmount ? "Amount too high" : (isEditing ? "Update Record" : (initialMode === 'charge' ? "Create Charge" : "Record Payment"))}
              </Button>
              {isEditing && canZeroOrDelete ? (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full border-[var(--ds-danger,#DC2626)]/40 text-[var(--ds-danger,#DC2626)] hover:bg-[var(--ds-danger,#DC2626)]/10"
                  onClick={handleDeletePayment}
                >
                  Delete payment
                </Button>
              ) : null}
          </DialogFooter>
      </form>
  );
};

// --- Withdrawal List Component ---
const WithdrawalApprovalList = () => {
    const { withdrawalRequests, approveWithdrawal, users } = useData();
    const { user, institution } = useAuth();
    const { toast } = useToast();

    // Sort by requested_at descending
    const sortedRequests = useMemo(() => [...withdrawalRequests].sort((a, b) => Number(new Date(b.requested_at)) - Number(new Date(a.requested_at))), [withdrawalRequests]);

    const pendingRequests = sortedRequests.filter(r => r.status === 'pending');
    const historyRequests = sortedRequests.filter(r => r.status !== 'pending');

    const payeeName = (req) => {
      const id = req.affiliate_id || req.instructor_id;
      const person = users.find((u) => u.id === id);
      const name = person?.name || person?.full_name || 'Unknown';
      return req.affiliate_id ? `${name} (Affiliate)` : name;
    };

    const [rejectId, setRejectId] = useState(null);
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);

    const handleAction = async (id, action, note) => {
        setSaving(true);
        try {
            const timestamp = new Date().toISOString();
            await approveWithdrawal(id, {
                status: action === 'approve' ? 'approved' : 'rejected',
                processed_at: timestamp,
                processed_by: user.id,
                ...(note ? { note } : {}),
            });
            setRejectId(null);
            setReason('');
            toast({
              title: action === 'approve' ? 'Approved' : 'Rejected',
              description: action === 'approve' ? 'Funds marked as transferred.' : 'Request returned to balance.',
            });
        } catch (e) {
             notify.error(e, { context: 'FinancePage - withdrawalAction', fallback: MESSAGES.UNEXPECTED });
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="space-y-6">
            {/* Pending Requests Table */}
            <Card>
                <CardHeader className="border-b border-[var(--ds-border,#DDE5DF)] px-5 py-4">
                    <CardTitle className="flex items-center gap-2 text-base font-semibold">
                        <AlertCircle className="h-5 w-5 text-[var(--ds-warning,#C2410C)]" />
                        Pending Requests
                    </CardTitle>
                    <CardDescription>Instructors and affiliates waiting for payout. Approve to deduct from available balance.</CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                    <Table>
                        <TableHeader>
                            <TableRow className="border-[var(--ds-border,#DDE5DF)] bg-[var(--ds-surface-muted,#F7FAF8)] hover:bg-[var(--ds-surface-muted,#F7FAF8)]">
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Payee</TableHead>
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Date</TableHead>
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Details</TableHead>
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Amount</TableHead>
                                <TableHead className="px-5 py-3 text-right text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Actions</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {pendingRequests.length > 0 ? pendingRequests.map(req => (
                                <TableRow key={req.id} className="border-[var(--ds-border,#DDE5DF)] transition-colors hover:bg-[var(--ds-surface-muted,#F7FAF8)]">
                                    <TableCell className="px-5 font-semibold text-[var(--ds-text-primary,#122018)]">{payeeName(req)}</TableCell>
                                    <TableCell className="px-5 text-[13px] text-[var(--ds-text-secondary,#5B6B61)]">{formatDate(req.requested_at)}</TableCell>
                                    <TableCell className="px-5">
                                        <div className="text-xs text-[var(--ds-text-primary,#122018)]">{req.method || '—'}</div>
                                        <div className="text-[10px] text-[var(--ds-text-tertiary,#8A978E)]">{req.payment_details || req.note || ''}</div>
                                    </TableCell>
                                    <TableCell className="px-5 font-bold text-[var(--ds-primary,#1F8A5B)]">{formatCurrency(req.amount)}</TableCell>
                                    <TableCell className="px-5 text-right">
                                        <div className="flex justify-end gap-2">
                                            <Button 
                                                size="sm" 
                                                variant="outline" 
                                                className="border-[var(--ds-danger,#DC2626)]/30 text-[var(--ds-danger,#DC2626)] hover:bg-[var(--ds-danger-bg,#FEF2F2)] hover:text-[var(--ds-danger,#DC2626)]" 
                                                onClick={() => { setReason(''); setRejectId(req.id); }}
                                            >
                                                <XCircle className="h-4 w-4 mr-1" /> Reject
                                            </Button>
                                            <Button 
                                                size="sm" 
                                                onClick={() => handleAction(req.id, 'approve')}
                                            >
                                                <CheckCircle2 className="h-4 w-4 mr-1" /> Approve
                                            </Button>
                                        </div>
                                    </TableCell>
                                </TableRow>
                            )) : (
                                <TableRow className="border-[var(--ds-border,#DDE5DF)]">
                                    <TableCell colSpan={5} className="py-12 text-center text-[var(--ds-text-tertiary,#8A978E)]">
                                        <CheckCircle2 className="mx-auto mb-2 h-8 w-8 opacity-20" />
                                        No pending withdrawal requests.
                                    </TableCell>
                                </TableRow>
                            )}
                        </TableBody>
                    </Table>
                </CardContent>
            </Card>

            {/* History Table */}
            <Card>
                <CardHeader className="border-b border-[var(--ds-border,#DDE5DF)] px-5 py-4">
                    <CardTitle className="flex items-center gap-2 text-base font-semibold">
                        <Lock className="h-5 w-5 text-[var(--ds-text-secondary,#5B6B61)]" />
                        Transaction History
                    </CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                    <Table>
                        <TableHeader>
                            <TableRow className="border-[var(--ds-border,#DDE5DF)] bg-[var(--ds-surface-muted,#F7FAF8)] hover:bg-[var(--ds-surface-muted,#F7FAF8)]">
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Payee</TableHead>
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Date Requested</TableHead>
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Date Processed</TableHead>
                                <TableHead className="px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Amount</TableHead>
                                <TableHead className="px-5 py-3 text-right text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Status</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {historyRequests.length > 0 ? historyRequests.slice(0, 10).map(req => (
                                <TableRow key={req.id} className="border-[var(--ds-border,#DDE5DF)] transition-colors hover:bg-[var(--ds-surface-muted,#F7FAF8)]">
                                    <TableCell className="px-5 text-[var(--ds-text-primary,#122018)]">{payeeName(req)}</TableCell>
                                    <TableCell className="px-5 text-[13px] text-[var(--ds-text-secondary,#5B6B61)]">{formatDate(req.requested_at)}</TableCell>
                                    <TableCell className="px-5 text-[13px] text-[var(--ds-text-secondary,#5B6B61)]">{req.processed_at ? formatDate(req.processed_at) : '-'}</TableCell>
                                    <TableCell className="px-5 font-medium text-[var(--ds-text-primary,#122018)]">{formatCurrency(req.amount)}</TableCell>
                                    <TableCell className="px-5 text-right">
                                        {req.status === 'approved' ? (
                                            <Badge className="border-[var(--ds-primary,#1F8A5B)]/25 bg-[var(--ds-primary-soft,#ECFDF5)] text-[var(--ds-primary,#1F8A5B)]">Approved</Badge>
                                        ) : (
                                            <Badge className="border-[var(--ds-danger,#DC2626)]/25 bg-[var(--ds-danger-bg,#FEF2F2)] text-[var(--ds-danger,#DC2626)]">Rejected</Badge>
                                        )}
                                        {req.status === 'rejected' && (
                                            <div className="mt-1 whitespace-pre-line text-xs text-[var(--ds-text-secondary,#5B6B61)]">
                                                Reason: {req.note || 'Not recorded'}
                                            </div>
                                        )}
                                        <div className="mt-1 text-xs text-[var(--ds-text-tertiary,#8A978E)]">
                                            By: {req.processed_by_name || 'System'}
                                        </div>
                                    </TableCell>
                                </TableRow>
                            )) : (
                                <TableRow className="border-[var(--ds-border,#DDE5DF)]">
                                    <TableCell colSpan={5} className="py-12 text-center text-[var(--ds-text-tertiary,#8A978E)]">
                                        No history found.
                                    </TableCell>
                                </TableRow>
                            )}
                        </TableBody>
                    </Table>
                </CardContent>
            </Card>

            <Dialog open={!!rejectId} onOpenChange={(open) => { if (!open) setRejectId(null); }}>
                <DialogContent>
                    <DialogHeader><DialogTitle>Reject withdrawal</DialogTitle></DialogHeader>
                    <div className="space-y-2">
                        <Label htmlFor="reject-reason">Reason (the payee will see this)</Label>
                        <Input
                            id="reject-reason"
                            value={reason}
                            maxLength={300}
                            onChange={(e) => setReason(e.target.value)}
                        />
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setRejectId(null)}>Cancel</Button>
                        <Button
                            disabled={saving || !reason.trim()}
                            onClick={() => handleAction(rejectId, 'reject', reason.trim())}
                        >
                            Reject request
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}

// --- Main Page Component ---
const FinancePage = () => {
  const { students, enrollments, classes, payments, addPayment, sendPaymentReminder } = useData();
  const { user, institution } = useAuth();
  const isAdmin = user?.role === 'admin';
  const isFinance = user?.role === 'finance';
  const registrationFee = getRegistrationFeeAmount(institution);
  const [isPayOpen, setIsPayOpen] = useState(false);
  const [paymentMode, setPaymentMode] = useState('payment'); // 'payment' or 'charge'
  const [preSelectedStudent, setPreSelectedStudent] = useState(null);
  const [preSelectedClass, setPreSelectedClass] = useState(null);
  const [editingPayment, setEditingPayment] = useState(null);
  const { toast } = useToast();

  const financials = useMemo(() => {
      const rows = [];

      students.forEach((student) => {
          const studentPayments = payments.filter((p) => p.student_id === student.id);
          const activeEnrollments = enrollments.filter(
              (e) => e.student_id === student.id && (e.status === 'active' || !e.status)
          );
          const registrationPaid = hasCompletedRegistrationPayment(studentPayments);

          if (activeEnrollments.length === 0) {
              if (studentPayments.length === 0) return;
              const bal = computeStudentBalance({
                  payments: studentPayments,
                  activeClass: null,
                  enrollment: null,
                  institution,
                  registrationFeeAmount: registrationFee,
              });
              rows.push({
                  id: `${student.id}-none`,
                  student,
                  activeClass: null,
                  activeEnrollment: null,
                  payments: studentPayments,
                  registrationPaid,
                  classFee: bal.classFee,
                  originalFee: bal.originalFee,
                  discountTotal: bal.discountTotal,
                  monthlyDiscount: bal.monthlyDiscount,
                  totalTuitionPaid: bal.totalTuitionPaid,
                  totalPending: bal.totalPending,
                  balance: bal.balance,
                  totalPaid: bal.totalPaid,
                  isPrimaryBillingRow: true,
              });
              return;
          }

          activeEnrollments.forEach((enrollment, index) => {
              const activeClass = classes.find((c) => c.id === enrollment.class_id) || null;
              const isPrimary = index === 0;
              const scopedPayments = studentPayments.filter(
                  (p) =>
                      p.is_registration_fee === true ||
                      (p.class_id && p.class_id === enrollment.class_id) ||
                      (!p.class_id && p.is_registration_fee !== true && isPrimary)
              );

              const bal = computeStudentBalance({
                  payments: scopedPayments,
                  activeClass,
                  enrollment,
                  institution,
                  // Registration fee is student-level — only attach unpaid reg to the primary class row
                  registrationFeeAmount: isPrimary ? registrationFee : 0,
              });

              rows.push({
                  id: `${student.id}-${enrollment.class_id}`,
                  student,
                  activeClass,
                  activeEnrollment: enrollment,
                  payments: scopedPayments,
                  registrationPaid,
                  classFee: bal.classFee,
                  originalFee: bal.originalFee,
                  discountTotal: bal.discountTotal,
                  monthlyDiscount: bal.monthlyDiscount,
                  totalTuitionPaid: bal.totalTuitionPaid,
                  totalPending: bal.totalPending,
                  balance: bal.balance,
                  totalPaid: isPrimary ? bal.totalPaid : bal.totalTuitionPaid,
                  isPrimaryBillingRow: isPrimary,
              });
          });
      });

      return rows;
  }, [students, enrollments, classes, payments, registrationFee, institution]);

  const stats = useMemo(() => {
      const totalCollected = financials.reduce((sum, f) => sum + f.totalPaid, 0);
      const totalOutstanding = financials.reduce((sum, f) => sum + f.balance, 0);
      const totalPendingCharges = financials.reduce((sum, f) => sum + f.totalPending, 0);
      const overdueCount = financials.filter((f) => f.balance > 0).length;
      const regCount = financials.filter((f) => f.isPrimaryBillingRow && f.registrationPaid).length;
      const totalRegFees = financials.reduce((sum, f) => {
          if (!f.isPrimaryBillingRow || !f.registrationPaid) return sum;
          const regPay = f.payments.find((p) => p.is_registration_fee === true);
          return sum + Number(regPay?.amount || 0);
      }, 0);

      return { totalCollected, totalOutstanding, overdueCount, regCount, totalRegFees, totalPendingCharges };
  }, [financials]);

  const handleRecordPayment = (studentId, classId = null) => {
      setPreSelectedStudent(studentId);
      setPreSelectedClass(classId);
      setEditingPayment(null);
      setPaymentMode('payment');
      setIsPayOpen(true);
  };

  const handleChargeBalance = (studentId, classId = null) => {
      setPreSelectedStudent(studentId);
      setPreSelectedClass(classId);
      setEditingPayment(null);
      setPaymentMode('charge');
      setIsPayOpen(true);
  };

  const handleEditPayment = (payment) => {
      setPreSelectedStudent(payment.student_id);
      setPreSelectedClass(payment.class_id || null);
      setEditingPayment(payment);
      setPaymentMode('payment');
      setIsPayOpen(true);
  };

  const handleSendReminder = async (studentId, balance) => {
      if (balance <= 0) {
          toast({ variant: "default", title: "No Balance", description: "Student has no outstanding balance." });
          return;
      }
      try {
          await sendPaymentReminder(studentId, `You have an outstanding balance of ${formatCurrency(balance)}. Please pay soon.`);
          toast({ title: "Reminder Sent", description: "Notification sent to student portal." });
      } catch (e) {
          notify.error(e, { context: 'FinancePage - sendReminder', fallback: MESSAGES.UNEXPECTED });
      }
  };

  return (
    <AnimatedPage>
      <Helmet><title>Finance Management - Portal</title></Helmet>
      <PageHeader 
        title="Finance Dashboard" 
        subtitle="Manage student billing, payments, and withdrawals."
      />

      <Dialog open={isPayOpen} onOpenChange={(open) => {
          setIsPayOpen(open);
          if (!open) {
              setPreSelectedStudent(null);
              setPreSelectedClass(null);
              setEditingPayment(null);
          }
      }}>
          <DialogContent>
              <DialogHeader><DialogTitle>{editingPayment ? "Edit Record" : (paymentMode === 'charge' ? "Charge Balance" : "Record Payment")}</DialogTitle></DialogHeader>
              <PaymentForm 
                  key={`${preSelectedStudent || 'none'}-${preSelectedClass || 'none'}-${editingPayment?.id || 'new'}-${paymentMode}`}
                  closeDialog={() => setIsPayOpen(false)} 
                  preSelectedStudentId={preSelectedStudent}
                  preSelectedClassId={preSelectedClass}
                  existingPayment={editingPayment}
                  financials={financials}
                  initialMode={paymentMode}
              />
          </DialogContent>
      </Dialog>

      <Tabs defaultValue="billing" className="mt-6">
          <TabsList>
              <TabsTrigger value="billing">Student Fees</TabsTrigger>
              <TabsTrigger value="certificates">Certificate Fees</TabsTrigger>
              <TabsTrigger value="consultancy">Consultancy</TabsTrigger>
              <TabsTrigger value="other-income">Other Income</TabsTrigger>
              {/* PRD: instructor settlements/withdrawals — Admin/Finance only (Staff —) */}
              {(isAdmin || isFinance) && <TabsTrigger value="withdrawals">Withdrawals</TabsTrigger>}
          </TabsList>

          <TabsContent value="billing" className="space-y-6 mt-4">
              <FinanceStats stats={stats} />
              <StudentFinanceList
                  students={financials.map(f => f.student)}
                  financials={financials}
                  classes={classes}
                  onRecordPayment={handleRecordPayment}
                  onChargeBalance={handleChargeBalance}
                  onEditPayment={handleEditPayment}
                  onSendReminder={handleSendReminder}
              />
          </TabsContent>

          <TabsContent value="certificates" className="mt-4">
              <CertificateFeesPanel />
          </TabsContent>

          <TabsContent value="consultancy" className="mt-4">
              <ConsultancyPanel />
          </TabsContent>

          <TabsContent value="other-income" className="mt-4">
              <OtherIncomePanel />
          </TabsContent>

          {(isAdmin || isFinance) && (
            <TabsContent value="withdrawals" className="mt-4">
                <WithdrawalApprovalList />
            </TabsContent>
          )}
      </Tabs>
    </AnimatedPage>
  );
};

export default FinancePage;