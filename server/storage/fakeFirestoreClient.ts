import type {
  FirestoreClientLike,
  FirestoreCollectionRefLike,
  FirestoreDocRefLike,
  FirestoreDocSnapshotLike,
  FirestoreQueryLike,
  FirestoreQuerySnapshotLike,
  FirestoreTransactionLike,
} from "./repositories";

/**
 * Transactional in-memory Firestore-compatible client used strictly for
 * unit/integration tests and verifying Firestore repository semantics
 * (transactions, ordering, isolation, restart persistence) without network access.
 */
export class FakeFirestoreClient implements FirestoreClientLike {
  private readonly store = new Map<string, Record<string, unknown>>();
  private txChain: Promise<void> = Promise.resolve();

  private normalizePath(p: string): string {
    return p.replace(/^\/+|\/+$/g, "");
  }

  doc(rawPath: string): FirestoreDocRefLike {
    const docPath = this.normalizePath(rawPath);
    const id = docPath.split("/").pop() || "";
    const self = this;
    return {
      path: docPath,
      id,
      async get(): Promise<FirestoreDocSnapshotLike> {
        const val = self.store.get(docPath);
        return {
          exists: val !== undefined,
          id,
          data: () => (val ? structuredClone(val) : undefined),
        };
      },
      async set(data: Record<string, unknown>, options?: { merge?: boolean }): Promise<void> {
        const prev = options?.merge ? self.store.get(docPath) || {} : {};
        self.store.set(docPath, { ...structuredClone(prev), ...structuredClone(data) });
      },
      async delete(): Promise<void> {
        self.store.delete(docPath);
      },
    };
  }

  collection(rawPath: string): FirestoreCollectionRefLike {
    const colPath = this.normalizePath(rawPath);
    const self = this;

    const buildQuery = (
      filters: Array<{ field: string; op: string; value: unknown }>,
      order?: { field: string; dir: "asc" | "desc" },
      max?: number
    ): FirestoreQueryLike => ({
      where(field, op, value) {
        return buildQuery([...filters, { field, op, value }], order, max);
      },
      orderBy(field, dir = "asc") {
        return buildQuery(filters, { field, dir }, max);
      },
      limit(count) {
        return buildQuery(filters, order, count);
      },
      async get(): Promise<FirestoreQuerySnapshotLike> {
        const prefix = `${colPath}/`;
        let rows: Array<{ id: string; data: Record<string, unknown> }> = [];
        for (const [k, v] of self.store.entries()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (rest.includes("/")) continue;
          rows.push({ id: rest, data: structuredClone(v) });
        }

        for (const f of filters) {
          rows = rows.filter((r) => {
            const val = r.data[f.field];
            if (f.op === "==") return val === f.value;
            if (f.op === "<=") return typeof val === "number" && typeof f.value === "number" && val <= f.value;
            if (f.op === ">=") return typeof val === "number" && typeof f.value === "number" && val >= f.value;
            if (f.op === "<") return typeof val === "number" && typeof f.value === "number" && val < f.value;
            if (f.op === ">") return typeof val === "number" && typeof f.value === "number" && val > f.value;
            return false;
          });
        }

        if (order) {
          rows.sort((a, b) => {
            const av = a.data[order.field];
            const bv = b.data[order.field];
            const cmp =
              typeof av === "number" && typeof bv === "number"
                ? av - bv
                : String(av ?? "").localeCompare(String(bv ?? ""));
            return order.dir === "desc" ? -cmp : cmp;
          });
        }

        if (typeof max === "number") {
          rows = rows.slice(0, max);
        }

        return {
          docs: rows.map((r) => ({
            exists: true,
            id: r.id,
            data: () => structuredClone(r.data),
          })),
        };
      },
    });

    const baseQuery = buildQuery([]);
    return {
      ...baseQuery,
      doc: (id: string) => this.doc(`${colPath}/${id}`),
    };
  }

  collectionGroup(collectionId: string): FirestoreQueryLike {
    const self = this;
    const buildGroupQuery = (
      filters: Array<{ field: string; op: string; value: unknown }>,
      order?: { field: string; dir: "asc" | "desc" },
      max?: number
    ): FirestoreQueryLike => ({
      where(field, op, value) {
        return buildGroupQuery([...filters, { field, op, value }], order, max);
      },
      orderBy(field, dir = "asc") {
        return buildGroupQuery(filters, { field, dir }, max);
      },
      limit(count) {
        return buildGroupQuery(filters, order, count);
      },
      async get(): Promise<FirestoreQuerySnapshotLike> {
        let docs: Array<{ id: string; data: Record<string, unknown> }> = [];
        for (const [docPath, value] of self.store.entries()) {
          const segments = docPath.split("/");
          // A document inside a collection named `collectionId` has parent segment === collectionId
          if (segments.length >= 2 && segments[segments.length - 2] === collectionId) {
            docs.push({ id: segments[segments.length - 1], data: structuredClone(value) });
          }
        }
        for (const f of filters) {
          docs = docs.filter((entry) => {
            const actual = entry.data[f.field];
            if (f.op === "==") return actual === f.value;
            if (f.op === "<=") return Number(actual) <= Number(f.value);
            if (f.op === "<") return Number(actual) < Number(f.value);
            if (f.op === ">=") return Number(actual) >= Number(f.value);
            if (f.op === ">") return Number(actual) > Number(f.value);
            return false;
          });
        }
        if (order) {
          const mul = order.dir === "desc" ? -1 : 1;
          docs.sort((a, b) => {
            const av = a.data[order.field];
            const bv = b.data[order.field];
            if (typeof av === "number" && typeof bv === "number") return (av - bv) * mul;
            return String(av ?? "").localeCompare(String(bv ?? "")) * mul;
          });
        }
        if (typeof max === "number") {
          docs = docs.slice(0, max);
        }
        return {
          docs: docs.map((d) => ({
            exists: true,
            id: d.id,
            data: () => structuredClone(d.data),
          })),
        };
      },
    });
    return buildGroupQuery([]);
  }

  async runTransaction<T>(fn: (tx: FirestoreTransactionLike) => Promise<T>): Promise<T> {
    const prev = this.txChain;
    let release!: () => void;
    this.txChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      const staged = new Map<string, Record<string, unknown> | null>();
      const tx: FirestoreTransactionLike = {
        async get(ref) {
          if (staged.has(ref.path)) {
            const v = staged.get(ref.path);
            return {
              exists: v !== null && v !== undefined,
              id: ref.id,
              data: () => (v ? structuredClone(v) : undefined),
            };
          }
          const v = selfStoreGet(ref.path);
          return {
            exists: v !== undefined,
            id: ref.id,
            data: () => (v ? structuredClone(v) : undefined),
          };
        },
        set(ref, data, options) {
          const base =
            options?.merge && (staged.has(ref.path) ? staged.get(ref.path) : selfStoreGet(ref.path))
              ? structuredClone(
                  (staged.has(ref.path) ? staged.get(ref.path) : selfStoreGet(ref.path)) as Record<string, unknown>
                )
              : {};
          staged.set(ref.path, { ...base, ...structuredClone(data) });
        },
        delete(ref) {
          staged.set(ref.path, null);
        },
      };
      const selfStoreGet = (p: string) => this.store.get(p);
      const result = await fn(tx);
      // Commit atomically after callback resolves without throwing
      for (const [k, v] of staged.entries()) {
        if (v === null) {
          this.store.delete(k);
        } else {
          this.store.set(k, v);
        }
      }
      return result;
    } finally {
      release();
    }
  }

  dumpSnapshot(): Record<string, Record<string, unknown>> {
    return structuredClone(Object.fromEntries(this.store.entries()));
  }
}
