import React, { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useData } from '@/contexts/DataContext';
import * as api from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { notify } from '@/lib/notify';

/** Money record of deleted classes: who paid, who did not, what the instructor kept. */
export default function DeletedClassesDialog({ open, onClose }) {
  const { allClasses, enrollments, payments, students, users } = useData();
  const [openId, setOpenId] = useState<string | null>(null);
  const [kept, setKept] = useState<Record<string, number>>({});
  const deleted = allClasses.filter((c) => c.archived_at);

  useEffect(() => {
    if (!open || !openId) return;
    api
      .getClassEarningsTotal(openId)
      .then((total) => setKept((prev) => ({ ...prev, [openId]: total })))
      .catch((error) => notify.error(error, { context: 'DeletedClassesDialog - earnings' }));
  }, [open, openId]);

  const rowsFor = (cls) =>
    enrollments
      .filter((e) => e.class_id === cls.id)
      .map((e) => {
        const paid = payments
          .filter((p) => p.enrollment_id === e.id && !p.is_registration_fee)
          .reduce((sum, p) => sum + Number(p.amount || 0), 0);
        const months = cls.duration_months || 1;
        const fee = Math.max(0, Number(cls.fee || 0) - Number(e.discount_amount || 0) * months);
        const student = students.find((s) => s.id === e.student_id);
        return {
          id: e.id,
          name: student?.full_name || student?.name || 'Unknown student',
          fee,
          paid,
          status: paid <= 0 && fee > 0 ? 'Not paid' : paid + 0.005 < fee ? 'Partly paid' : 'Paid',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>Deleted classes</DialogTitle>
          <DialogDescription>
            Payments of deleted classes are still counted in your finance records.
          </DialogDescription>
        </DialogHeader>

        {deleted.length === 0 && <p className="text-sm">No deleted classes with money records.</p>}

        {deleted.map((cls) => {
          const rows = rowsFor(cls);
          const collected = rows.reduce((sum, r) => sum + r.paid, 0);
          const expanded = openId === cls.id;
          const instructor = users.find((u) => u.id === cls.instructor_id);
          return (
            <div key={cls.id} className="rounded-md border border-[var(--ds-border,#DDE5DF)]">
              <button
                type="button"
                className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left"
                aria-expanded={expanded}
                onClick={() => setOpenId(expanded ? null : cls.id)}
              >
                <span className="font-semibold">{cls.name}</span>
                <span className="text-sm text-[var(--ds-text-secondary,#5B6B61)]">
                  {new Date(cls.archived_at).toLocaleDateString()} · {rows.length} student(s) ·{' '}
                  {formatCurrency(collected)}
                </span>
              </button>
              {expanded && (
                <div className="overflow-x-auto border-t border-[var(--ds-border,#DDE5DF)] p-3">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-[var(--ds-text-tertiary,#8A978E)]">
                        <th className="py-1 pr-2">Student</th>
                        <th className="py-1 pr-2 text-right">Class fee</th>
                        <th className="py-1 pr-2 text-right">Paid</th>
                        <th className="py-1">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.id} className="border-t border-[var(--ds-border,#DDE5DF)]">
                          <td className="py-1 pr-2">{r.name}</td>
                          <td className="py-1 pr-2 text-right">{formatCurrency(r.fee)}</td>
                          <td className="py-1 pr-2 text-right">{formatCurrency(r.paid)}</td>
                          <td
                            className={`py-1 font-medium ${
                              r.status === 'Paid'
                                ? 'text-[var(--ds-primary,#1F8A5B)]'
                                : 'text-[var(--ds-danger,#DC2626)]'
                            }`}
                          >
                            {r.status}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-2 text-sm">
                    Instructor: {instructor?.full_name || instructor?.name || 'Not assigned'} ·
                    earnings allowed: {cls.id in kept ? formatCurrency(kept[cls.id]) : '…'}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </DialogContent>
    </Dialog>
  );
}
