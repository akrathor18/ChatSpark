import mongoose, { Schema } from "mongoose";

const socketTicketSchema = new Schema({
    hash: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    origin: { type: String, required: true },
    sessionExpiresAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
});

socketTicketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const SocketTicket = mongoose.model("SocketTicket", socketTicketSchema);
