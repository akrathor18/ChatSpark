import mongoose from 'mongoose';
import dotenv from 'dotenv';

dotenv.config();
const url = process.env.MONGO_URI;

if (!url) {
    console.error('MONGO_URI is not defined in .env file');
    process.exit(1);
}

mongoose.connect(url, {
    dbName: 'chatspark',
}).catch(() => {
    console.error("MongoDB initial connection failed");
    process.exit(1);
});

console.log('🟢 Connecting to MongoDB');
const db = mongoose.connection;

db.on('connected', () => {
    console.log('🟢 Connected to MongoDB successfully!');
});

db.on('error', () => {
    console.error("MongoDB connection failed");
});

db.on('disconnected', () => {
    console.log('🔴 Database disconnected!');
});

export default db;