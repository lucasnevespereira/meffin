'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/**
 * The transactions search, held in the URL as `?q=netflix&category=…`, like the month in
 * useMonthCursor: the back button, a refresh and links from other pages all keep it.
 *
 * `text` is the box and changes on every keystroke. The URL, and so the search, follows
 * once typing pauses, so "netflix" is one request rather than seven.
 */
export function useSearchQuery() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.get('q')?.trim() ?? '';
  const categoryId = searchParams.get('category') || null;

  const [text, setText] = useState(query);
  // The URL can change under the box (back button, a header search): follow it.
  const [syncedQuery, setSyncedQuery] = useState(query);
  if (query !== syncedQuery) {
    setSyncedQuery(query);
    if (query !== text.trim()) setText(query);
  }

  const write = (changes: { q?: string | null; category?: string | null }) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const next = params.toString();
    router.replace(next ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const typed = text.trim();
  useEffect(() => {
    if (!typed || typed === query) return;
    const timer = setTimeout(() => write({ q: typed }), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `write` reads the latest URL
  }, [typed, query]);

  return {
    text,
    query,
    categoryId,
    isPending: typed !== query,
    setText: (value: string) => {
      setText(value);
      // Clearing doesn't wait for the pause: the month comes back at once.
      if (!value.trim() && query) write({ q: null });
    },
    setCategory: (id: string | null) => write({ category: id }),
    clear: () => {
      setText('');
      write({ q: null, category: null });
    },
  };
}
