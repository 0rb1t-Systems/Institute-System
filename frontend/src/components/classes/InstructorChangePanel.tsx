import React, { useEffect, useState } from 'react';
import * as api from '@/lib/api';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatCurrency } from '@/lib/utils';

export type InstructorChangeDecision = {
  keepMode: 'all' | 'until_month' | 'amount';
  keepUntil: string; // YYYY-MM
  keepAmount: string;
  newFrom: string; // YYYY-MM or 'all'
  bonus: string;
};

const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export const defaultInstructorChangeDecision = (): InstructorChangeDecision => ({
  keepMode: 'all',
  keepUntil: '',
  keepAmount: '',
  newFrom: thisMonth(),
  bonus: '',
});

const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
};

/** Months from start to end (inclusive), as YYYY-MM. */
const monthRange = (start: string, end: string) => {
  const out: string[] = [];
  if (!start || !end) return out;
  let [y, m] = start.split('-').map(Number);
  const last = end.slice(0, 7);
  for (let i = 0; i < 120; i += 1) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > last) break;
    out.push(key);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
};

const sum = (rows: any[]) => rows.reduce((total, r) => total + Number(r.amount || 0), 0);

type Props = {
  classId: string;
  oldName: string | null;
  newInstructorId: string | null;
  newName: string | null;
  newIsFixedFee: boolean;
  fixedFee: number;
  startDate: string;
  endDate: string;
  value: InstructorChangeDecision;
  onChange: (next: InstructorChangeDecision) => void;
};

/** Admin decides what the previous instructor keeps and where the new one starts. */
const InstructorChangePanel = ({
  classId,
  oldName,
  newInstructorId,
  newName,
  newIsFixedFee,
  fixedFee,
  startDate,
  endDate,
  value,
  onChange,
}: Props) => {
  const [preview, setPreview] = useState<any>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    setFailed(false);
    api
      .previewClassInstructorChange(classId, newInstructorId)
      .then((data) => !cancelled && setPreview(data))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [classId, newInstructorId]);

  if (failed) {
    return <p className="text-sm text-[var(--ds-danger,#DC2626)]">Could not load this class's earnings. Close and try again.</p>;
  }
  if (!preview) {
    return <p className="text-sm text-[var(--ds-text-tertiary,#8A978E)]">Loading class earnings…</p>;
  }

  const set = (patch: Partial<InstructorChangeDecision>) => onChange({ ...value, ...patch });
  const old = preview.old;
  const total = Number(old?.total || 0);
  const minKeep = Number(old?.min_keep || 0);
  const oldMonths: string[] = (old?.months || []).map((r: any) => r.month);

  let kept = total;
  if (value.keepMode === 'until_month' && value.keepUntil) {
    kept = total - sum((old?.months || []).filter((r: any) => r.month > value.keepUntil));
  } else if (value.keepMode === 'amount') {
    kept = Number(value.keepAmount || 0);
  }

  const freedByOld = (row: any) =>
    !row.held ||
    value.keepMode === 'amount' ||
    (value.keepMode === 'until_month' && !!value.keepUntil && row.month > value.keepUntil);

  const bonus = Number(value.bonus || 0);
  const backPay = newIsFixedFee
    ? fixedFee
    : sum(
        (preview.months || []).filter(
          (r: any) => freedByOld(r) && (value.newFrom === 'all' || r.month >= value.newFrom)
        )
      );

  const monthOptions = Array.from(
    new Set([...monthRange(startDate, endDate), value.newFrom].filter((m) => m && m !== 'all'))
  ).sort();

  return (
    <div className="space-y-4 rounded-md border border-[var(--ds-warning,#C2410C)]/30 bg-[var(--ds-warning,#C2410C)]/10 p-4">
      {old && total > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">
            {oldName || 'Previous instructor'} earned {formatCurrency(total)} on this class. What do they keep?
          </p>
          <Select value={value.keepMode} onValueChange={(v) => set({ keepMode: v as InstructorChangeDecision['keepMode'] })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everything earned so far</SelectItem>
              {oldMonths.length > 0 && <SelectItem value="until_month">Earnings up to a month</SelectItem>}
              <SelectItem value="amount">An amount I enter</SelectItem>
            </SelectContent>
          </Select>
          {value.keepMode === 'until_month' && (
            <Select value={value.keepUntil} onValueChange={(v) => set({ keepUntil: v })}>
              <SelectTrigger><SelectValue placeholder="Last month they keep" /></SelectTrigger>
              <SelectContent>
                {oldMonths.map((m) => (
                  <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {value.keepMode === 'amount' && (
            <Input
              type="number"
              min="0"
              step="0.01"
              placeholder="Amount they keep (0 = nothing)"
              value={value.keepAmount}
              onChange={(e) => set({ keepAmount: e.target.value })}
            />
          )}
          <p className="text-xs">
            Keeps {formatCurrency(kept)}; {formatCurrency(Math.max(0, total - kept))} removed.
            {minKeep > 0 && ` Minimum ${formatCurrency(minKeep)} because it was already paid out.`}
          </p>
        </div>
      )}

      {newInstructorId && (
        <div className="space-y-2">
          <p className="text-sm font-medium">{newName || 'New instructor'}</p>
          {!newIsFixedFee && (
            <>
              <Label className="text-xs">Commission starts from</Label>
              <Select value={value.newFrom} onValueChange={(v) => set({ newFrom: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All months, including past payments</SelectItem>
                  {monthOptions.map((m) => (
                    <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          )}
          <Label className="text-xs">Extra one-time amount (optional)</Label>
          <Input
            type="number"
            min="0"
            step="0.01"
            placeholder="0"
            value={value.bonus}
            onChange={(e) => set({ bonus: e.target.value })}
          />
          <p className="text-xs">
            Gets {formatCurrency(backPay + bonus)} now
            {newIsFixedFee ? ' (fixed fee plus extra).' : ', then commission on new payments from the chosen month.'}
          </p>
        </div>
      )}

      <p className="text-xs">Money not given to an instructor stays with the institution.</p>
    </div>
  );
};

export default InstructorChangePanel;
