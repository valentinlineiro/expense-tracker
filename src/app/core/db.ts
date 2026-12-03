import Dexie, { type Table } from 'dexie';

export type RecurringInterval = 'none' | 'daily' | 'weekly' | 'monthly';

export interface Transaction {
  id?: number;
  amount: number;         // always positive
  type: 'expense' | 'income';
  categoryId: string;
  note: string;
  date: string;           // 'YYYY-MM-DD'
  createdAt: string;      // ISO string
  recurring: RecurringInterval;
  recurringEndDate?: string; // 'YYYY-MM-DD' — stop auto-creating after this date
  walletId?: number;
  seriesId?: string;
  importKey?: string;
}

export interface Wallet {
  id?: number;
  name: string;
  icon: string;           // emoji
  color: string;          // hex
  createdAt: string;
}

export interface Category {
  id: string;             // slug
  name: string;
  icon: string;           // emoji
  color: string;          // hex
  type: 'expense' | 'income' | 'both';
  isDefault: boolean;
  createdAt: string;
}

export interface Budget {
  categoryId: string;     // PK — one budget per category
  monthlyLimit: number;
}

export interface Setting {
  key: string;
  value: unknown;
}

const DEFAULT_CATEGORIES: Omit<Category, 'createdAt'>[] = [
  { id: 'food',       name: 'Comida',      icon: '🍔', color: '#ff6b35', type: 'expense', isDefault: true },
  { id: 'transport',  name: 'Transporte',  icon: '🚗', color: '#f7c59f', type: 'expense', isDefault: true },
  { id: 'home',       name: 'Casa',        icon: '🏠', color: '#efefd0', type: 'expense', isDefault: true },
  { id: 'health',     name: 'Salud',       icon: '💊', color: '#4ecdc4', type: 'expense', isDefault: true },
  { id: 'leisure',    name: 'Ocio',        icon: '🎬', color: '#7c6df0', type: 'expense', isDefault: true },
  { id: 'clothes',    name: 'Ropa',        icon: '👕', color: '#a8dadc', type: 'expense', isDefault: true },
  { id: 'other-exp',  name: 'Otros',       icon: '📦', color: '#6b6b6b', type: 'expense', isDefault: true },
  { id: 'salary',     name: 'Salario',     icon: '💼', color: '#4dff91', type: 'income',  isDefault: true },
  { id: 'freelance',  name: 'Freelance',   icon: '💻', color: '#00d4aa', type: 'income',  isDefault: true },
  { id: 'other-inc',  name: 'Otros',       icon: '➕', color: '#6b6b6b', type: 'income',  isDefault: true },
];

const DEFAULT_SETTINGS: Setting[] = [
  { key: 'currency', value: 'EUR' },
  { key: 'currencySymbol', value: '€' },
  { key: 'monthStartDay', value: 1 },
];

class AppDatabase extends Dexie {
  transactions!: Table<Transaction, number>;
  categories!: Table<Category, string>;
  settings!: Table<Setting, string>;
  budgets!: Table<Budget, string>;
  wallets!: Table<Wallet, number>;

  constructor() {
    super('expense-tracker-db');

    this.version(1).stores({
      transactions: '++id, date, type, categoryId',
      categories: 'id, type',
      settings: 'key',
    });

    // Version 2: adds budgets table + recurring field on transactions (no index needed)
    this.version(2).stores({
      transactions: '++id, date, type, categoryId',
      categories: 'id, type',
      settings: 'key',
      budgets: 'categoryId',
    }).upgrade(tx => {
      return tx.table('transactions').toCollection().modify(t => {
        if (t.recurring === undefined) t.recurring = 'none';
      });
    });

    // Version 3: adds wallets table + walletId index on transactions
    // recurringEndDate is optional — no backfill needed
    this.version(3).stores({
      transactions: '++id, date, type, categoryId, walletId',
      categories: 'id, type',
      settings: 'key',
      budgets: 'categoryId',
      wallets: '++id',
    }).upgrade(async tx => {
      const now = new Date().toISOString();
      const walletId = await tx.table('wallets').add({
        name: 'Cash',
        icon: '💰',
        color: '#4dff91',
        createdAt: now,
      });
      await tx.table('transactions').toCollection().modify((t: Transaction) => {
        if (t.walletId === undefined) t.walletId = walletId as number;
      });
    });

    // Version 4: adds optional importKey on transactions (no backfill for pre-v4 rows)
    this.version(4).stores({
      transactions: '++id, date, type, categoryId, walletId',
      categories: 'id, type',
      settings: 'key',
      budgets: 'categoryId',
      wallets: '++id',
    }).upgrade(() => {
      // Pre-v4 transactions intentionally have no stored original importKey.
    });

    this.on('populate', async () => {
      await seedDefaults(this);
    });
  }
}

async function seedDefaults(database: AppDatabase): Promise<void> {
  const now = new Date().toISOString();
  await database.categories.bulkAdd(
    DEFAULT_CATEGORIES.map(c => ({ ...c, createdAt: now }))
  );
  await database.settings.bulkAdd(DEFAULT_SETTINGS);
  // Default wallet for new installations
  await database.wallets.add({ name: 'Cash', icon: '💰', color: '#4dff91', createdAt: now });
}

export const db = new AppDatabase();

// ── Transactions ──────────────────────────────────────────────────────────────

export async function getTransactionsByDate(date: string): Promise<Transaction[]> {
  return db.transactions.where('date').equals(date).reverse().sortBy('createdAt');
}

export async function getTransactionsByMonth(year: number, month: number): Promise<Transaction[]> {
  const pad = (n: number) => String(n).padStart(2, '0');
  const prefix = `${year}-${pad(month)}`;
  return db.transactions.filter(t => t.date.startsWith(prefix)).reverse().sortBy('date');
}

export async function getTransactionsLast6Months(): Promise<Transaction[]> {
  const start = new Date();
  start.setMonth(start.getMonth() - 5);
  start.setDate(1);
  const startStr = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`;
  return db.transactions.filter(t => t.date >= startStr).toArray();
}

export async function getAllTransactions(): Promise<Transaction[]> {
  return db.transactions.orderBy('date').reverse().toArray();
}

export async function getRecurringTransactions(): Promise<Transaction[]> {
  return db.transactions.filter(t => t.recurring !== 'none').toArray();
}

export async function getTransactionsBySeriesId(seriesId: string): Promise<Transaction[]> {
  return db.transactions.filter(t => t.seriesId === seriesId).toArray();
}

export async function addTransaction(data: Omit<Transaction, 'id' | 'createdAt'>): Promise<number> {
  return db.transactions.add({ ...data, createdAt: new Date().toISOString() });
}

export async function updateTransaction(id: number, data: Partial<Omit<Transaction, 'id'>>): Promise<void> {
  await db.transactions.update(id, data);
}

export async function getTransactionById(id: number): Promise<Transaction | undefined> {
  return db.transactions.get(id);
}

export async function assignSeriesIds(updates: { id: number; seriesId: string }[]): Promise<void> {
  if (!updates.length) return;
  await db.transaction('rw', db.transactions, async () => {
    for (const { id, seriesId } of updates) {
      await db.transactions.update(id, { seriesId });
    }
  });
}

export async function deleteTransaction(id: number): Promise<void> {
  await db.transactions.delete(id);
}

export interface BankImportRow {
  date: string;
  note: string;
  amount: number;
  type: 'expense' | 'income';
  categoryId: string;
}

/** Builds a canonical deduplication key for a transaction row in a wallet. */
export function makeImportKey(tx: {
  date: string;
  amount: number;
  type: 'expense' | 'income';
  note: string;
  walletId?: number | string | null;
}): string {
  const rawWallet = tx.walletId !== undefined && tx.walletId !== null && tx.walletId !== ''
    ? Number(tx.walletId)
    : null;
  const walletId = rawWallet !== null && Number.isFinite(rawWallet) ? rawWallet : null;
  return JSON.stringify([tx.date, tx.amount, tx.type, (tx.note ?? '').trim(), walletId]);
}

/** Imports bank rows into walletId, skipping rows already present (1-to-1) by current fields or original importKey. */
export async function importBankTransactions(rows: BankImportRow[], walletId?: number): Promise<number> {
  if (!rows.length) return 0;
  return db.transaction('rw', db.transactions, async () => {
    const existing = await db.transactions.toArray();
    interface PoolEntry {
      currentKey: string;
      importKey?: string;
      used: boolean;
    }
    const byCurrent = new Map<string, PoolEntry[]>();
    const byImport = new Map<string, PoolEntry[]>();

    for (const tx of existing) {
      const entry: PoolEntry = {
        currentKey: makeImportKey({
          date: tx.date,
          amount: tx.amount,
          type: tx.type,
          note: tx.note,
          walletId: tx.walletId,
        }),
        importKey: tx.importKey,
        used: false,
      };
      const cList = byCurrent.get(entry.currentKey);
      if (cList) cList.push(entry); else byCurrent.set(entry.currentKey, [entry]);
      if (entry.importKey) {
        const iList = byImport.get(entry.importKey);
        if (iList) iList.push(entry); else byImport.set(entry.importKey, [entry]);
      }
    }

    const claim = (list: PoolEntry[] | undefined, pred?: (e: PoolEntry) => boolean): boolean => {
      if (!list) return false;
      for (const e of list) {
        if (!e.used && (!pred || pred(e))) {
          e.used = true;
          return true;
        }
      }
      return false;
    };

    const rowKeys = rows.map(row => makeImportKey({
      date: row.date,
      amount: row.amount,
      type: row.type,
      note: row.note,
      walletId,
    }));
    const matched = new Array<boolean>(rows.length).fill(false);

    // 1. Match unedited / manual transactions by current fields first
    for (let i = 0; i < rows.length; i++) {
      if (claim(byCurrent.get(rowKeys[i]), e => !e.importKey || e.importKey === e.currentKey)) {
        matched[i] = true;
      }
    }
    // 2. Match edited imported transactions by their original importKey before currentKey fallback
    for (let i = 0; i < rows.length; i++) {
      if (!matched[i] && claim(byImport.get(rowKeys[i]))) {
        matched[i] = true;
      }
    }
    // 3. Fallback: match remaining rows by currentKey
    for (let i = 0; i < rows.length; i++) {
      if (!matched[i] && claim(byCurrent.get(rowKeys[i]))) {
        matched[i] = true;
      }
    }

    const baseMs = Date.now();
    const toAdd: Transaction[] = [];
    for (let i = 0; i < rows.length; i++) {
      if (matched[i]) continue;
      const row = rows[i];
      toAdd.push({
        amount: row.amount,
        type: row.type,
        categoryId: row.categoryId,
        note: row.note,
        date: row.date,
        createdAt: new Date(baseMs + toAdd.length).toISOString(),
        recurring: 'none',
        walletId,
        importKey: rowKeys[i],
      });
    }
    if (toAdd.length) {
      await db.transactions.bulkAdd(toAdd);
    }
    return toAdd.length;
  });
}

// ── Wallets ───────────────────────────────────────────────────────────────────

export async function getAllWallets(): Promise<Wallet[]> {
  return db.wallets.toArray();
}

export async function addWallet(data: Omit<Wallet, 'id' | 'createdAt'>): Promise<number> {
  return db.wallets.add({ ...data, createdAt: new Date().toISOString() });
}

export async function updateWallet(id: number, data: Partial<Omit<Wallet, 'id'>>): Promise<void> {
  await db.wallets.update(id, data);
}

export async function deleteWallet(id: number): Promise<void> {
  await db.wallets.delete(id);
}

export async function getWalletBalances(): Promise<Map<number, number>> {
  const txs = await db.transactions.toArray();
  const balances = new Map<number, number>();
  for (const tx of txs) {
    if (tx.walletId === undefined) continue;
    const current = balances.get(tx.walletId) ?? 0;
    balances.set(tx.walletId, current + (tx.type === 'income' ? tx.amount : -tx.amount));
  }
  return balances;
}

// ── Categories ────────────────────────────────────────────────────────────────

export async function getAllCategories(): Promise<Category[]> {
  return db.categories.toArray();
}

export async function addCategory(data: Omit<Category, 'createdAt'>): Promise<void> {
  await db.categories.add({ ...data, createdAt: new Date().toISOString() });
}

export async function deleteCategory(id: string): Promise<void> {
  await db.categories.delete(id);
}

// ── Budgets ───────────────────────────────────────────────────────────────────

export async function getAllBudgets(): Promise<Budget[]> {
  return db.budgets.toArray();
}

export async function upsertBudget(categoryId: string, monthlyLimit: number): Promise<void> {
  await db.budgets.put({ categoryId, monthlyLimit });
}

export async function deleteBudget(categoryId: string): Promise<void> {
  await db.budgets.delete(categoryId);
}

// ── Settings ──────────────────────────────────────────────────────────────────

export async function getSetting<T>(key: string): Promise<T | undefined> {
  const row = await db.settings.get(key);
  return row?.value as T | undefined;
}

export async function upsertSetting(key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value });
}

export async function getAllSettings(): Promise<Record<string, unknown>> {
  const rows = await db.settings.toArray();
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

// ── Year query ────────────────────────────────────────────────────────────────

export async function getTransactionsByYear(year: number): Promise<Transaction[]> {
  const prefix = `${year}-`;
  return db.transactions.filter(t => t.date.startsWith(prefix)).toArray();
}

// ── JSON backup / restore ─────────────────────────────────────────────────────

export interface AppBackup {
  version: 1 | 2;
  exportedAt: string;
  transactions: Transaction[];
  categories: Category[];
  budgets: Budget[];
  settings: Setting[];
  wallets?: Wallet[];
}

export async function exportAllData(): Promise<AppBackup> {
  const [transactions, categories, budgets, settings, wallets] = await Promise.all([
    db.transactions.toArray(),
    db.categories.toArray(),
    db.budgets.toArray(),
    db.settings.toArray(),
    db.wallets.toArray(),
  ]);
  return { version: 2, exportedAt: new Date().toISOString(), transactions, categories, budgets, settings, wallets };
}

export async function importAllData(backup: AppBackup): Promise<{ count: number }> {
  if (!backup.version || !Array.isArray(backup.transactions)) {
    throw new Error('Invalid backup format');
  }
  await db.transaction('rw', [db.transactions, db.categories, db.budgets, db.settings, db.wallets], async () => {
    if (backup.wallets?.length)    await db.wallets.bulkPut(backup.wallets);
    if (backup.categories?.length) await db.categories.bulkPut(backup.categories);
    if (backup.settings?.length)   await db.settings.bulkPut(backup.settings);
    if (backup.budgets?.length)    await db.budgets.bulkPut(backup.budgets);
    // Match 1-to-1 against pre-existing transactions only so backup items sharing (date, createdAt) are all restored.
    const existingTxs = await db.transactions.toArray();
    const used = new Set<number>();
    const toAdd: Omit<Transaction, 'id'>[] = [];
    for (const tx of backup.transactions) {
      const { id, ...txData } = tx;
      void id;
      const matchIdx = existingTxs.findIndex(
        (t, idx) => !used.has(idx) && t.date === tx.date && t.createdAt === tx.createdAt
      );
      if (matchIdx >= 0) {
        used.add(matchIdx);
      } else {
        toAdd.push(txData);
      }
    }
    if (toAdd.length) {
      await db.transactions.bulkAdd(toAdd);
    }
  });
  return { count: backup.transactions.length };
}

/** Clears all user data and re-seeds the fresh-install defaults (categories, settings, Cash wallet). */
export async function resetAllData(): Promise<void> {
  await db.transaction(
    'rw',
    [db.transactions, db.categories, db.budgets, db.settings, db.wallets],
    async () => {
      await Promise.all([
        db.transactions.clear(),
        db.categories.clear(),
        db.budgets.clear(),
        db.settings.clear(),
        db.wallets.clear(),
      ]);
      await seedDefaults(db);
    }
  );
}
