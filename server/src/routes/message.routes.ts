import express from "express";
import { sendMessage, sendOutboxMessage, getMessages, unsendMessage, deleteMessageForMe, getMessageInfo, editMessage, validateMessagePagination } from "../controllers/message.controller.js";
import authMiddleware from "../middlewares/auth.middleware.js";
const router = express.Router();

router.post("/", authMiddleware, sendMessage);
router.post("/outbox", authMiddleware, sendOutboxMessage);
router.get("/:conversationId", validateMessagePagination, authMiddleware, getMessages);
router.patch("/:messageId/unsend", authMiddleware, unsendMessage);
router.patch("/:messageId/delete-for-me", authMiddleware, deleteMessageForMe);
router.patch("/:messageId/edit", authMiddleware, editMessage);
router.get("/:messageId/info", authMiddleware, getMessageInfo);

export default router;
