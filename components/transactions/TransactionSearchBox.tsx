'use client';

import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel01Icon, Loading02Icon, Search01Icon } from '@hugeicons/core-free-icons';
import { useI18n } from '@/locales/client';

type Props = {
  text: string;
  onTextChange: (value: string) => void;
  onClear: () => void;
  /** The category chip, when results are narrowed to one. */
  category: { name: string; color: string } | null;
  onRemoveCategory: () => void;
  isPending: boolean;
};

export function TransactionSearchBox({ text, onTextChange, onClear, category, onRemoveCategory, isPending }: Props) {
  const t = useI18n();
  return (
    // Styled as one field, so the chip reads as part of the search rather than a filter UI.
    <div className="flex h-10 w-full items-center gap-2 rounded-md border border-input bg-transparent px-3 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
      <HugeiconsIcon
        icon={isPending ? Loading02Icon : Search01Icon}
        className={`size-4 shrink-0 text-muted-foreground ${isPending ? 'animate-spin' : ''}`}
      />
      {category && (
        <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-muted py-0.5 pl-2 pr-1 text-xs font-medium">
          <span className="size-2 rounded-full" style={{ backgroundColor: category.color }} />
          {category.name}
          <button
            type="button"
            onClick={onRemoveCategory}
            aria-label={t('transactions_search_remove_category', { category: category.name })}
            className="flex size-4 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
          </button>
        </span>
      )}
      <input
        type="search"
        data-search
        value={text}
        onChange={(event) => onTextChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClear();
          // Like deleting a tag in an email "To" field.
          if (event.key === 'Backspace' && !text && category) onRemoveCategory();
        }}
        placeholder={category ? t('transactions_search_placeholder_in_category') : t('transactions_search_placeholder')}
        aria-label={t('transactions_search_placeholder')}
        autoComplete="off"
        // The browser's own clear button only exists in some browsers; ours is below.
        className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm [&::-webkit-search-cancel-button]:appearance-none"
      />
      {(text || category) && (
        <button
          type="button"
          onClick={onClear}
          aria-label={t('transactions_search_clear')}
          className="-mr-1.5 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
        </button>
      )}
    </div>
  );
}
