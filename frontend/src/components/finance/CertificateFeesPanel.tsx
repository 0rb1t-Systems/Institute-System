import React, { useState, useEffect } from 'react';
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

/** Income management — Certificate fees tab (program-level: diploma/course). */
const CertificateFeesPanel = () => {
  const {
    diplomas,
    courses,
    classes,
    students,
    setDiplomaCertificateFee,
    setCourseCertificateFee,
    recordCertificateFeePayment,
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

  const studentNameFor = (id) => students.find((s) => s.id === id)?.full_name || 'Unknown';
  const classNameFor = (id) => classes.find((c) => c.id === id)?.name || '-';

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
                {rows.map((r) => (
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
                    </TableCell>
                  </TableRow>
                ))}
                {!loadingRows && rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                      No enrollments found.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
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
    </div>
  );
};

export default CertificateFeesPanel;
