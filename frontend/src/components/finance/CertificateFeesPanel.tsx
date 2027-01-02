import React, { useState, useEffect, useMemo } from 'react';
import { useData } from '@/contexts/DataContext';
import * as api from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/use-toast';
import { formatCurrency } from '@/lib/utils';
import { notify, MESSAGES } from '@/lib/notify';
import { Pencil, Trash2, ChevronLeft, ChevronRight, Search } from 'lucide-react';

const ITEMS_PER_PAGE = 10;

/** Income management — Certificate fees tab (program-level: diploma/course). */
const CertificateFeesPanel = () => {
  const {
    diplomas,
    courses,
    reportClasses: classes,
    students,
    payments,
    setDiplomaCertificateFee,
    setCourseCertificateFee,
    recordCertificateFeePayment,
    updatePaymentData,
    deletePaymentData,
  } = useData();
  const { toast } = useToast();

  const [programType, setProgramType] = useState('diploma');
  const [selectedProgramId, setSelectedProgramId] = useState('');
  const [feeInput, setFeeInput] = useState('');
  const [savingFee, setSavingFee] = useState(false);
  const [rows, setRows] = useState([]);
  const [loadingRows, setLoadingRows] = useState(false);
  const [payTarget, setPayTarget] = useState(null);
  const [payAmount, setPayAmount] = useState('');
  const [paying, setPaying] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [editAmount, setEditAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  const programs = programType === 'diploma' ? diplomas : courses;
  const selectedProgram = programs.find((p) => p.id === selectedProgramId) || null;

  useEffect(() => {
    setFeeInput(selectedProgram ? String(selectedProgram.certificate_fee_amount ?? 0) : '');
  }, [selectedProgramId, programType, selectedProgram]);

  const refreshRows = async () => {
    setLoadingRows(true);
    try {
      const data = await api.listCertificateEligibleEnrollments();
      setRows(Array.isArray(data) ? data : []);
    } catch (e) {
      notify.error(e, { context: 'CertificateFeesPanel - load', fallback: MESSAGES.LOAD_FAILED });
    } finally {
      setLoadingRows(false);
    }
  };

  useEffect(() => {
    refreshRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const studentNameFor = (id) => students.find((s) => s.id === id)?.full_name || students.find((s) => s.id === id)?.name || 'Unknown';
  const classNameFor = (id) => classes.find((c) => c.id === id)?.name || '-';
  const feePaymentFor = (r) =>
    (payments || []).find((p) => p.is_certificate_fee && p.enrollment_id === r.enrollment_id) || null;

  const filteredRows = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((r) => {
      const studentName = studentNameFor(r.student_id).toLowerCase();
      const className = classNameFor(r.class_id).toLowerCase();
      return studentName.includes(term) || className.includes(term);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, searchTerm, students, classes]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / ITEMS_PER_PAGE));
  const pagedRows = filteredRows.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);

  const handleSaveFee = async () => {
    if (!selectedProgram) return;
    setSavingFee(true);
    try {
      if (programType === 'diploma') await setDiplomaCertificateFee(selectedProgram.id, feeInput);
      else await setCourseCertificateFee(selectedProgram.id, feeInput);
      toast({ title: 'Saved', description: 'Certificate fee updated for this program.' });
      refreshRows();
    } catch (e) {
      notify.error(e, { context: 'CertificateFeesPanel - saveFee', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSavingFee(false);
    }
  };

  const handleCollectFee = async () => {
    if (!payTarget) return;
    setPaying(true);
    try {
      await recordCertificateFeePayment({
        enrollment_id: payTarget.enrollment_id,
        class_id: payTarget.class_id,
        amount: payAmount,
      });
      toast({ title: 'Payment recorded', description: 'Certificate fee collected.' });
      setPayTarget(null);
      setPayAmount('');
      refreshRows();
    } catch (e) {
      notify.error(e, { context: 'CertificateFeesPanel - collectFee', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setPaying(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editTarget) return;
    setSaving(true);
    try {
      await updatePaymentData(editTarget.id, { amount: editAmount });
      toast({ title: 'Payment updated' });
      setEditTarget(null);
      setEditAmount('');
      refreshRows();
    } catch (e) {
      notify.error(e, { context: 'CertificateFeesPanel - editFee', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteFeePayment = async (payment) => {
    try {
      await deletePaymentData(payment.id);
      toast({ title: 'Payment removed', description: 'Certificate fee is due again for this student.' });
      refreshRows();
    } catch (e) {
      notify.error(e, { context: 'CertificateFeesPanel - deleteFee', fallback: MESSAGES.UNEXPECTED });
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Certificate fee</CardTitle>
          <CardDescription>
            Set a fee per diploma or course. Every class under that program shares it.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2">
            <Label>Program type</Label>
            <Select
              value={programType}
              onValueChange={(v) => {
                setProgramType(v);
                setSelectedProgramId('');
              }}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="diploma">Diploma</SelectItem>
                <SelectItem value="course">Course</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>{programType === 'diploma' ? 'Diploma' : 'Course'}</Label>
            <Select value={selectedProgramId} onValueChange={setSelectedProgramId}>
              <SelectTrigger><SelectValue placeholder="Select a program..." /></SelectTrigger>
              <SelectContent>
                {programs.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Fee amount</Label>
            <div className="flex gap-2">
              <Input
                type="number"
                min="0"
                step="0.01"
                value={feeInput}
                onChange={(e) => setFeeInput(e.target.value)}
                disabled={!selectedProgram}
              />
              <Button onClick={handleSaveFee} disabled={!selectedProgram || savingFee}>
                {savingFee ? 'Saving...' : 'Save'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Certificate eligibility &amp; fee status</CardTitle>
          <CardDescription>
            Fee is required and academic eligibility is checked before a certificate is issued.
          </CardDescription>
          <div className="relative max-w-sm pt-2">
            <Search className="absolute left-2.5 top-[1.15rem] h-4 w-4 text-[var(--ds-text-tertiary,#8A978E)]" />
            <Input
              placeholder="Search student or class..."
              className="pl-8"
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }}
            />
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-[var(--ds-radius-md,8px)] border border-[var(--ds-border,#DDE5DF)]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Class</TableHead>
                  <TableHead>Fee</TableHead>
                  <TableHead>Grades</TableHead>
                  <TableHead>Eligibility</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedRows.map((r) => {
                  const feePayment = feePaymentFor(r);
                  return (
                    <TableRow key={r.enrollment_id}>
                      <TableCell>{studentNameFor(r.student_id)}</TableCell>
                      <TableCell>{classNameFor(r.class_id)}</TableCell>
                      <TableCell>{formatCurrency(r.certificate_fee_amount || 0)}</TableCell>
                      <TableCell>{r.grades_complete ? 'Complete' : 'Incomplete'}</TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={
                            r.already_issued
                              ? 'border-[var(--ds-accent,#1F8A5B)]/30 text-[var(--ds-accent,#1F8A5B)]'
                              : r.eligible
                                ? 'border-[var(--ds-accent,#1F8A5B)]/30 text-[var(--ds-accent,#1F8A5B)]'
                                : 'border-[var(--ds-warning,#F59E0B)]/30 text-[var(--ds-warning,#F59E0B)]'
                          }
                        >
                          {r.already_issued ? 'Issued' : r.eligible ? 'Eligible' : r.fee_cleared ? 'Grades pending' : 'Fee due'}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          {!r.already_issued && !r.fee_cleared && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setPayTarget(r);
                                setPayAmount(String(r.certificate_fee_amount || ''));
                              }}
                            >
                              Collect fee
                            </Button>
                          )}
                          {feePayment && (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                title="Edit fee payment"
                                onClick={() => { setEditTarget(feePayment); setEditAmount(String(feePayment.amount || '')); }}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                title="Delete fee payment"
                                onClick={() => handleDeleteFeePayment(feePayment)}
                              >
                                <Trash2 className="h-4 w-4 text-[var(--ds-danger,#DC2626)]" />
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {!loadingRows && pagedRows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                      No enrollments found.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          {filteredRows.length > ITEMS_PER_PAGE && (
            <div className="flex items-center justify-between pt-4">
              <p className="text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                Page {currentPage} of {totalPages}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  size="icon"
                  variant="outline"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  size="icon"
                  variant="outline"
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!payTarget} onOpenChange={(open) => !open && setPayTarget(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Collect certificate fee</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Label>Amount</Label>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button onClick={handleCollectFee} disabled={paying}>
              {paying ? 'Recording...' : 'Record payment'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editTarget} onOpenChange={(open) => !open && setEditTarget(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit certificate fee payment</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Label>Amount</Label>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={editAmount}
              onChange={(e) => setEditAmount(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button onClick={handleSaveEdit} disabled={saving}>
              {saving ? 'Saving...' : 'Save changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CertificateFeesPanel;
