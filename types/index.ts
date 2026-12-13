import type { InferSelectModel, InferInsertModel } from 'drizzle-orm';
import type { users, categories, lists, listItems } from '@/lib/db/schema';
import type { Entry } from '@/lib/services/budget/project';
import type { RepeatType } from '@/lib/services/budget/schedule';

export type { RepeatType };

// Database model types
export type User = InferSelectModel<typeof users>;
export type NewUser = InferInsertModel<typeof users>;

// Unified Category type that combines database categories and default categories
export type Category = {
  id: string;
  name: string; // For default categories, this is the i18n key; for custom, it's the actual name
  type: string;
  color: string;
  isCustom: boolean;
  userId?: string | null;
  createdAt?: Date;
  archivedAt?: Date | null;
};

export type DatabaseCategory = InferSelectModel<typeof categories>;
export type NewCategory = InferInsertModel<typeof categories>;

export type List = InferSelectModel<typeof lists>;
export type NewList = InferInsertModel<typeof lists>;

export type ListItem = InferSelectModel<typeof listItems>;
export type NewListItem = InferInsertModel<typeof listItems>;

/** What `/api/transactions` returns. `projected` entries are forecast occurrences in a
 *  month that hasn't happened yet: no stored row, so they can't be edited or deleted. */
export type TransactionWithCategory = Omit<Entry, 'amount' | 'createdBy'> & {
  amount: string;
  category: Category;
  createdBy: { id: string; name: string } | null;
};

// Extended types for lists
export type ListWithItems = List & {
  items: ListItemWithCategory[];
  createdBy?: {
    id: string;
    name: string;
  };
  itemCount: number;
  checkedCount: number;
  totalEstimatedPrice: number;
};

export type ListItemWithCategory = ListItem & {
  category: Category;
  createdBy?: {
    id: string;
    name: string;
  };
};

// Form types
/** The body of a create or update. For a recurring transaction `date` is the first
 *  occurrence; `endDate` bounds `until` and fixed-duration schedules. */
export type TransactionFormData = {
  description: string;
  amount: number;
  categoryId: string;
  date: Date;
  repeatType: RepeatType;
  endDate: Date | null;
  isPrivate: boolean;
};

export type CategoryType = 'income' | 'expense';

export type CategoryFormData = {
  name: string;
  type: CategoryType;
  color: string;
};

// Form types for lists
export type ListFormData = {
  title: string;
  description?: string;
  budgetAmount?: number | null;
  color?: string;
  isShared?: boolean;
};

export type ListItemFormData = {
  name: string;
  /** null clears a price on update. */
  estimatedPrice?: number | null;
  categoryId: string;
};

