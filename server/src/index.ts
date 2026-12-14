import { requireApiProxy } from "./middlewares/apiProxy.middleware.js";
import { socketOriginAllowed } from "./services/socketTicket.service.js";
import express from "express";
import http from "http";
import { Server } from "socket.io";
import db from "./config/db.js";
import { initSocket } from "./socket/index.js";
import authRoutes from "./routes/auth.routes.js";
import userRoutes from "./routes/user.route.js";
import conversationRoutes from "./routes/conversation.routes.js";
import messageRoutes from "./routes/message.routes.js";
import cookieParser from "cookie-parser";
import { generalApiLimiter } from "./middlewares/rateLimiter.middleware.js";

import bodyParser from "body-parser";
const app = express();
const server = http.createServer(app);

// Trust the first hop reverse proxy (nginx, Vercel, Render, etc.)
// Required so req.ip returns the real client IP, not the proxy IP.
app.set("trust proxy", 1);

app.use(cookieParser());
app.use(bodyParser.json());
import cors from "cors";

app.use(
  cors({
    origin: process.env.CLIENT_URL || "https://chatspark-dev.vercel.app",
    credentials: true,
  })
);

export const io = new Server(server, {
  allowRequest: (req, done) => done(null, socketOriginAllowed(req.headers.origin)),
  cors: {
    origin: process.env.CLIENT_URL || "https://chatspark-dev.vercel.app",
    methods: ["GET", "POST"],
  },
});

app.get("/", (req, res) => {
  res.send("Hello ChatSpark!");
});
app.get("/api/health", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(200).json({ success: true, message: "API is healthy" });
});

// Global safety net: 200 req / 15 min per IP across all API routes
app.use("/api", (req, res, next) => {
  if (req.method === "POST" && req.path === "/auth/oauth") return next();
  return requireApiProxy(req, res, () => generalApiLimiter(req, res, next));
});

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/conversations", conversationRoutes);
app.use("/api/messages", messageRoutes);

// Global error handler — catches multer/middleware errors that bypass controllers
app.use((err: any, _req: any, res: any, _next: any) => {
  console.error("HTTP request processing failed");
  const status = err.status || err.statusCode || 500;
  const message = "Something went wrong";
  res.status(status).json({ success: false, message });
});

initSocket(io);

server.listen(5000, () => {
  console.log("Server running on port 5000")
})
