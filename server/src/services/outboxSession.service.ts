import { hkdfSync } from "node:crypto";
import { mongo, type ClientSession } from "mongoose";
import { OutboxSession } from "../models/outboxSession.model.js";
import { AppError } from "../utils/AppError.js";

export type OutboxIdentity = {
    accountId: string;
    issuance: string;
    transitionId: string;
    expiresAt: number;
};

function identityFilter(identity: OutboxIdentity) {
    return { _id: identity.issuance, accountId: identity.accountId, transitionId: identity.transitionId };
}

function inactive() {
    return new AppError("The outbox session is unavailable", 403, "OUTBOX_SESSION_UNAVAILABLE");
}

export async function provisionOutboxKey(identity: OutboxIdentity) {
    const secret = process.env.OUTBOX_KEY_SECRET;
    if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) {
        throw new AppError("Offline delivery is unavailable", 503, "OUTBOX_UNCONFIGURED");
    }
    if (identity.expiresAt <= Date.now()) throw inactive();
    const filter = identityFilter(identity);
    let record;
    try {
        record = await OutboxSession.findOneAndUpdate(filter, {
            $setOnInsert: { expiresAt: new Date(identity.expiresAt), retired: false },
        }, { upsert: true, returnDocument: "after" }).lean();
    } catch (error) {
        if (!(error instanceof mongo.MongoServerError) || error.code !== 11000) throw error;
        record = await OutboxSession.findOne(filter).lean();
    }
    if (!record || record.retired || record.expiresAt.getTime() <= Date.now()) throw inactive();
    // Separate domain and secret from both the JWT and message encryption.
    const key = hkdfSync("sha256", Buffer.from(secret, "hex"), "chatspark-outbox-v1",
        JSON.stringify([identity.accountId, identity.transitionId, identity.issuance]), 32);
    return { key: Buffer.from(key).toString("base64"), expiresAt: record.expiresAt.getTime() };
}

export async function retireOutboxSession(identity: OutboxIdentity) {
    const filter = identityFilter(identity);
    const update = { $set: { retired: true }, $setOnInsert: { expiresAt: new Date(identity.expiresAt) } };
    try {
        await OutboxSession.updateOne(filter, update, { upsert: true });
    } catch (error) {
        if (!(error instanceof mongo.MongoServerError) || error.code !== 11000) throw error;
        await OutboxSession.updateOne(filter, update);
    }
}

export async function requireOutboxSession(identity: OutboxIdentity, transaction?: ClientSession) {
    if (identity.expiresAt <= Date.now()) throw inactive();
    const filter = { ...identityFilter(identity), retired: false, expiresAt: { $gt: new Date() } };
    const active = transaction
        // Serialize the final authorization check with server-observed logout.
        ? (await OutboxSession.updateOne(filter, { $inc: { sends: 1 } }, { session: transaction })).matchedCount
        : await OutboxSession.exists(filter);
    if (!active) throw inactive();
}
