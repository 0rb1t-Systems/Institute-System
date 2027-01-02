import React, { useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

type ClassOption = { id: string; name?: string | null; label?: string | null; code?: string | null };
type ExtraOption = { value: string; label: string };

type ClassSelectProps = {
  value?: string | null;
  onValueChange: (value: string) => void;
  classes: ClassOption[];
  /** Options listed above the classes, e.g. { value: 'all', label: 'All Classes' }. */
  extraOptions?: ExtraOption[];
  placeholder?: string;
  disabled?: boolean;
  /** Classes added to the trigger button. */
  className?: string;
  id?: string;
};

/**
 * Class picker with a search box. Use it everywhere a class has to be chosen,
 * so long class lists stay usable.
 */
const ClassSelect = ({
  value,
  onValueChange,
  classes,
  extraOptions = [],
  placeholder = 'Select class',
  disabled = false,
  className,
  id,
}: ClassSelectProps) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const options = useMemo(
    () => [
      ...extraOptions.map((o) => ({ value: o.value, label: o.label, search: o.label })),
      ...(classes || []).map((c) => {
        const label = c.name || c.label || 'Untitled class';
        return { value: c.id, label, search: `${label} ${c.code || ''}` };
      }),
    ],
    [classes, extraOptions],
  );

  const filtered = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return options;
    return options.filter((o) => {
      const text = o.search.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [options, query]);

  const selected = options.find((o) => o.value === value);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setQuery('');
      setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    }
  };

  const choose = (next: string) => {
    onValueChange(next);
    setOpen(false);
  };

  const move = (step: number) => {
    if (!filtered.length) return;
    const next = (active + step + filtered.length) % filtered.length;
    setActive(next);
    listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Enter') {
      // Never submit a surrounding form from the search box.
      e.preventDefault();
      if (filtered[active]) choose(filtered[active].value);
    }
  };

  return (
    // modal: keeps scrolling and clicks working when used inside a Dialog
    <Popover.Root open={open} onOpenChange={handleOpenChange} modal>
      <Popover.Trigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          className={cn(
            'flex h-10 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-left text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
            '[.tenant-shell_&]:rounded-[var(--ds-radius-md,8px)] [.tenant-shell_&]:border-[var(--ds-border,#DDE5DF)] [.tenant-shell_&]:bg-[var(--ds-surface,#fff)] [.tenant-shell_&]:text-[var(--ds-text-primary,#122018)] [.tenant-shell_&]:focus:ring-[var(--ds-focus-ring,#1F8A5B)]',
            className,
          )}
        >
          <span className={cn('truncate', !selected && 'opacity-60')}>
            {selected?.label || placeholder}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-[100] w-[max(var(--radix-popover-trigger-width),16rem)] max-w-[calc(100vw-1rem)] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md"
        >
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="h-4 w-4 shrink-0 opacity-50" />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Search class..."
              aria-label="Search class"
              className="h-10 w-full bg-transparent text-sm outline-none placeholder:opacity-50"
            />
          </div>
          <div ref={listRef} role="listbox" className="max-h-[min(16rem,50vh)] overflow-y-auto p-1">
            {filtered.map((o, i) => (
              <button
                type="button"
                role="option"
                aria-selected={o.value === value}
                key={o.value}
                onClick={() => choose(o.value)}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm',
                  i === active && 'bg-accent text-accent-foreground',
                )}
              >
                <Check className={cn('h-4 w-4 shrink-0', o.value !== value && 'invisible')} />
                <span className="min-w-0 break-words">{o.label}</span>
              </button>
            ))}
          </div>
          {!filtered.length && (
            <p className="px-3 pb-3 text-center text-sm opacity-60">No class found</p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

export default ClassSelect;
