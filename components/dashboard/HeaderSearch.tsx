'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { HugeiconsIcon } from '@hugeicons/react';
import { Search01Icon } from '@hugeicons/core-free-icons';
import { useI18n } from '@/locales/client';

/**
 * A way into the Transactions search from any page. There's one search, on Transactions,
 * where results can be edited; this only opens it.
 */
export function HeaderSearch({ locale }: { locale: string }) {
  const t = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const onTransactions = pathname.split('/').includes('transactions');

  // "/" focuses whichever search box the page shows, as on GitHub or MDN.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement;
      if (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const box = document.querySelector<HTMLInputElement>('[data-search]');
      if (!box) return;
      event.preventDefault();
      box.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Transactions has its own box, right under the header.
  if (onTransactions) return null;

  return (
    <>
      <form
        role="search"
        className="hidden md:block"
        onSubmit={(event) => {
          event.preventDefault();
          const query = new FormData(event.currentTarget).get('q')?.toString().trim();
          if (query) router.push(`/${locale}/transactions?${new URLSearchParams({ q: query })}`);
        }}
      >
        <label className="flex h-8 w-56 items-center gap-2 rounded-md border border-input px-2.5 text-muted-foreground transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
          <HugeiconsIcon icon={Search01Icon} className="size-3.5 shrink-0" />
          <input
            name="q"
            type="search"
            data-search
            autoComplete="off"
            placeholder={t('search_transactions')}
            aria-label={t('search_transactions')}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none"
          />
          <kbd className="rounded border border-border px-1.5 font-mono text-[10px]">/</kbd>
        </label>
      </form>
      <Link
        href={`/${locale}/transactions`}
        aria-label={t('search_transactions')}
        className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground md:hidden"
      >
        <HugeiconsIcon icon={Search01Icon} className="size-4" />
      </Link>
    </>
  );
}
