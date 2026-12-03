import multer from "multer";
import { CloudinaryStorage } from "multer-storage-cloudinary";
import cloudinary from "../config/cloudinary.js";

const storage = new CloudinaryStorage({
  cloudinary,
  params: async (req, file) => ({
    folder: "ChatSpark_avatar",
    resource_type: "image",
  }),
});

export const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 + 1, files: 1 } });