import mongoose, { Schema } from "mongoose";

const schema = new Schema({
    _id: { type: String, required: true }, // Verified credential issuance.
    accountId: { type: String, required: true },
    transitionId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    retired: { type: Boolean, required: true, default: false },
    sends: { type: Number, required: true, default: 0 },
});
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OutboxSession = mongoose.model("OutboxSession", schema);
