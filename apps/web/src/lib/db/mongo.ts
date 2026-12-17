import { GridFSBucket, MongoClient, type ClientSession, type Db } from "mongodb";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getServerSecrets, isMongoConfigured } from "@/lib/env";

interface MongoGlobalState {
  client?: MongoClient | undefined;
  connectPromise?: Promise<MongoClient> | undefined;
  indexesEnsuredForDb?: string | undefined;
}

const globalForMongo = globalThis as unknown as { __fixspinMongo?: MongoGlobalState };

function getState(): MongoGlobalState {
  if (!globalForMongo.__fixspinMongo) {
    globalForMongo.__fixspinMongo = {};
  }
  return globalForMongo.__fixspinMongo;
}

export async function getMongoClient(): Promise<MongoClient> {
  if (typeof window !== "undefined") {
    throw new Error("MongoDB client must never be imported in browser code.");
  }
  if (!isMongoConfigured()) {
    throw new AppError(
      ERROR_CODES.SETUP_REQUIRED,
      "MongoDB connection string (MONGODB_URI) is not configured or still contains <db_password>.",
      503
    );
  }
  const { mongodbUri } = getServerSecrets();
  const state = getState();

  if (state.client) {
    return state.client;
  }

  if (!state.connectPromise) {
    const client = new MongoClient(mongodbUri!, {
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 8000
    });
    state.connectPromise = client.connect().then((connected) => {
      state.client = connected;
      return connected;
    });
  }

  try {
    return await state.connectPromise;
  } catch (err) {
    state.connectPromise = undefined;
    throw new AppError(
      ERROR_CODES.SETUP_REQUIRED,
      err instanceof Error
        ? `Unable to connect to MongoDB: ${err.message}`
        : "Unable to connect to MongoDB.",
      503
    );
  }
}

export async function getDb(): Promise<Db> {
  const client = await getMongoClient();
  const { mongodbDbName } = getServerSecrets();
  const db = client.db(mongodbDbName);
  await ensureIndexes(db);
  return db;
}

export async function getGridFSBucket(): Promise<GridFSBucket> {
  const db = await getDb();
  return new GridFSBucket(db, { bucketName: "fixspin_private" });
}

/**
 * Runs a callback inside a MongoDB transaction when connected to a replica set (such as Atlas),
 * or falls back cleanly to direct execution if running against a standalone/in-memory server.
 */
export async function runInMongoTransaction<T>(
  fn: (db: Db, session?: ClientSession) => Promise<T>
): Promise<T> {
  const client = await getMongoClient();
  const { mongodbDbName } = getServerSecrets();
  const db = client.db(mongodbDbName);
  await ensureIndexes(db);

  const session = client.startSession();
  try {
    let result!: T;
    try {
      await session.withTransaction(async () => {
        result = await fn(db, session);
      });
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/Transaction numbers are only allowed on a replica set/i.test(msg)) {
        return await fn(db, undefined);
      }
      throw err;
    }
  } finally {
    await session.endSession();
  }
}

export async function ensureIndexes(db: Db): Promise<void> {
  const state = getState();
  if (state.indexesEnsuredForDb === db.databaseName) return;

  await Promise.all([
    db.collection("users").createIndex({ emailNormalized: 1 }, { unique: true }),
    db.collection("users").createIndex({ phoneHash: 1 }),
    db.collection("users").createIndex({ role: 1 }),
    db.collection("sessions").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("password_resets").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("password_resets").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("devices").createIndex({ fixspinId: 1 }, { unique: true }),
    db.collection("devices").createIndex({ createdBy: 1 }),
    db.collection("devices").createIndex({ createdAt: -1, _id: -1 }),
    db.collection("device_identifiers").createIndex({ deviceId: 1 }),
    db.collection("device_identifiers").createIndex({ identifierType: 1, hmacSha256: 1 }),
    db.collection("device_ownerships").createIndex(
      { deviceId: 1 },
      { unique: true, partialFilterExpression: { endedAt: null } }
    ),
    db.collection("device_ownerships").createIndex({ ownerId: 1, endedAt: 1 }),
    db.collection("attachments").createIndex({ objectPath: 1 }, { unique: true }),
    db.collection("attachments").createIndex({ deviceId: 1 }),
    db.collection("attachments").createIndex({ ownerId: 1 }),
    db.collection("audit_logs").createIndex({ targetType: 1, targetId: 1 }),
    db.collection("audit_logs").createIndex({ actorId: 1, createdAt: -1 }),
    db.collection("idempotency_keys").createIndex(
      { actorId: 1, endpoint: 1, key: 1 },
      { unique: true }
    ),
    db.collection("businesses").createIndex({ createdBy: 1 }),
    db.collection("business_members").createIndex({ businessId: 1, userId: 1 }, { unique: true }),
    db.collection("business_members").createIndex({ userId: 1, status: 1 }),
    db.collection("access_codes").createIndex({ deviceId: 1, expiresAt: 1 }),
    db.collection("access_grants").createIndex({
      deviceId: 1,
      granteeType: 1,
      granteeId: 1,
      revokedAt: 1,
      expiresAt: 1
    }),
    db.collection("repair_jobs").createIndex({ deviceId: 1, createdAt: -1 }),
    db.collection("repair_jobs").createIndex({ technicianId: 1, status: 1 }),
    db.collection("repair_jobs").createIndex({ customerId: 1, status: 1 }),
    db.collection("repair_estimates").createIndex({ repairJobId: 1, version: -1 }, { unique: true }),
    db.collection("repair_approvals").createIndex({ repairJobId: 1, decidedAt: -1 }),
    db.collection("repair_records").createIndex({ repairJobId: 1 }, { unique: true }),
    db.collection("repair_records").createIndex({ deviceId: 1, finalizedAt: -1 }),
    db.collection("repair_parts").createIndex({ repairJobId: 1 }),
    db.collection("repair_warranties").createIndex({ repairRecordId: 1 }),
    db.collection("repair_amendments").createIndex({ amendsRecordId: 1, createdAt: 1 }),
    db.collection("disputes").createIndex({ status: 1, createdAt: -1 }),
    db.collection("disputes").createIndex({ deviceId: 1 }),
    db.collection("notifications").createIndex({ userId: 1, readAt: 1, createdAt: -1 }),
    db.collection("ownership_transfers").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("ownership_transfers").createIndex(
      { deviceId: 1 },
      { unique: true, partialFilterExpression: { status: "pending" } }
    ),
    db.collection("share_links").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("share_links").createIndex({ deviceId: 1, revokedAt: 1 }),
    db.collection("rate_limits").createIndex({ bucketKey: 1 }, { unique: true }),
    db.collection("rate_limits").createIndex({ windowResetAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("subscriptions").createIndex({ subjectType: 1, subjectId: 1 }, { unique: true }),
    db.collection("razorpay_subscriptions").createIndex(
      { razorpaySubscriptionId: 1 },
      { unique: true }
    ),
    db.collection("profile_contact_emails").createIndex({ userId: 1 }, { unique: true }),
    db.collection("profile_contact_emails").createIndex({ emailNormalized: 1 }, { unique: true })
  ]);

  state.indexesEnsuredForDb = db.databaseName;
}

export function resetMongoIndexCacheForTests() {
  getState().indexesEnsuredForDb = undefined;
}
