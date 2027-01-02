import React, { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import * as api from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { notify } from '@/lib/notify';

/**
 * Deleting a class: the name must be typed again. Money is never erased, and the
 * admin decides whether the instructor keeps what this class earned them.
 */
export default function DeleteClassDialog({ classData, onClose }) {
  const { user } = useAuth();
  const { payments, enrollments, deleteClassData } = useData();
  const [typedName, setTypedName] = useState('');
  const [keep, setKeep] = useState<boolean | null>(null);
  const [earnings, setEarnings] = useState<{ total: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const classId = classData?.id;

  useEffect(() => {
    setTypedName('');
    setKeep(null);
    setEarnings(null);
    if (!classId) return undefined;
    let cancelled = false;
    api
      .getClassEarningsTotal(classId)
      .then((total) => {
        if (!cancelled) setEarnings({ total });
      })
      .catch((error) => notify.error(error, { context: 'DeleteClassDialog - earnings' }));
    return () => {
      cancelled = true;
    };
  }, [classId]);

  if (!classData) return null;

  const classPayments = payments.filter((p) => p.class_id === classId);
  const collected = classPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const students = new Set(
    enrollments.filter((e) => e.class_id === classId).map((e) => e.student_id),
  ).size;
  const earned = earnings?.total || 0;
  const hasMoney = classPayments.length > 0 || earned > 0;
  const needsAdmin = user?.role !== 'admin' && (hasMoney || students > 0);
  const nameMatches =
    typedName.trim().toLowerCase() === String(classData.name || '').trim().toLowerCase();
  const canDelete =
    !!earnings && !saving && !needsAdmin && nameMatches && (earned <= 0 || keep !== null);

  const handleDelete = async () => {
    if (!canDelete) return;
    setSaving(true);
    try {
      await deleteClassData(classId, { confirmName: typedName, instructorKeeps: keep });
      notify.success(
        hasMoney ? 'Class deleted. Its payment records are kept.' : 'Class deleted.',
      );
      onClose();
    } catch (error) {
      notify.error(error, { context: 'ClassesPage - deleteClass' });
    } finally {
      setSaving(false);
    }
  };

  const choiceClass = (active: boolean) =>
    `flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm ${
      active
        ? 'border-[var(--ds-primary,#1F8A5B)] bg-[var(--ds-primary-soft,#ECFDF5)]'
        : 'border-[var(--ds-border,#DDE5DF)]'
    }`;

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Delete class “{classData.name}”?</DialogTitle>
          <DialogDescription>
            {hasMoney
              ? 'The class leaves all class lists. Payments stay in your finance records, and you can still see who paid and who did not under “Deleted classes”.'
              : 'No money was recorded for this class, so it is removed permanently together with its enrollments, attendance, exams and results.'}{' '}
            Certificates and transcripts already issued are kept. This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        <p className="text-sm font-medium">
          {students} student(s) · {classPayments.length} payment(s) · {formatCurrency(collected)}{' '}
          collected
        </p>

        {earned > 0 && (
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">
              The instructor earned {formatCurrency(earned)} from this class. Do they deserve it?
            </legend>
            <label className={choiceClass(keep === true)}>
              <input type="radio" name="keep" checked={keep === true} onChange={() => setKeep(true)} />
              <span>
                <strong>Yes, pay it.</strong> It stays on their dashboard and they can request a
                withdrawal.
              </span>
            </label>
            <label className={choiceClass(keep === false)}>
              <input type="radio" name="keep" checked={keep === false} onChange={() => setKeep(false)} />
              <span>
                <strong>No, give 0.</strong> Money already withdrawn stays as it is; only the rest
                is removed. A pending withdrawal may be rejected.
              </span>
            </label>
          </fieldset>
        )}

        {needsAdmin ? (
          <p className="text-sm font-medium text-[var(--ds-danger,#DC2626)]">
            Only an Admin can delete a class that has students or money.
          </p>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="confirm-class-name">
              Type <strong>{classData.name}</strong> to confirm
            </Label>
            <Input
              id="confirm-class-name"
              value={typedName}
              autoComplete="off"
              onPaste={(e) => e.preventDefault()}
              onChange={(e) => setTypedName(e.target.value)}
            />
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={handleDelete} disabled={!canDelete}>
            {saving ? 'Deleting…' : 'Delete Class'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
