import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import type { UserRole } from "@fixspin/shared";
import { ensureIndexes, resetMongoIndexCacheForTests } from "@/lib/db/mongo";
import { hashPassword } from "@/lib/auth/session";

type Doc = Record<string, unknown>;

interface IndexDef {
  keys: Record<string, 1 | -1>;
  unique?: boolean | undefined;
  partialFilterExpression?: Doc | undefined;
}

function cloneDoc<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (val instanceof Date) return new Date(val.getTime()) as unknown as T;
  if (Array.isArray(val)) return val.map((v) => cloneDoc(v)) as unknown as T;
  const out: Doc = {};
  for (const [k, v] of Object.entries(val as Doc)) {
    out[k] = cloneDoc(v);
  }
  return out as T;
}

function getPath(obj: Doc, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Doc)[p];
  }
  return cur;
}

function setPath(obj: Doc, path: string, value: unknown): void {
  const parts = path.split(".");
  let cur: Doc = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i]!;
    if (typeof cur[p] !== "object" || cur[p] === null) {
      cur[p] = {};
    }
    cur = cur[p] as Doc;
  }
  cur[parts[parts.length - 1]!] = cloneDoc(value);
}

function unsetPath(obj: Doc, path: string): void {
  const parts = path.split(".");
  let cur: Doc = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i]!;
    if (typeof cur[p] !== "object" || cur[p] === null) return;
    cur = cur[p] as Doc;
  }
  delete cur[parts[parts.length - 1]!];
}

function normalizeComparable(v: unknown): unknown {
  if (v instanceof Date) return v.getTime();
  return v;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  const na = normalizeComparable(a);
  const nb = normalizeComparable(b);
  if (na === nb) return true;
  if (Array.isArray(na) && Array.isArray(nb)) {
    return na.length === nb.length && na.every((x, i) => valuesEqual(x, nb[i]));
  }
  return false;
}

function compareValues(a: unknown, b: unknown): number {
  const na = normalizeComparable(a);
  const nb = normalizeComparable(b);
  if (na === nb) return 0;
  if (na === null || na === undefined) return -1;
  if (nb === null || nb === undefined) return 1;
  if (typeof na === "number" && typeof nb === "number") return na - nb;
  return String(na).localeCompare(String(nb));
}

function isOperatorObject(v: unknown): v is Doc {
  if (typeof v !== "object" || v === null || Array.isArray(v) || v instanceof Date) return false;
  return Object.keys(v).some((k) => k.startsWith("$"));
}

function matchesFieldCondition(docVal: unknown, cond: unknown): boolean {
  if (isOperatorObject(cond)) {
    for (const [op, target] of Object.entries(cond)) {
      switch (op) {
        case "$eq":
          if (!valuesEqual(docVal, target)) return false;
          break;
        case "$ne":
          if (valuesEqual(docVal, target)) return false;
          break;
        case "$in": {
          const arr = target as unknown[];
          if (Array.isArray(docVal)) {
            if (!docVal.some((elem) => arr.some((t) => valuesEqual(elem, t)))) return false;
          } else if (!arr.some((t) => valuesEqual(docVal, t))) {
            return false;
          }
          break;
        }
        case "$nin": {
          const arr = target as unknown[];
          if (Array.isArray(docVal)) {
            if (docVal.some((elem) => arr.some((t) => valuesEqual(elem, t)))) return false;
          } else if (arr.some((t) => valuesEqual(docVal, t))) {
            return false;
          }
          break;
        }
        case "$gt":
          if (docVal === null || docVal === undefined || compareValues(docVal, target) <= 0) {
            return false;
          }
          break;
        case "$gte":
          if (docVal === null || docVal === undefined || compareValues(docVal, target) < 0) {
            return false;
          }
          break;
        case "$lt":
          if (docVal === null || docVal === undefined || compareValues(docVal, target) >= 0) {
            return false;
          }
          break;
        case "$lte":
          if (docVal === null || docVal === undefined || compareValues(docVal, target) > 0) {
            return false;
          }
          break;
        case "$exists": {
          const exists = docVal !== undefined;
          if (Boolean(target) !== exists) return false;
          break;
        }
        default:
          throw new Error(`Unsupported operator in mongo-memory-db: ${op}`);
      }
    }
    return true;
  }

  if (Array.isArray(docVal) && !Array.isArray(cond)) {
    return docVal.some((elem) => valuesEqual(elem, cond));
  }
  return valuesEqual(docVal, cond);
}

export function matchesFilter(doc: Doc, filter: Doc = {}): boolean {
  for (const [k, v] of Object.entries(filter)) {
    if (k === "$and") {
      if (!(v as Doc[]).every((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (k === "$or") {
      if (!(v as Doc[]).some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (k === "$nor") {
      if ((v as Doc[]).some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    const docVal = getPath(doc, k);
    if (!matchesFieldCondition(docVal, v)) return false;
  }
  return true;
}

function applySort(docs: Doc[], sortSpec?: Record<string, 1 | -1>): Doc[] {
  if (!sortSpec || Object.keys(sortSpec).length === 0) return docs;
  const entries = Object.entries(sortSpec);
  return [...docs].sort((a, b) => {
    for (const [field, dir] of entries) {
      const cmp = compareValues(getPath(a, field), getPath(b, field));
      if (cmp !== 0) return cmp * dir;
    }
    return 0;
  });
}

function applyProjection(doc: Doc, projection?: Record<string, 0 | 1>): Doc {
  const cloned = cloneDoc(doc);
  if (!projection || Object.keys(projection).length === 0) return cloned;
  const entries = Object.entries(projection);
  const hasIncludes = entries.some(([k, v]) => k !== "_id" && v === 1);
  if (hasIncludes) {
    const out: Doc = {};
    if (projection._id !== 0 && "_id" in cloned) out._id = cloned._id;
    for (const [k, v] of entries) {
      if (v === 1 && k in cloned) out[k] = cloned[k];
    }
    return out;
  }
  for (const [k, v] of entries) {
    if (v === 0) delete cloned[k];
  }
  return cloned;
}

function applyUpdateDoc(target: Doc, update: Doc, isInsert: boolean): Doc {
  const next = cloneDoc(target);
  const keys = Object.keys(update);
  if (!keys.some((k) => k.startsWith("$"))) {
    return cloneDoc(update);
  }
  if (update.$set) {
    for (const [k, v] of Object.entries(update.$set as Doc)) {
      setPath(next, k, v);
    }
  }
  if (isInsert && update.$setOnInsert) {
    for (const [k, v] of Object.entries(update.$setOnInsert as Doc)) {
      setPath(next, k, v);
    }
  }
  if (update.$unset) {
    for (const k of Object.keys(update.$unset as Doc)) {
      unsetPath(next, k);
    }
  }
  if (update.$inc) {
    for (const [k, delta] of Object.entries(update.$inc as Record<string, number>)) {
      const cur = Number(getPath(next, k) ?? 0);
      setPath(next, k, cur + delta);
    }
  }
  if (update.$push) {
    for (const [k, v] of Object.entries(update.$push as Doc)) {
      const cur = getPath(next, k);
      const arr = Array.isArray(cur) ? [...cur] : [];
      arr.push(cloneDoc(v));
      setPath(next, k, arr);
    }
  }
  return next;
}

function duplicateKeyError(indexKeys: Record<string, 1 | -1>): Error & { code: number } {
  const name = Object.keys(indexKeys).join("_");
  const err = new Error(`E11000 duplicate key error index: ${name}`) as Error & { code: number };
  err.code = 11000;
  return err;
}

class MemoryCollection {
  docs: Doc[] = [];
  indexes: IndexDef[] = [{ keys: { _id: 1 }, unique: true }];

  private assertUniqueConstraints(candidate: Doc, ignoreIndex = -1): void {
    for (const idx of this.indexes) {
      if (!idx.unique) continue;
      if (idx.partialFilterExpression && !matchesFilter(candidate, idx.partialFilterExpression)) {
        continue;
      }
      const keyFields = Object.keys(idx.keys);
      for (let i = 0; i < this.docs.length; i++) {
        if (i === ignoreIndex) continue;
        const existing = this.docs[i]!;
        if (idx.partialFilterExpression && !matchesFilter(existing, idx.partialFilterExpression)) {
          continue;
        }
        const same = keyFields.every((field) =>
          valuesEqual(getPath(existing, field), getPath(candidate, field))
        );
        if (same) {
          throw duplicateKeyError(idx.keys);
        }
      }
    }
  }

  async createIndex(
    keys: Record<string, 1 | -1>,
    opts?: { unique?: boolean; partialFilterExpression?: Doc; expireAfterSeconds?: number }
  ): Promise<string> {
    this.indexes.push({
      keys,
      unique: opts?.unique,
      partialFilterExpression: opts?.partialFilterExpression
    });
    return Object.keys(keys).join("_");
  }

  async insertOne(rawDoc: Doc): Promise<{ insertedId: unknown; acknowledged: boolean }> {
    const doc = cloneDoc(rawDoc);
    if (!("_id" in doc) || doc._id === undefined) {
      doc._id = doc.id ?? randomUUID();
    }
    this.assertUniqueConstraints(doc);
    this.docs.push(doc);
    return { insertedId: doc._id, acknowledged: true };
  }

  async insertMany(rawDocs: Doc[]): Promise<{ insertedCount: number; acknowledged: boolean }> {
    for (const rawDoc of rawDocs) {
      await this.insertOne(rawDoc);
    }
    return { insertedCount: rawDocs.length, acknowledged: true };
  }

  async findOne(
    filter: Doc = {},
    opts?: { projection?: Record<string, 0 | 1>; sort?: Record<string, 1 | -1> }
  ): Promise<Doc | null> {
    let matches = this.docs.filter((d) => matchesFilter(d, filter));
    if (opts?.sort) {
      matches = applySort(matches, opts.sort);
    }
    const found = matches[0];
    return found ? applyProjection(found, opts?.projection) : null;
  }

  find(filter: Doc = {}, opts?: { projection?: Record<string, 0 | 1>; sort?: Record<string, 1 | -1>; limit?: number }) {
    let sortSpec = opts?.sort;
    let projection = opts?.projection;
    let limitCount = opts?.limit ?? 0;
    let skipCount = 0;

    const cursor = {
      sort(s: Record<string, 1 | -1>) {
        sortSpec = s;
        return cursor;
      },
      project(p: Record<string, 0 | 1>) {
        projection = p;
        return cursor;
      },
      skip(n: number) {
        skipCount = n;
        return cursor;
      },
      limit(n: number) {
        limitCount = n;
        return cursor;
      },
      toArray: async (): Promise<Doc[]> => {
        let out = this.docs.filter((d) => matchesFilter(d, filter));
        out = applySort(out, sortSpec);
        if (skipCount > 0) out = out.slice(skipCount);
        if (limitCount > 0) out = out.slice(0, limitCount);
        return out.map((d) => applyProjection(d, projection));
      }
    };
    return cursor;
  }

  async updateOne(
    filter: Doc,
    update: Doc,
    opts?: { upsert?: boolean }
  ): Promise<{ matchedCount: number; modifiedCount: number; upsertedCount: number }> {
    const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
    if (idx === -1) {
      if (!opts?.upsert) {
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      }
      const base: Doc = {};
      for (const [k, v] of Object.entries(filter)) {
        if (!k.startsWith("$") && !isOperatorObject(v)) {
          setPath(base, k, v);
        }
      }
      if (!("_id" in base)) base._id = randomUUID();
      const inserted = applyUpdateDoc(base, update, true);
      this.assertUniqueConstraints(inserted);
      this.docs.push(inserted);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }

    const updated = applyUpdateDoc(this.docs[idx]!, update, false);
    this.assertUniqueConstraints(updated, idx);
    this.docs[idx] = updated;
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }

  async updateMany(filter: Doc, update: Doc): Promise<{ matchedCount: number; modifiedCount: number }> {
    let matchedCount = 0;
    for (let i = 0; i < this.docs.length; i++) {
      if (matchesFilter(this.docs[i]!, filter)) {
        matchedCount += 1;
        const updated = applyUpdateDoc(this.docs[i]!, update, false);
        this.assertUniqueConstraints(updated, i);
        this.docs[i] = updated;
      }
    }
    return { matchedCount, modifiedCount: matchedCount };
  }

  async findOneAndUpdate(
    filter: Doc,
    update: Doc,
    opts?: { sort?: Record<string, 1 | -1>; upsert?: boolean; returnDocument?: "before" | "after" }
  ): Promise<Doc | null> {
    let candidates = this.docs
      .map((doc, idx) => ({ doc, idx }))
      .filter(({ doc }) => matchesFilter(doc, filter));

    if (opts?.sort && candidates.length > 1) {
      const sorted = applySort(
        candidates.map((c) => c.doc),
        opts.sort
      );
      const topDoc = sorted[0]!;
      candidates = candidates.filter((c) => c.doc === topDoc);
    }

    if (candidates.length === 0) {
      if (!opts?.upsert) return null;
      const base: Doc = {};
      for (const [k, v] of Object.entries(filter)) {
        if (!k.startsWith("$") && !isOperatorObject(v)) {
          setPath(base, k, v);
        }
      }
      if (!("_id" in base)) base._id = randomUUID();
      const inserted = applyUpdateDoc(base, update, true);
      this.assertUniqueConstraints(inserted);
      this.docs.push(inserted);
      return opts.returnDocument === "before" ? null : cloneDoc(inserted);
    }

    const { doc: before, idx } = candidates[0]!;
    const after = applyUpdateDoc(before, update, false);
    this.assertUniqueConstraints(after, idx);
    this.docs[idx] = after;
    return cloneDoc(opts?.returnDocument === "before" ? before : after);
  }

  async deleteOne(filter: Doc): Promise<{ deletedCount: number }> {
    const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
    if (idx === -1) return { deletedCount: 0 };
    this.docs.splice(idx, 1);
    return { deletedCount: 1 };
  }

  async deleteMany(filter: Doc = {}): Promise<{ deletedCount: number }> {
    const before = this.docs.length;
    this.docs = this.docs.filter((d) => !matchesFilter(d, filter));
    return { deletedCount: before - this.docs.length };
  }

  async countDocuments(filter: Doc = {}): Promise<number> {
    return this.docs.filter((d) => matchesFilter(d, filter)).length;
  }
}

export async function createMemoryMongoDb(dbName = "fixspin_test"): Promise<Db> {
  const collections = new Map<string, MemoryCollection>();

  const db = {
    databaseName: dbName,
    collection(name: string) {
      let col = collections.get(name);
      if (!col) {
        col = new MemoryCollection();
        collections.set(name, col);
      }
      return col;
    }
  } as unknown as Db;

  resetMongoIndexCacheForTests();
  await ensureIndexes(db);
  return db;
}

export async function seedTestUser(
  db: Db,
  args: {
    id: string;
    email: string;
    displayName: string;
    role?: UserRole;
    password?: string;
  }
): Promise<void> {
  const now = new Date();
  await db.collection("users").insertOne({
    _id: args.id as unknown as never,
    id: args.id,
    email: args.email,
    emailNormalized: args.email.trim().toLowerCase(),
    passwordHash: hashPassword(args.password ?? "TestPass#1234"),
    role: args.role ?? "customer",
    displayName: args.displayName,
    phoneMasked: null,
    preferredLocale: "en-IN",
    preferredTimezone: "Asia/Kolkata",
    isAnonymized: false,
    deletedAt: null,
    createdAt: now,
    updatedAt: now
  });
}
