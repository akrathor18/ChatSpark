import type { Request, Response } from "express";
import { AppError } from "../utils/AppError.js";
import { getConversationMemberIds, requireObjectId } from "../services/conversationAuthorization.service.js";
import { getConversationRecipientRooms } from "../socket/conversationRecipients.js";
import * as messageService from "../services/message.service.js";
import { io } from "../index.js";

function respondWithMessageError(res: Response, error: unknown, fallback: string) {
  if (error instanceof AppError) {
    return res.status(error.statusCode).json({ message: error.message });
  }
  return res.status(500).json({ message: fallback });
}

export const sendMessage = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;
    const { conversationId, content, replyTo } = req.body;

    const { message, restoredChat } = await messageService.createMessage({
      conversationId,
      senderId: userId,
      content,
      replyTo,
    });

    res.status(201).json({ message, restoredChat });

  } catch (error) {
    respondWithMessageError(res, error, "Failed to send message");
  }
};

export const getMessages = async (req: Request, res: Response) => {
  try {

    const conversationId = req.params.conversationId as string;
    const userId = (req as any).user.id;
    const { limit, before } = req.query;

    const messages = await messageService.getConversationMessages(
      conversationId,
      userId,
      limit ? parseInt(limit as string) : 20,
      before as string
    );

    res.json(messages);

  } catch (error) {
    respondWithMessageError(res, error, "Failed to fetch messages");
  }
};

export const unsendMessage = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;
    const messageId = req.params.messageId as string;

    const message = await messageService.unsendMessage(messageId, userId);

    res.json({ success: true, message });
  } catch (error) {
    respondWithMessageError(res, error, "Failed to unsend message");
  }
};

export const deleteMessageForMe = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;
    const messageId = req.params.messageId as string;

    await messageService.deleteMessageForUser(messageId, userId);

    res.json({ success: true });
  } catch (error) {
    respondWithMessageError(res, error, "Failed to delete message");
  }
};

export const getMessageInfo = async (req: Request, res: Response) => {
  try {
    const messageId = req.params.messageId as string;

    const message = await messageService.getMessageInfo(messageId, (req as any).user.id);

    res.json(message);
  } catch (error) {
    respondWithMessageError(res, error, "Failed to fetch message info");
  }
};

export const editMessage = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;
    const messageId = req.params.messageId as string;
    const { content } = req.body;

    requireObjectId(messageId, "message");

    // Validate content — backend must reject empty / whitespace-only
    if (!content || typeof content !== "string" || !content.trim()) {
      return res.status(400).json({ message: "Message content cannot be empty" });
    }

    const updatedMessage = await messageService.editMessage(
      messageId,
      userId,
      content.trim()
    );

    const conversationId = updatedMessage.conversationId.toString();
    const memberIds = await getConversationMemberIds(conversationId);
    const recipients = await getConversationRecipientRooms(io, conversationId, memberIds);
    if (recipients.length) {
      io.to(recipients).emit("message_edited", { message: updatedMessage });
    }

    return res.json({ success: true, message: updatedMessage });
  } catch (error) {
    return respondWithMessageError(res, error, "Failed to edit message");
  }
};
