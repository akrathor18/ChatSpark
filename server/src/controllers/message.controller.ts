import type { NextFunction, Request, Response } from "express";
import { parseMessagePagination } from "../services/messagePagination.js";
import { AppError } from "../utils/AppError.js";
import { logMessageDeliveryFailure } from "../utils/logMessageDeliveryFailure.js";
import { getConversationMemberIds, requireObjectId } from "../services/conversationAuthorization.service.js";
import { messageDto, replyPopulation } from "../utils/messageDto.js";
import { Message } from "../models/message.model.js";
import { outboxIdentity } from "./outbox.controller.js";
import { emitMessageToViewers } from "../socket/conversationRecipients.js";
import * as messageService from "../services/message.service.js";
import { io } from "../index.js";

function respondWithMessageError(res: Response, error: unknown, fallback: string) {
  if (error instanceof AppError) {
    return res.status(error.statusCode).json({ message: error.message, ...(error.code && { code: error.code }) });
  }
  return res.status(500).json({ message: fallback });
}

async function submitMessage(req: Request, res: Response, replay: boolean) {
  let committed = false;
  try {
    const userId = (req as any).user.id;
    const { conversationId, content, replyTo, clientMessageId } = req.body ?? {};

    const { message, restoredChat, duplicate } = await messageService.createMessage({
      conversationId,
      senderId: userId,
      content,
      replyTo,
      clientMessageId,
      ...(replay && { outbox: outboxIdentity(req, res) }),
    });
    committed = true;

    res.status(duplicate ? 200 : 201).json({
      message: await messageService.serializeForViewer(message, userId), restoredChat,
    });
    if (replay && !duplicate) {
      void (async () => {
        const current = await Message.findById(message._id).populate(replyPopulation(message.conversationId));
        if (!current) return;
        const id = String(message.conversationId);
        const members = await getConversationMemberIds(id);
        await emitMessageToViewers(io, current, members, "receive_message", undefined, undefined, true);
        if (restoredChat) io.to([...members].map(member => `user_${member}`)).emit("chatRestored", { conversationId: id });
      })().catch(error => logMessageDeliveryFailure("http", error, true));
    }

  } catch (error) {
    logMessageDeliveryFailure("http", error, committed);
    respondWithMessageError(res, error, "Failed to send message");
  }
}

export const sendMessage = (req: Request, res: Response) => submitMessage(req, res, false);
export const sendOutboxMessage = (req: Request, res: Response) => submitMessage(req, res, true);

export function validateMessagePagination(req: Request, res: Response, next: NextFunction) {
  try {
    res.locals.messagePagination = parseMessagePagination(req.query);
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ code: error.code, message: error.message });
      return;
    }
    next(error);
    return;
  }
  next();
}

export const getMessages = async (req: Request, res: Response) => {
  try {

    const conversationId = req.params.conversationId as string;
    const userId = (req as any).user.id;
    const pagination = res.locals.messagePagination as ReturnType<typeof parseMessagePagination>;
    const page = await messageService.getMessageHistory(
      conversationId,
      userId,
      pagination
    );

    res.json(pagination.mode === "cursor" ? page : page.messages);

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

    const updatedMessage = await messageService.editMessageRecord(
      messageId,
      userId,
      content.trim()
    );

    const conversationId = updatedMessage.conversationId.toString();
    const memberIds = await getConversationMemberIds(conversationId);
    await emitMessageToViewers(io, updatedMessage, memberIds, "message_edited");
    return res.json({ success: true, message: messageDto(updatedMessage, userId) });
  } catch (error) {
    return respondWithMessageError(res, error, "Failed to edit message");
  }
};
